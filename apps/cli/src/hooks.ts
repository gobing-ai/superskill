import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { StopProfile } from '../../../plugins/cc/scripts/anti-hallucination/ah_guard';

/**
 * Canonical hook event names (camelCase) that map to Pi lifecycle events.
 *
 * Pi extensions subscribe via `pi.on(eventName, handler)`. The `@vahor/pi-hooks`
 * package exposes a declarative `.pi/hooks.json` that accepts snake_case event
 * names corresponding to Pi's lifecycle events.
 *
 * Source: https://pi.dev/packages/@vahor/pi-hooks (v0.0.11, 2026-05-23)
 *         https://pt-act-pi-mono.mintlify.app/api/coding-agent/hooks
 */
export const CANONICAL_HOOK_EVENTS: Partial<Record<string, string>> = {
    sessionStart: 'session_start',
    sessionEnd: 'session_shutdown',
    preToolUse: 'tool_call',
    postToolUse: 'tool_result',
    stop: 'agent_end',
    preCompact: 'session_before_compact',
};

/** Canonical event names that map to the `hooks/pre/` directory (vs `hooks/post/`). */
export const CANONICAL_PRE_TOOL_EVENTS: Record<string, true> = {
    preToolUse: true,
    sessionStart: true,
    preCompact: true,
};

/** OMP events whose handler can return `{ block: true, reason }` to prevent execution. */
export const BLOCKABLE_OMP_EVENTS: Record<string, true> = {
    tool_call: true,
};

/** One flattened hook entry emitted by {@link flattenCanonicalHookEntries}. */
export interface FlattenedCanonicalHookEntry {
    /** Matcher string (`*` when absent). Preserved for downstream regex synthesis. */
    matcher: string;
    type?: string;
    command?: string;
    timeout?: number;
}

/**
 * Walk canonical hook definitions and yield a flat stream, resolving the two on-disk
 * shapes (matcher-wrapped `hooks[]` vs flat `type/command`). This is the single source
 * of truth for nested-vs-flat handling used by Pi conversion, OMP conversion, and
 * Hermes merge deduplication.
 */
export function* flattenCanonicalHookEntries(
    definitions: CanonicalHookDefinition[],
): Generator<FlattenedCanonicalHookEntry> {
    for (const def of definitions) {
        const matcher = def.matcher ?? '*';
        const entries = Array.isArray(def.hooks) && def.hooks.length > 0 ? def.hooks : [def];
        for (const entry of entries) {
            yield { matcher, type: entry.type, command: entry.command, timeout: entry.timeout };
        }
    }
}

interface CanonicalHookEntry {
    type?: string;
    command?: string;
    timeout?: number;
    [k: string]: unknown;
}
interface CanonicalHookDefinition {
    matcher?: string;
    hooks?: CanonicalHookEntry[];
    type?: string;
    command?: string;
    timeout?: number;
    [k: string]: unknown;
}

interface CanonicalHooksConfig {
    version?: number;
    /**
     * Floor CLI version for these hooks. `superskill install` compares this against the installed
     * CLI version and, if the CLI is older, warns and skips hook emission entirely (skills/commands
     * still install) rather than emitting hooks that call a `superskill hook run <id>` the old CLI
     * treats as unknown. Semver-ish: missing/invalid = no floor; prerelease tags compared as-is.
     */
    minCliVersion?: string;
    hooks?: Record<string, CanonicalHookDefinition[]>;
}

type PiHookEntry = string | { command: string; timeout?: number };

/**
 * Convert canonical hooks to `@vahor/pi-hooks` format.
 *
 * Canonical format: camelCase event names with `{ type, command, matcher }` entries.
 * `@vahor/pi-hooks` format: snake_case event names with string commands or
 * `{ command, timeout }` objects.
 *
 * Limitation: `@vahor/pi-hooks` fires `tool_call`/`tool_result` for all tools without
 * matcher filtering. Matchers are dropped; full matcher enforcement requires
 * `@hsingjui/pi-hooks` or a superskill-shipped extension (design §1.2, rung b).
 */
export function convertCanonicalToPiHooks(config: CanonicalHooksConfig): Record<string, PiHookEntry[]> {
    const piHooks: Record<string, PiHookEntry[]> = {};
    for (const [rawEvent, definitions] of Object.entries(config.hooks ?? {})) {
        const canonicalEvent = rawEvent.charAt(0).toLowerCase() + rawEvent.slice(1);
        const targetEvent = CANONICAL_HOOK_EVENTS[canonicalEvent];
        if (!targetEvent) continue;
        for (const { type, command, timeout } of flattenCanonicalHookEntries(definitions)) {
            if ((type && type !== 'command') || !command) continue;
            const entry: PiHookEntry = timeout ? { command, timeout } : command;
            if (!piHooks[targetEvent]) piHooks[targetEvent] = [];
            piHooks[targetEvent].push(entry);
        }
    }
    return piHooks;
}

/**
 * Read the canonical `hooks.json` from the given `.superskill-stage` directory.
 * Returns `null` when the file is absent or unparseable.
 *
 * @param canonicalDir - Path to the `.superskill-stage` directory (the one containing `hooks.json`)
 */
