/**
 * MCP install / uninstall / list operations (feature G6, SS-MCP-003; task 0186).
 *
 * Shared by `superskill install` and `superskill mcp install|uninstall|list`. Every write follows
 * the Design "Write order": re-read the file and compare revision → splice → temp file with the
 * original mode → rename → read back → write ownership. Refuses symlinked or out-of-scope paths.
 */
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMap, isSeq, parseDocument } from 'yaml';
import { DSH_MCP_LOADER, type DshMcpServer, dshPatchPath, planDshMcpPatch } from '../operations/dsh-mcp-patch';
import { assertSafeRootedPath, FilesystemTransaction, installTransactionsDir } from '../skills-ecosystem/installer';
import type { InstallTarget } from '../targets';
import type { McpReasonCode, McpServerDefinition, McpSourceKind } from './definition';
import {
    decideMcpRemove,
    decideMcpWrite,
    findOwnershipEntry,
    type McpOwnershipEntry,
    type McpOwnershipOwner,
    mcpDefinitionDigest,
    mcpDigest,
    mcpRenderedDigest,
    readMcpOwnership,
    removeOwnershipEntry,
    upsertOwnershipEntry,
    writeMcpOwnership,
} from './ownership';
import {
    addMcpPending,
    type McpRecoveryOutcome,
    recoverMcpTransactions,
    removeMcpPending,
    undoMcpPending,
    writeConfigAtomic,
} from './recovery';
import {
    MCP_TARGET_MATRIX,
    type McpPlanAction,
    type McpScope,
    mcpTargetDefinition,
    mcpTargetPaths,
    planMcp,
} from './targets';
import { McpSpliceError, parseMcpConfig, renderMcpEntry, spliceMcpEntry } from './writers';

/** Outcome of one install/uninstall operation for one server and target. */
export interface McpOperationOutcome {
    server: string;
    target: InstallTarget;
    scope: McpScope;
    path: string | null;
    action: McpPlanAction;
    reason?: McpReasonCode;
    revision: string | null;
    /** Per-target manual recovery step (task 0189), present when an unresolved target needs one. */
    instruction?: string;
}

/** Result of an install or uninstall operation. */
export interface McpOperationResult {
    outcomes: McpOperationOutcome[];
    writtenFiles: string[];
    messages: string[];
    /** Recovery outcomes from the pending-journal pass that ran before this operation (task 0189). */
    recovery?: McpRecoveryOutcome[];
}

/** True when a server or an interrupted earlier write was left alone because of a conflict. */
export function hasMcpConflict(result: McpOperationResult): boolean {
    return (
        result.outcomes.some((outcome) => outcome.action === 'conflict') ||
        (result.recovery ?? []).some((item) => item.outcome === 'conflict')
    );
}

/** One planned target entry from `mcp plan --json`, used by `mcp install --plan`. */
export interface McpPlannedEntry {
    server: string;
    target: string;
    path: string | null;
    revision: string | null;
}

/** Shared inputs for one install / uninstall operation. */
export interface McpOperationOptions {
    definitions: readonly McpServerDefinition[];
    sourceKind: McpSourceKind;
    /** Owner source label recorded in ownership (plugin name or source path). */
    sourceLabel: string;
    targets: readonly InstallTarget[];
    scope: McpScope;
    /** Scope root: home for global scope, project root for project scope. */
    scopeRoot: string;
    home: string;
    projectRoot: string;
    dryRun?: boolean;
    adopt?: boolean;
    /** Planned entries from `mcp plan --json`: any revision or resolved-path drift is stale-revision. */
    plan?: { entries: readonly McpPlannedEntry[] };
    /** Test-only interruption hook (`SUPERSKILL_MCP_TEST_INTERRUPT`); throws/exits in tests. */
    onInterrupt?: (phase: 'after-write' | 'after-ownership') => never;
}

/** One listed owned server. */
export interface McpListedServer {
    server: string;
    path: string;
    owners: McpOwnershipOwner[];
    definitionDigest: string;
    renderedDigest: string;
}

