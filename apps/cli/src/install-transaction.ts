import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
    assembleMagentContent,
    assertSafeRootedPath,
    computeContentHash,
    type DurableRollbackResult,
    installManifestPath,
    listRuleMarkdownFiles,
    MAGENT_LAYER_FILES,
    type MapFeature,
    magentGlobalDir,
    magentOutputFilename,
    magentRulesRelDir,
    mcpTargetPaths,
    type NativeDispatchRecord,
    type PlanTransactionPathInput,
    planSkillWrites,
    readInstallManifest,
    type SkillWriterFeature,
    STAGING_DIR_NAME,
    snapshotFiles,
    TARGET_GLOBAL_SKILLS_RELDIR,
    TARGET_SKILLS_RELDIR,
    TARGETS,
    type Target,
    type TransactionRootKind,
    withSkillMutationGuard,
} from '@gobing-ai/superskill-core';
import {
    antigravityHooksPath,
    applyHookTargetPolicy,
    buildAntigravityHooksFile,
    buildCodexHooksFile,
    codexHooksPath,
    readCanonicalHooks,
} from './hooks';
import {
    listOpenCodeHookModules,
    opencodePluginsDir,
    planOpenCodeHookFiles,
    retireLegacyOpenCodeHookFile,
} from './opencode-hooks';
import { emitPiNativeHooks, listPiHookModules, piExtensionsDir } from './pi-hooks';

/** Flattened skills targets whose dest is a shared or per-target skills root. */
const FLATTENED_TARGETS: ReadonlySet<Target> = new Set([
    'codex',
    'pi',
    'opencode',
    'antigravity-cli',
    'antigravity-ide',
    'hermes',
]);

/** Targets that receive skills/commands from the native skill writer. */
const SKILL_WRITER_TARGETS: ReadonlySet<Target> = new Set([
    'codex',
    'pi',
    'opencode',
    'antigravity-cli',
    'antigravity-ide',
]);

/** Targets whose MCP entries the ownership-aware entry writer owns (task 0186). */
const MCP_WRITER_TARGETS: ReadonlySet<Target> = SKILL_WRITER_TARGETS;

/** Native host targets whose external CLI writes are observed and reconciled, not rolled back. */
export const NATIVE_HOST_TARGETS: ReadonlySet<Target> = new Set(['claude', 'omp', 'grok']);

/** Connected group of targets sharing at least one local planned path, committed together. */
export interface InstallCommitUnit {
    targets: Target[];
    plannedPaths: PlanTransactionPathInput[];
    ownsSharedScripts: boolean;
    hasHomePaths: boolean;
}

/** Full read-only local mutation plan computed before any live target write runs. */
export interface PlannedInstallMutations {
    byTarget: Map<Target, PlanTransactionPathInput[]>;
    commitUnits: InstallCommitUnit[];
    allPlannedPaths: Set<string>;
    hasAnyHomePaths: boolean;
    /** Superseded instruction files per target, from {@link findStaleInstructionFiles}. */
    staleInstructions: Map<Target, { remove: string[]; edited: string[] }>;
}

/** Snapshot of observable native host files for external-effect reconciliation. */
export interface ObservedNativeReceipt {
    observableRoot: TransactionRootKind;
    observableFiles: Record<string, string>;
    absoluteFiles: string[];
}

/** Minimal install options required for mutation planning. */
export interface InstallPlanOptions {
    global: boolean;
    outputRoot?: string;
    magent?: string | null;
    prune?: boolean;
}

/**
 * Locally drifted owned path whose upstream bytes are unchanged (`N === B`, `L !== B`).
 * Preserved untouched on disk during update while retaining its last installed baseline
 * hash in the updated provenance manifest.
 */
export interface PreservedPathRecord {
    /** Canonical absolute path on disk. */
    normalizedPath: string;
    /** Owning root (`scope` or `home`). */
    rootKind: TransactionRootKind;
    /** Slash-normalized path relative to its owning root. */
    relativePath: string;
    /** Last installed pristine SHA-256 baseline hash `B`. */
    baselineHash: string;
    /** Pristine emitted bytes matching `baselineHash`, when available; omitted for shared configs whose baseline bytes predate local edits. */
    pristineBytes?: Buffer;
    /** True when the path existed on disk when reviewed (`false` when locally deleted). */
    liveExisted: boolean;
}

/** Pre-mutation source identity and live-preimage guard passed from `superskill update` into `executeInstall`. */
export interface InstallUpdateGuard {
    /** Source identity reviewed during check; apply aborts if fresh resolution diverges. */
    expectedSource?: {
        upstreamVersion: string;
        upstreamCanonicalHash: string;
        resolvedRef?: string;
        commitSha?: string;
    };
    /**
     * Canonical absolute path → expected live SHA-256 hash (`null` when absent),
     * re-verified under the install mutation guard immediately before mutation.
     */
    expectedPreimages?: ReadonlyMap<string, string | null>;
    /**
     * Locally drifted paths whose upstream bytes are unchanged (`N === B`) that must
     * remain untouched on disk while keeping their last installed baseline hash in receipt.
     */
    preservedPaths?: ReadonlyMap<string, PreservedPathRecord>;
    /**
     * Canonical absolute paths owned by the prior receipt (`B !== null`). Any planned
     * write outside this set that already exists on disk with differing bytes is rejected.
     */
    ownedPaths?: ReadonlySet<string>;
}

