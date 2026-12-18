import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
    ALL_MAP_FEATURES,
    adaptMagentForTarget,
    adaptSubagentToCodex,
    adaptSubagentToPi,
    assembleMagentContent,
    assertSafeRootedPath,
    CLAUDE_PACKAGE_FILES,
    compareTargetSnapshots,
    computeContentHash,
    type InstallChannel,
    type InstallManifestV1,
    type InstallProfile,
    type InstallSnapshot,
    isClaudeImportStyle,
    listRuleMarkdownFiles,
    type MapFeature,
    magentGlobalDir,
    magentOutputFilename,
    magentRulesRelDir,
    mapPluginToRulesync,
    normalizeInstallProfile,
    runRulesync,
    TARGET_GLOBAL_SKILLS_RELDIR,
    TARGET_SKILLS_RELDIR,
    TARGET_TO_RULESYNC,
    TARGET_TO_RULESYNC_HOOKS,
    type Target,
    type TargetComparisonResult,
    type TargetPathState,
    type TransactionRootKind,
} from '@gobing-ai/superskill-core';
import type { Feature } from 'rulesync';
import { compareSemver, isPluginOwnedPath, prepareTargetRulesyncInput } from './commands/install';
import { applyHookTargetPolicy, emitHermesHooks, readCanonicalHooks, writeHooksForTarget } from './hooks';
import {
    canonicalRoot,
    type PreservedPathRecord,
    resolveRootKindForDir,
    selectStagedMagents,
} from './install-transaction';
import { emitPiNativeHooks, piExtensionsDir, prunePiShimHooks } from './pi-hooks';
import { readScriptStamp, SCRIPT_STAMP_FILENAME, type ScriptStampV1, snapshotScriptRootFiles } from './script-stamp';

/** Rulesync-backed targets that emit via `runRulesync`. */
const RULESYNC_TARGETS: ReadonlySet<Target> = new Set([
    'codex',
    'pi',
    'opencode',
    'antigravity-cli',
    'antigravity-ide',
]);

/** Flattened skills targets whose skill directories can be pruned by `--prune`. */
const FLATTENED_TARGETS: ReadonlySet<Target> = new Set([
    'codex',
    'pi',
    'opencode',
    'antigravity-cli',
    'antigravity-ide',
    'hermes',
]);

/** Source category governing whether a shared config file's upstream input changed. */
export type SharedConfigSource = 'mcp' | 'hooks' | 'mcp-or-hooks' | 'pi-extensions';

/** One planned emitted file with its exact target bytes, hash, and root ownership. */
export interface PlannedEmittedFile {
    /** Canonical absolute destination path under `scopeRoot` or `homeRoot`. */
    normalizedPath: string;
    /** Whether this destination lives under `scopeRoot` or `homeRoot`. */
    rootKind: TransactionRootKind;
    /** Slash-normalized path relative to its owning root. */
    relativePath: string;
    /** Exact planned emitted bytes. */
    bytes: Buffer;
    /** SHA-256 hex digest of `bytes`. */
    hash: string;
    /** True for shared merge/config files treated conservatively on whole-file divergence. */
    isSharedConfig: boolean;
    /** Upstream input category for shared config files. */
    sharedConfigSource?: SharedConfigSource;
    /** Present when the live destination path fails root-containment / symlink checks. */
    unsafeReason?: string;
}

/** Flattened skills root that `--prune` would sweep for `<plugin>-*` orphans not in `mappedSkillNames`. */
export interface PruneScope {
    /** Canonical absolute destination skills directory. */
    destDir: string;
    /** Root kind owning `destDir`. */
    rootKind: TransactionRootKind;
    /** Plugin directory prefix (`<plugin>-`). */
    pluginPrefix: string;
    /** Skill directory names kept by this target's install profile. */
    mappedSkillNames: Set<string>;
}

/** Complete read-only planned emission set for one non-native target. */
export interface TargetEmissionPlan {
    target: Target;
    profile: InstallProfile;
    /** Canonical absolute path → planned emitted file. */
    files: Map<string, PlannedEmittedFile>;
    /** Mapped `<plugin>-*` skill directory names produced by the mapper. */
    mappedSkillNames: Set<string>;
    /** Flattened skills directories swept when `profile.prune` is enabled. */
    pruneScopes: PruneScope[];
    /** True when the plugin stages scripts into `.agents/scripts/<plugin>/`. */
    hasStagedScripts: boolean;
    /** True when canonical hooks were blocked by `minCliVersion`. */
    hooksBlockedByCliVersion: boolean;
}

/** Re-export for callers sharing preserved-path records between update planning and guarded install. */
export type { PreservedPathRecord };

/** Result of inspecting live owned files recorded in a manifest against disk state. */
export interface LiveOwnedDriftResult {
    localChangedPaths: string[];
    missingPaths: string[];
    unsafePaths: Map<string, string>;
}

/** Result of resolving an effective install profile from a modern or legacy manifest. */
export type ResolvedManifestProfile = { ok: true; profile: InstallProfile } | { ok: false; reason: string };

/** Full three-way B/L/N evaluation result for one target manifest. */
export interface TargetUpdateEvaluation {
    target: Target;
    profile: InstallProfile;
    comparison: TargetComparisonResult;
    /** Canonical absolute path → live SHA-256 hash (or `null` when absent) observed at check time. */
    expectedPreimages: Map<string, string | null>;
    /** Canonical absolute path → preserved local edit/deletion record. */
    preservedPaths: Map<string, PreservedPathRecord>;
    /** Canonical absolute paths owned by the prior receipt (`B !== null`). */
    ownedPaths: Set<string>;
    /** Planned emitted files keyed by canonical absolute path. */
    plannedFiles: Map<string, PlannedEmittedFile>;
    /** Display-path → canonical absolute path mapping for cross-target conflict checks. */
    displayToNormalized: Map<string, string>;
    /** Flattened skills directories swept when `profile.prune` is enabled. */
    pruneScopes: PruneScope[];
}

function utf8Sort(a: string, b: string): number {
    return Buffer.compare(Buffer.from(a, 'utf-8'), Buffer.from(b, 'utf-8'));
}

function listRelativeRegularFiles(baseDir: string, currentDir: string, acc: string[]): void {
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
        if (st.isDirectory()) listRelativeRegularFiles(baseDir, full, acc);
        else if (st.isFile()) acc.push(relative(baseDir, full).split(sep).join('/'));
    }
}

