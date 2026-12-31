import { existsSync, readFileSync } from 'node:fs';
import {
    describeMcpRejection,
    getEnvVar,
    hasMcpConflict,
    type InstallTarget,
    installMcpSource,
    isHostedMcpPlatform,
    isInstallTarget,
    listMcpOwned,
    type McpDefinitionRejection,
    type McpPlanEntry,
    type McpPlannedEntry,
    type McpPlanTarget,
    type McpProbeReasonCode,
    type McpReceiptV1,
    type McpRecoveryOutcome,
    type McpScope,
    type McpServerDefinition,
    type McpStage,
    type McpValueRef,
    mcpConfigDeclares,
    mcpExpiresAt,
    mcpReceiptReadiness,
    mcpTargetPaths,
    parseMcpDefinitions,
    planMcp,
    probeMcpServer,
    readMcpReceipt,
    recordMcpObservation,
    recoverMcpTransactions,
    uninstallMcpSource,
    writeMcpReceipt,
} from '@gobing-ai/superskill-core';
import { echo, echoError } from '@gobing-ai/ts-utils';
import type { Command } from 'commander';
import { manifestNames } from './hook-run';
import { resolveHomeDir } from './install';

/** JSON result of `superskill mcp validate`. */
export interface McpValidateResult {
    valid: boolean;
    source: { kind: 'standalone' | 'plugin'; path: string };
    servers: Record<string, unknown>[];
    rejected: McpDefinitionRejection[];
}

/** JSON result of `superskill mcp plan`: entries carry redacted definitions. */
export interface McpPlanResult {
    valid: boolean;
    source: { kind: 'standalone' | 'plugin'; path: string };
    scope: McpScope;
    entries: Record<string, unknown>[];
    rejected: McpDefinitionRejection[];
}

/**
 * Owner identity of a source: a plugin root is its manifest name, the same owner `superskill install`
 * records, so either command can update or remove the other's entries. Anything else is its path.
 */
function mcpOwnerLabel(source: { kind: 'standalone' | 'plugin'; path: string }): string {
    return (source.kind === 'plugin' ? manifestNames(source.path)[0] : undefined) ?? source.path;
}

/** Redact an env/header map: names survive, literal values never leave the process. */
function redactValues(map: Record<string, McpValueRef>): Record<string, McpValueRef> {
    const out: Record<string, McpValueRef> = {};
    for (const [key, value] of Object.entries(map)) {
        out[key] = 'literal' in value ? { literal: '<redacted>' } : value;
    }
    return out;
}

/** Project a normalized definition to output form: structure and argument boundaries, no literals. */
function redactDefinition(definition: McpServerDefinition): Record<string, unknown> {
    if (definition.transport === 'stdio') {
        return {
            name: definition.name,
            transport: 'stdio',
            command: definition.command,
            args: definition.args,
            ...(definition.cwd !== undefined ? { cwd: definition.cwd } : {}),
            ...(definition.envVars ? { envVars: definition.envVars } : {}),
            env: redactValues(definition.env),
        };
    }
    return {
        name: definition.name,
        transport: 'http',
        url: definition.url,
        headers: redactValues(definition.headers),
    };
}

/** Print every rejection on stderr — stable reason code only, never the rejected value. */
function reportRejections(rejected: readonly McpDefinitionRejection[]): void {
    for (const item of rejected) echoError(describeMcpRejection(item));
}

/** Report one usage or state error on stderr (and as JSON on stdout), then exit 1. */
function fail(error: string, message: string, options: { json?: boolean }, exitFn: (code: number) => never): never {
    if (options.json) echo(JSON.stringify({ error, message }));
    echoError(message);
    return exitFn(1);
}

/** Run one core call; a thrown error becomes a reported failure with code `error`. */
function orExit<T>(error: string, options: { json?: boolean }, exitFn: (code: number) => never, run: () => T): T {
    try {
        return run();
    } catch (err) {
        return fail(error, err instanceof Error ? err.message : String(err), options, exitFn);
    }
}

/**
 * Run the `mcp validate` action: parse and validate a definition offline.
 *
 * @param source Standalone JSON file or plugin root.
 * @param options `--json` output flag.
 * @param exitFn Exit function (throws in tests).
 */