/** Minimal map counts required for mutation planning. */
export interface InstallPlanMapResult {
    skills: number;
    commands: number;
    subagents: number;
    magents: number;
    hooks: boolean;
    mcp: boolean;
    scripts: number;
}

/**
 * Canonicalize a root directory path, resolving symlinked ancestors (e.g. macOS `/tmp` → `/private/tmp`)
 * even when trailing directory segments do not yet exist.
 */
export function canonicalRoot(rootPath: string): string {
    const resolved = resolve(rootPath);
    if (existsSync(resolved)) return realpathSync(resolved);
    const trailing: string[] = [];
    let cursor = resolved;
    while (!existsSync(cursor)) {
        trailing.unshift(basename(cursor));
        const parent = dirname(cursor);
        if (parent === cursor) return resolved;
        cursor = parent;
    }
    return join(realpathSync(cursor), ...trailing);
}

function isStrictDescendant(rootPath: string, candidatePath: string): boolean {
    const rel = relative(rootPath, candidatePath);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Determine whether `dir` belongs to `scopeRoot` or a distinct `homeRoot`,
 * normalizing symlinks on both roots.
 */
export function resolveRootKindForDir(dir: string, scopeRoot: string, homeRoot: string): TransactionRootKind {
    const resolvedScope = resolve(scopeRoot);
    const resolvedHome = resolve(homeRoot);
    const realScope = canonicalRoot(resolvedScope);
    const realHome = canonicalRoot(resolvedHome);
    const resolvedDir = resolve(dir);
    if (
        resolvedDir === resolvedScope ||
        resolvedDir === realScope ||
        isStrictDescendant(resolvedScope, resolvedDir) ||
        isStrictDescendant(realScope, resolvedDir)
    ) {
        return 'scope';
    }
    if (
        realHome !== realScope &&
        (resolvedDir === resolvedHome ||
            resolvedDir === realHome ||
            isStrictDescendant(resolvedHome, resolvedDir) ||
            isStrictDescendant(realHome, resolvedDir))
    ) {
        return 'home';
    }
    return 'scope';
}

/**
 * Select the staged magent directory matching `requestedMagent`:
 * - `null`: explicit no-magent selection (never auto-selects).
 * - string: prefer exact match, then `<plugin>-<name>`, then suffix `-<name>`.
 * - `undefined`: auto-select when exactly one plugin-owned magent exists.
 */
export function selectStagedMagents(outputDir: string, plugin: string, requestedMagent?: string | null): string[] {
    if (requestedMagent === null) return [];
    const stagedRoot = join(outputDir, 'magents');
    if (!existsSync(stagedRoot)) return [];
    const staged = readdirSync(stagedRoot)
        .filter((entry) => {
            try {
                return lstatSync(join(stagedRoot, entry)).isDirectory();
            } catch {
                return false;
            }
        })
        .sort();
    if (staged.length === 0) return [];
    if (requestedMagent !== undefined && requestedMagent.length > 0) {
        const match =
            staged.find((name) => name === requestedMagent) ??
            staged.find((name) => name === `${plugin}-${requestedMagent}`) ??
            staged.find((name) => name.endsWith(`-${requestedMagent}`));
        return match ? [match] : [];
    }
    const owned = staged.filter((name) => name === plugin || name.startsWith(`${plugin}-`));
    return owned.length === 1 && owned[0] ? [owned[0]] : [];
}

interface InstructionScope {
    plugin: string;
    global: boolean;
    scopeRoot: string;
    homeRoot: string;
}

/** Hashes this plugin's last install recorded for `target`, keyed by canonical path. Empty without a readable receipt. */
function readReceiptHashes(scope: InstructionScope, target: Target): Map<string, string> {
    const hashes = new Map<string, string>();
    try {
        const manifest = readInstallManifest(installManifestPath(scope.scopeRoot, target, scope.plugin));
        const base = manifest.installedRoot === 'home' ? scope.homeRoot : scope.scopeRoot;
        for (const [rel, hash] of Object.entries(manifest.installed.files)) {
            hashes.set(join(canonicalRoot(base), ...rel.split('/')), hash);
        }
    } catch {
        // No usable receipt means no proof of ownership, so callers leave existing files alone.
    }
    return hashes;
}

/** True when `path` is a regular file whose bytes still hash to `hash`. */
function isUnmodified(path: string, hash: string | undefined): boolean {
    if (hash === undefined) return false;
    try {
        return lstatSync(path).isFile() && computeContentHash(readFileSync(path)) === hash;
    } catch {
        return false;
    }
}

/**
 * Where `target` receives the main-agent file, or why it must not be written.
 * Install, install planning and update planning all resolve through here so they
 * cannot disagree about a destination.
 */
export function resolveMagentDestination(
    scope: InstructionScope,
    target: Target,
    runTargets: readonly Target[],
): { path: string; skipReason?: string } {
    const name = magentOutputFilename(target, { global: scope.global });
    if (!scope.global) return { path: join(scope.scopeRoot, name) };
    const path = join(magentGlobalDir(target, scope.homeRoot), name);
    if (target === 'hermes' && existsSync(path)) {
        const recorded = readReceiptHashes(scope, target).get(canonicalRoot(path));
        if (!isUnmodified(path, recorded)) {
            return {
                path,
                skipReason: `${path} was not written by this plugin or has been edited; remove it to install`,
            };
        }
    }
    if (target === 'grok') {
        // Grok also loads ~/.claude/CLAUDE.md, so a second copy would double the persona.
        const claudePath = join(magentGlobalDir('claude', scope.homeRoot), magentOutputFilename('claude'));
        const claudeInstalled =
            existsSync(claudePath) && readReceiptHashes(scope, 'claude').has(canonicalRoot(claudePath));
        if (runTargets.includes('claude') || claudeInstalled) {
            return { path, skipReason: `Grok already loads ${claudePath}` };
        }
    }
    return { path };
}

const INSTRUCTION_FILE_NAMES: ReadonlySet<string> = new Set(['CLAUDE.md', ...MAGENT_LAYER_FILES]);
const RULE_DIRS = ['rules', join('.claude', 'rules'), join('.agents', 'rules')];

/**
 * Instruction files an earlier install recorded for `target` that this run no longer writes.
 * `remove` holds files whose bytes still match the receipt; `edited` holds the rest, which stay.
 * Files another target's receipt still claims are left for that target's own install to retire.
 */
export function findStaleInstructionFiles(
    scope: InstructionScope,
    target: Target,
    args: { runTargets: readonly Target[]; plannedWrites: ReadonlySet<string>; personaSelected: boolean },
): { remove: string[]; edited: string[] } {
    const dirs = [scope.scopeRoot];
    if (scope.global) {
        dirs.push(magentGlobalDir(target, scope.homeRoot));
        // Read by nothing Antigravity documents; written by releases before ADR-046.
        if (target === 'antigravity-cli') dirs.push(join(scope.homeRoot, '.gemini', 'antigravity-cli'));
    }
    const personaDirs = new Set(dirs.map(canonicalRoot));
    const ruleDirs = new Set(dirs.flatMap((dir) => RULE_DIRS.map((rel) => canonicalRoot(join(dir, rel)))));
    const claimedElsewhere = new Set(
        TARGETS.filter((other) => !args.runTargets.includes(other)).flatMap((other) => [
            ...readReceiptHashes(scope, other).keys(),
        ]),
    );
    // Receipt keys are realpaths, planned paths keep symlinked tool dirs (~/.claude); compare like with like.
    const plannedWrites = new Set([...args.plannedWrites].map(canonicalRoot));
    const remove: string[] = [];
    const edited: string[] = [];
    for (const [path, hash] of readReceiptHashes(scope, target)) {
        const isPersona = personaDirs.has(dirname(path)) && INSTRUCTION_FILE_NAMES.has(basename(path));
        const isRule = ruleDirs.has(dirname(path)) && path.endsWith('.md');
        if (!isRule && !(isPersona && args.personaSelected)) continue;
        if (plannedWrites.has(path) || claimedElsewhere.has(path) || !existsSync(path)) continue;
        (isUnmodified(path, hash) ? remove : edited).push(path);
    }
    return { remove, edited };
}

/** Read existing Pi extension entrypoints, rejecting paths that escape the plugin. */
export function readDeclaredPiExtensions(pluginRoot: string): string[] {
    const manifestPath = join(pluginRoot, 'plugin.json');
    if (!existsSync(manifestPath)) return [];
    let declared: unknown;
    try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
        const extensions = parsed.extensions as Record<string, unknown> | undefined;
        declared = extensions?.pi;
    } catch {
        return [];
    }
    if (!Array.isArray(declared)) return [];
    return declared
        .filter((entry): entry is string => typeof entry === 'string')
        .filter((ext) => {
            if (isAbsolute(ext)) throw new Error(`Refusing absolute Pi extension path: ${ext}`);
            const path = resolve(pluginRoot, ext);
            assertSafeRootedPath(pluginRoot, path, 'scope');
            return existsSync(path) && lstatSync(path).isFile();
        });
}