export function readCanonicalHooks(canonicalDir: string): CanonicalHooksConfig | null {
    const hooksPath = join(canonicalDir, 'hooks.json');
    if (!existsSync(hooksPath)) return null;
    try {
        return JSON.parse(readFileSync(hooksPath, 'utf-8')) as CanonicalHooksConfig;
    } catch {
        return null;
    }
}

/** True when the plugin declares no hooks at all (the mapper stages an empty `hooks` object). */
export function hasNoHooks(config: CanonicalHooksConfig): boolean {
    return Object.keys(config.hooks ?? {}).length === 0;
}

// ── Per-target hook gating (which targets a hook enforces on) ─────────────────
/**
 * Per-target emit policy for hooks that cannot run on every target. Keyed by `<plugin>/<hookId>`,
 * parsed from the canonical command `superskill hook run <plugin> <hookId> …`. A hook listed here
 * emits ONLY to the named targets (each with its prevent-stop {@link StopProfile}); a target not
 * listed for a policyed hook is dropped. A hook with NO policy entry emits everywhere (the
 * backward-compatible default). Kept here — not in `hooks.json` — so native consumers (Claude/Grok)
 * that read `hooks/hooks.json` verbatim never see an unknown field.
 */
export const HOOK_TARGET_POLICY: Record<string, Record<string, { profile: StopProfile }>> = {
    // cc/anti-hallucination (Stop): only command transports that can prevent stop.
    // Pi uses the cc plugin's own native settlement extension (`extensions.pi`), which
    // replaces generated hook modules; OpenCode/omp/Grok cannot request continuation and Antigravity
    // has no transcript payload for it (task 0192 R5 — reported as skipped there).
    // Claude/Codex/Hermes use `decision:"block"`.
    'cc/anti-hallucination': {
        claude: { profile: 'block' },
        codex: { profile: 'block' },
        hermes: { profile: 'block' },
    },
};

const HOOK_RUN_PREFIX = ['superskill', 'hook', 'run'] as const;

/** Derive `<plugin>/<hookId>` from a `superskill hook run <plugin> <hookId> …` command, else ''. */
export function hookRunKey(command: unknown): string {
    if (typeof command !== 'string') return '';
    const tokens = command.trim().split(/\s+/);
    if (
        tokens.length < 5 ||
        tokens[0] !== HOOK_RUN_PREFIX[0] ||
        tokens[1] !== HOOK_RUN_PREFIX[1] ||
        tokens[2] !== HOOK_RUN_PREFIX[2]
    )
        return '';
    return `${tokens[3]}/${tokens[4]}`;
}

/**
 * Filter + transform canonical hooks for `target` per {@link HOOK_TARGET_POLICY}. Drops hooks whose
 * policy excludes the target; appends `--profile <p>` when the target's profile isn't the default
 * `block`. Hooks with no policy entry pass through unchanged. Returns a NEW config; both the
 * matcher-wrapped (`{ matcher, hooks: [...] }`) and flat entry shapes are preserved.
 */
export function applyHookTargetPolicy(config: CanonicalHooksConfig, target: string): CanonicalHooksConfig {
    if (!config.hooks) return config;
    const out: Record<string, CanonicalHookDefinition[]> = {};
    for (const [event, defs] of Object.entries(config.hooks)) {
        const keptDefs: CanonicalHookDefinition[] = [];
        for (const def of defs) {
            const wrapped = def.hooks !== undefined && def.hooks.length > 0;
            const entries: CanonicalHookEntry[] = def.hooks && def.hooks.length > 0 ? def.hooks : [def];
            const keptEntries: CanonicalHookEntry[] = [];
            for (const entry of entries) {
                const policy = HOOK_TARGET_POLICY[hookRunKey(entry.command)];
                if (!policy) {
                    keptEntries.push(entry); // no policy → emit everywhere
                    continue;
                }
                const t = policy[target];
                if (!t) continue; // target not allowed → drop
                if (t.profile !== 'block' && typeof entry.command === 'string') {
                    keptEntries.push({ ...entry, command: `${entry.command} --profile ${t.profile}` });
                } else {
                    keptEntries.push(entry);
                }
            }
            if (keptEntries.length > 0) {
                keptDefs.push(
                    wrapped
                        ? ({ ...def, hooks: keptEntries } as CanonicalHookDefinition)
                        : (keptEntries[0] as CanonicalHookDefinition),
                );
            }
        }
        if (keptDefs.length > 0) out[event] = keptDefs;
    }
    return { ...config, hooks: out };
}

/** Targets that receive hook files (a hook-bearing plugin has hooks for these targets). */
export function targetEmitsHooks(target: string): boolean {
    return (
        target === 'codex' ||
        target === 'antigravity-cli' ||
        target === 'antigravity-ide' ||
        target === 'pi' ||
        target === 'hermes' ||
        target === 'opencode'
    );
}

