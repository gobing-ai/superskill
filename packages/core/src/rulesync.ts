import { existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Feature, GenerateResult, ToolTarget } from 'rulesync';
import { generate as rulesyncGenerate } from 'rulesync';
import { getEnvVar } from './env';
import type { Target } from './targets';
import { TARGET_TO_RULESYNC } from './targets';

/**
 * Global `mcp_config.json` paths Antigravity rulesync targets read —
 * `<root>/.gemini/<subdir>/mcp_config.json`. Both shipped shapes are seeded:
 * rulesync 8.29.0 puts the CLI and the IDE in `config`, 8.32.0 moved the IDE to
 * `antigravity`. A blank file is only repaired, never created. Project mode uses
 * one shared `<root>/.agents/mcp_config.json` for either target.
 */
const ANTIGRAVITY_TARGETS: readonly Target[] = ['antigravity-cli', 'antigravity-ide'];

/**
 * Seed a blank Antigravity `mcp_config.json` with `{}` before rulesync reads it.
 *
 * rulesync's Antigravity MCP adapter merges the existing file through
 * `readFileContentOrNull() ?? '{"mcpServers":{}}'`, and `??` keeps the empty string a
 * zero-byte file yields, so `JSON.parse('')` aborts the whole install with
 * `JSON Parse error: Unexpected EOF`. Antigravity itself creates that file empty on a
 * fresh profile, so an MCP-bearing plugin (sp) installs skills for codex/pi/opencode and
 * then dies before the remaining targets. Nothing is written under `--dry-run`.
 */
function seedBlankAntigravityMcpConfigs(targets: Target[], root: string, global: boolean): void {
    if (!targets.some((target) => ANTIGRAVITY_TARGETS.includes(target))) return;
    const files = global
        ? [join(root, '.gemini', 'config', 'mcp_config.json'), join(root, '.gemini', 'antigravity', 'mcp_config.json')]
        : [join(root, '.agents', 'mcp_config.json')];
    for (const file of files) {
        if (!existsSync(file) || readFileSync(file, 'utf8').trim() !== '') continue;
        writeFileSync(file, '{}\n');
    }
}

/** Options for the rulesync generate call. */
export interface RulesyncOptions {
    global: boolean;
    dryRun: boolean;
    verbose: boolean;
    /** Override the root rulesync writes into. When omitted, falls back to the
     *  ADR-010 derivation: global → homedir(), project → process.cwd(). */
    outputRoot?: string;
    /** Override the superskill `Target` → rulesync `ToolTarget` map. Defaults to
     *  {@link TARGET_TO_RULESYNC}. The hooks feature pass passes `TARGET_TO_RULESYNC_HOOKS`
     *  so Antigravity reaches its native hook generator instead of sharing `codexcli`. */
    targetMap?: Partial<Record<Target, ToolTarget>>;
}

/** Options for read-only rulesync output path planning. */
export interface RulesyncPlanOptions {
    global: boolean;
    /** Explicit output root override (forces project-mode layout, mirroring {@link runRulesync}). */
    outputRoot?: string;
    /** Optional target map override (e.g. `TARGET_TO_RULESYNC_HOOKS` for the hooks pass). */
    targetMap?: Partial<Record<Target, ToolTarget>>;
    /** Optional home directory override used when `global: true` and `outputRoot` is omitted. */
    homeDir?: string;
}

/** Deterministic, read-only rulesync path plan preserving real global vs project layout. */
export interface PlannedRulesyncPaths {
    /** Effective root directory rulesync will resolve relative paths against. */
    root: string;
    /** Effective `global` flag rulesync sees (`false` whenever `outputRoot` is supplied). */
    effectiveGlobal: boolean;
    /** Per-target slash-normalized paths relative to `root` that rulesync may create or update. */
    byTarget: Map<Target, string[]>;
}