function readDeclaredPiExtensions(pluginRoot: string): string[] {
    const manifestPath = join(pluginRoot, 'plugin.json');
    if (!existsSync(manifestPath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
        const extensions = parsed.extensions as Record<string, unknown> | undefined;
        if (!Array.isArray(extensions?.pi)) return [];
        return (extensions.pi as unknown[])
            .filter((entry): entry is string => typeof entry === 'string')
            .filter((ext) => {
                try {
                    return lstatSync(join(pluginRoot, ext)).isFile();
                } catch {
                    return false;
                }
            });
    } catch {
        return [];
    }
}

function sharedConfigSourceForPath(relPath: string): SharedConfigSource | undefined {
    switch (relPath) {
        case '.codex/config.toml':
            return 'mcp-or-hooks';
        case 'opencode.json':
        case 'opencode.jsonc':
        case '.config/opencode/opencode.json':
        case '.config/opencode/opencode.jsonc':
        case '.agents/mcp_config.json':
        case '.gemini/config/mcp_config.json':
        case '.gemini/antigravity/mcp_config.json':
            return 'mcp';
        case '.codex/hooks.json':
        case '.opencode/plugins/rulesync-hooks.js':
        case '.config/opencode/plugins/rulesync-hooks.js':
        case '.agents/hooks.json':
        case '.gemini/config/hooks.json':
        case '.hermes/hooks.json':
        case '.pi/hooks.json':
        case '.pi/agent/hooks.json':
            return 'hooks';
        case '.pi/agent/settings.json':
            return 'pi-extensions';
        default:
            return undefined;
    }
}

function hasUpstreamCategoryChanged(
    source: SharedConfigSource,
    recordedUpstream: InstallSnapshot,
    currentUpstream: InstallSnapshot,
): boolean {
    const diffKeys = (keys: readonly string[]): boolean =>
        keys.some((key) => recordedUpstream.files[key] !== currentUpstream.files[key]);
    switch (source) {
        case 'mcp':
            return diffKeys(['mcp.json', 'mcp/mcp.json']);
        case 'hooks':
            return diffKeys(['hooks.json', 'hooks/hooks.json']);
        case 'mcp-or-hooks':
            return diffKeys(['mcp.json', 'mcp/mcp.json', 'hooks.json', 'hooks/hooks.json']);
        case 'pi-extensions':
            return diffKeys(['plugin.json']);
    }
}

function mapRulesyncProjectRelToLive(target: Target, projectRel: string, effectiveGlobal: boolean): string {
    if (!effectiveGlobal) return projectRel;
    if (target === 'opencode') {
        if (projectRel.startsWith('.opencode/skills/')) {
            return `.config/opencode/skills/${projectRel.slice('.opencode/skills/'.length)}`;
        }
        if (projectRel.startsWith('.opencode/commands/')) {
            return `.config/opencode/commands/${projectRel.slice('.opencode/commands/'.length)}`;
        }
        if (projectRel === '.opencode/plugins/rulesync-hooks.js') {
            return '.config/opencode/plugins/rulesync-hooks.js';
        }
        if (projectRel === 'opencode.jsonc' || projectRel === 'opencode.json') {
            return `.config/opencode/${projectRel}`;
        }
    }
    if (target === 'antigravity-cli') {
        if (projectRel.startsWith('.agents/skills/')) {
            return `.gemini/antigravity-cli/skills/${projectRel.slice('.agents/skills/'.length)}`;
        }
        if (projectRel === '.agents/mcp_config.json') return '.gemini/config/mcp_config.json';
        if (projectRel === '.agents/hooks.json') return '.gemini/config/hooks.json';
    }
    if (target === 'antigravity-ide') {
        if (projectRel.startsWith('.agents/skills/')) {
            return `.gemini/config/skills/${projectRel.slice('.agents/skills/'.length)}`;
        }
        if (projectRel === '.agents/mcp_config.json') return '.gemini/config/mcp_config.json';
        if (projectRel === '.agents/hooks.json') return '.gemini/config/hooks.json';
    }
    return projectRel;
}

function seedSharedConfigIntoScratch(
    target: Target,
    liveRoot: string,
    scratchRoot: string,
    effectiveGlobal: boolean,
): void {
    const pairs: Array<{ liveRel: string; scratchRel: string; repairEmptyJson?: boolean }> = [];
    if (target === 'codex' || target === 'pi') {
        pairs.push({ liveRel: '.codex/config.toml', scratchRel: '.codex/config.toml' });
        pairs.push({ liveRel: '.codex/hooks.json', scratchRel: '.codex/hooks.json' });
    } else if (target === 'opencode') {
        const base = effectiveGlobal ? '.config/opencode/' : '';
        pairs.push({ liveRel: `${base}opencode.jsonc`, scratchRel: 'opencode.jsonc' });
        pairs.push({ liveRel: `${base}opencode.json`, scratchRel: 'opencode.json' });
        pairs.push({
            liveRel: effectiveGlobal
                ? '.config/opencode/plugins/rulesync-hooks.js'
                : '.opencode/plugins/rulesync-hooks.js',
            scratchRel: '.opencode/plugins/rulesync-hooks.js',
        });
    } else if (target === 'antigravity-cli' || target === 'antigravity-ide') {
        pairs.push({
            liveRel: effectiveGlobal ? '.gemini/config/mcp_config.json' : '.agents/mcp_config.json',
            scratchRel: '.agents/mcp_config.json',
            repairEmptyJson: true,
        });
        pairs.push({
            liveRel: effectiveGlobal ? '.gemini/config/hooks.json' : '.agents/hooks.json',
            scratchRel: '.agents/hooks.json',
        });
    }
    for (const pair of pairs) {
        const livePath = join(liveRoot, ...pair.liveRel.split('/'));
        if (!existsSync(livePath)) continue;
        try {
            const st = lstatSync(livePath);
            if (st.isSymbolicLink() || !st.isFile()) continue;
            let bytes = readFileSync(livePath);
            if (pair.repairEmptyJson && bytes.toString('utf8').trim() === '') {
                bytes = Buffer.from('{}\n', 'utf8');
            }
            const dest = join(scratchRoot, ...pair.scratchRel.split('/'));
            mkdirSync(dirname(dest), { recursive: true });
            writeFileSync(dest, bytes);
        } catch {
            // Unreadable live config is caught during live preimage inspection.
        }
    }
}

/**
 * Inspect live owned files recorded in a provenance manifest against the current filesystem.
 * Resolves `manifest.installedRoot === 'home'` against `homeRoot` and otherwise `scopeRoot`,
 * rejecting symlinks, special files, and root escapes.
 */
export function inspectLiveOwnedDrift(
    manifest: InstallManifestV1,
    scopeRoot: string,
    homeRoot: string,
): LiveOwnedDriftResult {
    const rootKind: TransactionRootKind = manifest.installedRoot === 'home' ? 'home' : 'scope';
    const baseRoot = rootKind === 'home' ? canonicalRoot(homeRoot) : canonicalRoot(scopeRoot);
    const localChangedPaths: string[] = [];
    const missingPaths: string[] = [];
    const unsafePaths = new Map<string, string>();

    for (const rel of Object.keys(manifest.installed.files).sort(utf8Sort)) {
        const expectedHash = manifest.installed.files[rel];
        const candidate = join(baseRoot, ...rel.split('/'));
        let safePath: string;
        try {
            safePath = assertSafeRootedPath(baseRoot, candidate, rootKind).normalizedPath;
        } catch (err) {
            unsafePaths.set(rel, err instanceof Error ? err.message : String(err));
            continue;
        }
        if (!existsSync(safePath)) {
            missingPaths.push(rel);
            continue;
        }
        try {
            const st = lstatSync(safePath);
            if (st.isSymbolicLink() || !st.isFile()) {
                unsafePaths.set(rel, 'live path is not a regular file');
                continue;
            }
            const liveHash = computeContentHash(readFileSync(safePath));
            if (liveHash !== expectedHash) {
                localChangedPaths.push(rel);
            }
        } catch (err) {
            unsafePaths.set(rel, err instanceof Error ? err.message : String(err));
        }
    }

    return { localChangedPaths, missingPaths, unsafePaths };
}

function listDirMagents(pluginRoot: string): string[] {
    const magentsDir = join(pluginRoot, 'magents');
    if (!existsSync(magentsDir)) return [];
    try {
        return readdirSync(magentsDir)
            .filter((entry) => {
                try {
                    return lstatSync(join(magentsDir, entry)).isDirectory();
                } catch {
                    return false;
                }
            })
            .sort(utf8Sort);
    } catch {
        return [];
    }
}

function listSnapshotMagents(snapshot: InstallSnapshot): string[] {
    const names = new Set<string>();
    for (const rel of Object.keys(snapshot.files)) {
        const match = rel.match(/^magents\/([^/]+)\//);
        if (match?.[1]) names.add(match[1]);
    }
    return [...names].sort(utf8Sort);
}

function detectPluginClassesFromDisk(pluginRoot: string, target: Target): Set<MapFeature> {
    const classes = new Set<MapFeature>();
    const skillsDir = join(pluginRoot, 'skills');
    if (existsSync(skillsDir)) {
        for (const entry of readdirSync(skillsDir)) {
            if (entry.endsWith('.md') || existsSync(join(skillsDir, entry, 'SKILL.md'))) {
                classes.add('skills');
                break;
            }
        }
    }
    const commandsDir = join(pluginRoot, 'commands');
    if (existsSync(commandsDir) && readdirSync(commandsDir).some((entry) => entry.endsWith('.md'))) {
        classes.add('commands');
    }
    const agentsDir = join(pluginRoot, 'agents');
    if (existsSync(agentsDir) && readdirSync(agentsDir).some((entry) => entry.endsWith('.md'))) {
        classes.add('subagents');
    }
    if (existsSync(join(pluginRoot, 'hooks.json')) || existsSync(join(pluginRoot, 'hooks', 'hooks.json'))) {
        if (TARGET_TO_RULESYNC_HOOKS[target] || target === 'pi' || target === 'hermes') {
            classes.add('hooks');
        }
    }
    if (existsSync(join(pluginRoot, 'mcp.json')) || existsSync(join(pluginRoot, 'mcp', 'mcp.json'))) {
        if (RULESYNC_TARGETS.has(target)) {
            classes.add('mcp');
        }
    }
    return classes;
}

function detectPluginClassesFromSnapshot(snapshot: InstallSnapshot, target: Target): Set<MapFeature> {
    const classes = new Set<MapFeature>();
    for (const rel of Object.keys(snapshot.files)) {
        if (/^skills\/[^/]+\.md$/.test(rel) || /^skills\/[^/]+\/SKILL\.md$/.test(rel)) classes.add('skills');
        else if (/^commands\/[^/]+\.md$/.test(rel)) classes.add('commands');
        else if (/^agents\/[^/]+\.md$/.test(rel)) classes.add('subagents');
        else if (rel === 'hooks.json' || rel === 'hooks/hooks.json') {
            if (TARGET_TO_RULESYNC_HOOKS[target] || target === 'pi' || target === 'hermes') classes.add('hooks');
        } else if (rel === 'mcp.json' || rel === 'mcp/mcp.json') {
            if (RULESYNC_TARGETS.has(target)) classes.add('mcp');
        }
    }
    return classes;
}

function extractEntityNamesFromSnapshot(snapshot: InstallSnapshot, dir: 'skills' | 'commands' | 'agents'): string[] {
    const names = new Set<string>();
    for (const rel of Object.keys(snapshot.files)) {
        if (dir === 'skills') {
            const flat = rel.match(/^skills\/([^/]+)\.md$/);
            if (flat?.[1]) names.add(flat[1]);
            const nested = rel.match(/^skills\/([^/]+)\/SKILL\.md$/);
            if (nested?.[1]) names.add(nested[1]);
        } else if (dir === 'commands') {
            const m = rel.match(/^commands\/([^/]+)\.md$/);
            if (m?.[1]) names.add(m[1]);
        } else {
            const m = rel.match(/^agents\/([^/]+)\.md$/);
            if (m?.[1]) names.add(m[1]);
        }
    }
    return [...names].sort(utf8Sort);
}

function installedHasClass(
    manifest: InstallManifestV1,
    target: Target,
    feature: MapFeature,
    useGlobalLayout: boolean,
): boolean {
    const installedKeys = Object.keys(manifest.installed.files);
    const skillsRel = useGlobalLayout
        ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
        : TARGET_SKILLS_RELDIR[target];
    const hasPrefixedSkill = (entityNames: string[]): boolean => {
        if (entityNames.length === 0) return false;
        const skillBases = target === 'hermes' ? ['.hermes/skills'] : skillsRel ? [skillsRel] : [];
        return entityNames.some((entity) =>
            skillBases.some((base) => installedKeys.includes(`${base}/${manifest.plugin}-${entity}/SKILL.md`)),
        );
    };
    switch (feature) {
        case 'skills': {
            const names = extractEntityNamesFromSnapshot(manifest.upstream, 'skills');
            return hasPrefixedSkill(names);
        }
        case 'commands': {
            const names = extractEntityNamesFromSnapshot(manifest.upstream, 'commands');
            if (hasPrefixedSkill(names)) return true;
            if (target === 'opencode') {
                const cmdBase = useGlobalLayout ? '.config/opencode/commands' : '.opencode/commands';
                return names.some((entity) => installedKeys.includes(`${cmdBase}/${manifest.plugin}-${entity}.md`));
            }
            return false;
        }
        case 'subagents': {
            const names = extractEntityNamesFromSnapshot(manifest.upstream, 'agents');
            if (hasPrefixedSkill(names)) return true;
            if (target === 'codex') {
                return names.some((entity) =>
                    installedKeys.includes(`.codex/agents/${manifest.plugin}-${entity}.toml`),
                );
            }
            if (target === 'pi') {
                return names.some((entity) =>
                    installedKeys.includes(`.pi/agent/agents/${manifest.plugin}-${entity}.md`),
                );
            }
            return false;
        }
        case 'hooks': {
            return installedKeys.some(
                (key) =>
                    key === '.codex/hooks.json' ||
                    key === '.opencode/plugins/rulesync-hooks.js' ||
                    key === '.config/opencode/plugins/rulesync-hooks.js' ||
                    key === '.agents/hooks.json' ||
                    key === '.gemini/config/hooks.json' ||
                    key === '.hermes/hooks.json' ||
                    key.startsWith(`.pi/agent/plugins/${manifest.plugin}/`) ||
                    key.startsWith(`.pi/agent/extensions/${manifest.plugin}-`) ||
                    key.startsWith(`.pi/extensions/${manifest.plugin}-`),
            );
        }
        case 'mcp': {
            return installedKeys.some(
                (key) =>
                    key === '.codex/config.toml' ||
                    key === 'opencode.json' ||
                    key === 'opencode.jsonc' ||
                    key === '.config/opencode/opencode.json' ||
                    key === '.config/opencode/opencode.jsonc' ||
                    key === '.agents/mcp_config.json' ||
                    key === '.gemini/config/mcp_config.json',
            );
        }
    }
}

/**
 * Resolve the effective {@link InstallProfile} for a target manifest.
 * Modern receipts replay their recorded `installProfile` verbatim; legacy receipts without
 * `installProfile` preserve prior behavior only when original magent and artifact-filter
 * choices are provably unambiguous, and otherwise return explicit path-specific reinstall
 * guidance rather than guessing.
 */
export function resolveEffectiveManifestProfile(args: {
    manifest: InstallManifestV1;
    manifestPath: string;
    pluginRoot: string;
    target: Target;
    global: boolean;
    scopeRoot: string;
    homeRoot: string;
    outputRoot?: string;
    configFeatures?: readonly MapFeature[];
}): ResolvedManifestProfile {
    const { manifest, manifestPath, pluginRoot, target, global, scopeRoot, homeRoot, outputRoot, configFeatures } =
        args;
    if (manifest.installProfile !== undefined) {
        return { ok: true, profile: normalizeInstallProfile(manifest.installProfile) };
    }

    const scopeFlag = global ? '' : ' --no-global';
    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    const manifestBase = manifest.installedRoot === 'home' ? realHome : realScope;
    const useGlobalLayout = global && outputRoot === undefined;

    // 1. Magent unambiguity check.
    const upstreamMagents = listDirMagents(pluginRoot);
    const recordedMagents = listSnapshotMagents(manifest.upstream);
    const magentDestDir = global ? (magentGlobalDir(target, realHome) ?? realScope) : realScope;
    const magentOutName = magentOutputFilename(target);
    const magentAbs = join(magentDestDir, magentOutName);
    const magentRel = relative(manifestBase, magentAbs).split(sep).join('/');
    const hadInstalledMagent =
        Object.hasOwn(manifest.installed.files, magentRel) ||
        Object.keys(manifest.installed.files).some((rel) => basename(rel) === magentOutName);

    let resolvedMagent: string | null = null;
    if (upstreamMagents.length >= 2) {
        if (hadInstalledMagent) {
            return {
                ok: false,
                reason:
                    `legacy receipt at ${manifestPath} installed ${magentOutName} without recording installProfile ` +
                    `while plugin '${manifest.plugin}' ships multiple magents (${upstreamMagents.join(', ')}) — ` +
                    `reinstall explicitly: superskill install ${manifest.plugin} --targets ${target} --magent <name>${scopeFlag}`,
            };
        }
        resolvedMagent = null;
    } else if (upstreamMagents.length === 1) {
        if (hadInstalledMagent) {
            resolvedMagent = upstreamMagents[0] ?? null;
        } else if (recordedMagents.length === 0 || recordedMagents.length >= 2) {
            resolvedMagent = null;
        } else {
            return {
                ok: false,
                reason:
                    `legacy receipt at ${manifestPath} omits ${magentOutName} without recording installProfile ` +
                    `while plugin '${manifest.plugin}' ships magent '${upstreamMagents[0]}' — ` +
                    `reinstall explicitly: superskill install ${manifest.plugin} --targets ${target}${scopeFlag}`,
            };
        }
    } else if (hadInstalledMagent) {
        return {
            ok: false,
            reason:
                `legacy receipt at ${manifestPath} recorded ${magentOutName} without installProfile ` +
                `and upstream no longer ships a magent package — ` +
                `reinstall explicitly: superskill install ${manifest.plugin} --targets ${target}${scopeFlag}`,
        };
    }

    // 2. Artifact-filter unambiguity check.
    const upstreamClasses = detectPluginClassesFromDisk(pluginRoot, target);
    const recordedClasses = detectPluginClassesFromSnapshot(manifest.upstream, target);

    if (recordedClasses.size >= 2) {
        const missingInstalledClasses = [...recordedClasses]
            .filter((feature) => !installedHasClass(manifest, target, feature, useGlobalLayout))
            .sort(utf8Sort);
        if (missingInstalledClasses.length > 0) {
            return {
                ok: false,
                reason:
                    `legacy receipt at ${manifestPath} has no installProfile and lacks installed outputs for ` +
                    `artifact class(es) [${missingInstalledClasses.join(', ')}] — ` +
                    `reinstall explicitly: superskill install ${manifest.plugin} --targets ${target}${scopeFlag}`,
            };
        }
    }

    const addedUpstreamClasses = [...upstreamClasses].filter((feature) => !recordedClasses.has(feature)).sort(utf8Sort);
    if (recordedClasses.size >= 1 && addedUpstreamClasses.length > 0) {
        return {
            ok: false,
            reason:
                `legacy receipt at ${manifestPath} has no installProfile while upstream introduced new artifact ` +
                `class(es) [${addedUpstreamClasses.join(', ')}] — ` +
                `reinstall explicitly: superskill install ${manifest.plugin} --targets ${target}${scopeFlag}`,
        };
    }

    if (configFeatures && configFeatures.length > 0) {
        const enabledConfig = new Set<MapFeature>(configFeatures);
        const excludedByConfig = [...upstreamClasses].filter((feature) => !enabledConfig.has(feature)).sort(utf8Sort);
        if (excludedByConfig.length > 0) {
            return {
                ok: false,
                reason:
                    `legacy receipt at ${manifestPath} has no installProfile while superskill.jsonc excludes ` +
                    `artifact class(es) [${excludedByConfig.join(', ')}] — ` +
                    `reinstall explicitly: superskill install ${manifest.plugin} --targets ${target}${scopeFlag}`,
            };
        }
    }

    return {
        ok: true,
        profile: {
            features: [...ALL_MAP_FEATURES],
            magent: resolvedMagent,
            prune: false,
        },
    };
}

/**
 * Compute exact planned emitted files for one non-native target inside a private staging
 * directory without mutating any live target directory.
 */
export async function planTargetEmittedFiles(args: {
    plugin: string;
    pluginRoot: string;
    target: Target;
    profile: InstallProfile;
    global: boolean;
    scopeRoot: string;
    homeRoot: string;
    outputRoot?: string;
    resolution: {
        channel: InstallChannel;
        upstreamVersion: string;
        marketplaceLocator?: string;
    };
    resolvedRef?: string;
    manifestInstalledAt: string;
    manifestSuperskillVersion: string;
    cliVersion: string;
    /** When true and `target === 'hermes'`, omit surrogate `opencode` rulesync outputs (because `opencode` is updated in the same run). */
    suppressHermesSurrogateOpencode?: boolean;
}): Promise<TargetEmissionPlan> {
    const {
        plugin,
        pluginRoot,
        target,
        profile,
        global,
        scopeRoot,
        homeRoot,
        outputRoot,
        resolution,
        resolvedRef,
        manifestInstalledAt,
        manifestSuperskillVersion,
        cliVersion,
        suppressHermesSurrogateOpencode,
    } = args;

    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    const effectiveGlobal = outputRoot ? false : global;
    const configuredFeatures = new Set<MapFeature>(profile.features);
    const files = new Map<string, PlannedEmittedFile>();

    const recordFile = (
        candidateAbs: string,
        rootKind: TransactionRootKind,
        bytes: Buffer,
        options: { isSharedConfig?: boolean; sharedConfigSource?: SharedConfigSource } = {},
    ): void => {
        const rootPath = rootKind === 'home' ? realHome : realScope;
        let normalizedPath: string;
        let relativePath: string;
        let unsafeReason: string | undefined;
        try {
            const safe = assertSafeRootedPath(rootPath, candidateAbs, rootKind);
            normalizedPath = safe.normalizedPath;
            relativePath = safe.relativePath;
        } catch (err) {
            const rel = relative(rootPath, resolve(candidateAbs));
            if (rel === '' || rel.startsWith('..')) {
                throw err;
            }
            relativePath = rel.split(sep).join('/');
            normalizedPath = join(rootPath, ...relativePath.split('/'));
            unsafeReason = err instanceof Error ? err.message : String(err);
        }
        const inferredSource = options.sharedConfigSource ?? sharedConfigSourceForPath(relativePath);
        files.set(normalizedPath, {
            normalizedPath,
            rootKind,
            relativePath,
            bytes,
            hash: computeContentHash(bytes),
            isSharedConfig: options.isSharedConfig ?? inferredSource !== undefined,
            ...(inferredSource !== undefined ? { sharedConfigSource: inferredSource } : {}),
            ...(unsafeReason !== undefined ? { unsafeReason } : {}),
        });
    };

    const stageParent = mkdtempSync(join(tmpdir(), 'superskill-update-plan-'));
    try {
        const outputDir = join(stageParent, '.rulesync');
        const mapResult = mapPluginToRulesync(pluginRoot, plugin, outputDir, { features: profile.features });

        const mappedSkillNames = new Set<string>();
        const skillsStaging = join(outputDir, 'skills');
        if (existsSync(skillsStaging)) {
            const prefix = `${plugin}-`;
            for (const entry of readdirSync(skillsStaging)) {
                if (entry.startsWith(prefix)) {
                    try {
                        if (lstatSync(join(skillsStaging, entry)).isDirectory()) mappedSkillNames.add(entry);
                    } catch {
                        // skip
                    }
                }
            }
        }

        let hooksBlockedByCliVersion = false;
        if (mapResult.hooks) {
            const canonicalHooks = readCanonicalHooks(outputDir);
            const floor = canonicalHooks?.minCliVersion;
            if (floor && compareSemver(cliVersion, floor) < 0) {
                hooksBlockedByCliVersion = true;
            }
        }

        const rulesyncFeatures: Array<'skills' | 'mcp'> = [];
        if (mapResult.skills + mapResult.commands + mapResult.subagents > 0) rulesyncFeatures.push('skills');
        if (mapResult.mcp) rulesyncFeatures.push('mcp');

        const planRulesyncEmission = async (rulesyncTarget: Target): Promise<void> => {
            const targetInputRoot = prepareTargetRulesyncInput(outputDir, rulesyncTarget, plugin);
            const scratchRoot = join(stageParent, 'scratch', rulesyncTarget);
            mkdirSync(scratchRoot, { recursive: true });
            const liveRulesyncRoot = outputRoot ? canonicalRoot(outputRoot) : global ? realHome : realScope;
            const rulesyncRootKind = resolveRootKindForDir(liveRulesyncRoot, realScope, realHome);
            seedSharedConfigIntoScratch(rulesyncTarget, liveRulesyncRoot, scratchRoot, effectiveGlobal);

            if (rulesyncFeatures.length > 0) {
                const targetFeatures: Feature[] =
                    rulesyncTarget === 'opencode' ? [...rulesyncFeatures, 'commands'] : rulesyncFeatures;
                await runRulesync([rulesyncTarget], targetFeatures, targetInputRoot, {
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: scratchRoot,
                });
            }
            if (mapResult.hooks && !hooksBlockedByCliVersion && TARGET_TO_RULESYNC_HOOKS[rulesyncTarget]) {
                const canonicalHooks = readCanonicalHooks(outputDir);
                const applicable = canonicalHooks ? applyHookTargetPolicy(canonicalHooks, rulesyncTarget) : null;
                if (applicable && Object.keys(applicable.hooks ?? {}).length > 0) {
                    const rulesyncDir = join(targetInputRoot, '.rulesync');
                    writeHooksForTarget(rulesyncDir, rulesyncTarget);
                    await runRulesync([rulesyncTarget], ['hooks'], targetInputRoot, {
                        global: false,
                        dryRun: false,
                        verbose: false,
                        outputRoot: scratchRoot,
                        targetMap: TARGET_TO_RULESYNC_HOOKS,
                    });
                }
            }

            const producedRels: string[] = [];
            listRelativeRegularFiles(scratchRoot, scratchRoot, producedRels);
            for (const projectRel of producedRels) {
                const liveRel = mapRulesyncProjectRelToLive(rulesyncTarget, projectRel, effectiveGlobal);
                // Ignore seeded shared configs that rulesync did not actually plan to touch.
                const sharedSource = sharedConfigSourceForPath(liveRel);
                if (sharedSource !== undefined) {
                    const wantsMcp =
                        rulesyncFeatures.includes('mcp') && TARGET_TO_RULESYNC[rulesyncTarget] !== undefined;
                    const wantsHooks =
                        mapResult.hooks &&
                        !hooksBlockedByCliVersion &&
                        TARGET_TO_RULESYNC_HOOKS[rulesyncTarget] !== undefined;
                    const needed =
                        (sharedSource === 'mcp' && wantsMcp) ||
                        (sharedSource === 'hooks' && wantsHooks) ||
                        (sharedSource === 'mcp-or-hooks' && (wantsMcp || wantsHooks));
                    if (!needed) continue;
                }
                const bytes = readFileSync(join(scratchRoot, ...projectRel.split('/')));
                recordFile(join(liveRulesyncRoot, ...liveRel.split('/')), rulesyncRootKind, bytes);
            }
        };

        // 1. Rulesync-backed targets.
        if (RULESYNC_TARGETS.has(target)) {
            await planRulesyncEmission(target);
        }

        // 2. Hermes skills + hooks (+ surrogate opencode rulesync when opencode is not updated alongside hermes).
        if (target === 'hermes') {
            if (!suppressHermesSurrogateOpencode) {
                await planRulesyncEmission('opencode');
            }
            const opencodeInput = prepareTargetRulesyncInput(outputDir, 'opencode', plugin);
            const skillsSrc = join(opencodeInput, '.rulesync', 'skills');
            const rels: string[] = [];
            listRelativeRegularFiles(skillsSrc, skillsSrc, rels);
            for (const rel of rels) {
                const srcFile = join(skillsSrc, ...rel.split('/'));
                const destFile = join(realScope, '.hermes', 'skills', ...rel.split('/'));
                if (!isPluginOwnedPath(destFile, plugin, join(realScope, '.hermes', 'skills'))) continue;
                recordFile(destFile, 'scope', readFileSync(srcFile));
            }
            if (!hooksBlockedByCliVersion) {
                const scratchRoot = join(stageParent, 'scratch', 'hermes');
                mkdirSync(scratchRoot, { recursive: true });
                const liveHooks = join(realScope, '.hermes', 'hooks.json');
                if (existsSync(liveHooks)) {
                    try {
                        if (lstatSync(liveHooks).isFile()) {
                            mkdirSync(join(scratchRoot, '.hermes'), { recursive: true });
                            writeFileSync(join(scratchRoot, '.hermes', 'hooks.json'), readFileSync(liveHooks));
                        }
                    } catch {
                        // Caught during live inspection.
                    }
                }
                const hookRes = emitHermesHooks(
                    join(opencodeInput, '.rulesync'),
                    scratchRoot,
                    { dryRun: false, global },
                    plugin,
                );
                if (hookRes.path && existsSync(hookRes.path)) {
                    recordFile(join(realScope, '.hermes', 'hooks.json'), 'scope', readFileSync(hookRes.path), {
                        isSharedConfig: true,
                        sharedConfigSource: 'hooks',
                    });
                }
            }
        }

        // 3. Pi extensions, settings.json, shim hooks cleanup, native hooks, and native agents.
        if (target === 'pi') {
            const providedExtensions = readDeclaredPiExtensions(pluginRoot);
            const piPluginsDir = join(realScope, '.pi', 'agent', 'plugins', plugin);
            const piSettingsPath = join(realScope, '.pi', 'agent', 'settings.json');
            const piShimHooksRel = global ? '.pi/agent/hooks.json' : '.pi/hooks.json';
            const piShimHooksPath = join(realScope, ...piShimHooksRel.split('/'));

            const planPiShimHooksCleanup = (): void => {
                if (!existsSync(piShimHooksPath)) return;
                try {
                    const st = lstatSync(piShimHooksPath);
                    if (st.isSymbolicLink() || !st.isFile()) return;
                    const scratchShim = join(stageParent, 'scratch', 'pi-shim');
                    const scratchShimPath = join(scratchShim, ...piShimHooksRel.split('/'));
                    mkdirSync(dirname(scratchShimPath), { recursive: true });
                    writeFileSync(scratchShimPath, readFileSync(piShimHooksPath));
                    prunePiShimHooks(scratchShim, global, plugin);
                    if (existsSync(scratchShimPath)) {
                        recordFile(piShimHooksPath, 'scope', readFileSync(scratchShimPath), {
                            isSharedConfig: true,
                            sharedConfigSource: 'hooks',
                        });
                    }
                } catch {
                    // Caught during live inspection.
                }
            };

            if (providedExtensions.length > 0) {
                const scratchPiPluginsDir = join(stageParent, 'scratch', 'pi-plugins', plugin);
                mkdirSync(scratchPiPluginsDir, { recursive: true });
                for (const ext of providedExtensions) {
                    const source = join(pluginRoot, ext);
                    const result = await Bun.build({
                        entrypoints: [source],
                        target: 'bun',
                        format: 'esm',
                        outdir: scratchPiPluginsDir,
                        naming: '[name].ts',
                        external: ['@earendil-works/pi-coding-agent'],
                    });
                    if (!result.success) {
                        const logs = result.logs.map(String).join('\n');
                        throw new Error(`Failed to plan Pi extension ${ext}${logs ? `:\n${logs}` : ''}`);
                    }
                }
                const desiredBasenames = providedExtensions.map((ext) => basename(ext));
                const pkgJson = {
                    name: plugin,
                    version: '0.1.0',
                    private: true,
                    pi: { extensions: desiredBasenames.map((name) => `./${name}`) },
                };
                writeFileSync(join(scratchPiPluginsDir, 'package.json'), `${JSON.stringify(pkgJson, null, 2)}\n`);
                const rels: string[] = [];
                listRelativeRegularFiles(scratchPiPluginsDir, scratchPiPluginsDir, rels);
                for (const rel of rels) {
                    const bytes = readFileSync(join(scratchPiPluginsDir, ...rel.split('/')));
                    recordFile(join(piPluginsDir, ...rel.split('/')), 'scope', bytes);
                }

                // Plan `.pi/agent/settings.json` mirroring install.ts:1682-1695.
                const piAgentDir = join(realScope, '.pi', 'agent');
                const packageRef = relative(piAgentDir, piPluginsDir);
                let settingsBytes: Buffer | undefined;
                if (existsSync(piSettingsPath)) {
                    try {
                        const st = lstatSync(piSettingsPath);
                        if (!st.isSymbolicLink() && st.isFile()) {
                            const rawLive = readFileSync(piSettingsPath);
                            const existing = JSON.parse(rawLive.toString('utf-8')) as Record<string, unknown>;
                            const packages = Array.isArray(existing.packages)
                                ? [...(existing.packages as string[])]
                                : [];
                            if (packages.includes(packageRef)) {
                                settingsBytes = rawLive;
                            } else {
                                packages.push(packageRef);
                                existing.packages = packages;
                                settingsBytes = Buffer.from(`${JSON.stringify(existing, null, 2)}\n`, 'utf-8');
                            }
                        }
                    } catch {
                        // Unparseable settings.json is left untouched by install.ts (non-fatal).
                    }
                } else {
                    settingsBytes = Buffer.from(`${JSON.stringify({ packages: [packageRef] }, null, 2)}\n`, 'utf-8');
                }
                if (settingsBytes !== undefined) {
                    recordFile(piSettingsPath, 'scope', settingsBytes, {
                        isSharedConfig: true,
                        sharedConfigSource: 'pi-extensions',
                    });
                }
                planPiShimHooksCleanup();
            } else if (!hooksBlockedByCliVersion) {
                const targetInputRoot = prepareTargetRulesyncInput(outputDir, 'pi', plugin);
                const scratchPi = join(stageParent, 'scratch', 'pi-hooks');
                mkdirSync(scratchPi, { recursive: true });
                const hookResult = emitPiNativeHooks(
                    join(targetInputRoot, '.rulesync'),
                    scratchPi,
                    { dryRun: false, global },
                    plugin,
                );
                for (const emittedFile of hookResult.files) {
                    const rel = relative(scratchPi, emittedFile).split(sep).join('/');
                    recordFile(join(realScope, ...rel.split('/')), 'scope', readFileSync(emittedFile));
                }
                if (existsSync(piPluginsDir) && existsSync(piSettingsPath)) {
                    try {
                        const st = lstatSync(piSettingsPath);
                        if (!st.isSymbolicLink() && st.isFile()) {
                            const rawLive = readFileSync(piSettingsPath);
                            const existing = JSON.parse(rawLive.toString('utf-8')) as Record<string, unknown>;
                            const piAgentDir = join(realScope, '.pi', 'agent');
                            const packageRef = relative(piAgentDir, piPluginsDir).replace(/\\/g, '/');
                            if (Array.isArray(existing.packages)) {
                                const next = existing.packages.filter((entry) => {
                                    if (typeof entry !== 'string') return true;
                                    const norm = entry.replace(/\\/g, '/').replace(/\/+$/, '');
                                    return norm !== packageRef && norm !== `./${packageRef}`;
                                });
                                if (JSON.stringify(next) !== JSON.stringify(existing.packages)) {
                                    existing.packages = next;
                                    recordFile(
                                        piSettingsPath,
                                        'scope',
                                        Buffer.from(`${JSON.stringify(existing, null, 2)}\n`, 'utf-8'),
                                        { isSharedConfig: true, sharedConfigSource: 'pi-extensions' },
                                    );
                                } else {
                                    recordFile(piSettingsPath, 'scope', rawLive, {
                                        isSharedConfig: true,
                                        sharedConfigSource: 'pi-extensions',
                                    });
                                }
                            }
                        }
                    } catch {
                        // Unparseable settings.json left untouched.
                    }
                }
                planPiShimHooksCleanup();
            }

            const agentsDir = join(pluginRoot, 'agents');
            if (configuredFeatures.has('subagents') && existsSync(agentsDir)) {
                for (const entry of readdirSync(agentsDir).sort()) {
                    if (!entry.endsWith('.md')) continue;
                    const agentName = entry.replace(/\.md$/, '');
                    const expectedName = `${plugin}-${agentName}`;
                    const source = readFileSync(join(agentsDir, entry), 'utf-8');
                    const skillExists = (bare: string) => existsSync(join(pluginRoot, 'skills', bare));
                    const adapted = adaptSubagentToPi(source, expectedName, plugin, skillExists);
                    recordFile(
                        join(realScope, '.pi', 'agent', 'agents', `${expectedName}.md`),
                        'scope',
                        Buffer.from(adapted, 'utf-8'),
                    );
                }
            }
        }

        // 4. Codex native agents.
        if (target === 'codex') {
            const agentsDir = join(pluginRoot, 'agents');
            if (configuredFeatures.has('subagents') && existsSync(agentsDir)) {
                for (const entry of readdirSync(agentsDir).sort()) {
                    if (!entry.endsWith('.md')) continue;
                    const agentName = entry.replace(/\.md$/, '');
                    const expectedName = `${plugin}-${agentName}`;
                    const source = readFileSync(join(agentsDir, entry), 'utf-8');
                    const adapted = adaptSubagentToCodex(source, expectedName, plugin);
                    recordFile(
                        join(realScope, '.codex', 'agents', `${expectedName}.toml`),
                        'scope',
                        Buffer.from(adapted, 'utf-8'),
                    );
                }
            }
        }

        // 5. Magents (strictly obeying profile.magent — null suppresses all magents).
        if (profile.magent !== null) {
            const selectedMagents = selectStagedMagents(outputDir, plugin, profile.magent);
            if (selectedMagents.length === 0) {
                throw new Error(
                    `Recorded magent '${profile.magent}' for plugin '${plugin}' is no longer present upstream`,
                );
            }
            for (const magentDir of selectedMagents) {
                const sourceDir = join(outputDir, 'magents', magentDir);
                const destDir = global ? (magentGlobalDir(target, realHome) ?? realScope) : realScope;
                const rootKind = resolveRootKindForDir(destDir, realScope, realHome);
                if (target === 'claude' && isClaudeImportStyle(sourceDir)) {
                    for (const name of CLAUDE_PACKAGE_FILES) {
                        const src = join(sourceDir, name);
                        if (!existsSync(src)) continue;
                        const adapted = adaptMagentForTarget(readFileSync(src, 'utf-8'), plugin, target);
                        recordFile(join(destDir, name), rootKind, Buffer.from(adapted, 'utf-8'));
                    }
                } else {
                    const assembly = assembleMagentContent(sourceDir, target);
                    if (assembly) {
                        const adapted = adaptMagentForTarget(assembly.content, plugin, target);
                        recordFile(
                            join(destDir, magentOutputFilename(target)),
                            rootKind,
                            Buffer.from(adapted, 'utf-8'),
                        );
                    }
                }
            }
        }

        // 6. Plugin rules.
        const pluginRuleFiles = listRuleMarkdownFiles(join(pluginRoot, 'rules'));
        if (pluginRuleFiles.length > 0) {
            const rel = magentRulesRelDir(target, { global });
            if (rel) {
                const destRoot = global ? (magentGlobalDir(target, realHome) ?? realScope) : realScope;
                const rootKind = resolveRootKindForDir(destRoot, realScope, realHome);
                const rulesDest = join(destRoot, rel);
                for (const src of pluginRuleFiles) {
                    recordFile(join(rulesDest, basename(src)), rootKind, readFileSync(src));
                }
            }
        }

        // 7. Shared plugin scripts (.agents/scripts/<plugin>/).
        const stagedScriptsDir = join(outputDir, 'scripts', plugin);
        const hasStagedScripts = mapResult.scripts > 0 && existsSync(stagedScriptsDir);
        if (hasStagedScripts) {
            const scratchScripts = join(stageParent, 'scratch', 'scripts', plugin);
            mkdirSync(scratchScripts, { recursive: true });
            const rels: string[] = [];
            listRelativeRegularFiles(stagedScriptsDir, stagedScriptsDir, rels);
            for (const rel of rels) {
                const bytes = readFileSync(join(stagedScriptsDir, ...rel.split('/')));
                const scratchDest = join(scratchScripts, ...rel.split('/'));
                mkdirSync(dirname(scratchDest), { recursive: true });
                writeFileSync(scratchDest, bytes);
                recordFile(join(realScope, '.agents', 'scripts', plugin, ...rel.split('/')), 'scope', bytes);
            }
            const hookConfig = join(outputDir, 'hooks.json');
            const scratchHooksDir = join(scratchScripts, 'hooks');
            if (existsSync(scratchHooksDir) && lstatSync(scratchHooksDir).isDirectory() && existsSync(hookConfig)) {
                const hookBytes = readFileSync(hookConfig);
                writeFileSync(join(scratchHooksDir, 'hooks.json'), hookBytes);
                recordFile(join(realScope, '.agents', 'scripts', plugin, 'hooks', 'hooks.json'), 'scope', hookBytes);
            }
            const scriptFilesMap = snapshotScriptRootFiles(scratchScripts);
            if (Object.keys(scriptFilesMap).length > 0) {
                const sortedFiles = Object.fromEntries(
                    Object.entries(scriptFilesMap).sort(([a], [b]) => utf8Sort(a, b)),
                );
                const stamp: ScriptStampV1 = {
                    schemaVersion: 1,
                    plugin,
                    upstreamVersion: resolution.upstreamVersion,
                    ...(resolution.marketplaceLocator !== undefined
                        ? { marketplaceLocator: resolution.marketplaceLocator }
                        : {}),
                    ...(resolvedRef !== undefined ? { resolvedRef } : {}),
                    superskillVersion: manifestSuperskillVersion,
                    installedAt: manifestInstalledAt,
                    files: sortedFiles,
                };
                const stampBytes = Buffer.from(`${JSON.stringify(stamp, null, 2)}\n`, 'utf-8');
                recordFile(join(realScope, '.agents', 'scripts', plugin, SCRIPT_STAMP_FILENAME), 'scope', stampBytes);
            }
        }

        const pruneScopes: PruneScope[] = [];
        if (profile.prune && FLATTENED_TARGETS.has(target) && mappedSkillNames.size > 0) {
            const destDirs = new Set<string>();
            const reldir = effectiveGlobal
                ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
                : TARGET_SKILLS_RELDIR[target];
            if (reldir) {
                const base = outputRoot ? canonicalRoot(outputRoot) : global ? realHome : realScope;
                destDirs.add(canonicalRoot(join(base, ...reldir.split('/'))));
            }
            if (target === 'hermes') {
                destDirs.add(canonicalRoot(join(realScope, '.hermes', 'skills')));
            }
            for (const destDir of destDirs) {
                pruneScopes.push({
                    destDir,
                    rootKind: resolveRootKindForDir(destDir, realScope, realHome),
                    pluginPrefix: `${plugin}-`,
                    mappedSkillNames: new Set(mappedSkillNames),
                });
            }
        }

        return {
            target,
            profile,
            files,
            mappedSkillNames,
            pruneScopes,
            hasStagedScripts,
            hooksBlockedByCliVersion,
        };
    } finally {
        rmSync(stageParent, { recursive: true, force: true });
    }
}

function ownedPathWouldBeRemoved(
    relPath: string,
    manifest: InstallManifestV1,
    target: Target,
    plan: TargetEmissionPlan,
    effectiveGlobal: boolean,
): boolean {
    if (plan.hasStagedScripts && relPath.startsWith(`.agents/scripts/${manifest.plugin}/`)) {
        return true;
    }
    if (target === 'pi') {
        if (relPath.startsWith(`.pi/agent/plugins/${manifest.plugin}/`)) return true;
        if (
            relPath.startsWith(`.pi/agent/extensions/${manifest.plugin}-`) ||
            relPath.startsWith(`.pi/extensions/${manifest.plugin}-`)
        ) {
            return true;
        }
    }
    if (plan.profile.prune && FLATTENED_TARGETS.has(target) && plan.mappedSkillNames.size > 0) {
        const reldir = effectiveGlobal
            ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
            : TARGET_SKILLS_RELDIR[target];
        const prefixes = [
            ...(reldir ? [`${reldir}/${manifest.plugin}-`] : []),
            ...(target === 'hermes' ? [`.hermes/skills/${manifest.plugin}-`] : []),
        ];
        if (prefixes.some((prefix) => relPath.startsWith(prefix))) {
            return true;
        }
    }
    return false;
}

/**
 * Evaluate a three-way B/L/N comparison for one non-native target manifest against its
 * planned emitted target output and live filesystem state.
 */
export async function evaluateTargetUpdate(args: {
    manifest: InstallManifestV1;
    target: Target;
    pluginRoot: string;
    profile: InstallProfile;
    currentUpstream: InstallSnapshot;
    resolution: {
        channel: InstallChannel;
        upstreamVersion: string;
        marketplaceLocator?: string;
    };
    resolvedRef?: string;
    global: boolean;
    scopeRoot: string;
    homeRoot: string;
    outputRoot?: string;
    cliVersion: string;
    /** When true and `target === 'hermes'`, omit surrogate `opencode` rulesync outputs. */
    suppressHermesSurrogateOpencode?: boolean;
}): Promise<TargetUpdateEvaluation> {
    const {
        manifest,
        target,
        pluginRoot,
        profile,
        currentUpstream,
        resolution,
        resolvedRef,
        global,
        scopeRoot,
        homeRoot,
        outputRoot,
        cliVersion,
        suppressHermesSurrogateOpencode,
    } = args;

    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    const effectiveGlobal = outputRoot ? false : global;
    const manifestRootKind: TransactionRootKind = manifest.installedRoot === 'home' ? 'home' : 'scope';
    const manifestBaseRoot = manifestRootKind === 'home' ? realHome : realScope;

    const plan = await planTargetEmittedFiles({
        plugin: manifest.plugin,
        pluginRoot,
        target,
        profile,
        global,
        scopeRoot: realScope,
        homeRoot: realHome,
        outputRoot,
        resolution,
        resolvedRef,
        manifestInstalledAt: manifest.installedAt,
        manifestSuperskillVersion: manifest.superskillVersion,
        cliVersion,
        suppressHermesSurrogateOpencode,
    });

    interface PathEntry {
        normalizedPath: string;
        rootKind: TransactionRootKind;
        relativePath: string;
        displayPath: string;
        baselineHash: string | null;
        plannedFile?: PlannedEmittedFile;
        unsafeReason?: string;
        unownedPruneVictim?: boolean;
    }

    const byNormalized = new Map<string, PathEntry>();
    const ownedPaths = new Set<string>();

    // 1. Seed all receipt-owned paths (`B !== null`).
    for (const [rel, baselineHash] of Object.entries(manifest.installed.files)) {
        const candidateAbs = join(manifestBaseRoot, ...rel.split('/'));
        try {
            const safe = assertSafeRootedPath(manifestBaseRoot, candidateAbs, manifestRootKind);
            ownedPaths.add(safe.normalizedPath);
            byNormalized.set(safe.normalizedPath, {
                normalizedPath: safe.normalizedPath,
                rootKind: manifestRootKind,
                relativePath: rel,
                displayPath: rel,
                baselineHash,
            });
        } catch (err) {
            const fallbackAbs = resolve(candidateAbs);
            ownedPaths.add(fallbackAbs);
            byNormalized.set(fallbackAbs, {
                normalizedPath: fallbackAbs,
                rootKind: manifestRootKind,
                relativePath: rel,
                displayPath: rel,
                baselineHash,
                unsafeReason: err instanceof Error ? err.message : String(err),
            });
        }
    }

    // 2. Merge all planned incoming emitted paths (`N !== null`).
    for (const [normalizedPath, plannedFile] of plan.files) {
        const existing = byNormalized.get(normalizedPath);
        if (existing) {
            existing.plannedFile = plannedFile;
            if (existing.unsafeReason === undefined && plannedFile.unsafeReason !== undefined) {
                existing.unsafeReason = plannedFile.unsafeReason;
            }
        } else {
            const displayPath =
                plannedFile.rootKind !== manifestRootKind && plannedFile.rootKind === 'home'
                    ? `~/${plannedFile.relativePath}`
                    : plannedFile.relativePath;
            byNormalized.set(normalizedPath, {
                normalizedPath,
                rootKind: plannedFile.rootKind,
                relativePath: plannedFile.relativePath,
                displayPath,
                baselineHash: null,
                plannedFile,
                ...(plannedFile.unsafeReason !== undefined ? { unsafeReason: plannedFile.unsafeReason } : {}),
            });
        }
    }

    // 2b. Discover any existing unowned files under flattened skills dirs that `--prune` would delete
    // (e.g. a sibling target's skill/command dir in a shared `.agents/skills` root or an operator dir).
    for (const scope of plan.pruneScopes) {
        if (!existsSync(scope.destDir)) continue;
        const rootPath = scope.rootKind === 'home' ? realHome : realScope;
        let entriesInDir: string[];
        try {
            entriesInDir = readdirSync(scope.destDir).sort(utf8Sort);
        } catch {
            continue;
        }
        for (const dirEntry of entriesInDir) {
            if (!dirEntry.startsWith(scope.pluginPrefix)) continue;
            if (scope.mappedSkillNames.has(dirEntry)) continue;
            const entryDir = join(scope.destDir, dirEntry);
            let st: ReturnType<typeof lstatSync>;
            try {
                st = lstatSync(entryDir);
            } catch {
                continue;
            }
            if (!st.isDirectory() || st.isSymbolicLink()) continue;
            const relFiles: string[] = [];
            listRelativeRegularFiles(entryDir, entryDir, relFiles);
            for (const nestedRel of relFiles) {
                const candidateAbs = join(entryDir, ...nestedRel.split('/'));
                try {
                    const safe = assertSafeRootedPath(rootPath, candidateAbs, scope.rootKind);
                    if (byNormalized.has(safe.normalizedPath)) continue;
                    const displayPath =
                        scope.rootKind !== manifestRootKind && scope.rootKind === 'home'
                            ? `~/${safe.relativePath}`
                            : safe.relativePath;
                    byNormalized.set(safe.normalizedPath, {
                        normalizedPath: safe.normalizedPath,
                        rootKind: scope.rootKind,
                        relativePath: safe.relativePath,
                        displayPath,
                        baselineHash: null,
                        unownedPruneVictim: true,
                    });
                } catch {
                    // Unsafe prune entries are refused by transaction planning.
                }
            }
        }
    }

    // 3. Read live preimage hash `L` for every participating path and build B/L/N inputs.
    const expectedPreimages = new Map<string, string | null>();
    const displayToNormalized = new Map<string, string>();
    const states: TargetPathState[] = [];

    const scriptStampRel = `.agents/scripts/${manifest.plugin}/${SCRIPT_STAMP_FILENAME}`;
    const scriptRootDir = join(realScope, '.agents', 'scripts', manifest.plugin);
    for (const entry of byNormalized.values()) {
        displayToNormalized.set(entry.displayPath, entry.normalizedPath);
        let liveHash: string | null = null;
        let unsafeReason = entry.unsafeReason;

        if (unsafeReason === undefined) {
            const rootPath = entry.rootKind === 'home' ? realHome : realScope;
            try {
                const safe = assertSafeRootedPath(rootPath, entry.normalizedPath, entry.rootKind);
                if (existsSync(safe.normalizedPath)) {
                    const st = lstatSync(safe.normalizedPath);
                    if (st.isSymbolicLink() || !st.isFile()) {
                        unsafeReason = 'live destination is not a regular file';
                    } else {
                        liveHash = computeContentHash(readFileSync(safe.normalizedPath));
                    }
                }
            } catch (err) {
                unsafeReason = err instanceof Error ? err.message : String(err);
            }
        }

        // `.agents/scripts/<plugin>/.superskill-stamp.json` is Superskill-generated timestamp
        // metadata rewritten on every non-native target install. Skip timestamp drift/preimage
        // checks when it is a valid stamp for this plugin (while still flagging unsafe symlinks).
        if (entry.relativePath === scriptStampRel && unsafeReason === undefined) {
            const stampRead = readScriptStamp(scriptRootDir, manifest.plugin);
            if (stampRead.status === 'ok' || stampRead.status === 'missing') {
                continue;
            }
        }

        expectedPreimages.set(entry.normalizedPath, liveHash);

        const sharedSource = entry.plannedFile?.sharedConfigSource ?? sharedConfigSourceForPath(entry.relativePath);
        const isSharedConfig = entry.plannedFile?.isSharedConfig ?? sharedSource !== undefined;
        const sharedConfigUpstreamChanged =
            sharedSource !== undefined
                ? hasUpstreamCategoryChanged(sharedSource, manifest.upstream, currentUpstream)
                : undefined;

        const wouldRemove =
            entry.unownedPruneVictim === true ||
            (entry.baselineHash !== null && entry.plannedFile === undefined
                ? ownedPathWouldBeRemoved(entry.relativePath, manifest, target, plan, effectiveGlobal)
                : false);

        states.push({
            path: entry.displayPath,
            baselineHash: entry.baselineHash,
            liveHash,
            plannedHash: entry.plannedFile?.hash ?? null,
            wouldRemove,
            isSharedConfig,
            sharedConfigUpstreamChanged,
            ...(unsafeReason !== undefined ? { unsafeReason } : {}),
        });
    }

    const comparison = compareTargetSnapshots(states);

    // 4. Collect preserved path records so executeInstall preserves live bytes AND keeps baseline B in receipt.
    const preservedPaths = new Map<string, PreservedPathRecord>();
    for (const comp of comparison.entries) {
        if (comp.decision !== 'preserve') continue;
        const normalizedPath = displayToNormalized.get(comp.path);
        if (!normalizedPath) continue;
        const entry = byNormalized.get(normalizedPath);
        if (!entry || entry.baselineHash === null || !entry.plannedFile) continue;
        const pristineBytes = entry.plannedFile.hash === entry.baselineHash ? entry.plannedFile.bytes : undefined;
        preservedPaths.set(normalizedPath, {
            normalizedPath,
            rootKind: entry.rootKind,
            relativePath: entry.relativePath,
            baselineHash: entry.baselineHash,
            ...(pristineBytes !== undefined ? { pristineBytes } : {}),
            liveExisted: comp.liveHash !== null,
        });
    }

    return {
        target,
        profile,
        comparison,
        expectedPreimages,
        preservedPaths,
        ownedPaths,
        plannedFiles: plan.files,
        displayToNormalized,
        pruneScopes: plan.pruneScopes,
    };
}

/** Re-export for convenience so callers can check target Pi extensions directory if needed. */
export { piExtensionsDir };