/** Options controlling how {@link emitPiStyleHooks} and {@link emitHermesHooks} write hooks. */
export interface EmitHooksOptions {
    dryRun: boolean;
    global: boolean;
}

/** Outcome of an emit operation — what was written (or would be, in dry-run). */
export interface EmitHooksResult {
    target: string;
    emitted: boolean;
    count: number;
    message: string;
    /** Path where hooks were written (or would be in dry-run). */
    path?: string;
}

interface OwnedHookReconciler<T> {
    /** Remove the installing plugin's owned portion; return undefined when nothing remains. */
    pruneOwned: (entry: T) => T | undefined;
    /** Stable semantic identity used for cross-plugin/user deduplication. */
    signature: (entry: T) => string;
}

/**
 * Shared ownership-aware hook reconciliation seam (C1).
 * It replaces the installing plugin's prior state in every event with the desired state, at the
 * position it had, so foreign/user entries keep their order and a reinstall changes nothing.
 */
export function reconcileOwnedHookEvents<T>(
    existing: Record<string, T[]>,
    desired: Record<string, T[]>,
    reconciler: OwnedHookReconciler<T>,
): Record<string, T[]> {
    const reconciled: Record<string, T[]> = {};
    for (const event of new Set([...Object.keys(existing), ...Object.keys(desired)])) {
        const kept: T[] = [];
        const seen = new Set<string>();
        const add = (list: T[], entry: T): void => {
            const signature = reconciler.signature(entry);
            if (desired[event] && seen.has(signature)) return;
            seen.add(signature);
            list.push(entry);
        };
        let position: number | undefined;
        const current = existing[event];
        for (const entry of Array.isArray(current) ? current : []) {
            const pruned = reconciler.pruneOwned(entry);
            if (pruned !== undefined) add(kept, pruned);
            if (pruned !== entry) position ??= kept.length;
        }
        const added: T[] = [];
        const wanted = desired[event];
        for (const entry of Array.isArray(wanted) ? wanted : []) add(added, entry);
        kept.splice(position ?? kept.length, 0, ...added);
        if (kept.length > 0) reconciled[event] = kept;
    }
    return reconciled;
}

/**
 * Merge new Pi-style hooks into an existing hooks.json with plugin ownership reconciliation.
 *
 * Reconciles the installing plugin's generated state: entries previously generated for `plugin`
 * are removed across all events before new hooks are merged. Events that become empty are removed.
 * Deduplicated by command string so re-installing the same plugin is idempotent.
 * Unowned/user entries and other plugins' entries are preserved.
 *
 * Returns the merged `{ event: PiHookEntry[] }` map ready to write back.
 */
function mergePiHooks(
    hooksPath: string,
    newHooks: Record<string, PiHookEntry[]>,
    plugin: string,
): Record<string, PiHookEntry[]> {
    let existing: Record<string, PiHookEntry[]> = {};
    if (existsSync(hooksPath)) {
        try {
            const raw = JSON.parse(readFileSync(hooksPath, 'utf-8'));
            if (raw && typeof raw.hooks === 'object' && raw.hooks !== null) {
                existing = raw.hooks as Record<string, PiHookEntry[]>;
            }
        } catch {
            // Corrupt or unparseable hooks.json — start fresh rather than crash.
            existing = {};
        }
    }

    const commandOf = (entry: PiHookEntry): string => (typeof entry === 'string' ? entry : entry.command);

    return reconcileOwnedHookEvents(existing, newHooks, {
        pruneOwned: (entry) => (hookRunKey(commandOf(entry)).startsWith(`${plugin}/`) ? undefined : entry),
        signature: commandOf,
    });
}

/**
 * Emit hooks for Pi or omp (both use the `@vahor/pi-hooks` format).
 *
 * Rung (b): superskill emits the config; `@vahor/pi-hooks` (installed by the user)
 * is the shim that reads it. The install output documents this dependency.
 *
 * @param canonicalDir - Path to the `.superskill-stage` directory (containing `hooks.json`)
 * @param outputRoot - The output root (project dir or homedir)
 * @param targetDir  - The target's config directory (`.pi` or `.omp`)
 * @param targetName - Human-readable target name for messages
 * @param options    - Dry-run and global installation options
 * @param plugin     - Installing plugin identifier for ownership reconciliation
 */