export function runMcpValidateAction(
    source: string,
    options: { json?: boolean },
    exitFn: (code: number) => never,
): void {
    const parsed = orExit('invalid_source', options, exitFn, () => parseMcpDefinitions(source));
    const result: McpValidateResult = {
        valid: parsed.ok,
        source: parsed.source,
        servers: parsed.servers.map(redactDefinition),
        rejected: parsed.rejected,
    };
    if (options.json) echo(JSON.stringify(result));
    if (parsed.ok) {
        if (!options.json) echo(`MCP definitions valid (${parsed.servers.length} server(s))`);
        exitFn(0);
    }
    reportRejections(parsed.rejected);
    exitFn(2);
}

/**
 * Run the `mcp plan` action: plan targets offline without writing anything.
 *
 * @param source Standalone JSON file or plugin root.
 * @param options `--targets`, `--no-global` and `--json`.
 * @param exitFn Exit function (throws in tests).
 * @param overrides Home / project-root overrides for tests.
 */
export function runMcpPlanAction(
    source: string,
    options: { targets?: string; json?: boolean; global?: boolean },
    exitFn: (code: number) => never,
    overrides?: { home?: string; projectRoot?: string },
): void {
    const rawTargets = (options.targets ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value !== '');
    const targets: McpPlanTarget[] = [];
    if (rawTargets.length === 0) {
        const message = 'missing --targets <list> (comma-separated install targets or hosted platform names)';
        fail('invalid_args', message, options, exitFn);
    }
    for (const raw of rawTargets) {
        if (!isInstallTarget(raw) && !isHostedMcpPlatform(raw)) {
            const message = `unknown plan target '${raw}'`;
            fail('invalid_args', message, options, exitFn);
        }
        if (!targets.includes(raw)) targets.push(raw);
    }

    const parsed = orExit('invalid_source', options, exitFn, () => parseMcpDefinitions(source));
    const scope: McpScope = options.global === false ? 'project' : 'global';
    const home = overrides?.home ?? resolveHomeDir();
    const projectRoot = overrides?.projectRoot ?? process.cwd();
    // The matrix knows paths and guidance; ownership decides the action, exactly as install would.
    const decided = orExit(
        'invalid_state',
        options,
        exitFn,
        () =>
            installMcpSource({
                definitions: parsed.servers,
                sourceKind: parsed.source.kind,
                sourceLabel: mcpOwnerLabel(parsed.source),
                targets: targets.filter(isInstallTarget),
                scope,
                scopeRoot: scope === 'global' ? home : projectRoot,
                home,
                projectRoot,
                dryRun: true,
            }).outcomes,
    );
    const planned = planMcp(parsed.servers, targets, scope, { sourceKind: parsed.source.kind, home, projectRoot });
    const entries = planned.map((entry): McpPlanEntry => {
        const outcome = decided.find((row) => row.server === entry.server && row.target === entry.target);
        if (outcome === undefined) return entry;
        const { action, reason, path, revision } = outcome;
        return { ...entry, action, path, revision, reason };
    });
    const result: McpPlanResult = {
        valid: parsed.ok,
        source: parsed.source,
        scope,
        entries: entries.map((entry) => ({ ...entry, definition: redactDefinition(entry.definition) })),
        rejected: parsed.rejected,
    };
    if (options.json) echo(JSON.stringify(result));
    if (parsed.ok) {
        if (!options.json) {
            for (const entry of entries) {
                const reason = entry.reason === undefined ? '' : ` (${entry.reason})`;
                const direction =
                    entry.guidance === undefined ? '' : ` [${entry.guidance.direction}] ${entry.guidance.rationale}`;
                echo(
                    `mcp plan: ${entry.server} ${entry.target} ${entry.scope} ${entry.action}${reason} ${entry.path ?? '-'}${direction}`,
                );
            }
        }
        exitFn(0);
    }
    reportRejections(parsed.rejected);
    exitFn(2);
}