/** Collect slash-normalized relative paths of all regular files under `dir`. */
function collectRelativeRegularFiles(baseDir: string, currentDir: string, acc: string[]): void {
    if (!existsSync(currentDir)) return;
    for (const entry of readdirSync(currentDir).sort()) {
        const full = join(currentDir, entry);
        let st: ReturnType<typeof lstatSync>;
        try {
            st = lstatSync(full);
        } catch {
            continue;
        }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
            collectRelativeRegularFiles(baseDir, full, acc);
        } else if (st.isFile()) {
            acc.push(relative(baseDir, full).split(sep).join('/'));
        }
    }
}

/** Resolve the rulesync skills base directory relative to `root` for one ToolTarget + effective global flag. */
function rulesyncSkillsBaseRel(toolTarget: ToolTarget, effectiveGlobal: boolean): string | null {
    switch (toolTarget) {
        case 'codexcli':
            return '.agents/skills';
        case 'opencode':
            return effectiveGlobal ? '.config/opencode/skills' : '.opencode/skills';
        case 'antigravity-cli':
            return effectiveGlobal ? '.gemini/antigravity-cli/skills' : '.agents/skills';
        case 'antigravity-ide':
            return effectiveGlobal ? '.gemini/config/skills' : '.agents/skills';
        default:
            return null;
    }
}

/** Resolve the rulesync MCP config file path(s) relative to `root` for one ToolTarget + effective global flag. */
function rulesyncMcpRelPaths(toolTarget: ToolTarget, effectiveGlobal: boolean, root: string): string[] {
    switch (toolTarget) {
        case 'codexcli':
            return ['.codex/config.toml'];
        case 'opencode': {
            const base = effectiveGlobal ? '.config/opencode' : '';
            const jsoncRel = base ? `${base}/opencode.jsonc` : 'opencode.jsonc';
            const jsonRel = base ? `${base}/opencode.json` : 'opencode.json';
            if (existsSync(join(root, jsoncRel))) return [jsoncRel];
            if (existsSync(join(root, jsonRel))) return [jsonRel];
            return [jsoncRel];
        }
        case 'antigravity-cli':
        case 'antigravity-ide': {
            if (!effectiveGlobal) return ['.agents/mcp_config.json'];
            const paths = ['.gemini/config/mcp_config.json'];
            const alt = join(root, '.gemini', 'antigravity', 'mcp_config.json');
            if (existsSync(alt) && readFileSync(alt, 'utf8').trim() === '') {
                paths.push('.gemini/antigravity/mcp_config.json');
            }
            return paths;
        }
        default:
            return [];
    }
}

/** Resolve the rulesync hooks file path(s) relative to `root` for one ToolTarget + effective global flag. */
function rulesyncHooksRelPaths(toolTarget: ToolTarget, effectiveGlobal: boolean): string[] {
    switch (toolTarget) {
        case 'codexcli':
            return ['.codex/hooks.json', '.codex/config.toml'];
        case 'opencode':
            return [
                effectiveGlobal ? '.config/opencode/plugins/rulesync-hooks.js' : '.opencode/plugins/rulesync-hooks.js',
            ];
        case 'antigravity-cli':
        case 'antigravity-ide':
            return [effectiveGlobal ? '.gemini/config/hooks.json' : '.agents/hooks.json'];
        default:
            return [];
    }
}

/**
 * Compute the exact output paths {@link runRulesync} will touch for `targets` and
 * `features` without mutating the filesystem. Preserves the real global vs project
 * layout (`outputRoot` forces `effectiveGlobal = false`, matching `runRulesync`).
 */