export function emitPiStyleHooks(
    canonicalDir: string,
    outputRoot: string,
    targetDir: string,
    targetName: string,
    options: EmitHooksOptions,
    plugin: string,
): EmitHooksResult {
    const config = readCanonicalHooks(canonicalDir);
    if (!config?.hooks) {
        return {
            target: targetName,
            emitted: false,
            count: 0,
            message: `${targetName}: no hooks in plugin`,
        };
    }

    const piHooks = convertCanonicalToPiHooks(applyHookTargetPolicy(config, targetName));
    const hookCount = Object.values(piHooks).reduce((sum, cmds) => sum + cmds.length, 0);

    // Project: <outputRoot>/<targetDir>/hooks.json
    // Global:  <outputRoot>/<targetDir>/agent/hooks.json (matches Pi's layout)
    const hooksDir = options.global ? join(outputRoot, targetDir, 'agent') : join(outputRoot, targetDir);
    const hooksPath = join(hooksDir, 'hooks.json');

    if (!options.dryRun) {
        mkdirSync(hooksDir, { recursive: true });
        const merged = mergePiHooks(hooksPath, piHooks, plugin);
        writeFileSync(hooksPath, `${JSON.stringify({ hooks: merged }, null, 2)}\n`);
    }

    if (hookCount === 0) {
        return {
            target: targetName,
            emitted: false,
            count: 0,
            path: hooksPath,
            message: `${targetName}: 0 hooks emitted after reconciliation`,
        };
    }

    return {
        target: targetName,
        emitted: true,
        count: hookCount,
        path: hooksPath,
        message: `${targetName}: ${hookCount} hook(s) emitted (rung b — @vahor/pi-hooks config; install with: pi install npm:@vahor/pi-hooks)`,
    };
}

/**
 * Merge new canonical hooks into an existing `.hermes/hooks.json`.
 *
 * Same problem as {@link mergePiHooks}: installing sp after cc must not drop
 * cc's hooks. Canonical entries are deduplicated by the (matcher, command)
 * pair so re-installing the same plugin is idempotent.
 */
function mergeCanonicalHooks(hooksPath: string, newConfig: CanonicalHooksConfig, plugin: string): CanonicalHooksConfig {
    let existing: JsonRecord = {};
    let existingHooks: Record<string, CanonicalHookDefinition[]> = {};
    if (existsSync(hooksPath)) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(readFileSync(hooksPath, 'utf-8'));
        } catch {
            throw new HookFileError('hermes', hooksPath, 'is not valid JSON');
        }
        if (!isRecord(parsed)) throw new HookFileError('hermes', hooksPath, 'does not hold a JSON object');
        existing = parsed;
        if (parsed.hooks !== undefined) {
            if (!isRecord(parsed.hooks)) {
                throw new HookFileError('hermes', hooksPath, 'has an unexpected shape (hooks is not an object)');
            }
            for (const [event, defs] of Object.entries(parsed.hooks)) {
                if (!Array.isArray(defs) || defs.some((def) => !isRecord(def))) {
                    throw new HookFileError(
                        'hermes',
                        hooksPath,
                        `has an unexpected shape (hooks.${event} is not an array)`,
                    );
                }
            }
            existingHooks = parsed.hooks as Record<string, CanonicalHookDefinition[]>;
        }
    }

    const signatureOf = (def: CanonicalHookDefinition): string => {
        const entries = [...flattenCanonicalHookEntries([def])].map(
            ({ type, command, timeout }) => `${type ?? ''}:${command ?? ''}:${timeout ?? ''}`,
        );
        return `${def.matcher ?? '*'}|${entries.sort().join('||')}`;
    };

    const isOwned = (command: unknown): boolean => hookRunKey(command).startsWith(`${plugin}/`);
    const pruneOwned = (def: CanonicalHookDefinition): CanonicalHookDefinition | undefined => {
        if (Array.isArray(def.hooks) && def.hooks.length > 0) {
            const hooks = def.hooks.filter((entry) => !isOwned(entry.command));
            if (hooks.length === def.hooks.length) return def;
            return hooks.length > 0 ? { ...def, hooks } : undefined;
        }
        return isOwned(def.command) ? undefined : def;
    };

    return {
        ...existing,
        hooks: reconcileOwnedHookEvents(existingHooks, newConfig.hooks ?? {}, {
            pruneOwned,
            signature: signatureOf,
        }),
    };
}

/**
 * Emit hooks for hermes by merging into the canonical hooks.json.
 *
 * Rung (c): copy-step (now merge-step). Hermes uses opencode as a surrogate;
 * the canonical hooks.json is merged into `.hermes/hooks.json` (project) or
 * `~/.hermes/hooks.json` (global) so multiple plugins accumulate rather than
 * overwrite.
 */
export function emitHermesHooks(
    canonicalDir: string,
    outputRoot: string,
    options: EmitHooksOptions,
    plugin: string,
): EmitHooksResult {
    const config = readCanonicalHooks(canonicalDir);
    if (!config) {
        return {
            target: 'hermes',
            emitted: false,
            count: 0,
            message: 'hermes: no hooks in plugin',
        };
    }
    if (!config.hooks) {
        return {
            target: 'hermes',
            emitted: false,
            count: 0,
            message: 'hermes: no hooks in plugin',
        };
    }

    const applicable = applyHookTargetPolicy(config, 'hermes');
    const hookCount = Object.values(applicable.hooks ?? {}).reduce((sum, defs) => sum + defs.length, 0);
    const hooksDir = join(outputRoot, '.hermes');
    const hooksPath = join(hooksDir, 'hooks.json');

    const touches =
        hookCount > 0 || (existsSync(hooksPath) && mayHoldOwnedHooks(readFileSync(hooksPath, 'utf-8'), plugin));

    if (!options.dryRun && touches) {
        mkdirSync(hooksDir, { recursive: true });
        const merged = mergeCanonicalHooks(hooksPath, applicable, plugin);
        writeFileSync(hooksPath, `${JSON.stringify(merged, null, 2)}\n`);
    }

    if (hookCount === 0) {
        return {
            target: 'hermes',
            emitted: false,
            count: 0,
            ...(touches ? { path: hooksPath } : {}),
            message: hasNoHooks(config)
                ? 'hermes: no hooks in plugin (0 hooks emitted after reconciliation)'
                : 'hermes: 0 hooks emitted after reconciliation',
        };
    }

    return {
        target: 'hermes',
        emitted: true,
        count: hookCount,
        path: hooksPath,
        message: `hermes: ${hookCount} hook(s) merged (rung c — copy-step)`,
    };
}