/** Read the live server entry of a JSON/JSONC/TOML config; `malformed` marks a file that must not be edited. */
function liveEntryState(
    file: string,
    format: 'jsonc' | 'toml',
    container: string,
    name: string,
    policyTarget?: InstallTarget,
): { present: boolean; digest: string | null; revision: string | null; malformed?: true } {
    if (!existsSync(file)) return { present: false, digest: null, revision: null };
    const text = readFileSync(file, 'utf-8');
    const revision = mcpDigest(text);
    try {
        const table = parseMcpConfig(text, format)[container];
        if (table !== null && typeof table === 'object' && Object.hasOwn(table, name)) {
            const entry = (table as Record<string, unknown>)[name];
            // Ignore host policy only for adoption or reapplying an identical launch definition.
            if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                const fields = entry as Record<string, unknown>;
                if (policyTarget === 'codex') delete fields.tools;
                if (policyTarget === 'opencode' && fields.enabled === true) delete fields.enabled;
            }
            return {
                present: true,
                digest: mcpRenderedDigest(entry),
                revision,
            };
        }
        return { present: false, digest: null, revision };
    } catch {
        return { present: false, digest: null, revision, malformed: true };
    }
}

/** Write `nextText` atomically to `file` and prove it by reading it back. */
function atomicWrite(file: string, nextText: string): void {
    writeConfigAtomic(file, nextText);
    if (readFileSync(file, 'utf-8') !== nextText) throw new Error(`MCP write read-back mismatch for ${file}`);
}

/** Validate a candidate config path against its scope root (refuses symlinks and escapes). */
function safePath(scopeRoot: string, file: string, scope: McpScope): string | null {
    try {
        const safe = assertSafeRootedPath(scopeRoot, file, scope === 'global' ? 'home' : 'scope');
        return safe.normalizedPath;
    } catch {
        return null;
    }
}

/** Canonical path used as the ownership key (resolved against the scope root). */
function ownershipKey(file: string): string {
    return resolve(file);
}

/** Convert a definition the dsh loader can express into a loader server. */
function toDshServer(definition: McpServerDefinition): DshMcpServer {
    if (definition.transport === 'http') return { name: definition.name, url: definition.url };
    const envVars = Object.keys(definition.env);
    return { name: definition.name, command: definition.command, args: definition.args, envVars };
}

/** True when the dsh patch text can be edited (readable YAML with a sequence root). */
function dshEditable(existing: string | null): boolean {
    try {
        planDshMcpPatch({ existing, servers: [] });
        return true;
    } catch {
        return false;
    }
}

/** True when a YAML node is a dsh loader entry for `name`. */
function isDshEntryNode(node: unknown, name: string): boolean {
    if (!isMap(node)) return false;
    if (node.get('name') !== DSH_MCP_LOADER) return false;
    const config = node.get('config', true);
    return isMap(config) && config.get('serverName') === name;
}

/** Extract the YAML text of the owned dsh loader entry for `name`, or null. */
function dshEntryText(existing: string | null, name: string): string | null {
    if (existing === null) return null;
    const doc = parseDocument(existing);
    if (doc.errors.length > 0 || !isSeq(doc.contents)) return null;
    for (const item of doc.contents.items) {
        if (isDshEntryNode(item, name)) return String(item);
        if (!isMap(item)) continue;
        const insert = item.get('insert', true);
        if (!isSeq(insert)) continue;
        for (const nested of insert.items) {
            if (isDshEntryNode(nested, name)) return String(nested);
        }
    }
    return null;
}

/** Result message for one outcome (redacted: names, actions and paths only). */
function describeOutcome(outcome: McpOperationOutcome, dryRun: boolean): string {
    const reason = outcome.reason === undefined ? '' : ` (${outcome.reason})`;
    const where = outcome.path ?? '-';
    return `mcp ${dryRun ? '(dry-run) ' : ''}${outcome.server} ${outcome.target} ${outcome.scope} ${outcome.action}${reason} ${where}`;
}

