/**
 * MCP target capability matrix and offline planner (feature G6, SS-MCP-001/002; task 0185).
 *
 * The matrix is the single exported record of where each install target keeps MCP servers, the
 * config format, supported transports, installation mechanism, evidence and the client version it
 * was tested against. `planMcp` reads the matrix and the live target file and decides one action
 * per server and target without writing, spawning or networking. Ownership is not tracked yet
 * (task 0186), so any same-named live entry is a `conflict`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { getEnvVar } from '../env';
import { INSTALL_TARGETS, type InstallTarget } from '../targets';
import type { McpReasonCode, McpServerDefinition, McpSourceKind } from './definition';
import { MCP_PLUGIN_ROOT_TOKEN } from './definition';

/** Scope of one planned target entry: user-level global or project-relative. */
export type McpScope = 'global' | 'project';

/** Action the planner chooses for one server and target. */
export type McpPlanAction = 'add' | 'update' | 'unchanged' | 'conflict' | 'guided' | 'bundle' | 'unsupported';

/** Installation mechanism a target uses for MCP configuration. */
export type McpMechanism = 'rulesync' | 'native-file' | 'client-cli' | 'dsh-patch' | 'bundle' | 'unsupported';

/** Config format a target reads. */
export type McpFormat = 'json' | 'jsonc' | 'toml' | 'yaml-patch' | 'bundle' | 'none';

/** One target's MCP capability row. */
export interface McpTargetMatrixRow {
    target: InstallTarget;
    /** User-level global config path template (home-relative, `$CODEX_HOME`-rooted, or null). */
    global: string | null;
    /** Additional global candidate paths, checked in order after `global`. */
    globalCandidates?: readonly string[];
    /** Project-level config path (project-relative, or null when a target has no project scope). */
    project: string | null;
    /** Additional project candidate paths, checked in order after `project`. */
    projectCandidates?: readonly string[];
    format: McpFormat;
    transports: readonly ('stdio' | 'http')[];
    mechanism: McpMechanism;
    evidence: string;
    version: string | null;
    /** Variable a target substitutes for `${PLUGIN_ROOT}`, or null when it supports none. */
    pluginRootVariable: string | null;
}

/**
 * Exported target matrix: one row per install target (including separate `grok` and `grok-bot`
 * rows). Paths marked observed were verified on 2026-12-29 in isolated homes (task 0185); the
 * remaining paths cite the existing adapter that already owns them.
 */