function listRelativeFiles(baseDir: string, currentDir: string, acc: string[]): void {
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
        if (st.isDirectory()) listRelativeFiles(baseDir, full, acc);
        else if (st.isFile()) acc.push(relative(baseDir, full).split(sep).join('/'));
    }
}

function stagedSourceRoot(inputRoot: string | undefined, fallbackRoot: string): string {
    return inputRoot ? join(inputRoot, STAGING_DIR_NAME) : fallbackRoot;
}

/**
 * Plan every Superskill-owned local mutation path across `targets` before any writer runs.
 * Validates root containment and refuses symlink/special-file escapes up front, then partitions
 * targets into connected-component {@link InstallCommitUnit} groups so shared paths commit together
 * while disjoint targets keep independent commit boundaries.
 */
export function planInstallMutations(args: {
    plugin: string;
    pluginRoot: string;
    outputDir: string;
    targets: readonly Target[];
    targetInputRoots: ReadonlyMap<Target, string>;
    scopeRoot: string;
    homeRoot: string;
    options: InstallPlanOptions;
    configuredFeatures: ReadonlySet<MapFeature>;
    mapResult: InstallPlanMapResult;
    hooksBlockedByCliVersion: boolean;
    mappedSkillNames: ReadonlySet<string>;
}): PlannedInstallMutations {
    const {
        plugin,
        pluginRoot,
        outputDir,
        targets,
        targetInputRoots,
        scopeRoot,
        homeRoot,
        options,
        configuredFeatures,
        mapResult,
        hooksBlockedByCliVersion,
        mappedSkillNames,
    } = args;

    const instructionScope: InstructionScope = { plugin, global: options.global, scopeRoot, homeRoot };
    const byTarget = new Map<Target, PlanTransactionPathInput[]>();
    const targetPathSets = new Map<Target, Set<string>>();
    const allPlannedPaths = new Set<string>();
    let hasAnyHomePaths = false;

    for (const target of targets) {
        byTarget.set(target, []);
        targetPathSets.set(target, new Set());
    }

    const addPlanned = (
        target: Target,
        candidatePath: string,
        rootKind: TransactionRootKind,
        operation: 'write' | 'remove' | 'receipt',
        entryKind: 'file' | 'directory' = 'file',
    ): void => {
        const rootPath = rootKind === 'home' ? homeRoot : scopeRoot;
        const safe = assertSafeRootedPath(rootPath, candidatePath, rootKind);
        if (rootKind === 'home') hasAnyHomePaths = true;
        allPlannedPaths.add(safe.normalizedPath);
        targetPathSets.get(target)?.add(safe.normalizedPath);
        byTarget.get(target)?.push({
            path: safe.normalizedPath,
            rootKind,
            targets: [target],
            operation,
            entryKind,
        });
    };

    const skillFeatures: SkillWriterFeature[] = [];
    if (mapResult.skills + mapResult.commands + mapResult.subagents > 0) skillFeatures.push('skills');

    const hasOpencodeTarget = targets.includes('opencode');
    const selectedMagents = selectStagedMagents(outputDir, plugin, options.magent);
    const pluginRuleFiles = listRuleMarkdownFiles(join(pluginRoot, 'rules'));
    const canonicalHooks = hooksBlockedByCliVersion ? null : readCanonicalHooks(outputDir);

    for (const target of targets) {
        // 1. Prune paths on flattened skills destinations (--prune).
        if (options.prune && FLATTENED_TARGETS.has(target) && mappedSkillNames.size > 0) {
            const destDirs = new Set<string>();
            const reldir = options.global
                ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
                : TARGET_SKILLS_RELDIR[target];
            if (reldir) {
                const base = options.outputRoot ?? (options.global ? homeRoot : process.cwd());
                destDirs.add(resolve(base, reldir));
            }
            if (target === 'hermes') {
                destDirs.add(resolve(scopeRoot, '.hermes', 'skills'));
            }
            const prefix = `${plugin}-`;
            for (const destDir of destDirs) {
                if (!existsSync(destDir)) continue;
                const dirRootKind = resolveRootKindForDir(destDir, scopeRoot, homeRoot);
                for (const entry of readdirSync(destDir).sort()) {
                    if (!entry.startsWith(prefix)) continue;
                    const entryPath = join(destDir, entry);
                    const st = lstatSync(entryPath);
                    if (st.isSymbolicLink()) {
                        assertSafeRootedPath(dirRootKind === 'home' ? homeRoot : scopeRoot, entryPath, dirRootKind);
                        continue;
                    }
                    if (!st.isDirectory()) continue;
                    addPlanned(
                        target,
                        entryPath,
                        dirRootKind,
                        mappedSkillNames.has(entry) ? 'write' : 'remove',
                        'directory',
                    );
                }
            }
        }

        // 2. Skill/command writer paths (task 0193): one plan function drives planning and writing.
        if (SKILL_WRITER_TARGETS.has(target)) {
            const inputRoot = targetInputRoots.get(target) ?? outputDir;
            if (skillFeatures.length > 0) {
                const targetFeatures: SkillWriterFeature[] =
                    target === 'opencode' ? [...skillFeatures, 'commands'] : skillFeatures;
                const planned = planSkillWrites([target], targetFeatures, inputRoot, {
                    global: options.global,
                    outputRoot: options.outputRoot,
                    homeDir: homeRoot,
                });
                const rootKind = resolveRootKindForDir(planned.root, scopeRoot, homeRoot);
                for (const file of planned.files) {
                    addPlanned(target, file.path, rootKind, 'write', 'file');
                }
            }
            // MCP writer paths (task 0186): planned so the transaction covers the entry writer's
            // write and preserves a locally edited shared config's baseline hash.
            if (mapResult.mcp && MCP_WRITER_TARGETS.has(target)) {
                const candidates = mcpTargetPaths(target, options.global ? 'global' : 'project', {
                    home: homeRoot,
                    projectRoot: scopeRoot,
                });
                const plannedMcpPath = candidates[0];
                if (plannedMcpPath !== undefined) {
                    addPlanned(
                        target,
                        plannedMcpPath,
                        resolveRootKindForDir(dirname(plannedMcpPath), scopeRoot, homeRoot),
                        'write',
                        'file',
                    );
                }
            }
            if (
                canonicalHooks &&
                (target === 'codex' || target === 'antigravity-cli' || target === 'antigravity-ide')
            ) {
                const hookRoot = resolve(options.outputRoot ?? (options.global ? homeRoot : scopeRoot));
                const hooksPath =
                    target === 'codex' ? codexHooksPath(hookRoot) : antigravityHooksPath(hookRoot, options.global);
                let existingText: string | null = null;
                if (existsSync(hooksPath)) {
                    existingText = readFileSync(hooksPath, 'utf-8');
                }
                const build =
                    target === 'codex'
                        ? buildCodexHooksFile(existingText, canonicalHooks, plugin, hooksPath)
                        : buildAntigravityHooksFile(existingText, canonicalHooks, plugin, target, hooksPath);
                if (build.count > 0 || build.changed) {
                    addPlanned(
                        target,
                        hooksPath,
                        resolveRootKindForDir(hookRoot, scopeRoot, homeRoot),
                        'write',
                        'file',
                    );
                }
            }
        }

        // 2b. OpenCode 2.x native hook modules (task 0191): one generated module per declared hook,
        // planned in the live plugin dir, with the modules and legacy file the emitter removes, so a
        // rollback restores all of them.
        if (target === 'opencode' && canonicalHooks) {
            const opencodeLiveRoot = resolve(options.outputRoot ?? (options.global ? homeRoot : scopeRoot));
            const plannedHooks = planOpenCodeHookFiles(
                stagedSourceRoot(targetInputRoots.get(target), outputDir),
                opencodeLiveRoot,
                { global: options.global },
                plugin,
            );
            const rootKind = resolveRootKindForDir(opencodeLiveRoot, scopeRoot, homeRoot);
            const written = new Set(plannedHooks.files.map((file) => file.path));
            for (const path of written) addPlanned(target, path, rootKind, 'write', 'file');
            const removed = listOpenCodeHookModules(opencodePluginsDir(opencodeLiveRoot, options.global), plugin);
            if (mapResult.hooks) {
                const legacy = retireLegacyOpenCodeHookFile(opencodeLiveRoot, options.global, plugin, true);
                if (legacy.state === 'removed') removed.push(legacy.path);
            }
            for (const path of removed) {
                if (!written.has(path)) addPlanned(target, path, rootKind, 'remove', 'file');
            }
        }

        // 3. Hermes local paths (surrogate opencode skill output when opencode not requested + .hermes tree).
        if (target === 'hermes') {
            const opencodeInput = targetInputRoots.get('opencode') ?? outputDir;
            if (!hasOpencodeTarget) {
                if (skillFeatures.length > 0) {
                    const planned = planSkillWrites(['opencode'], [...skillFeatures, 'commands'], opencodeInput, {
                        global: options.global,
                        outputRoot: options.outputRoot,
                        homeDir: homeRoot,
                    });
                    const rootKind = resolveRootKindForDir(planned.root, scopeRoot, homeRoot);
                    for (const file of planned.files) {
                        addPlanned(target, file.path, rootKind, 'write', 'file');
                    }
                }
            }
            const stagedHermesSkills = join(stagedSourceRoot(targetInputRoots.get('opencode'), outputDir), 'skills');
            const relSkillFiles: string[] = [];
            listRelativeFiles(stagedHermesSkills, stagedHermesSkills, relSkillFiles);
            for (const rel of relSkillFiles) {
                addPlanned(target, join(scopeRoot, '.hermes', 'skills', ...rel.split('/')), 'scope', 'write', 'file');
            }
            if (canonicalHooks) {
                const applicable = applyHookTargetPolicy(canonicalHooks, 'hermes');
                const hookCount = Object.values(applicable.hooks ?? {}).reduce((sum, defs) => sum + defs.length, 0);
                const hooksPath = join(scopeRoot, '.hermes', 'hooks.json');
                if (hookCount > 0 || existsSync(hooksPath)) {
                    addPlanned(target, hooksPath, 'scope', 'write', 'file');
                }
            }
        }

        // 4. Pi local paths (extensions bundle, package reconciliation, native hooks, agents).
        if (target === 'pi') {
            const providedExtensions = readDeclaredPiExtensions(pluginRoot);
            const piPluginsDir = join(scopeRoot, '.pi', 'agent', 'plugins', plugin);
            const piSettingsPath = join(scopeRoot, '.pi', 'agent', 'settings.json');
            const piExtDir = piExtensionsDir(scopeRoot, options.global);
            const piShimHooksPath = options.global
                ? join(scopeRoot, '.pi', 'agent', 'hooks.json')
                : join(scopeRoot, '.pi', 'hooks.json');

            if (providedExtensions.length > 0) {
                addPlanned(target, piPluginsDir, 'scope', 'write', 'directory');
                addPlanned(target, piSettingsPath, 'scope', 'write', 'file');
                for (const mod of listPiHookModules(piExtDir, plugin)) {
                    addPlanned(target, mod, 'scope', 'remove', 'file');
                }
                if (existsSync(piShimHooksPath)) {
                    addPlanned(target, piShimHooksPath, 'scope', 'write', 'file');
                }
            } else {
                if (existsSync(piPluginsDir)) {
                    addPlanned(target, piPluginsDir, 'scope', 'remove', 'directory');
                    if (existsSync(piSettingsPath)) {
                        addPlanned(target, piSettingsPath, 'scope', 'write', 'file');
                    }
                }
                if (!hooksBlockedByCliVersion) {
                    for (const mod of listPiHookModules(piExtDir, plugin)) {
                        addPlanned(target, mod, 'scope', 'remove', 'file');
                    }
                    const preview = emitPiNativeHooks(
                        stagedSourceRoot(targetInputRoots.get('pi'), outputDir),
                        scopeRoot,
                        { dryRun: true, global: options.global },
                        plugin,
                    );
                    for (const file of preview.files) {
                        addPlanned(target, file, 'scope', 'write', 'file');
                    }
                    if (existsSync(piShimHooksPath)) {
                        addPlanned(target, piShimHooksPath, 'scope', 'write', 'file');
                    }
                }
            }

            const agentsDir = join(pluginRoot, 'agents');
            if (configuredFeatures.has('subagents') && existsSync(agentsDir)) {
                for (const entry of readdirSync(agentsDir).sort()) {
                    if (!entry.endsWith('.md')) continue;
                    const expectedName = `${plugin}-${entry.replace(/\.md$/, '')}`;
                    addPlanned(
                        target,
                        join(scopeRoot, '.pi', 'agent', 'agents', `${expectedName}.md`),
                        'scope',
                        'write',
                        'file',
                    );
                }
            }
        }

        // 5. Codex native agent dispatch.
        if (target === 'codex') {
            const agentsDir = join(pluginRoot, 'agents');
            if (configuredFeatures.has('subagents') && existsSync(agentsDir)) {
                for (const entry of readdirSync(agentsDir).sort()) {
                    if (!entry.endsWith('.md')) continue;
                    const expectedName = `${plugin}-${entry.replace(/\.md$/, '')}`;
                    addPlanned(
                        target,
                        join(scopeRoot, '.codex', 'agents', `${expectedName}.toml`),
                        'scope',
                        'write',
                        'file',
                    );
                }
            }
        }

        // 6. Magents (main-agent configs) — global mode can target homeRoot even with outputRoot.
        for (const magentDir of selectedMagents) {
            const sourceDir = join(outputDir, 'magents', magentDir);
            if (assembleMagentContent(sourceDir, target) === null) continue;
            const destination = resolveMagentDestination(instructionScope, target, targets);
            if (destination.skipReason !== undefined) continue;
            addPlanned(
                target,
                destination.path,
                resolveRootKindForDir(dirname(destination.path), scopeRoot, homeRoot),
                'write',
                'file',
            );
        }

        // 7. Plugin rules (plus legacy doubled global rule retirement).
        if (pluginRuleFiles.length > 0) {
            const rel = magentRulesRelDir(target, { global: options.global });
            if (rel) {
                const destRoot = options.global ? magentGlobalDir(target, homeRoot) : scopeRoot;
                const rootKind = resolveRootKindForDir(destRoot, scopeRoot, homeRoot);
                const rulesDest = join(destRoot, rel);
                for (const src of pluginRuleFiles) {
                    const name = basename(src);
                    addPlanned(target, join(rulesDest, name), rootKind, 'write', 'file');
                }
                if (options.global) {
                    const globalRoot = magentGlobalDir(target, homeRoot);
                    const projectRel = magentRulesRelDir(target);
                    if (globalRoot && projectRel) {
                        const legacyDir = join(globalRoot, projectRel);
                        if (resolve(legacyDir) !== resolve(rulesDest) && existsSync(legacyDir)) {
                            const legacyRootKind = resolveRootKindForDir(legacyDir, scopeRoot, homeRoot);
                            for (const src of pluginRuleFiles) {
                                const legacyPath = join(legacyDir, basename(src));
                                if (!existsSync(legacyPath)) continue;
                                try {
                                    if (
                                        lstatSync(legacyPath).isFile() &&
                                        readFileSync(legacyPath).equals(readFileSync(src))
                                    ) {
                                        addPlanned(target, legacyPath, legacyRootKind, 'remove', 'file');
                                    }
                                } catch {
                                    // Unreadable legacy copy is left untouched by retireDoubledGlobalRules.
                                }
                            }
                        }
                    }
                }
            }
        }

        // 8. Provenance receipt manifest.
        addPlanned(target, installManifestPath(scopeRoot, target, plugin), 'scope', 'receipt', 'file');
    }

    // 9. Shared plugin scripts (.agents/scripts/<plugin>/) owned jointly by all non-native targets.
    const nonNativeTargets = targets.filter((t) => !NATIVE_HOST_TARGETS.has(t));
    const stagedScripts = join(outputDir, 'scripts', plugin);
    const hasSharedScripts = nonNativeTargets.length > 0 && mapResult.scripts > 0 && existsSync(stagedScripts);
    if (hasSharedScripts) {
        const scriptDest = join(scopeRoot, '.agents', 'scripts', plugin);
        for (const target of nonNativeTargets) {
            addPlanned(target, scriptDest, 'scope', 'write', 'directory');
        }
    }

    // 10. Instruction files earlier installs recorded that no target in this run writes any more.
    const plannedWrites = new Set(allPlannedPaths);
    const staleInstructions = new Map<Target, { remove: string[]; edited: string[] }>();
    for (const target of targets) {
        const stale = findStaleInstructionFiles(instructionScope, target, {
            runTargets: targets,
            plannedWrites,
            personaSelected: selectedMagents.length > 0,
        });
        staleInstructions.set(target, stale);
        for (const path of stale.remove) {
            addPlanned(target, path, resolveRootKindForDir(dirname(path), scopeRoot, homeRoot), 'remove', 'file');
        }
    }

    // Build connected-component Commit Units over shared normalized local paths.
    const commitUnits = buildCommitUnits(targets, byTarget, targetPathSets, hasSharedScripts);

    return { byTarget, commitUnits, allPlannedPaths, hasAnyHomePaths, staleInstructions };
}