/** True when a pending-journal recovery blocked this path (unresolved conflict). */
function recoveryBlocked(
    recovery: readonly McpRecoveryOutcome[] | undefined,
    file: string,
): McpRecoveryOutcome | undefined {
    return recovery?.find((item) => item.outcome === 'conflict' && resolve(item.path) === resolve(file));
}

/** Build and prepare one per-file journal + pending ownership intent (task 0189). */
function prepareFileJournal(
    options: McpOperationOptions,
    target: InstallTarget,
    server: string,
    safePath: string,
    nextText: string,
    pending: {
        owners: McpOwnershipOwner[];
        previous?: McpOwnershipEntry;
        definitionDigest: string;
        renderedDigest: string;
        format: 'toml' | 'jsonc';
        container: string;
    },
): FilesystemTransaction {
    const runId = `mcp-${target}-${server}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const tx = new FilesystemTransaction({
        transactionsDir: installTransactionsDir(options.scopeRoot),
        runId,
        source: { plugin: `mcp:${options.sourceLabel}`, channel: 'bundled', upstreamVersion: '0.0.0' },
        targets: [target],
        scopeRoot: options.scopeRoot,
    });
    // The intended hash lets recovery prove, after a crash, that the file is exactly what we wrote.
    tx.planPath({
        path: safePath,
        rootKind: 'scope',
        targets: [target],
        operation: 'write',
        intendedHash: mcpDigest(nextText),
    });
    tx.prepare();
    tx.snapshotBackups();
    // A user's MCP config may carry literal secrets: keep the backup private (0700 dir / 0600 files).
    const backupDir = join(installTransactionsDir(options.scopeRoot), `${runId}.backups`);
    if (existsSync(backupDir)) {
        chmodSync(backupDir, 0o700);
        for (const name of readdirSync(backupDir)) chmodSync(join(backupDir, name), 0o600);
    }
    addMcpPending(options.scopeRoot, {
        path: resolve(safePath),
        server,
        target,
        runId,
        ...pending,
    });
    return tx;
}

/** Commit one prepared journal after ownership is written, dropping its pending intent. */
function commitFileJournal(
    options: McpOperationOptions,
    tx: FilesystemTransaction,
    safePath: string,
    server: string,
): void {
    removeMcpPending(options.scopeRoot, resolve(safePath), server);
    tx.markApplied();
    tx.markCommitted();
}

/** Roll one prepared journal and its ownership write back after a failure, keeping user files intact. */
function abortFileJournal(
    options: McpOperationOptions,
    tx: FilesystemTransaction,
    safePath: string,
    server: string,
    cause: unknown,
): void {
    try {
        const rolledBack = tx.rollbackDurable(cause instanceof Error ? cause.message : String(cause));
        if (rolledBack.retainedJournalPath === undefined) {
            undoMcpPending(options.scopeRoot, resolve(safePath), server);
        }
    } catch {
        // rollback refusal retains the journal, backup and pending intent for recovery
    }
}

/** Manual step for a target whose plan no longer matches the live file. */
function staleInstruction(target: InstallTarget, server: string, file: string): string {
    return `target ${target}: plan is stale for '${server}' at ${file} — re-run \`superskill mcp plan\` and retry`;
}

/** True when a planned entry disagrees with the live revision or the resolved path. */
function planDrift(
    plan: McpOperationOptions['plan'],
    server: string,
    target: InstallTarget,
    plannedFile: string,
    liveRevision: string | null,
): boolean {
    if (plan === undefined) return false;
    const planned = plan.entries.find((entry) => entry.server === server && entry.target === target);
    if (planned === undefined) return true;
    if (planned.path === null || resolve(planned.path) !== resolve(plannedFile)) return true;
    return planned.revision !== liveRevision;
}

/**
 * Install or reapply definitions into the targets' native config files.
 *
 * @param options Definitions, targets, scope roots and source identity.
 * @returns Per-server/target outcomes, written files and human-readable messages.
 */