export const MCP_TARGET_MATRIX: Record<InstallTarget, McpTargetMatrixRow> = {
    codex: {
        target: 'codex',
        global: '$CODEX_HOME/config.toml',
        project: '.codex/config.toml',
        format: 'toml',
        transports: ['stdio', 'http'],
        mechanism: 'rulesync',
        evidence:
            'observed 2026-12-29 in an isolated home (global $CODEX_HOME/config.toml); project path packages/core/src/rulesync.ts rulesyncMcpRelPaths',
        version: '0.180.0',
        pluginRootVariable: null,
    },
    pi: {
        target: 'pi',
        global: '~/.pi/agent/mcp.json',
        project: '.pi/mcp.json',
        format: 'json',
        transports: ['stdio', 'http'],
        mechanism: 'native-file',
        evidence:
            'observed 2026-12-29 in an isolated home (pi 1.12.0); project file is ignored until the project is trusted',
        version: '1.12.0',
        pluginRootVariable: null,
    },
    opencode: {
        target: 'opencode',
        global: '.config/opencode/opencode.jsonc',
        globalCandidates: ['.config/opencode/opencode.json'],
        project: 'opencode.jsonc',
        projectCandidates: ['opencode.json'],
        format: 'jsonc',
        transports: ['stdio', 'http'],
        mechanism: 'rulesync',
        evidence: 'packages/core/src/rulesync.ts rulesyncMcpRelPaths (jsonc first, then json)',
        version: '2.0.32',
        pluginRootVariable: null,
    },
    'antigravity-cli': {
        target: 'antigravity-cli',
        global: '~/.gemini/config/mcp_config.json',
        project: '.agents/mcp_config.json',
        format: 'json',
        transports: ['stdio', 'http'],
        mechanism: 'rulesync',
        evidence:
            'observed 2026-12-29 in an isolated home (global); project path packages/core/src/rulesync.ts rulesyncMcpRelPaths',
        version: '1.6.5',
        pluginRootVariable: null,
    },
    'antigravity-ide': {
        target: 'antigravity-ide',
        global: '~/.gemini/config/mcp_config.json',
        project: '.agents/mcp_config.json',
        format: 'json',
        transports: ['stdio', 'http'],
        mechanism: 'rulesync',
        evidence: 'packages/core/src/rulesync.ts rulesyncMcpRelPaths (same config paths as antigravity-cli)',
        version: '1.6.5',
        pluginRootVariable: null,
    },
    omp: {
        target: 'omp',
        global: null,
        project: null,
        format: 'none',
        transports: [],
        mechanism: 'unsupported',
        evidence: 'no verified MCP config path (task 0185)',
        version: null,
        pluginRootVariable: null,
    },
    hermes: {
        target: 'hermes',
        global: null,
        project: null,
        format: 'none',
        transports: [],
        mechanism: 'unsupported',
        evidence: 'no verified MCP config path (task 0185; Hermes is not installed here)',
        version: null,
        pluginRootVariable: null,
    },
    grok: {
        target: 'grok',
        global: '~/.grok/config.toml',
        project: '.grok/config.toml',
        format: 'toml',
        transports: ['stdio', 'http'],
        mechanism: 'native-file',
        evidence: 'observed 2026-12-29 in an isolated home (grok 1.0.106)',
        version: '1.0.106',
        pluginRootVariable: null,
    },
    'grok-bot': {
        target: 'grok-bot',
        global: null,
        project: null,
        format: 'bundle',
        transports: ['stdio', 'http'],
        mechanism: 'bundle',
        evidence:
            'packages/core/src/operations/grok-bot.ts bundle mcp.json; apps/cli/src/commands/install.ts maps PLUGIN_ROOT to CURSOR_PLUGIN_ROOT',
        version: null,
        pluginRootVariable: '$' + '{CURSOR_PLUGIN_ROOT}',
    },
    claude: {
        target: 'claude',
        global: '~/.claude.json',
        project: '.mcp.json',
        format: 'json',
        transports: ['stdio', 'http'],
        mechanism: 'client-cli',
        evidence: 'observed 2026-12-29 in an isolated home; global entries are client-managed through `claude mcp`',
        version: '2.1.358',
        pluginRootVariable: '$' + '{CLAUDE_PLUGIN_ROOT}',
    },
    dsh: {
        target: 'dsh',
        global: '~/.dsh/profiles/headless/cordis.patch.yml',
        project: null,
        format: 'yaml-patch',
        transports: ['stdio', 'http'],
        mechanism: 'dsh-patch',
        evidence: 'packages/core/src/operations/dsh-mcp-patch.ts dshPatchPath / dshServersFromMcpJson',
        version: null,
        pluginRootVariable: null,
    },
};

/** One planned server/target entry. `revision` is the live file's SHA-256, or null when absent. */
export interface McpPlanEntry {
    server: string;
    target: McpPlanTarget;
    scope: McpScope;
    path: string | null;
    action: McpPlanAction;
    reason?: McpReasonCode;
    revision: string | null;
    definition: McpServerDefinition;
    /** Guidance attached to `guided` and `unsupported` entries (task 0188). */
    guidance?: McpGuidance;
}

/** Hosted platforms Superskill cannot configure directly — planning-only names (task 0188). */
export const HOSTED_MCP_PLATFORMS = ['muse', 'rakazo'] as const;