// ── Codex / Antigravity hook-file adapters (task 0192) ───────────────────────

/** Error raised when an existing hook file cannot be read or has an unexpected shape (R2). */
export class HookFileError extends Error {
    readonly target: string;
    readonly path: string;

    constructor(target: string, path: string, reason: string) {
        super(`${target}: hook file ${path} ${reason}; left byte-identical`);
        this.name = 'HookFileError';
        this.target = target;
        this.path = path;
    }
}

/** Canonical (camelCase) event key → Codex CLI hook event name (the events 8.29.0 supports). */
export const CODEX_HOOK_EVENTS: Record<string, string> = {
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    sessionStart: 'SessionStart',
    userPromptSubmit: 'UserPromptSubmit',
    beforeSubmitPrompt: 'UserPromptSubmit',
    stop: 'Stop',
    preCompact: 'PreCompact',
};

/** Canonical (camelCase) event key → Antigravity hook event name (agy 1.6.5). */
export const ANTIGRAVITY_HOOK_EVENTS: Partial<Record<string, string>> = {
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    sessionStart: 'SessionStart',
    stop: 'Stop',
};

/** Antigravity events whose value is a flat handler list (no matcher group). */
export const ANTIGRAVITY_FLAT_EVENTS: ReadonlySet<string> = new Set(['SessionStart', 'Stop']);

/** One canonical tool's Antigravity spellings and argument mapping (agy 1.6.5; rulesync 8.29.0 table). */
export interface AntigravityToolRow {
    names: readonly string[];
    /** Map an agy `toolCall.args` object onto the canonical tool input. */
    input: (args: Record<string, unknown>) => Record<string, unknown>;
}

function pickString(args: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const key of keys) {
        const value = args[key];
        if (typeof value === 'string') return value;
    }
    return undefined;
}

/** Canonical tool name → Antigravity tool names and argument mapping. */
export const ANTIGRAVITY_TOOL_TABLE: Record<string, AntigravityToolRow> = {
    Bash: {
        names: ['run_command'],
        input: (a) => ({ command: pickString(a, 'CommandLine', 'command') ?? '' }),
    },
    Read: {
        names: ['view_file', 'read_file'],
        input: (a) => ({ file_path: pickString(a, 'AbsolutePath', 'Path', 'file_path') ?? '' }),
    },
    Write: {
        names: ['write_to_file', 'write_file'],
        input: (a) => ({
            file_path: pickString(a, 'TargetFile', 'Path', 'file_path') ?? '',
            content: pickString(a, 'CodeContent', 'Content', 'content') ?? '',
        }),
    },
    Edit: {
        names: ['replace_file_content', 'edit_file'],
        input: (a) => ({
            file_path: pickString(a, 'TargetFile', 'Path', 'file_path') ?? '',
            old_string: pickString(a, 'TargetContent', 'Target', 'old_string') ?? '',
            new_string: pickString(a, 'ReplacementContent', 'Replacement', 'new_string') ?? '',
        }),
    },
};

/** Canonical tool name for an Antigravity `toolCall.name`, else null when the name has no row. */
export function antigravityCanonicalToolName(agyName: string): string | null {
    for (const [canonical, row] of Object.entries(ANTIGRAVITY_TOOL_TABLE)) {
        if (row.names.includes(agyName)) return canonical;
    }
    return null;
}

/** Expand a canonical matcher through the Antigravity table; null when no alternative survives. */
export function translateMatcherToAntigravity(matcher: string): { matcher: string | null; dropped: string[] } {
    const raw = matcher.trim();
    if (raw === '' || raw === '*') return { matcher: '.*', dropped: [] };
    const dropped: string[] = [];
    const names: string[] = [];
    for (const alternative of raw.split('|')) {
        const alt = alternative.trim();
        if (!alt) continue;
        if (alt === '*') {
            names.push('.*');
            continue;
        }
        const key = Object.keys(ANTIGRAVITY_TOOL_TABLE).find((c) => c.toLowerCase() === alt.toLowerCase());
        const row = key ? ANTIGRAVITY_TOOL_TABLE[key] : undefined;
        if (!row) {
            dropped.push(alt);
            continue;
        }
        names.push(...row.names);
    }
    return { matcher: names.length > 0 ? names.join('|') : null, dropped };
}