/** JSON result of `superskill mcp install` / `uninstall`. */
export interface McpOperationCliResult {
    valid: boolean;
    source: { kind: 'standalone' | 'plugin'; path: string };
    scope: McpScope;
    outcomes: Record<string, unknown>[];
    writtenFiles: string[];
    rejected: McpDefinitionRejection[];
    unresolved: boolean;
    recovery?: McpRecoveryOutcome[];
}

/** Parse targets for install/uninstall commands; exits 1 on a missing/unknown target. */
function parseMcpTargets(
    raw: string | undefined,
    options: { json?: boolean },
    exitFn: (code: number) => never,
): InstallTarget[] {
    const tokens = (raw ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value !== '');
    if (tokens.length === 0) {
        const message = 'missing --targets <list> (comma-separated install targets)';
        fail('invalid_args', message, options, exitFn);
    }
    const targets: InstallTarget[] = [];
    for (const token of tokens) {
        if (isHostedMcpPlatform(token)) {
            const message = `target '${token}' is guided-only: it is planned (mcp plan --targets ${token}), never written by Superskill`;
            if (options.json) echo(JSON.stringify({ error: 'guided-only', message }));
            echoError(message);
            exitFn(2);
        }
        if (!isInstallTarget(token)) {
            const message = `unknown install target '${token}'`;
            fail('invalid_args', message, options, exitFn);
        }
        if (!targets.includes(token)) targets.push(token);
    }
    return targets;
}

/** Read a `mcp plan --json` result or bare entries array into planned entries. */
function readMcpPlanFile(file: string): { entries: McpPlannedEntry[] } {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    const raw = Array.isArray(parsed)
        ? parsed
        : parsed !== null && typeof parsed === 'object'
          ? ((parsed as { entries?: unknown }).entries ?? [])
          : [];
    if (!Array.isArray(raw)) throw new Error(`plan file ${file} has no entries array`);
    const entries: McpPlannedEntry[] = [];
    for (const item of raw) {
        if (item === null || typeof item !== 'object') continue;
        const entry = item as { server?: unknown; target?: unknown; path?: unknown; revision?: unknown };
        if (typeof entry.server !== 'string' || typeof entry.target !== 'string') continue;
        entries.push({
            server: entry.server,
            target: entry.target,
            path: typeof entry.path === 'string' ? entry.path : null,
            revision: typeof entry.revision === 'string' ? entry.revision : null,
        });
    }
    return { entries };
}

/** JSON result of `mcp install --rollback`. */
export interface McpRollbackResult {
    scope: McpScope;
    outcomes: McpRecoveryOutcome[];
    unresolved: number;
}

/**
 * Run `mcp install --rollback`: restore every pending MCP journal in the scope, keeping user edits.
 *
 * @param options `--no-global` and `--json`.
 * @param exitFn Exit function (throws in tests).
 * @param overrides Home / project-root overrides for tests.
 */
export function runMcpRollbackAction(
    options: { json?: boolean; global?: boolean },
    exitFn: (code: number) => never,
    overrides?: { home?: string; projectRoot?: string },
): void {
    const scope: McpScope = options.global === false ? 'project' : 'global';
    const scopeRoot =
        scope === 'global' ? (overrides?.home ?? resolveHomeDir()) : (overrides?.projectRoot ?? process.cwd());
    const outcomes = orExit('invalid_state', options, exitFn, () => recoverMcpTransactions({ scopeRoot }, 'rollback'));
    const unresolved = outcomes.filter((outcome) => outcome.outcome === 'conflict').length;
    const result: McpRollbackResult = { scope, outcomes, unresolved };
    if (options.json) echo(JSON.stringify(result));
    else if (outcomes.length === 0) echo(`mcp rollback: nothing to recover (${scope})`);
    else {
        for (const outcome of outcomes) {
            echo(
                `mcp rollback: ${outcome.target} ${outcome.path} ${outcome.outcome}${outcome.reason ? ` (${outcome.reason})` : ''}`,
            );
            if (outcome.instruction !== undefined) echo(`  recovery: ${outcome.instruction}`);
        }
    }
    exitFn(unresolved > 0 ? 2 : 0);
}