/** Union of the hosted platform names. */
export type HostedMcpPlatform = (typeof HOSTED_MCP_PLATFORMS)[number];

/** Any target `mcp plan --targets` accepts: an install target or a hosted platform name. */
export type McpPlanTarget = InstallTarget | HostedMcpPlatform;

/** True when `value` is a planning-only hosted platform name. */
export function isHostedMcpPlatform(value: string): value is HostedMcpPlatform {
    return (HOSTED_MCP_PLATFORMS as readonly string[]).includes(value);
}

/** Direction of the connector setup a guidance entry describes. */
export type McpGuidanceDirection = 'outbound' | 'inbound';

/** Why a platform is guided or unsupported, how to set it up, and the evidence source behind it. */
export interface McpGuidance {
    direction: McpGuidanceDirection;
    steps: string[];
    evidence: { source: string; checkedAt: string };
    rationale: string;
}

/** The Rakazo inbound MCP endpoint that must never read as an outbound installation. */
export const RAKAZO_INBOUND_ENDPOINT = 'https://app.rakazo.com/api/mcp';

/** Options for {@link planMcp}: source kind, home override and project root override. */
export interface McpPlanOptions {
    /** Source kind; a plugin source routes claude/omp/grok to the host's plugin installer. */
    sourceKind?: McpSourceKind;
    /** Home directory override (defaults to `HOME_DIR` or the OS home). */
    home?: string;
    /** Project root override (defaults to the process working directory). */
    projectRoot?: string;
}

/** Targets whose native plugin installers own MCP content when the source is a plugin root. */
const HOST_PLUGIN_OWNED_TARGETS: readonly InstallTarget[] = ['claude', 'omp', 'grok'];

/** True when the definition mentions the documented plugin-root token anywhere. */
function usesPluginRoot(definition: McpServerDefinition): boolean {
    if (definition.transport === 'http') return definition.url.includes(MCP_PLUGIN_ROOT_TOKEN);
    return (
        definition.command.includes(MCP_PLUGIN_ROOT_TOKEN) ||
        definition.args.some((arg) => arg.includes(MCP_PLUGIN_ROOT_TOKEN)) ||
        (definition.cwd ?? '').includes(MCP_PLUGIN_ROOT_TOKEN)
    );
}

/** Rewrite `${PLUGIN_ROOT}` to the target's documented variable (a no-op when null). */
function substitutePluginRoot(definition: McpServerDefinition, variable: string | null): McpServerDefinition {
    if (variable === null) return definition;
    if (definition.transport === 'http') {
        return { ...definition, url: definition.url.replaceAll(MCP_PLUGIN_ROOT_TOKEN, variable) };
    }
    return {
        ...definition,
        command: definition.command.replaceAll(MCP_PLUGIN_ROOT_TOKEN, variable),
        args: definition.args.map((arg) => arg.replaceAll(MCP_PLUGIN_ROOT_TOKEN, variable)),
        ...(definition.cwd !== undefined ? { cwd: definition.cwd.replaceAll(MCP_PLUGIN_ROOT_TOKEN, variable) } : {}),
    };
}

/** Resolve one matrix path template into an absolute path for the selected scope. */
function resolveMatrixPath(template: string, scope: McpScope, roots: { home: string; projectRoot: string }): string {
    if (template.startsWith('$CODEX_HOME/')) {
        const codexHome = getEnvVar('CODEX_HOME') ?? join(roots.home, '.codex');
        return join(codexHome, template.slice('$CODEX_HOME/'.length));
    }
    if (template.startsWith('~/')) return join(roots.home, template.slice(2));
    return scope === 'global' ? join(roots.home, template) : join(roots.projectRoot, template);
}

/** SHA-256 hex digest of the live file's bytes. */
function sha256(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
}