/** One hook handler as written to a Codex/Antigravity hook list. */
interface HookHandler {
    type: 'command';
    command: string;
    timeout?: number;
}

/** Result of {@link buildCodexHooksFile} / {@link buildAntigravityHooksFile}. */
export interface HookFileBuild {
    /** Content that should be on disk after the merge, or null when nothing should exist. */
    text: string | null;
    /** Number of hook handlers the plugin owns in the merged file. */
    count: number;
    /** Skipped events, policy-excluded hooks and untranslatable matcher alternatives. */
    skipped: string[];
    changed: boolean;
}

/** Result of {@link emitCodexHooks} / {@link emitAntigravityHooks}. */
export interface HookFileEmitResult extends EmitHooksResult {
    files: string[];
    skipped: string[];
    changed: boolean;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Project `.codex/hooks.json` (also `~/.codex/hooks.json` in global scope, under the home root). */
export function codexHooksPath(outputRoot: string): string {
    return join(outputRoot, '.codex', 'hooks.json');
}

/** Antigravity hook file: `.agents/hooks.json` (project) or `~/.gemini/config/hooks.json` (global). */
export function antigravityHooksPath(outputRoot: string, global: boolean): string {
    return global ? join(outputRoot, '.gemini', 'config', 'hooks.json') : join(outputRoot, '.agents', 'hooks.json');
}

function parseHookFileObject(target: string, path: string, text: string): JsonRecord {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new HookFileError(target, path, 'is not valid JSON');
    }
    if (!isRecord(parsed)) throw new HookFileError(target, path, 'does not hold a JSON object');
    return parsed;
}

interface TargetCall {
    event: string;
    matcher: string;
    handler: HookHandler;
}

function collectTargetCalls(
    config: CanonicalHooksConfig,
    target: string,
    eventMap: Partial<Record<string, string>>,
    targetLabel: string,
    skipped: string[],
): TargetCall[] {
    const calls: TargetCall[] = [];
    for (const [rawEvent, defs] of Object.entries(config.hooks ?? {})) {
        const camel = rawEvent.charAt(0).toLowerCase() + rawEvent.slice(1);
        const event = eventMap[camel];
        const flats = [...flattenCanonicalHookEntries(defs)].filter(
            (flat) => (!flat.type || flat.type === 'command') && typeof flat.command === 'string' && flat.command,
        );
        if (flats.length === 0) continue;
        if (!event) {
            skipped.push(`${camel.charAt(0).toUpperCase() + camel.slice(1)} (no ${targetLabel} event)`);
            continue;
        }
        for (const flat of flats) {
            const command = flat.command as string;
            const key = hookRunKey(command);
            const policy = HOOK_TARGET_POLICY[key];
            let resolved = command;
            if (policy) {
                const entry = policy[target];
                if (!entry) {
                    skipped.push(`${key} (not installed on ${target})`);
                    continue;
                }
                if (entry.profile !== 'block') resolved = `${command} --profile ${entry.profile}`;
            }
            const handler: HookHandler =
                flat.timeout !== undefined
                    ? { type: 'command', command: resolved, timeout: flat.timeout }
                    : { type: 'command', command: resolved };
            calls.push({ event, matcher: flat.matcher, handler });
        }
    }
    return calls;
}

/**
 * Merge a plugin's canonical hooks into a Codex `.codex/hooks.json` (`{ hooks: { Event: [{ matcher, hooks }] } }`).
 * Only entries whose command is `superskill hook run <plugin> …` belong to the plugin; user entries,
 * other plugins' entries and unknown top-level keys are kept. An unreadable or unexpected file throws
 * {@link HookFileError} (left byte-identical).
 */
export function buildCodexHooksFile(
    existingText: string | null,
    config: CanonicalHooksConfig,
    plugin: string,
    path: string,
): HookFileBuild {
    const skipped: string[] = [];
    const calls = collectTargetCalls(config, 'codex', CODEX_HOOK_EVENTS, 'Codex', skipped);
    const desired: Record<string, JsonRecord[]> = {};
    for (const call of calls) {
        const groups = desired[call.event] ?? [];
        desired[call.event] = groups;
        let group = groups.find((g) => g.matcher === call.matcher);
        if (!group) {
            group = { matcher: call.matcher, hooks: [] };
            groups.push(group);
        }
        (group.hooks as unknown[]).push(call.handler);
    }

    if (calls.length === 0 && !mayHoldOwnedHooks(existingText, plugin)) {
        return { text: existingText, count: 0, skipped, changed: false };
    }
    const existing = existingText === null ? {} : parseHookFileObject('codex', path, existingText);
    const existingHooks: Record<string, JsonRecord[]> = {};
    if (existing.hooks !== undefined) {
        if (!isRecord(existing.hooks)) {
            throw new HookFileError('codex', path, 'has an unexpected shape (hooks is not an object)');
        }
        for (const [event, groups] of Object.entries(existing.hooks)) {
            if (!Array.isArray(groups)) {
                throw new HookFileError('codex', path, `has an unexpected shape (hooks.${event} is not an array)`);
            }
            for (const group of groups) {
                if (
                    !isRecord(group) ||
                    (group.matcher !== undefined && typeof group.matcher !== 'string') ||
                    !Array.isArray(group.hooks) ||
                    group.hooks.some((handler) => !isRecord(handler))
                ) {
                    throw new HookFileError(
                        'codex',
                        path,
                        `has an unexpected shape (hooks.${event} is not a matcher-group list)`,
                    );
                }
            }
            existingHooks[event] = groups as JsonRecord[];
        }
    }

    const isOwned = (command: unknown): boolean => hookRunKey(command).startsWith(`${plugin}/`);
    const merged = reconcileOwnedHookEvents<JsonRecord>(existingHooks, desired, {
        pruneOwned: (group) => {
            const hooks = (group.hooks as JsonRecord[]).filter((handler) => !isOwned(handler.command));
            if (hooks.length === (group.hooks as JsonRecord[]).length) return group;
            return hooks.length === 0 ? undefined : { ...group, hooks };
        },
        signature: (group) => JSON.stringify(group),
    });

    const next = existing.hooks === undefined && calls.length === 0 ? existing : { ...existing, hooks: merged };
    const text = calls.length > 0 || existingText !== null ? hookFileText(existingText, existing, next) : null;
    return { text, count: calls.length, skipped, changed: text !== existingText };
}