function pathsShareOwnership(pathsA: ReadonlySet<string>, pathsB: ReadonlySet<string>): boolean {
    for (const pathA of pathsA) {
        if (pathsB.has(pathA)) return true;
        for (const pathB of pathsB) {
            if (pathA.startsWith(`${pathB}${sep}`) || pathB.startsWith(`${pathA}${sep}`)) {
                return true;
            }
        }
    }
    return false;
}

function buildCommitUnits(
    targets: readonly Target[],
    byTarget: ReadonlyMap<Target, PlanTransactionPathInput[]>,
    targetPathSets: ReadonlyMap<Target, Set<string>>,
    hasSharedScripts: boolean,
): InstallCommitUnit[] {
    const visited = new Set<Target>();
    const units: InstallCommitUnit[] = [];

    for (const start of targets) {
        if (visited.has(start)) continue;
        const component: Target[] = [];
        const queue: Target[] = [start];
        visited.add(start);

        while (queue.length > 0) {
            const current = queue.shift() as Target;
            component.push(current);
            const currentPaths = targetPathSets.get(current) ?? new Set<string>();
            for (const candidate of targets) {
                if (visited.has(candidate)) continue;
                const candidatePaths = targetPathSets.get(candidate) ?? new Set<string>();
                if (pathsShareOwnership(currentPaths, candidatePaths)) {
                    visited.add(candidate);
                    queue.push(candidate);
                }
            }
        }

        // Preserve original target ordering inside each commit unit.
        const componentSet = new Set(component);
        const orderedTargets = targets.filter((t) => componentSet.has(t));
        const plannedPaths: PlanTransactionPathInput[] = [];
        let hasHomePaths = false;
        for (const target of orderedTargets) {
            for (const entry of byTarget.get(target) ?? []) {
                if (entry.rootKind === 'home') hasHomePaths = true;
                plannedPaths.push(entry);
            }
        }
        const ownsSharedScripts = hasSharedScripts && orderedTargets.some((t) => !NATIVE_HOST_TARGETS.has(t));
        units.push({
            targets: orderedTargets,
            plannedPaths,
            ownsSharedScripts,
            hasHomePaths,
        });
    }

    return units;
}