/** Remove `//` and block comments from JSONC while respecting string literals. */
function stripJsonComments(text: string): string {
    let out = '';
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i] ?? '';
        const next = text[i + 1] ?? '';
        if (inString) {
            out += ch;
            if (ch === '\\') {
                out += next;
                i++;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
            continue;
        }
        if (ch === '/' && next === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            out += '\n';
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
            i++;
            continue;
        }
        out += ch;
    }
    return out;
}

/** Escape a server name for use inside a TOML/YAML pattern. */
function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when the live config already declares a server with `name` (no ownership data yet). */
function configDeclaresServer(file: string, format: McpFormat, name: string): boolean {
    const text = readFileSync(file, 'utf-8');
    if (format === 'json' || format === 'jsonc') {
        let parsed: unknown;
        try {
            parsed = JSON.parse(format === 'jsonc' ? stripJsonComments(text) : text);
        } catch {
            try {
                parsed = JSON.parse(stripJsonComments(text));
            } catch {
                return true;
            }
        }
        const servers =
            parsed !== null && typeof parsed === 'object' ? (parsed as { mcpServers?: unknown }).mcpServers : undefined;
        return servers !== null && typeof servers === 'object' && Object.hasOwn(servers, name);
    }
    if (format === 'toml') {
        return new RegExp(`\\[mcp_servers\\s*\\.\\s*"?${escapeRegExp(name)}"?\\s*\\]`).test(text);
    }
    if (format === 'yaml-patch') {
        const escaped = escapeRegExp(name);
        return new RegExp(`serverName:\\s*"?${escaped}"?`).test(text);
    }
    return false;
}

/** Date the hosted-platform evidence was checked (task 0188, Plan step 1). */
const HOSTED_EVIDENCE_CHECKED_AT = '2026-12-29';

const MUSE_EVIDENCE = {
    source: 'https://www.meta.com/en-gb/help/superintelligence/1687253048996149/',
    checkedAt: HOSTED_EVIDENCE_CHECKED_AT,
};
const GROK_BOT_EVIDENCE = {
    source: 'https://docs.grok.com/grok-bot/computer-and-apps',
    checkedAt: HOSTED_EVIDENCE_CHECKED_AT,
};
const RAKAZO_EVIDENCE = {
    source: 'bot-workspace: `vendors/rakazo/README.md` line 180 and `docs/mcp-server.md` line 7',
    checkedAt: HOSTED_EVIDENCE_CHECKED_AT,
};

/**
 * Plan one hosted-platform entry (task 0188): these platforms cannot be written by Superskill, so
 * every entry is `guided` or `unsupported` with direction, rationale and evidence source. The
 * Muse page shows connectors are added in Settings (or by asking Muse) behind an account; no
 * registration API is documented, so Muse never claims unattended setup.
 */