export function installMcpSource(options: McpOperationOptions): McpOperationResult {
    const outcomes: McpOperationOutcome[] = [];
    const writtenFiles: string[] = [];
    const messages: string[] = [];
    const dryRun = options.dryRun === true;
    const roots = { home: options.home, projectRoot: options.projectRoot };
    // Task 0189: finish or clear any interrupted MCP journal before planning this operation, then
    // read ownership so records completed by recovery are visible here.
    const recovery = dryRun ? [] : recoverMcpTransactions({ scopeRoot: options.scopeRoot }, 'retry');
    let ownership = readMcpOwnership(options.scopeRoot);

    for (const rawDefinition of options.definitions) {
        for (const target of options.targets) {
            const row = MCP_TARGET_MATRIX[target];
            const base = { server: rawDefinition.name, target, scope: options.scope };
            const { definition, unresolved } = mcpTargetDefinition(target, rawDefinition);
            const hostOwned =
                options.sourceKind === 'plugin' && (target === 'claude' || target === 'omp' || target === 'grok');
            if (hostOwned) {
                outcomes.push({ ...base, path: null, action: 'guided', reason: 'host-plugin-owned', revision: null });
                continue;
            }
            if (row.mechanism === 'unsupported') {
                outcomes.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'no-verified-adapter',
                    revision: null,
                });
                continue;
            }
            if (row.mechanism === 'bundle') {
                // Nothing to write here: the planner owns the bundle/guided/unsupported rules.
                for (const planned of planMcp([rawDefinition], [target], options.scope, options)) {
                    outcomes.push({
                        ...base,
                        path: planned.path,
                        action: planned.action,
                        ...(planned.reason !== undefined ? { reason: planned.reason } : {}),
                        revision: null,
                    });
                }
                continue;
            }
            if (target === 'claude' && options.scope === 'global') {
                outcomes.push({ ...base, path: null, action: 'guided', revision: null });
                continue;
            }
            if (unresolved) {
                outcomes.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'unsupported-reference',
                    revision: null,
                });
                continue;
            }
            if (target === 'dsh') {
                const dshFile = dshPatchPath(options.home);
                const blocked = recoveryBlocked(recovery, dshFile);
                if (blocked !== undefined) {
                    outcomes.push({
                        ...base,
                        path: dshFile,
                        action: 'conflict',
                        reason: 'externally-edited',
                        revision: null,
                        ...(blocked.instruction !== undefined ? { instruction: blocked.instruction } : {}),
                    });
                    continue;
                }
                outcomes.push(applyDshInstall(options, definition, base, ownership, dryRun, writtenFiles));
                ownership = readMcpOwnership(options.scopeRoot);
                continue;
            }
            const candidates = mcpTargetPaths(target, options.scope, roots);
            if (candidates.length === 0) {
                outcomes.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'no-verified-adapter',
                    revision: null,
                });
                continue;
            }
            const plannedFile = candidates[0] as string;
            const rendered = renderMcpEntry(target, definition);
            const key = ownershipKey(plannedFile);
            const record = findOwnershipEntry(ownership, key, definition.name);
            const adopting = options.adopt && !record && (target === 'codex' || target === 'opencode');
            const definitionDigest = mcpDefinitionDigest(definition);
            const renderedDigest = mcpRenderedDigest(rendered.clientEntry);
            const reapplying =
                record?.definitionDigest === definitionDigest && record.renderedDigest === renderedDigest;
            const live = liveEntryState(
                plannedFile,
                rendered.format,
                rendered.container,
                definition.name,
                adopting || record?.external || reapplying ? target : undefined,
            );
            const blocked = recoveryBlocked(recovery, plannedFile);
            if (blocked !== undefined) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'externally-edited',
                    revision: live.revision,
                    ...(blocked.instruction !== undefined ? { instruction: blocked.instruction } : {}),
                });
                continue;
            }
            if (live.malformed) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'unsafe-splice',
                    revision: live.revision,
                });
                continue;
            }
            const owner: McpOwnershipOwner = { target, source: options.sourceLabel };
            const binding: McpOwnershipEntry | undefined =
                adopting && live.digest === renderedDigest
                    ? {
                          path: key,
                          name: definition.name,
                          owners: [owner],
                          external: true,
                          definitionDigest,
                          renderedDigest,
                      }
                    : undefined;
            const decision = decideMcpWrite({
                liveEntryPresent: live.present,
                record: binding ?? record,
                liveEntryDigest: live.digest,
                definitionDigest,
                renderedDigest,
                owner,
            });
            if (options.adopt && (decision.action === 'add' || decision.action === 'update')) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: live.present ? 'different-definition' : 'unowned-entry',
                    revision: live.revision,
                });
                continue;
            }
            if (decision.action === 'conflict') {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: decision.reason,
                    revision: live.revision,
                });
                continue;
            }
            // Task 0189: a plan revision applies only to targets this operation would write; an
            // unchanged owned entry needs no write, so plan drift on its file is harmless.
            if (
                (binding || (!dryRun && decision.action !== 'unchanged')) &&
                planDrift(options.plan, definition.name, target, plannedFile, live.revision)
            ) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'stale-revision',
                    revision: live.revision,
                    instruction: staleInstruction(target, definition.name, plannedFile),
                });
                continue;
            }
            if (decision.action === 'unchanged' && !binding) {
                if (!dryRun && record !== undefined) {
                    ownership = upsertOwnershipEntry(ownership, {
                        ...record,
                        owners: decision.owners ?? record.owners,
                    });
                    writeMcpOwnership(options.scopeRoot, ownership);
                }
                outcomes.push({ ...base, path: plannedFile, action: 'unchanged', revision: live.revision });
                continue;
            }
            if (dryRun && !binding) {
                outcomes.push({ ...base, path: plannedFile, action: decision.action, revision: live.revision });
                continue;
            }
            const safe = safePath(options.scopeRoot, plannedFile, options.scope);
            if (safe === null) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'unsafe-splice',
                    revision: live.revision,
                });
                continue;
            }
            const currentText = existsSync(safe) ? readFileSync(safe, 'utf-8') : '';
            const currentRevision = existsSync(safe) ? mcpDigest(currentText) : null;
            if (currentRevision !== live.revision) {
                outcomes.push({
                    ...base,
                    path: safe,
                    action: 'conflict',
                    reason: 'stale-revision',
                    revision: currentRevision,
                });
                continue;
            }
            if (binding) {
                if (!dryRun) {
                    ownership = upsertOwnershipEntry(ownership, binding);
                    writeMcpOwnership(options.scopeRoot, ownership);
                }
                outcomes.push({ ...base, path: plannedFile, action: 'unchanged', revision: live.revision });
                continue;
            }
            let nextText: string;
            try {
                nextText = spliceMcpEntry(
                    currentText,
                    rendered.format,
                    definition.name,
                    rendered.text,
                    rendered.container,
                );
            } catch (err) {
                if (err instanceof McpSpliceError) {
                    outcomes.push({
                        ...base,
                        path: safe,
                        action: 'conflict',
                        reason: 'unsafe-splice',
                        revision: currentRevision,
                    });
                    continue;
                }
                throw err;
            }
            // Task 0189: one journal per config file; ownership is written after read-back and the
            // pending intent is removed only once ownership is committed.
            const tx = prepareFileJournal(options, target, definition.name, safe, nextText, {
                owners: decision.owners ?? [owner],
                ...(record !== undefined ? { previous: record } : {}),
                definitionDigest,
                renderedDigest,
                format: rendered.format,
                container: rendered.container,
            });
            try {
                atomicWrite(safe, nextText);
                if (options.onInterrupt) options.onInterrupt('after-write');
                ownership = upsertOwnershipEntry(ownership, {
                    path: key,
                    name: definition.name,
                    owners: decision.owners ?? [owner],
                    definitionDigest,
                    renderedDigest,
                });
                writeMcpOwnership(options.scopeRoot, ownership);
                if (options.onInterrupt) options.onInterrupt('after-ownership');
                commitFileJournal(options, tx, safe, definition.name);
            } catch (err) {
                abortFileJournal(options, tx, safe, definition.name, err);
                throw err;
            }
            writtenFiles.push(safe);
            outcomes.push({
                ...base,
                path: safe,
                action: decision.action,
                revision: mcpDigest(nextText),
            });
        }
    }
    for (const outcome of outcomes) messages.push(describeOutcome(outcome, dryRun));
    return { outcomes, writtenFiles, messages, ...(recovery.length > 0 ? { recovery } : {}) };
}