export function planRulesyncPaths(
    targets: readonly Target[],
    features: readonly Feature[],
    inputRoot: string,
    options: RulesyncPlanOptions,
): PlannedRulesyncPaths {
    const targetMap = options.targetMap ?? TARGET_TO_RULESYNC;
    const effectiveGlobal = options.outputRoot ? false : options.global;
    const root = resolve(
        options.outputRoot ??
            (options.global ? (options.homeDir ?? getEnvVar('HOME_DIR') ?? homedir()) : process.cwd()),
    );
    const rulesyncDir = join(inputRoot, '.rulesync');
    const byTarget = new Map<Target, string[]>();

    const stagedSkillsDir = join(rulesyncDir, 'skills');
    const stagedSkillFiles: string[] = [];
    if (features.includes('skills') && existsSync(stagedSkillsDir)) {
        for (const entry of readdirSync(stagedSkillsDir).sort()) {
            const entryPath = join(stagedSkillsDir, entry);
            let st: ReturnType<typeof lstatSync>;
            try {
                st = lstatSync(entryPath);
            } catch {
                continue;
            }
            if (!st.isDirectory() || st.isSymbolicLink()) continue;
            const nested: string[] = [];
            collectRelativeRegularFiles(entryPath, entryPath, nested);
            for (const rel of nested) stagedSkillFiles.push(`${entry}/${rel}`);
        }
    }

    const stagedCommandsDir = join(rulesyncDir, 'commands');
    const stagedCommandFiles: string[] = [];
    if (features.includes('commands') && existsSync(stagedCommandsDir)) {
        for (const entry of readdirSync(stagedCommandsDir).sort()) {
            if (!entry.endsWith('.md')) continue;
            const entryPath = join(stagedCommandsDir, entry);
            try {
                if (lstatSync(entryPath).isFile()) stagedCommandFiles.push(entry);
            } catch {
                // ignore unreadable staging entry
            }
        }
    }

    const hasMcp = features.includes('mcp') && existsSync(join(rulesyncDir, 'mcp.json'));
    const hasHooks = features.includes('hooks') && existsSync(join(rulesyncDir, 'hooks.json'));

    for (const target of targets) {
        const toolTarget = targetMap[target];
        if (!toolTarget) continue;
        const planned = new Set<string>();
        if (stagedSkillFiles.length > 0) {
            const base = rulesyncSkillsBaseRel(toolTarget, effectiveGlobal);
            if (base) {
                for (const rel of stagedSkillFiles) planned.add(`${base}/${rel}`);
            }
        }
        if (stagedCommandFiles.length > 0 && toolTarget === 'opencode') {
            const base = effectiveGlobal ? '.config/opencode/commands' : '.opencode/commands';
            for (const file of stagedCommandFiles) planned.add(`${base}/${file}`);
        }
        if (hasMcp) {
            for (const rel of rulesyncMcpRelPaths(toolTarget, effectiveGlobal, root)) planned.add(rel);
        }
        if (hasHooks) {
            for (const rel of rulesyncHooksRelPaths(toolTarget, effectiveGlobal)) planned.add(rel);
        }
        byTarget.set(target, [...planned].sort());
    }

    return { root, effectiveGlobal, byTarget };
}

/**
 * Collect ancestor directories between `root` (exclusive) and `filePath` (exclusive)
 * that do not currently exist, ordered deepest-first for safe empty-dir cleanup.
 */
function collectMissingAncestorDirs(root: string, filePath: string): string[] {
    const resolvedRoot = resolve(root);
    const missing: string[] = [];
    let cursor = dirname(resolve(filePath));
    while (cursor !== resolvedRoot && cursor.startsWith(`${resolvedRoot}${sep}`)) {
        if (!existsSync(cursor)) missing.push(cursor);
        const parent = dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
    }
    return missing;
}

/**
 * Run `rulesync.generate()` via the programmatic API — NOT the CLI.
 *
 * Maps superskill `Target` values to rulesync `ToolTarget` strings via
 * `TARGET_TO_RULESYNC`. Targets without a rulesync mapping (claude, omp,
 * hermes) are skipped.
 *
 * `outputRoots` is MANDATORY (ADR-010). rulesync writes to
 * `<outputRoot>/<relativeDirPath>`; the `global` flag only swaps the
 * relative subdir. When `options.outputRoot` is set it overrides the root;
 * otherwise the root derives from `global` (→ homedir) vs project (→ cwd).
 *
 * IMPORTANT: rulesync's own `global: true` IGNORES `outputRoots` and forces
 * `$HOME` (verified against rulesync 8.29.0). So when an explicit `outputRoot`
 * override is given, we MUST pass `global: false` to rulesync so the override
 * is honored — otherwise the skill payload leaks to the real `$HOME` (task 0045
 * R1 regression). The override is only used for test isolation / a future
 * `--output` flag; production global installs pass no `outputRoot` and keep
 * `global: true` → `$HOME`, which is correct.
 */