function planHostedEntry(definition: McpServerDefinition, target: HostedMcpPlatform, scope: McpScope): McpPlanEntry {
    const base = { server: definition.name, target, scope, path: null, revision: null, definition };
    if (target === 'muse') {
        if (definition.transport === 'stdio') {
            return {
                ...base,
                action: 'unsupported',
                reason: 'requires-https',
                guidance: {
                    direction: 'outbound',
                    steps: ['Use the service\u2019s own connector or a custom connector created by asking Muse.'],
                    evidence: MUSE_EVIDENCE,
                    rationale: 'Muse connectors are account-dependent and added in Settings; stdio is not supported.',
                },
            };
        }
        return {
            ...base,
            action: 'guided',
            reason: 'account-dependent',
            guidance: {
                direction: 'outbound',
                steps: [
                    'Open Settings \u2192 Connectors on your Muse account and connect the service, or ask Muse to create a Custom Connector.',
                    'Authorise the connection and complete any additional sign-in.',
                ],
                evidence: MUSE_EVIDENCE,
                rationale:
                    'No documented registration API exists; connectors are account-dependent and set up by the operator inside Muse, never unattended by Superskill.',
            },
        };
    }
    if (definition.transport === 'http' && definition.url === RAKAZO_INBOUND_ENDPOINT) {
        return {
            ...base,
            action: 'unsupported',
            reason: 'inbound-endpoint',
            guidance: {
                direction: 'inbound',
                steps: [],
                evidence: RAKAZO_EVIDENCE,
                rationale:
                    'That URL is Rakazo\u2019s inbound MCP server: it lets other clients call Rakazo bots. It is not an outbound connector Superskill can install.',
            },
        };
    }
    if (definition.transport === 'stdio') {
        return {
            ...base,
            action: 'guided',
            guidance: {
                direction: 'outbound',
                steps: [
                    'Set MCP_STDIO_ENABLED=true and list the command in MCP_STDIO_ALLOWED_COMMANDS on the Rakazo deployment.',
                    'Add the server from Integrations as a local (stdio) server.',
                ],
                evidence: RAKAZO_EVIDENCE,
                rationale:
                    'Rakazo keeps stdio MCP servers off by default; the operator must enable stdio and allow the command, then add it in Integrations.',
            },
        };
    }
    return {
        ...base,
        action: 'guided',
        guidance: {
            direction: 'outbound',
            steps: ['In Rakazo, open Integrations and add the HTTPS MCP server URL.'],
            evidence: RAKAZO_EVIDENCE,
            rationale:
                'Rakazo accepts an outbound HTTPS MCP server from Integrations; Superskill cannot write that configuration itself.',
        },
    };
}

/** Grok Bot for a standalone definition: guided for HTTPS, unsupported for stdio (task 0188). */
function planGrokBotStandalone(
    definition: McpServerDefinition,
    base: { server: string; target: InstallTarget; scope: McpScope },
    substituted: McpServerDefinition,
): McpPlanEntry {
    const guidance: McpGuidance = {
        direction: 'outbound',
        steps: [
            'In the Grok Bot desktop app choose Connect apps \u2192 Add a custom connector.',
            definition.transport === 'http'
                ? 'Pick Remote HTTPS, enter the server URL and any headers or OAuth client ID, then Add plugin.'
                : 'Pick Command, enter the command and its arguments, then Add plugin.',
        ],
        evidence: GROK_BOT_EVIDENCE,
        rationale:
            'Superskill cannot write a Grok Bot host config; only a plugin bundle is generated, so a standalone definition is set up by the operator in the app.',
    };
    if (definition.transport === 'http') {
        return {
            ...base,
            path: null,
            action: 'guided',
            revision: null,
            definition: substituted,
            guidance,
        };
    }
    return {
        ...base,
        path: null,
        action: 'unsupported',
        reason: 'no-verified-adapter',
        revision: null,
        definition: substituted,
        guidance,
    };
}

/**
 * Plan every server for every target offline.
 *
 * @param definitions Normalized definitions from {@link parseMcpDefinitions}.
 * @param targets Install targets to plan for.
 * @param scope `global` (user-level) or `project` (project-relative).
 * @param options Source kind and test-path overrides.
 * @returns One entry per definition and target, in definition then target order.
 */