/** Cheap pre-check: a file that names no hook of `plugin` has nothing to prune, so it is never parsed. */
function mayHoldOwnedHooks(text: string | null, plugin: string): boolean {
    return text !== null && (text.includes(`run ${plugin} `) || text.includes(`superskill-${plugin}`));
}

/** The file text for `next`; the user's own bytes when nothing in it changed. */
function hookFileText(existingText: string | null, existing: JsonRecord, next: JsonRecord): string {
    return existingText !== null && Bun.deepEquals(existing, next)
        ? existingText
        : `${JSON.stringify(next, null, 2)}\n`;
}

function pruneAntigravityLegacyGroup(group: JsonRecord, isOwned: (command: unknown) => boolean): JsonRecord | null {
    const out: JsonRecord = {};
    let hasEntries = false;
    for (const [key, value] of Object.entries(group)) {
        if (key === 'enabled' && typeof value === 'boolean') {
            out[key] = value;
            continue;
        }
        if (!Array.isArray(value)) continue;
        const kept: JsonRecord[] = [];
        for (const entry of value as JsonRecord[]) {
            if (Array.isArray(entry.hooks)) {
                const hooks = (entry.hooks as JsonRecord[]).filter((handler) => !isOwned(handler.command));
                if (hooks.length === 0) continue;
                kept.push(hooks.length === (entry.hooks as JsonRecord[]).length ? entry : { ...entry, hooks });
            } else if (!isOwned(entry.command)) {
                kept.push(entry);
            }
        }
        if (kept.length > 0) {
            out[key] = kept;
            hasEntries = true;
        }
    }
    return hasEntries ? out : null;
}

/**
 * Merge a plugin's canonical hooks into an Antigravity `hooks.json` (`{ "<group>": { Event: […] } }`),
 * owned by the group key `superskill-<plugin>`. The installing plugin's commands are also pruned from
 * the legacy `rulesync` group (the group is deleted once empty). An unreadable or unexpected file
 * throws {@link HookFileError} (left byte-identical).
 */
export function buildAntigravityHooksFile(
    existingText: string | null,
    config: CanonicalHooksConfig,
    plugin: string,
    target: 'antigravity-cli' | 'antigravity-ide',
    path: string,
): HookFileBuild {
    const skipped: string[] = [];
    const calls = collectTargetCalls(config, target, ANTIGRAVITY_HOOK_EVENTS, 'Antigravity', skipped);
    const desiredEvents: Record<string, JsonRecord[]> = {};
    let count = 0;
    for (const call of calls) {
        if (ANTIGRAVITY_FLAT_EVENTS.has(call.event)) {
            const flatHandlers = desiredEvents[call.event] ?? [];
            desiredEvents[call.event] = flatHandlers;
            flatHandlers.push(call.handler as unknown as JsonRecord);
            count++;
            continue;
        }
        const translated = translateMatcherToAntigravity(call.matcher);
        for (const dropped of translated.dropped) {
            skipped.push(`${call.event}: ${dropped} (no Antigravity tool name)`);
        }
        if (translated.matcher === null) {
            skipped.push(`${call.event}: ${call.matcher} (no Antigravity tool name)`);
            continue;
        }
        const entries = desiredEvents[call.event] ?? [];
        desiredEvents[call.event] = entries;
        let group = entries.find((g) => g.matcher === translated.matcher);
        if (!group) {
            group = { matcher: translated.matcher, hooks: [] };
            entries.push(group);
        }
        (group.hooks as unknown[]).push(call.handler);
        count++;
    }

    if (count === 0 && !mayHoldOwnedHooks(existingText, plugin)) {
        return { text: existingText, count: 0, skipped, changed: false };
    }
    const existing = existingText === null ? {} : parseHookFileObject(target, path, existingText);
    const pluginGroup = `superskill-${plugin}`;
    // Every other top-level key is the user's or another plugin's and is copied through unread.
    for (const groupName of [pluginGroup, 'rulesync']) {
        const group = existing[groupName];
        if (group === undefined) continue;
        if (!isRecord(group)) {
            throw new HookFileError(target, path, `has an unexpected shape (group '${groupName}' is not an object)`);
        }
        for (const [event, entries] of Object.entries(group)) {
            if (event === 'enabled' && typeof entries === 'boolean') continue;
            if (!Array.isArray(entries) || entries.some((entry) => !isRecord(entry))) {
                throw new HookFileError(
                    target,
                    path,
                    `has an unexpected shape ('${groupName}.${event}' is not a handler list)`,
                );
            }
        }
    }

    const isOwned = (command: unknown): boolean => hookRunKey(command).startsWith(`${plugin}/`);
    const next: JsonRecord = { ...existing };
    if (next.rulesync !== undefined) {
        const legacy = pruneAntigravityLegacyGroup(next.rulesync as JsonRecord, isOwned);
        if (legacy === null) delete next.rulesync;
        else next.rulesync = legacy;
    }
    if (Object.keys(desiredEvents).length > 0) {
        // Assigning in place keeps the group's position; `enabled` is the user's switch.
        const enabled = (next[pluginGroup] as JsonRecord | undefined)?.enabled;
        next[pluginGroup] = { ...(enabled === undefined ? {} : { enabled }), ...desiredEvents };
    } else delete next[pluginGroup];

    const text =
        existingText !== null || Object.keys(next).length > 0 ? hookFileText(existingText, existing, next) : null;
    return { text, count, skipped, changed: text !== existingText };
}