export async function runRulesync(
    targets: Target[],
    features: Feature[],
    inputRoot: string,
    options: RulesyncOptions,
): Promise<GenerateResult> {
    const targetMap = options.targetMap ?? TARGET_TO_RULESYNC;
    const mappedTargets: ToolTarget[] = [];
    for (const target of targets) {
        const rt = targetMap[target];
        if (rt) mappedTargets.push(rt as ToolTarget);
    }

    if (mappedTargets.length === 0) {
        return {
            rulesCount: 0,
            rulesPaths: [],
            ignoreCount: 0,
            ignorePaths: [],
            mcpCount: 0,
            mcpPaths: [],
            commandsCount: 0,
            commandsPaths: [],
            subagentsCount: 0,
            subagentsPaths: [],
            skillsCount: 0,
            skillsPaths: [],
            hooksCount: 0,
            hooksPaths: [],
            permissionsCount: 0,
            permissionsPaths: [],
            skills: [],
            hasDiff: false,
        };
    }

    const root = options.outputRoot ?? (options.global ? (getEnvVar('HOME_DIR') ?? homedir()) : process.cwd());
    // When an explicit outputRoot is set, force global:false so rulesync honors
    // outputRoots (its global:true ignores them and writes to $HOME). The
    // project-mode relative layout under the override root is what callers want.
    const rulesyncGlobal = options.outputRoot ? false : options.global;
    if (!options.dryRun && features.includes('mcp')) {
        seedBlankAntigravityMcpConfigs(targets, root, rulesyncGlobal);
    }

    // rulesync's readOrInitializeFileContent creates missing MCP/hooks config files
    // even under dryRun:true. Track newly absent planned files/dirs so dry-run leaves
    // zero output files on disk.
    const absentBefore: string[] = [];
    const absentDirsBefore = new Set<string>();
    let rootExistedBefore = true;
    if (options.dryRun) {
        rootExistedBefore = existsSync(root);
        const plan = planRulesyncPaths(targets, features, inputRoot, {
            global: options.global,
            outputRoot: options.outputRoot,
            targetMap,
        });
        for (const rels of plan.byTarget.values()) {
            for (const rel of rels) {
                const abs = join(plan.root, rel);
                if (!existsSync(abs)) {
                    absentBefore.push(abs);
                    for (const dir of collectMissingAncestorDirs(plan.root, abs)) {
                        absentDirsBefore.add(dir);
                    }
                }
            }
        }
    }

    try {
        return await rulesyncGenerate({
            targets: mappedTargets,
            features,
            inputRoot,
            outputRoots: [root],
            global: rulesyncGlobal,
            dryRun: options.dryRun,
            verbose: options.verbose,
            delete: false,
        });
    } finally {
        if (options.dryRun) {
            for (const abs of absentBefore) {
                if (!existsSync(abs)) continue;
                try {
                    if (lstatSync(abs).isFile()) rmSync(abs, { force: true });
                } catch {
                    // ignore cleanup failure on dry-run probe
                }
            }
            const sortedDirs = [...absentDirsBefore].sort((a, b) => b.length - a.length);
            for (const dir of sortedDirs) {
                if (!existsSync(dir)) continue;
                try {
                    if (readdirSync(dir).length === 0) rmdirSync(dir);
                } catch {
                    // non-empty or already removed
                }
            }
            if (!rootExistedBefore && existsSync(root)) {
                try {
                    if (readdirSync(root).length === 0) rmdirSync(root);
                } catch {
                    // non-empty or already removed
                }
            }
        }
    }
}