/** DSH install/reapply for one definition, through ownership and `planDshMcpPatch`. */
function applyDshInstall(
    options: McpOperationOptions,
    definition: McpServerDefinition,
    base: { server: string; target: InstallTarget; scope: McpScope },
    ownership: ReturnType<typeof readMcpOwnership>,
    dryRun: boolean,
    writtenFiles: string[],
): McpOperationOutcome {
    const file = dshPatchPath(options.home);
    const key = ownershipKey(file);
    const existing = existsSync(file) ? readFileSync(file, 'utf-8') : null;
    const revision = existing === null ? null : mcpDigest(existing);
    const liveText = dshEntryText(existing, definition.name);
    const server = toDshServer(definition);
    let renderedText: string | null = null;
    try {
        const single = planDshMcpPatch({ existing: null, servers: [server] });
        renderedText = dshEntryText(single.content, definition.name);
    } catch {
        renderedText = null;
    }
    if (renderedText === null) {
        return { ...base, path: file, action: 'unsupported', reason: 'unsupported-reference', revision };
    }
    if (!dshEditable(existing)) return { ...base, path: file, action: 'conflict', reason: 'unsafe-splice', revision };
    const record = findOwnershipEntry(ownership, key, definition.name);
    const owner: McpOwnershipOwner = { target: 'dsh', source: options.sourceLabel };
    const definitionDigest = mcpDefinitionDigest(definition);
    const renderedDigest = mcpDigest(renderedText);
    const decision = decideMcpWrite({
        liveEntryPresent: liveText !== null,
        record,
        liveEntryDigest: liveText === null ? null : mcpDigest(liveText),
        definitionDigest,
        renderedDigest,
        owner,
    });
    if (decision.action === 'conflict') {
        return { ...base, path: file, action: 'conflict', reason: decision.reason, revision };
    }
    if (decision.action === 'unchanged') {
        if (!dryRun && record !== undefined) {
            writeMcpOwnership(
                options.scopeRoot,
                upsertOwnershipEntry(ownership, { ...record, owners: decision.owners ?? record.owners }),
            );
        }
        return { ...base, path: file, action: 'unchanged', revision };
    }
    if (dryRun) return { ...base, path: file, action: decision.action, revision };
    if (planDrift(options.plan, definition.name, 'dsh', file, revision)) {
        const instruction = staleInstruction('dsh', definition.name, file);
        return { ...base, path: file, action: 'conflict', reason: 'stale-revision', revision, instruction };
    }
    const safe = safePath(options.scopeRoot, file, 'global');
    if (safe === null) return { ...base, path: file, action: 'conflict', reason: 'unsafe-splice', revision };
    const planned = planDshMcpPatch({ existing, servers: [server], path: file });
    const tx = prepareFileJournal(options, 'dsh', definition.name, safe, planned.content, {
        owners: decision.owners ?? [owner],
        ...(record !== undefined ? { previous: record } : {}),
        definitionDigest,
        renderedDigest,
        format: 'jsonc',
        container: 'mcpServers',
    });
    try {
        if (planned.changed) atomicWrite(safe, planned.content);
        if (options.onInterrupt) options.onInterrupt('after-write');
        writeMcpOwnership(
            options.scopeRoot,
            upsertOwnershipEntry(ownership, {
                path: key,
                name: definition.name,
                owners: decision.owners ?? [owner],
                definitionDigest,
                renderedDigest,
            }),
        );
        if (options.onInterrupt) options.onInterrupt('after-ownership');
        commitFileJournal(options, tx, safe, definition.name);
    } catch (err) {
        abortFileJournal(options, tx, safe, definition.name, err);
        throw err;
    }
    if (planned.changed) writtenFiles.push(file);
    return { ...base, path: file, action: decision.action, revision: mcpDigest(readFileSync(file, 'utf-8')) };
}