/**
 * Serialize cooperating plugin install mutations at the scope/shared-root boundary using the
 * existing {@link withSkillMutationGuard} primitive. Locks are acquired in deterministic sorted
 * order when both scope root and a distinct home root are mutated.
 */
export async function withInstallMutationGuards<T>(
    scopeRoot: string,
    homeRoot: string,
    includeHomeGuard: boolean,
    fn: () => Promise<T>,
): Promise<T> {
    const realScope = canonicalRoot(scopeRoot);
    const guardPaths = [join(realScope, '.superskill', 'install.guard')];
    if (includeHomeGuard) {
        const realHome = canonicalRoot(homeRoot);
        if (realHome !== realScope) {
            guardPaths.push(join(realHome, '.superskill', 'install.guard'));
        }
    }
    const sorted = [...new Set(guardPaths)].sort((a, b) => a.localeCompare(b));

    const runNested = (index: number): Promise<T> => {
        const guardPath = sorted[index];
        if (!guardPath) return fn();
        return withSkillMutationGuard(guardPath, () => runNested(index + 1));
    };
    return runNested(0);
}

/**
 * Snapshot observable files produced by a native host installer (`claude`, `omp`, `grok`)
 * under either `scopeRoot` (preferred when present) or `homeRoot`.
 */
export function snapshotObservableNativeFiles(
    candidateFiles: readonly string[],
    scopeRoot: string,
    homeRoot: string,
): ObservedNativeReceipt | undefined {
    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    const unique = new Set<string>();
    for (const file of candidateFiles) {
        const abs = resolve(file);
        if (!existsSync(abs)) continue;
        try {
            const st = lstatSync(abs);
            if (st.isSymbolicLink() || !st.isFile()) continue;
            unique.add(realpathSync(abs));
        } catch {
            // Skip unreadable entry.
        }
    }

    const inScope = [...unique].filter((abs) => isStrictDescendant(realScope, abs));
    if (inScope.length > 0) {
        const snap = snapshotFiles(realScope, inScope);
        return {
            observableRoot: 'scope',
            observableFiles: snap.files,
            absoluteFiles: inScope,
        };
    }

    const inHome = [...unique].filter((abs) => isStrictDescendant(realHome, abs));
    if (inHome.length > 0) {
        const snap = snapshotFiles(realHome, inHome);
        return {
            observableRoot: 'home',
            observableFiles: snap.files,
            absoluteFiles: inHome,
        };
    }

    return undefined;
}