/** Run `mcp install` or `mcp uninstall` (shared action body). */
export function runMcpMutateAction(
    mode: 'install' | 'uninstall',
    source: string,
    options: {
        targets?: string;
        json?: boolean;
        global?: boolean;
        dryRun?: boolean;
        plan?: string;
        rollback?: boolean;
        adopt?: boolean;
    },
    exitFn: (code: number) => never,
    overrides?: { home?: string; projectRoot?: string },
): void {
    if (options.adopt && (mode !== 'install' || options.rollback)) {
        fail('invalid_args', '--adopt requires mcp install without --rollback', options, exitFn);
    }
    if (options.plan !== undefined && options.rollback === true) {
        const message = '--plan and --rollback are mutually exclusive';
        fail('invalid_args', message, options, exitFn);
    }
    if (options.plan !== undefined && mode !== 'install') {
        fail('invalid_args', '--plan applies to `mcp install` only', options, exitFn);
    }
    if (options.rollback === true) {
        if (mode !== 'install') {
            const message = '--rollback applies to `mcp install` only';
            fail('invalid_args', message, options, exitFn);
        }
        runMcpRollbackAction(options, exitFn, overrides);
        return;
    }
    const targets = parseMcpTargets(options.targets, options, exitFn);
    if (options.adopt && targets.some((target) => target !== 'codex' && target !== 'opencode')) {
        fail('invalid_args', '--adopt supports codex and opencode only', options, exitFn);
    }
    const planFile = options.plan;
    const plan =
        planFile === undefined ? undefined : orExit('invalid_plan', options, exitFn, () => readMcpPlanFile(planFile));
    // Test-only kill point (`SUPERSKILL_MCP_TEST_INTERRUPT=after-write|after-ownership`): emulates a
    // hard interruption of the child process so recovery can be exercised end to end.
    const interruptPhase = getEnvVar('SUPERSKILL_MCP_TEST_INTERRUPT');
    const onInterrupt =
        interruptPhase === 'after-write' || interruptPhase === 'after-ownership'
            ? (phase: 'after-write' | 'after-ownership'): never => {
                  if (phase === interruptPhase) {
                      process.kill(process.pid, 'SIGKILL');
                      throw new Error(`interrupted at ${phase}`);
                  }
                  return undefined as never;
              }
            : undefined;
    const parsed = orExit('invalid_source', options, exitFn, () => parseMcpDefinitions(source));
    const scope: McpScope = options.global === false ? 'project' : 'global';
    const home = overrides?.home ?? resolveHomeDir();
    const projectRoot = overrides?.projectRoot ?? process.cwd();
    const scopeRoot = scope === 'global' ? home : projectRoot;
    const shared = {
        definitions: parsed.servers,
        sourceKind: parsed.source.kind,
        sourceLabel: mcpOwnerLabel(parsed.source),
        targets,
        scope,
        scopeRoot,
        home,
        projectRoot,
        dryRun: options.dryRun === true,
        adopt: options.adopt === true,
        ...(plan !== undefined ? { plan } : {}),
        ...(onInterrupt !== undefined ? { onInterrupt } : {}),
    };
    const result = orExit('invalid_state', options, exitFn, () =>
        mode === 'install' ? installMcpSource(shared) : uninstallMcpSource(shared),
    );
    const unresolved = hasMcpConflict(result);
    const payload: McpOperationCliResult = {
        valid: parsed.ok,
        source: parsed.source,
        scope,
        outcomes: result.outcomes as unknown as Record<string, unknown>[],
        writtenFiles: result.writtenFiles,
        rejected: parsed.rejected,
        unresolved,
        ...(result.recovery !== undefined ? { recovery: result.recovery } : {}),
    };
    if (options.json) echo(JSON.stringify(payload));
    else for (const message of result.messages) echo(message);
    if (!options.json) {
        for (const item of result.recovery ?? []) {
            if (item.instruction !== undefined) echo(`recovery: ${item.instruction}`);
        }
        for (const outcome of result.outcomes) {
            if (outcome.instruction !== undefined) echo(`recovery: ${outcome.instruction}`);
        }
    }
    if (parsed.ok && !unresolved) exitFn(0);
    if (!parsed.ok) reportRejections(parsed.rejected);
    exitFn(2);
}