/** Persist the owners left on a record after an uninstall; the record goes when none is left. */
function keepOwners(
    scopeRoot: string,
    ownership: ReturnType<typeof readMcpOwnership>,
    record: McpOwnershipEntry,
    owners: McpOwnershipOwner[],
): ReturnType<typeof readMcpOwnership> {
    const next =
        owners.length > 0
            ? upsertOwnershipEntry(ownership, { ...record, owners })
            : removeOwnershipEntry(ownership, record.path, record.name);
    writeMcpOwnership(scopeRoot, next);
    return next;
}

/**
 * Uninstall definitions from the targets' native config files, honoring shared ownership.
 *
 * @param options Definitions, targets, scope roots and source identity.
 * @returns Per-server/target outcomes, written files and messages.
 */
export function uninstallMcpSource(options: McpOperationOptions): McpOperationResult {
    const outcomes: McpOperationOutcome[] = [];
    const writtenFiles: string[] = [];
    const messages: string[] = [];
    const dryRun = options.dryRun === true;
    const roots = { home: options.home, projectRoot: options.projectRoot };
    // Task 0189: recover pending MCP journals first, then apply the ownership rules.
    const recovery = dryRun ? [] : recoverMcpTransactions({ scopeRoot: options.scopeRoot }, 'retry');
    let ownership = readMcpOwnership(options.scopeRoot);

    for (const rawDefinition of options.definitions) {
        for (const target of options.targets) {
            const row = MCP_TARGET_MATRIX[target];
            const base = { server: rawDefinition.name, target, scope: options.scope };
            const { definition } = mcpTargetDefinition(target, rawDefinition);
            if (row.mechanism === 'unsupported' || row.mechanism === 'bundle') {
                outcomes.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'no-verified-adapter',
                    revision: null,
                });
                continue;
            }
            if (target === 'claude' && options.scope === 'global') {
                outcomes.push({ ...base, path: null, action: 'guided', revision: null });
                continue;
            }
            if (target === 'dsh') {
                const file = dshPatchPath(options.home);
                const blocked = recoveryBlocked(recovery, file);
                if (blocked !== undefined) {
                    outcomes.push({
                        ...base,
                        path: file,
                        action: 'conflict',
                        reason: 'externally-edited',
                        revision: null,
                        ...(blocked.instruction !== undefined ? { instruction: blocked.instruction } : {}),
                    });
                    continue;
                }
                const key = ownershipKey(file);
                const existing = existsSync(file) ? readFileSync(file, 'utf-8') : null;
                const revision = existing === null ? null : mcpDigest(existing);
                if (!dshEditable(existing)) {
                    outcomes.push({ ...base, path: file, action: 'conflict', reason: 'unsafe-splice', revision });
                    continue;
                }
                const liveText = dshEntryText(existing, rawDefinition.name);
                const record = findOwnershipEntry(ownership, key, rawDefinition.name);
                const owner: McpOwnershipOwner = { target: 'dsh', source: options.sourceLabel };
                const decision = decideMcpRemove({
                    liveEntryPresent: liveText !== null,
                    record,
                    liveEntryDigest: liveText === null ? null : mcpDigest(liveText),
                    owner,
                });
                if (decision.action === 'conflict') {
                    outcomes.push({ ...base, path: file, action: 'conflict', reason: decision.reason, revision });
                    continue;
                }
                if (decision.action === 'unchanged') {
                    if (!dryRun && record !== undefined) {
                        ownership = keepOwners(options.scopeRoot, ownership, record, decision.owners ?? []);
                    }
                    outcomes.push({ ...base, path: file, action: 'unchanged', revision });
                    continue;
                }
                if (dryRun) {
                    outcomes.push({ ...base, path: file, action: 'update', revision });
                    continue;
                }
                const safe = safePath(options.scopeRoot, file, 'global');
                if (safe === null) {
                    outcomes.push({ ...base, path: file, action: 'conflict', reason: 'unsafe-splice', revision });
                    continue;
                }
                const planned = planDshMcpPatch({ existing, servers: [], remove: [rawDefinition.name], path: file });
                if (planned.changed) atomicWrite(safe, planned.content);
                ownership = removeOwnershipEntry(ownership, key, rawDefinition.name);
                writeMcpOwnership(options.scopeRoot, ownership);
                if (planned.changed) writtenFiles.push(file);
                outcomes.push({
                    ...base,
                    path: file,
                    action: 'update',
                    revision: mcpDigest(readFileSync(file, 'utf-8')),
                });
                continue;
            }
            const candidates = mcpTargetPaths(target, options.scope, roots);
            if (candidates.length === 0) {
                outcomes.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'no-verified-adapter',
                    revision: null,
                });
                continue;
            }
            const plannedFile = candidates[0] as string;
            const rendered = renderMcpEntry(target, definition);
            const key = ownershipKey(plannedFile);
            const record = findOwnershipEntry(ownership, key, rawDefinition.name);
            const live = liveEntryState(plannedFile, rendered.format, rendered.container, rawDefinition.name);
            const blocked = recoveryBlocked(recovery, plannedFile);
            if (blocked !== undefined) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'externally-edited',
                    revision: live.revision,
                    ...(blocked.instruction !== undefined ? { instruction: blocked.instruction } : {}),
                });
                continue;
            }
            if (live.malformed) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'unsafe-splice',
                    revision: live.revision,
                });
                continue;
            }
            const owner: McpOwnershipOwner = { target, source: options.sourceLabel };
            const decision = decideMcpRemove({
                liveEntryPresent: live.present,
                record,
                liveEntryDigest: live.digest,
                owner,
            });
            if (decision.action === 'conflict') {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: decision.reason,
                    revision: live.revision,
                });
                continue;
            }
            if (decision.action === 'unchanged') {
                if (!dryRun && record !== undefined) {
                    ownership = keepOwners(options.scopeRoot, ownership, record, decision.owners ?? []);
                }
                outcomes.push({ ...base, path: plannedFile, action: 'unchanged', revision: live.revision });
                continue;
            }
            if (dryRun) {
                outcomes.push({ ...base, path: plannedFile, action: 'update', revision: live.revision });
                continue;
            }
            const safe = safePath(options.scopeRoot, plannedFile, options.scope);
            if (safe === null) {
                outcomes.push({
                    ...base,
                    path: plannedFile,
                    action: 'conflict',
                    reason: 'unsafe-splice',
                    revision: live.revision,
                });
                continue;
            }
            let nextText: string;
            try {
                nextText = spliceMcpEntry(
                    readFileSync(safe, 'utf-8'),
                    rendered.format,
                    rawDefinition.name,
                    null,
                    rendered.container,
                );
            } catch (err) {
                if (err instanceof McpSpliceError) {
                    outcomes.push({
                        ...base,
                        path: safe,
                        action: 'conflict',
                        reason: 'unsafe-splice',
                        revision: live.revision,
                    });
                    continue;
                }
                throw err;
            }
            atomicWrite(safe, nextText);
            ownership = removeOwnershipEntry(ownership, key, rawDefinition.name);
            writeMcpOwnership(options.scopeRoot, ownership);
            writtenFiles.push(safe);
            outcomes.push({ ...base, path: safe, action: 'update', revision: mcpDigest(nextText) });
        }
    }
    for (const outcome of outcomes) messages.push(describeOutcome(outcome, dryRun));
    return { outcomes, writtenFiles, messages, ...(recovery.length > 0 ? { recovery } : {}) };
}

/**
 * List the owned MCP servers recorded for one scope root.
 *
 * @param scopeRoot Home (global) or project root (project).
 * @returns One row per ownership record, without secrets.
 */
export function listMcpOwned(scopeRoot: string): McpListedServer[] {
    const state = readMcpOwnership(scopeRoot);
    return state.entries.map((entry) => ({
        server: entry.name,
        path: entry.path,
        owners: entry.owners,
        definitionDigest: entry.definitionDigest,
        renderedDigest: entry.renderedDigest,
    }));
}