/** Emit a plugin's hooks into the Codex `.codex/hooks.json` through the ownership-aware merge. */
export function emitCodexHooks(
    canonicalDir: string,
    outputRoot: string,
    options: EmitHooksOptions,
    plugin: string,
): HookFileEmitResult {
    const path = codexHooksPath(outputRoot);
    const config = readCanonicalHooks(canonicalDir);
    if (!config?.hooks) {
        return {
            target: 'codex',
            emitted: false,
            count: 0,
            message: 'codex: no hooks in plugin',
            path,
            files: [],
            skipped: [],
            changed: false,
        };
    }
    let existingText: string | null = null;
    if (existsSync(path)) {
        try {
            existingText = readFileSync(path, 'utf-8');
        } catch {
            throw new HookFileError('codex', path, 'is unreadable');
        }
    }
    const build = buildCodexHooksFile(existingText, config, plugin, path);
    if (build.changed && build.text !== null && !options.dryRun) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, build.text);
    }
    const trust = build.changed
        ? ' — Codex runs hooks only after you trust them; review them in Codex (superskill never writes trust state).'
        : '';
    const skippedText = build.skipped.length > 0 ? ` · skipped: ${build.skipped.join(', ')}` : '';
    return {
        target: 'codex',
        emitted: build.count > 0,
        count: build.count,
        path,
        files: build.count > 0 ? [path] : [],
        skipped: build.skipped,
        changed: build.changed,
        message: hasNoHooks(config)
            ? `codex: no hooks in plugin${build.changed ? ' (earlier ones removed)' : ''}`
            : `codex: ${build.count} hook(s) merged${trust}${skippedText}`,
    };
}

/** Emit a plugin's hooks into the Antigravity `hooks.json` through the ownership-aware merge. */
export function emitAntigravityHooks(
    canonicalDir: string,
    outputRoot: string,
    options: EmitHooksOptions,
    plugin: string,
    target: 'antigravity-cli' | 'antigravity-ide' = 'antigravity-cli',
): HookFileEmitResult {
    const path = antigravityHooksPath(outputRoot, options.global);
    const config = readCanonicalHooks(canonicalDir);
    if (!config?.hooks) {
        return {
            target,
            emitted: false,
            count: 0,
            message: `${target}: no hooks in plugin`,
            path,
            files: [],
            skipped: [],
            changed: false,
        };
    }
    let existingText: string | null = null;
    if (existsSync(path)) {
        try {
            existingText = readFileSync(path, 'utf-8');
        } catch {
            throw new HookFileError(target, path, 'is unreadable');
        }
    }
    const build = buildAntigravityHooksFile(existingText, config, plugin, target, path);
    if (build.changed && build.text !== null && !options.dryRun) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, build.text);
    }
    const skippedText = build.skipped.length > 0 ? ` · skipped: ${build.skipped.join(', ')}` : '';
    return {
        target,
        emitted: build.count > 0,
        count: build.count,
        path,
        files: build.count > 0 ? [path] : [],
        skipped: build.skipped,
        changed: build.changed,
        message: hasNoHooks(config)
            ? `${target}: no hooks in plugin${build.changed ? ' (earlier ones removed)' : ''}`
            : `${target}: ${build.count} hook(s) merged${skippedText}`,
    };
}

export type { CanonicalHookDefinition, CanonicalHooksConfig, PiHookEntry };