/** True when two observable native file maps have identical relative paths and SHA-256 hashes. */
export function nativeFileMapsEqual(
    a: Record<string, string> | undefined,
    b: Record<string, string> | undefined,
): boolean {
    const keysA = Object.keys(a ?? {}).sort();
    const keysB = Object.keys(b ?? {}).sort();
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
        const key = keysA[i] as string;
        if (key !== keysB[i]) return false;
        if (a?.[key] !== b?.[key]) return false;
    }
    return true;
}

/** Reconstruct absolute paths from a reconciled {@link NativeDispatchRecord}. */
export function absoluteFilesFromNativeDispatch(
    dispatch: NativeDispatchRecord,
    scopeRoot: string,
    homeRoot: string,
): string[] {
    if (!dispatch.observableFiles || !dispatch.observableRoot) return [];
    const base = dispatch.observableRoot === 'home' ? canonicalRoot(homeRoot) : canonicalRoot(scopeRoot);
    return Object.keys(dispatch.observableFiles).map((rel) => join(base, ...rel.split('/')));
}

/**
 * Format accurate partial-outcome, rollback, and external native dispatch diagnostics
 * without ever claiming rollback of external host writes.
 */
export function formatInstallFailureDetails(args: {
    causeMessage: string;
    failedUnitTargets: readonly Target[];
    committedTargets: readonly Target[];
    rollback: DurableRollbackResult;
}): { diagnosticLines: string[]; combinedErrorMessage: string } {
    const lines: string[] = [];
    if (args.committedTargets.length > 0) {
        lines.push(
            `Partial install outcome: committed target(s): ${args.committedTargets.join(', ')}; ` +
                `failed target(s): ${args.failedUnitTargets.join(', ')}.`,
        );
    }
    if (args.rollback.failedPaths.length > 0) {
        const detail = args.rollback.failedPaths
            .map(
                (failure) =>
                    `${failure.path} (${failure.reason}${failure.backupPath ? `; backup: ${failure.backupPath}` : ''})`,
            )
            .join('; ');
        lines.push(`Local rollback incomplete for ${args.failedUnitTargets.join(', ')}: ${detail}`);
    } else if (args.rollback.restoredPaths.length > 0) {
        lines.push(
            `Restored ${args.rollback.restoredPaths.length} uncommitted local path(s) for ${args.failedUnitTargets.join(', ')}.`,
        );
    }
    for (const dispatch of args.rollback.nativeDispatches) {
        if (dispatch.status === 'completed') {
            lines.push(
                `Native target '${dispatch.target}': external dispatch completed (not rolled back; retry will reconcile).`,
            );
        } else if (dispatch.status === 'unknown' || dispatch.status === 'attempted') {
            lines.push(
                `Native target '${dispatch.target}': external dispatch state is unknown (not rolled back; inspect host before retrying).`,
            );
        } else {
            lines.push(
                `Native target '${dispatch.target}': external dispatch failed${dispatch.error ? ` (${dispatch.error})` : ''}.`,
            );
        }
    }
    if (args.rollback.retainedJournalPath) {
        lines.push(`Recovery journal retained at ${args.rollback.retainedJournalPath}.`);
    }

    const suffix = lines.length > 0 ? ` [${lines.join(' ')}]` : '';
    return {
        diagnosticLines: lines,
        combinedErrorMessage: `${args.causeMessage}${suffix}`,
    };
}