/**
 * Run the `mcp list` action: owned servers for one scope, without secrets.
 *
 * @param options `--no-global` and `--json`.
 * @param exitFn Exit function (throws in tests).
 * @param overrides Home / project-root overrides for tests.
 */
export function runMcpListAction(
    options: { json?: boolean; global?: boolean },
    exitFn: (code: number) => never,
    overrides?: { home?: string; projectRoot?: string },
): void {
    const scope: McpScope = options.global === false ? 'project' : 'global';
    const scopeRoot =
        scope === 'global' ? (overrides?.home ?? resolveHomeDir()) : (overrides?.projectRoot ?? process.cwd());
    const servers = orExit('invalid_state', options, exitFn, () => listMcpOwned(scopeRoot)).map((row) => {
        // Targets can share one config file; the entry is ready only when each owning target is.
        const states = row.owners.map((owner) =>
            mcpReceiptReadiness(readMcpReceipt(scopeRoot, owner.target, row.server)),
        );
        const readiness = states.find((entry) => entry.state !== 'ready') ?? states[0] ?? mcpReceiptReadiness(null);
        return {
            ...row,
            verification: {
                state: readiness.state,
                stage: readiness.stage,
                ageMs: readiness.ageMs,
            },
        };
    });
    if (options.json) echo(JSON.stringify({ scope, servers }));
    else if (servers.length === 0) echo(`mcp list: no owned servers (${scope})`);
    else
        for (const row of servers) {
            const age =
                row.verification.ageMs === null
                    ? 'never verified'
                    : `${Math.round(row.verification.ageMs / 1000)}s ago`;
            echo(
                `mcp list: ${row.server} ${row.path} (${row.owners.length} owner(s)) — ${row.verification.state} ${row.verification.stage ?? '-'} ${age}`,
            );
        }
    exitFn(0);
}

/** One verify outcome for one server and target. */
export interface McpVerifyOutcome {
    server: string;
    target: InstallTarget;
    stage: McpStage;
    origin: 'config-readback' | 'superskill-probe' | 'operator-observed';
    reason?: McpProbeReasonCode | 'not-installed' | 'unsupported-transport';
    tools?: string[];
    calledTools?: string[];
    ready: boolean;
    receiptPath: string | null;
}

/** JSON result of `superskill mcp verify`. */
export interface McpVerifyResult {
    valid: boolean;
    source: { kind: 'standalone' | 'plugin'; path: string };
    scope: McpScope;
    outcomes: McpVerifyOutcome[];
    rejected: McpDefinitionRejection[];
}

/**
 * Run the `mcp verify` action: read config back, optionally probe, store a redacted receipt.
 *
 * @param source Standalone JSON file or plugin root.
 * @param options Verify flags (`--targets`, `--no-global`, `--probe`, `--bearer-env`, `--expect-tool`,
 *   `--call-tool`, `--observed`, `--json`).
 * @param exitFn Exit function (throws in tests).
 * @param overrides Home / project-root / clock / fetch overrides for tests.
 */