export function planMcp(
    definitions: readonly McpServerDefinition[],
    targets: readonly McpPlanTarget[],
    scope: McpScope,
    options: McpPlanOptions = {},
): McpPlanEntry[] {
    const roots = {
        home: options.home ?? getEnvVar('HOME_DIR') ?? homedir(),
        projectRoot: options.projectRoot ?? process.cwd(),
    };
    const sourceKind = options.sourceKind ?? 'standalone';
    const entries: McpPlanEntry[] = [];
    for (const rawDefinition of definitions) {
        for (const target of targets) {
            if (isHostedMcpPlatform(target)) {
                entries.push(planHostedEntry(rawDefinition, target, scope));
                continue;
            }
            const row = MCP_TARGET_MATRIX[target];
            const base = { server: rawDefinition.name, target, scope };
            const needsRoot = usesPluginRoot(rawDefinition);
            const definition = substitutePluginRoot(rawDefinition, row.pluginRootVariable);
            if (sourceKind === 'plugin' && HOST_PLUGIN_OWNED_TARGETS.includes(target)) {
                entries.push({
                    ...base,
                    path: null,
                    action: 'guided',
                    reason: 'host-plugin-owned',
                    revision: null,
                    definition,
                });
                continue;
            }
            if (row.mechanism === 'unsupported') {
                entries.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'no-verified-adapter',
                    revision: null,
                    definition,
                });
                continue;
            }
            if (row.mechanism === 'bundle') {
                // Task 0188: a generated bundle is a plugin-source output only. A standalone
                // definition for Grok Bot is an operator-side connector: guided for HTTPS,
                // unsupported for stdio.
                if (sourceKind === 'plugin') {
                    entries.push({ ...base, path: 'mcp.json', action: 'bundle', revision: null, definition });
                    continue;
                }
                entries.push(planGrokBotStandalone(rawDefinition, base, definition));
                continue;
            }
            if (needsRoot && row.pluginRootVariable === null) {
                entries.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'unsupported-reference',
                    revision: null,
                    definition,
                });
                continue;
            }
            const templates =
                scope === 'global'
                    ? [row.global, ...(row.globalCandidates ?? [])]
                    : [row.project, ...(row.projectCandidates ?? [])];
            const candidates = templates
                .filter((template): template is string => template !== null)
                .map((template) => resolve(resolveMatrixPath(template, scope, roots)));
            if (candidates.length === 0) {
                entries.push({
                    ...base,
                    path: null,
                    action: 'unsupported',
                    reason: 'no-verified-adapter',
                    revision: null,
                    definition,
                });
                continue;
            }
            const existing = candidates.find((candidate) => existsSync(candidate));
            const path = existing ?? (candidates[0] as string);
            if (existing === undefined) {
                entries.push({ ...base, path, action: 'add', revision: null, definition });
                continue;
            }
            const revision = sha256(readFileSync(existing));
            const conflict = configDeclaresServer(existing, row.format, rawDefinition.name);
            entries.push({
                ...base,
                path,
                action: conflict ? 'conflict' : 'add',
                revision,
                definition,
            });
        }
    }
    return entries;
}

/** Target ids that carry a matrix row (the install target universe). */
export const MCP_TARGET_IDS: readonly InstallTarget[] = INSTALL_TARGETS;

/**
 * Resolve a definition for one target: substitute the documented plugin-root variable and report
 * whether an unresolvable `${PLUGIN_ROOT}` reference remains (shared by the planner and writers).
 */
export function mcpTargetDefinition(
    target: InstallTarget,
    definition: McpServerDefinition,
): { definition: McpServerDefinition; unresolved: boolean } {
    const row = MCP_TARGET_MATRIX[target];
    const unresolved = usesPluginRoot(definition) && row.pluginRootVariable === null;
    return { definition: substitutePluginRoot(definition, row.pluginRootVariable), unresolved };
}

/** Resolve the candidate config file paths (existing first, else the default) for one target and scope. */
export function mcpTargetPaths(
    target: InstallTarget,
    scope: McpScope,
    roots: { home: string; projectRoot: string },
): string[] {
    const row = MCP_TARGET_MATRIX[target];
    const templates =
        scope === 'global'
            ? [row.global, ...(row.globalCandidates ?? [])]
            : [row.project, ...(row.projectCandidates ?? [])];
    const resolved = templates
        .filter((template): template is string => template !== null)
        .map((template) => resolve(resolveMatrixPath(template, scope, roots)));
    if (resolved.length === 0) return [];
    const existing = resolved.find((candidate) => existsSync(candidate));
    return existing === undefined ? resolved : [existing, ...resolved.filter((p) => p !== existing)];
}