export async function runMcpVerifyAction(
    source: string,
    options: {
        targets?: string;
        json?: boolean;
        global?: boolean;
        probe?: boolean;
        bearerEnv?: string;
        expectTool?: string[];
        callTool?: string[];
        observed?: string;
    },
    exitFn: (code: number) => never,
    overrides?: { home?: string; projectRoot?: string; now?: () => Date; fetchImpl?: typeof fetch },
): Promise<void> {
    const targets = parseMcpTargets(options.targets, options, exitFn);
    const parsed = orExit('invalid_source', options, exitFn, () => parseMcpDefinitions(source));
    const scope: McpScope = options.global === false ? 'project' : 'global';
    const home = overrides?.home ?? resolveHomeDir();
    const projectRoot = overrides?.projectRoot ?? process.cwd();
    const scopeRoot = scope === 'global' ? home : projectRoot;
    const now = overrides?.now ?? (() => new Date());
    const observed = options.observed;
    if (
        observed !== undefined &&
        !['generated', 'installed', 'authenticated', 'discovered', 'action-verified'].includes(observed)
    ) {
        const message = `unknown --observed stage '${observed}'`;
        fail('invalid_args', message, options, exitFn);
    }
    const bearerToken = options.bearerEnv !== undefined ? getEnvVar(options.bearerEnv) : undefined;
    const outcomes: McpVerifyOutcome[] = [];

    for (const definition of parsed.servers) {
        for (const target of targets) {
            const identity = { server: definition.name, source: parsed.source.path, target, scope, mode: 'verify' };
            const existingReceipt = readMcpReceipt(scopeRoot, target, definition.name);
            const candidates = mcpTargetPaths(target, scope, { home, projectRoot });
            const installed = candidates.some(
                (candidate) => existsSync(candidate) && mcpConfigDeclares(candidate, target, definition.name) === true,
            );
            let stage: McpStage = installed ? 'installed' : 'generated';
            let reason: McpVerifyOutcome['reason'] = installed ? undefined : 'not-installed';
            let origin: McpVerifyOutcome['origin'] = 'config-readback';
            let tools: string[] | undefined;
            let calledTools: string[] | undefined;
            let receiptPath: string | null = null;

            if (options.probe === true) {
                if (definition.transport === 'stdio') {
                    reason = 'stdio-probe-unsupported';
                } else {
                    const result = await probeMcpServer({
                        url: definition.url,
                        ...(bearerToken !== undefined ? { bearerToken } : {}),
                        expectTools: options.expectTool ?? [],
                        callTools: options.callTool ?? [],
                        now,
                        ...(overrides?.fetchImpl !== undefined ? { fetchImpl: overrides.fetchImpl } : {}),
                    });
                    // A probe never proves the client config: below discovery, the read-back stage stands.
                    if (result.stage !== 'installed') stage = result.stage;
                    reason = result.reason;
                    tools = result.tools;
                    calledTools = result.calledTools;
                    origin = 'superskill-probe';
                }
            }
            if (observed !== undefined) {
                stage = observed as McpStage;
                origin = 'operator-observed';
                reason = undefined;
            }
            const at = now().toISOString();
            const entry = {
                stage,
                origin,
                at,
                expiresAt: mcpExpiresAt(at),
                ...(reason !== undefined ? { reason } : {}),
                ...(tools !== undefined ? { tools } : {}),
            };
            const receipt: McpReceiptV1 = recordMcpObservation(existingReceipt, identity, entry);
            if (parsed.source.kind === 'plugin') {
                // plugin sources still get receipts keyed by the plugin name path segment
                receipt.source = parsed.source.path;
            }
            receiptPath = writeMcpReceipt(scopeRoot, receipt);
            const readiness = mcpReceiptReadiness(readMcpReceipt(scopeRoot, target, definition.name), now());
            outcomes.push({
                server: definition.name,
                target,
                stage,
                origin,
                ...(reason !== undefined ? { reason } : {}),
                ...(tools !== undefined ? { tools } : {}),
                ...(calledTools !== undefined ? { calledTools } : {}),
                ready: readiness.state === 'ready',
                receiptPath,
            });
        }
    }

    const result: McpVerifyResult = {
        valid: parsed.ok,
        source: parsed.source,
        scope,
        outcomes,
        rejected: parsed.rejected,
    };
    if (options.json) echo(JSON.stringify(result));
    else {
        for (const outcome of outcomes) {
            const reasonText = outcome.reason === undefined ? '' : ` (${outcome.reason})`;
            echo(`mcp verify: ${outcome.server} ${outcome.target} ${outcome.stage} ${outcome.origin}${reasonText}`);
        }
        if (options.probe === true) echo('note: a Superskill probe does not show that the target client is connected');
    }
    const failed =
        !parsed.ok ||
        outcomes.some(
            (outcome) =>
                outcome.reason !== undefined &&
                outcome.reason !== 'not-installed' &&
                outcome.reason !== 'stdio-probe-unsupported',
        );
    if (!parsed.ok) reportRejections(parsed.rejected);
    exitFn(failed ? 2 : 0);
}

/**
 * Register `superskill mcp` (`validate`, `plan`, `install`, `uninstall`, `list`, `verify`) on the program.
 * @param ci Inject the exit function for tests — defaults to `process.exit`.
 */
export function registerMcp(program: Command, ci?: { exit(code: number): never }): void {
    const exitFn = ci?.exit ?? process.exit;
    const group = program.command('mcp').description('Validate, plan, install, verify and remove portable MCP servers');
    group
        .command('validate <source>')
        .description('Validate an MCP definition file or plugin root offline')
        .option('--json', 'Output as JSON object')
        .action((source: string, options: { json?: boolean }) => {
            runMcpValidateAction(source, options, exitFn);
        });
    group
        .command('plan <source>')
        .description('Plan MCP target changes offline without writing')
        .option('--targets <list>', 'Comma-separated target agents (required)')
        .option('--no-global', 'Plan project-level instead of user-level global config')
        .option('--json', 'Output as JSON object')
        .action((source: string, options: { targets?: string; json?: boolean; global?: boolean }) => {
            runMcpPlanAction(source, options, exitFn, {
                home: resolveHomeDir(),
                projectRoot: process.cwd(),
            });
        });
    for (const verb of ['install', 'uninstall'] as const) {
        group
            .command(`${verb} <source>`)
            .description(
                verb === 'install'
                    ? 'Apply the named MCP servers to native target configs through ownership'
                    : 'Remove owned MCP servers from native target configs',
            )
            .option('--targets <list>', 'Comma-separated target agents (required)')
            .option('--no-global', 'Use project-level instead of user-level global config')
            .option('--dry-run', 'Preview without writing')
            .option(
                '--adopt',
                'Register compatible external Codex or OpenCode entries without taking over their config (install only)',
            )
            .option('--plan <file>', 'Apply against a saved `mcp plan --json` result (install only)')
            .option('--rollback', 'Restore pending MCP journals in the selected scope (install only)')
            .option('--json', 'Output as JSON object')
            .action(
                (
                    source: string,
                    options: {
                        targets?: string;
                        json?: boolean;
                        global?: boolean;
                        dryRun?: boolean;
                        plan?: string;
                        rollback?: boolean;
                        adopt?: boolean;
                    },
                ) => {
                    runMcpMutateAction(verb, source, options, exitFn, {
                        home: resolveHomeDir(),
                        projectRoot: process.cwd(),
                    });
                },
            );
    }
    group
        .command('list')
        .description('List owned MCP servers in the selected scope without secrets')
        .option('--no-global', 'List project-scoped ownership instead of the global scope')
        .option('--json', 'Output as JSON object')
        .action((options: { json?: boolean; global?: boolean }) => {
            runMcpListAction(options, exitFn, { home: resolveHomeDir(), projectRoot: process.cwd() });
        });
    group
        .command('verify <source>')
        .description('Verify installed MCP servers, optionally probe an HTTP endpoint, and store a redacted receipt')
        .option('--targets <list>', 'Comma-separated target agents (required)')
        .option('--no-global', 'Verify project-level instead of user-level global config')
        .option('--probe', 'Attempt a bounded remote probe (initialize, tools/list, named tools)')
        .option('--bearer-env <NAME>', 'Environment variable holding the bearer credential for the probe')
        .option(
            '--expect-tool <name>',
            'Tool name the operator expects to exist (repeatable)',
            (value: string, previous: string[]) => [...previous, value],
            [] as string[],
        )
        .option(
            '--call-tool <name>',
            'Tool name the operator authorizes to call with {} (repeatable)',
            (value: string, previous: string[]) => [...previous, value],
            [] as string[],
        )
        .option('--observed <stage>', 'Record what the operator saw in the client')
        .option('--json', 'Output as JSON object')
        .action(
            async (
                source: string,
                options: {
                    targets?: string;
                    json?: boolean;
                    global?: boolean;
                    probe?: boolean;
                    bearerEnv?: string;
                    expectTool?: string[];
                    callTool?: string[];
                    observed?: string;
                },
            ) => {
                await runMcpVerifyAction(source, options, exitFn, {
                    home: resolveHomeDir(),
                    projectRoot: process.cwd(),
                });
            },
        );
}
