import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    aggregateUpdateExit,
    assertSafePathSegment,
    BOT_SAND_DATA_ENV,
    checkSkills,
    compareBundledVersion,
    compareMarketplaceManifest,
    formatTargetConflictReason,
    type GrokBotMaterialize,
    type GrokBotUnmetPolicy,
    getEnvVar,
    getEnvVars,
    getGlobalLockPath,
    getLocalLockPath,
    type InstallProfile,
    type InstallTarget,
    installManifestPath,
    listRegularFilesUnder,
    listResolvablePlugins,
    mergePluginUpdateRows,
    type ResolvedPlugin,
    type RuntimeRequirement,
    readGlobalLock,
    readInstallManifest,
    readLocalLock,
    resolvePlugin,
    resolveSandRoot,
    type SandRootResolution,
    type SkillCheckRow,
    sanitizeName,
    snapshotFiles,
    TARGETS,
    type Target,
    type UpdateRow,
    updateSkills,
} from '@gobing-ai/superskill-core';
import { NodeProcessExecutor, type ProcessExecutor } from '@gobing-ai/ts-runtime';
import { echo, echoError } from '@gobing-ai/ts-utils';
import type { Command } from 'commander';
import { loadConfig } from '../config';
import { type InstallUpdateGuard, NATIVE_HOST_TARGETS, type PreservedPathRecord } from '../install-transaction';
import {
    evaluateTargetUpdate,
    inspectLiveOwnedDrift,
    resolveEffectiveManifestProfile,
    type TargetUpdateEvaluation,
} from '../update-plan';
import { cliVersion } from '../version';
import {
    executeInstall,
    isRemoteMarketplaceLocator,
    readMarketplacePluginVersion,
    readPluginJsonVersion,
    resolveHomeDir,
    resolveInstalledPackageRoot,
    resolveInstallTargets,
    resolveRemoteMarketplace,
} from './install';

const NPM_PACKAGE = '@gobing-ai/superskill';
const NPM_UPGRADE = `npm i -g ${NPM_PACKAGE}@latest`;

/** Options for one `superskill update` invocation. */
export interface UpdateOptions {
    check: boolean;
    global: boolean;
    marketplacePath?: string;
    outputRoot?: string;
    /** With `--check`, emit one JSON envelope instead of grouped text rows (R4). */
    json?: boolean;
    /** Read-only MCP report mode: one complete global JSON report with process success (ADR-044). */
    reportOnly?: boolean;
}

/** Injectable seams for tests. */
export interface UpdateDependencies {
    executeInstall?: typeof executeInstall;
    processExecutor?: ProcessExecutor;
    npmLatest?: () => Promise<string>;
    /** Override bundled marketplace name listing (tests inject a frozen set). */
    listBundledPlugins?: () => string[];
    /** Read-only skill rows for the scope lock (tests inject fixture results). */
    checkSkills?: typeof checkSkills;
    /** Apply path for stale skill rows (tests inject). */
    updateSkills?: typeof updateSkills;
    /** Fetch implementation threaded into checkSkills/updateSkills (tests inject failures). */
    fetchFn?: typeof fetch;
}

/** `--check --json` envelope (R4); `exitCode` mirrors the process exit code so scripts read one value. */
export interface UpdateJsonEnvelope {
    scope: 'global' | 'project';
    check: true;
    rows: UpdateRow[];
    summary: UpdateSummaryCounts;
    exitCode: 0 | 1 | 2;
    /** Report-only scope-level diagnostics (e.g. an unavailable skills inventory). */
    diagnostics?: string[];
}

/**
 * Register the `superskill update` subcommand.
 */
export function registerUpdate(program: Command): void {
    program
        .command('update')
        .description(
            'Check installed plugins and lock-tracked skills for updates, or re-install stale marketplace plugins and skills',
        )
        .argument('[name]', 'Plugin or skill name to check or update (default: all known candidates)')
        .option('--check', 'Report stale plugins and skills without writing files', false)
        .option('--json', 'Emit one JSON result envelope instead of text rows (requires --check)', false)
        .option(
            '--report-only',
            'Emit one complete JSON report and exit 0 (requires --check --json and global scope)',
            false,
        )
        .option('--targets <list>', 'Comma-separated target agents; plugins only (default: all configured)')
        .option(
            '--marketplace <locator>',
            'Override recorded marketplace locator; plugins only (path, GitHub URL, or owner/repo shorthand)',
        )
        .option(
            '--no-global',
            'Scan project-level manifests and the project skill lock instead of user-level global directories',
        )
        .addHelpText(
            'after',
            '\nExit codes: 0 nothing stale, 1 stale under --check or an apply failure, 2 an unavailable upstream.',
        )
        .action(async (name: string | undefined, options) => {
            try {
                const config = loadConfig();
                const resolved = resolveInstallTargets(options.targets, config.targets);
                if (resolved.botFiltered) {
                    echoError(
                        "Target 'grok-bot' is opt-in only: it is excluded from implicit selections — pass it explicitly via --targets grok-bot",
                    );
                }
                const targets = resolved.targets;
                const code = await executeUpdate(name, targets, {
                    check: options.check === true,
                    global: options.global !== false,
                    marketplacePath: options.marketplace as string | undefined,
                    json: options.json === true,
                    reportOnly: options.reportOnly === true,
                });
                // Let the complete report drain through stdout before exiting.
                if (options.reportOnly === true) return;
                process.exit(code);
            } catch (err) {
                const message = `Error: ${err instanceof Error ? err.message : String(err)}`;
                if (options.reportOnly === true) echoError(message);
                else echo(message);
                process.exit(1);
            }
        });
}

/**
 * Discover plugin candidates, aggregate lock-tracked skill rows for the same scope, print
 * rows grouped by kind, and return the aggregate exit code. `--check` never writes. Mutating
 * mode re-installs stale marketplace plugins via {@link executeInstall}, applies stale skills
 * via `updateSkills(precheck)`, and prints the npm upgrade command once for stale bundled
 * plugins; every applied item prints `Updating <name>…` and the run ends `Updated <n> of <m>.`
 */
export async function executeUpdate(
    name: string | undefined,
    targets: readonly InstallTarget[],
    options: UpdateOptions,
    dependencies: UpdateDependencies = {},
): Promise<number> {
    if (options.reportOnly && (!options.check || !options.json || !options.global)) {
        throw new Error('superskill update --report-only requires --check --json and global scope');
    }
    // R4: the apply path writes progress to stdout, so --json is only valid with --check.
    if (options.json && !options.check) {
        throw new Error('superskill update --json requires --check (the apply path writes progress to stdout)');
    }
    if (name !== undefined) assertSafePathSegment(name, 'name');
    const scopeRoot = options.outputRoot ?? (options.global ? resolveHomeDir() : process.cwd());
    const homeDir = resolveHomeDir();
    // Skills mirror the manifest scope: project scope reads ./skills-lock.json, global scope
    // reads ~/.agents/.skill-lock.json (resolved through the homeDir seam).
    const skillCwd = options.outputRoot ?? process.cwd();
    const config = loadConfig();
    // grok-bot receipts live under the Sand data root (ADR-036), not the normal scope root.
    const botRequested = targets.includes('grok-bot');
    const botRoot = botRequested ? tryResolveSandRoot() : null;
    if (botRequested && botRoot === null) {
        echoError(
            `Unable to resolve a Grok Bot Sand data root (${BOT_SAND_DATA_ENV} or $HOME/sand-data) — skipping grok-bot manifest scan`,
        );
    }
    const execTargets = targets.filter((t): t is Target => t !== 'grok-bot');
    const listBundled = dependencies.listBundledPlugins ?? listBundledMarketplacePlugins;
    const knownPlugins = [
        ...new Set([
            ...collectCandidates(
                scopeRoot,
                config.plugins.map((entry) => entry.name),
                execTargets,
                listBundled,
            ),
            ...(botRoot !== null ? collectCandidates(botRoot.dataRoot, [], ['grok-bot'], () => []) : []),
        ]),
    ].sort(utf8Sort);
    const candidates = name !== undefined ? knownPlugins.filter((candidate) => candidate === name) : knownPlugins;

    // R2: plugins and skills share one namespace per scope — an explicit name must match
    // exactly one kind, and one matching neither is an error naming the value and the scopes.
    let skillNamesArg: string[] | undefined;
    let skillsActive = true;
    if (name !== undefined) {
        const scopeLock = options.global ? await readGlobalLock(getEnvVars(), homeDir) : await readLocalLock(skillCwd);
        const matchesSkill = sanitizeName(name) in scopeLock.skills;
        const matchesPlugin = knownPlugins.includes(name);
        const scopeLabel = options.global ? 'global' : 'project';
        if (matchesSkill && matchesPlugin) {
            throw new Error(
                `'${name}' matches both a plugin and a lock-tracked skill in the ${scopeLabel} scope; ` +
                    'plugins and skills share one namespace',
            );
        }
        if (!matchesSkill && !matchesPlugin) {
            const lockPath = options.global ? getGlobalLockPath(getEnvVars(), homeDir) : getLocalLockPath(skillCwd);
            throw new Error(
                `no plugin or skill named '${name}' in the ${scopeLabel} scope ` +
                    `(manifests: ${join(resolve(scopeRoot), '.superskill', 'manifests')}; skills lock: ${lockPath})`,
            );
        }
        skillsActive = matchesSkill;
        if (matchesSkill) skillNamesArg = [name];
    }
    const rows: UpdateRow[] = [];
    const marketplaceWork = new Map<string, Promise<MarketplaceUpstream>>();
    const pendingTargetActions: PendingTargetAction[] = [];
    const blockedSharedPaths = new Map<string, { plugin: string; target: string; displayPath: string }>();
    const preservedOnlyByPlugin = new Map<string, Set<string>>();
    let bundledLatest: string | undefined;
    let bundledStale = false;
    const installImpl = dependencies.executeInstall ?? executeInstall;
    const npmLatest = dependencies.npmLatest ?? (() => fetchNpmLatest(dependencies.processExecutor));

    const attachDrift = (
        row: UpdateRow,
        drift: { localChangedPaths: string[]; missingPaths: string[]; conflictingPaths?: string[] },
    ): UpdateRow => ({
        ...row,
        ...(drift.localChangedPaths.length > 0 ? { localChangedPaths: drift.localChangedPaths } : {}),
        ...(drift.missingPaths.length > 0 ? { missingPaths: drift.missingPaths } : {}),
        ...(drift.conflictingPaths && drift.conflictingPaths.length > 0
            ? { conflictingPaths: drift.conflictingPaths }
            : {}),
    });

    for (const candidate of candidates) {
        const manifests = [
            ...(execTargets.length > 0 || !botRequested
                ? readCandidateManifests(scopeRoot, candidate, execTargets)
                : []),
            ...(botRoot !== null ? readCandidateManifests(botRoot.dataRoot, candidate, ['grok-bot']) : []),
        ];
        if (manifests.length === 0) {
            rows.push({ kind: 'plugin', name: candidate, status: 'legacy' });
            continue;
        }
        for (const manifest of manifests) {
            const manifestScopeRoot = manifest.target === 'grok-bot' && botRoot !== null ? botRoot.dataRoot : scopeRoot;
            const manifestPath = installManifestPath(manifestScopeRoot, manifest.target, candidate);
            if (manifest.channel === 'bundled') {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                try {
                    bundledLatest ??= await npmLatest();
                    const comparison = compareBundledVersion(candidate, manifest.upstreamVersion, bundledLatest);
                    if (comparison.status === 'stale') bundledStale = true;
                    if (liveDrift.unsafePaths.size > 0) {
                        const unsafePaths = [...liveDrift.unsafePaths.keys()].sort(utf8Sort);
                        rows.push(
                            attachDrift(
                                {
                                    kind: 'plugin',
                                    name: candidate,
                                    status: 'unavailable',
                                    channel: 'bundled',
                                    target: manifest.target,
                                    installedVersion: manifest.upstreamVersion,
                                    upstreamVersion: bundledLatest,
                                    locator: NPM_PACKAGE,
                                    reason: `unsafe live destination path(s): ${unsafePaths.join(', ')}`,
                                },
                                { ...liveDrift, conflictingPaths: unsafePaths },
                            ),
                        );
                    } else if (
                        comparison.status === 'stale' ||
                        liveDrift.localChangedPaths.length > 0 ||
                        liveDrift.missingPaths.length > 0
                    ) {
                        rows.push(
                            attachDrift(
                                {
                                    ...comparison,
                                    status: 'stale',
                                    target: manifest.target,
                                },
                                liveDrift,
                            ),
                        );
                    } else {
                        rows.push({ ...comparison, target: manifest.target });
                    }
                } catch (err) {
                    rows.push(
                        attachDrift(
                            {
                                kind: 'plugin',
                                name: candidate,
                                status: 'unavailable',
                                channel: 'bundled',
                                target: manifest.target,
                                locator: NPM_PACKAGE,
                                reason:
                                    err instanceof Error && err.message.length > 0
                                        ? err.message
                                        : 'npm registry lookup failed',
                            },
                            liveDrift,
                        ),
                    );
                }
                continue;
            }
            const locator = options.marketplacePath ?? manifest.marketplaceLocator;
            if (!locator) {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'unavailable',
                            channel: 'marketplace',
                            target: manifest.target,
                            reason: 'no marketplace locator recorded in the install manifest',
                        },
                        liveDrift,
                    ),
                );
                continue;
            }
            const cacheKey = `${locator}::${candidate}`;
            let pending = marketplaceWork.get(cacheKey);
            if (!pending) {
                // Task 0145: the run's fetchFn reaches the marketplace resolver too, so
                // --check observes the same refreshed upstream snapshot installs see.
                pending = resolveMarketplaceUpstream(candidate, locator, dependencies.fetchFn);
                marketplaceWork.set(cacheKey, pending);
            }
            const upstream = await pending;
            if (!upstream.ok) {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'unavailable',
                            channel: 'marketplace',
                            target: manifest.target,
                            locator,
                            reason: upstream.reason,
                        },
                        liveDrift,
                    ),
                );
                continue;
            }
            const comparison = compareMarketplaceManifest(
                candidate,
                manifest.upstreamVersion,
                manifest.upstream,
                upstream.version,
                upstream.snapshot,
                locator,
            );
            const expectedSource: NonNullable<InstallUpdateGuard['expectedSource']> = {
                upstreamVersion: upstream.version,
                upstreamCanonicalHash: upstream.snapshot.canonicalHash,
                ...(upstream.resolvedRef !== undefined ? { resolvedRef: upstream.resolvedRef } : {}),
                ...(upstream.commitSha !== undefined ? { commitSha: upstream.commitSha } : {}),
            };

            // Native host targets (claude, omp, grok): no safe planned emitted output can be obtained
            // without running the external host CLI — report unsafe paths as unavailable, otherwise
            // report live drift and 'unchecked', never auto-apply.
            if (isTarget(manifest.target) && NATIVE_HOST_TARGETS.has(manifest.target)) {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                if (liveDrift.unsafePaths.size > 0) {
                    const unsafePaths = [...liveDrift.unsafePaths.keys()].sort(utf8Sort);
                    rows.push(
                        attachDrift(
                            {
                                kind: 'plugin',
                                name: candidate,
                                status: 'unavailable',
                                channel: 'marketplace',
                                target: manifest.target,
                                installedVersion: manifest.upstreamVersion,
                                upstreamVersion: upstream.version,
                                ...(comparison.changedPaths && comparison.changedPaths.length > 0
                                    ? { changedPaths: comparison.changedPaths }
                                    : {}),
                                ...(upstream.versionMismatch !== undefined
                                    ? { versionMismatch: upstream.versionMismatch }
                                    : {}),
                                locator,
                                reason: `unsafe live destination path(s) on native target '${manifest.target}': ${unsafePaths.join(', ')}`,
                            },
                            { ...liveDrift, conflictingPaths: unsafePaths },
                        ),
                    );
                    continue;
                }
                const scopeFlag = options.global ? '' : ' --no-global';
                const reinstallCmd = `superskill install ${candidate} --targets ${manifest.target}${scopeFlag}`;
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'unchecked',
                            channel: 'marketplace',
                            target: manifest.target,
                            installedVersion: manifest.upstreamVersion,
                            upstreamVersion: upstream.version,
                            ...(comparison.changedPaths && comparison.changedPaths.length > 0
                                ? { changedPaths: comparison.changedPaths }
                                : {}),
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                            locator,
                            reason: `native target '${manifest.target}' has no planned emitted output; reinstall explicitly: ${reinstallCmd}`,
                        },
                        liveDrift,
                    ),
                );
                continue;
            }

            // grok-bot target: preserves Bot Sand-root and materialization semantics while reporting live drift.
            if (manifest.target === 'grok-bot') {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                if (liveDrift.unsafePaths.size > 0) {
                    const unsafePaths = [...liveDrift.unsafePaths.keys()].sort(utf8Sort);
                    rows.push(
                        attachDrift(
                            {
                                ...comparison,
                                status: 'unavailable',
                                target: manifest.target,
                                ...(upstream.versionMismatch !== undefined
                                    ? { versionMismatch: upstream.versionMismatch }
                                    : {}),
                                reason: `unsafe live destination path(s) on target 'grok-bot': ${unsafePaths.join(', ')}`,
                            },
                            { ...liveDrift, conflictingPaths: unsafePaths },
                        ),
                    );
                    continue;
                }
                const hasLocalDrift = liveDrift.localChangedPaths.length > 0 || liveDrift.missingPaths.length > 0;
                const rowStatus = comparison.status === 'stale' || hasLocalDrift ? 'stale' : 'current';
                const rowIndex = rows.length;
                rows.push(
                    attachDrift(
                        {
                            ...comparison,
                            status: rowStatus,
                            target: manifest.target,
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                        },
                        liveDrift,
                    ),
                );
                if (comparison.status === 'stale') {
                    pendingTargetActions.push({
                        rowIndex,
                        plugin: candidate,
                        locator,
                        target: 'grok-bot',
                        scopeRoot: manifestScopeRoot,
                        profile: manifest.installProfile,
                        expectedSource,
                        botMaterialize: manifest.grokBot?.materialize,
                        botProvides: manifest.grokBot?.provides,
                        botUnmet: manifest.grokBot?.unmet,
                    });
                } else if (hasLocalDrift) {
                    const tracked = preservedOnlyByPlugin.get(candidate) ?? new Set<string>();
                    for (const p of [...liveDrift.localChangedPaths, ...liveDrift.missingPaths]) tracked.add(p);
                    preservedOnlyByPlugin.set(candidate, tracked);
                }
                continue;
            }

            if (!isTarget(manifest.target)) {
                rows.push({
                    ...comparison,
                    target: manifest.target,
                    ...(upstream.versionMismatch !== undefined ? { versionMismatch: upstream.versionMismatch } : {}),
                });
                continue;
            }

            // Local non-native targets: resolve effective install profile (strict on legacy ambiguity),
            // then run B/L/N three-way comparison against planned emitted target bytes.
            const profileResult = resolveEffectiveManifestProfile({
                manifest,
                manifestPath,
                pluginRoot: upstream.pluginRoot,
                target: manifest.target,
                global: options.global,
                scopeRoot: manifestScopeRoot,
                homeRoot: homeDir,
                outputRoot: options.outputRoot,
                configFeatures: config.features,
            });
            if (!profileResult.ok) {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'unavailable',
                            channel: 'marketplace',
                            target: manifest.target,
                            installedVersion: manifest.upstreamVersion,
                            upstreamVersion: upstream.version,
                            ...(comparison.changedPaths && comparison.changedPaths.length > 0
                                ? { changedPaths: comparison.changedPaths }
                                : {}),
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                            locator,
                            reason: profileResult.reason,
                        },
                        liveDrift,
                    ),
                );
                continue;
            }

            const suppressHermesSurrogateOpencode =
                manifest.target === 'hermes' &&
                manifests.some(
                    (sibling) =>
                        sibling.target === 'opencode' &&
                        sibling.channel === 'marketplace' &&
                        (options.marketplacePath ?? sibling.marketplaceLocator) === locator &&
                        JSON.stringify(sibling.installProfile ?? null) ===
                            JSON.stringify(manifest.installProfile ?? null),
                );
            let evaluation: TargetUpdateEvaluation;
            try {
                evaluation = await evaluateTargetUpdate({
                    manifest,
                    target: manifest.target,
                    pluginRoot: upstream.pluginRoot,
                    profile: profileResult.profile,
                    currentUpstream: upstream.snapshot,
                    resolution: {
                        channel: 'marketplace',
                        upstreamVersion: upstream.version,
                        marketplaceLocator: locator,
                    },
                    resolvedRef: upstream.resolvedRef,
                    global: options.global,
                    scopeRoot: manifestScopeRoot,
                    homeRoot: homeDir,
                    outputRoot: options.outputRoot,
                    cliVersion,
                    suppressHermesSurrogateOpencode,
                });
            } catch (err) {
                const liveDrift = inspectLiveOwnedDrift(manifest, manifestScopeRoot, homeDir);
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'unavailable',
                            channel: 'marketplace',
                            target: manifest.target,
                            installedVersion: manifest.upstreamVersion,
                            upstreamVersion: upstream.version,
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                            locator,
                            reason: err instanceof Error && err.message.length > 0 ? err.message : 'target plan failed',
                        },
                        liveDrift,
                    ),
                );
                continue;
            }

            const comp = evaluation.comparison;
            if (comp.conflictingPaths.length > 0) {
                for (const displayPath of comp.conflictingPaths) {
                    const normalized = evaluation.displayToNormalized.get(displayPath);
                    if (normalized) {
                        blockedSharedPaths.set(normalized, {
                            plugin: candidate,
                            target: manifest.target,
                            displayPath,
                        });
                    }
                }
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'unavailable',
                            channel: 'marketplace',
                            target: manifest.target,
                            installedVersion: manifest.upstreamVersion,
                            upstreamVersion: upstream.version,
                            ...(comparison.changedPaths && comparison.changedPaths.length > 0
                                ? { changedPaths: comparison.changedPaths }
                                : {}),
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                            locator,
                            reason: formatTargetConflictReason(comp.entries),
                        },
                        comp,
                    ),
                );
                continue;
            }

            const needsMutation =
                comp.applyPaths.length > 0 || comp.removePaths.length > 0 || comparison.status === 'stale';
            const hasLocalDrift = comp.localChangedPaths.length > 0 || comp.missingPaths.length > 0;
            if (needsMutation) {
                const rowChangedPaths =
                    comparison.changedPaths && comparison.changedPaths.length > 0
                        ? comparison.changedPaths
                        : comp.applyPaths.length > 0 || comp.removePaths.length > 0
                          ? [...comp.applyPaths, ...comp.removePaths].sort(utf8Sort)
                          : undefined;
                const rowIndex = rows.length;
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'stale',
                            channel: 'marketplace',
                            target: manifest.target,
                            installedVersion: manifest.upstreamVersion,
                            upstreamVersion: upstream.version,
                            ...(rowChangedPaths !== undefined && rowChangedPaths.length > 0
                                ? { changedPaths: rowChangedPaths }
                                : {}),
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                            locator,
                        },
                        comp,
                    ),
                );
                pendingTargetActions.push({
                    rowIndex,
                    plugin: candidate,
                    locator,
                    target: manifest.target,
                    scopeRoot: manifestScopeRoot,
                    profile: evaluation.profile,
                    expectedSource,
                    evaluation,
                });
            } else if (hasLocalDrift) {
                rows.push(
                    attachDrift(
                        {
                            kind: 'plugin',
                            name: candidate,
                            status: 'stale',
                            channel: 'marketplace',
                            target: manifest.target,
                            installedVersion: manifest.upstreamVersion,
                            upstreamVersion: upstream.version,
                            ...(upstream.versionMismatch !== undefined
                                ? { versionMismatch: upstream.versionMismatch }
                                : {}),
                            locator,
                        },
                        comp,
                    ),
                );
                const tracked = preservedOnlyByPlugin.get(candidate) ?? new Set<string>();
                for (const p of [...comp.localChangedPaths, ...comp.missingPaths]) tracked.add(p);
                preservedOnlyByPlugin.set(candidate, tracked);
            } else {
                rows.push({
                    kind: 'plugin',
                    name: candidate,
                    status: 'current',
                    channel: 'marketplace',
                    target: manifest.target,
                    installedVersion: manifest.upstreamVersion,
                    upstreamVersion: upstream.version,
                    ...(upstream.versionMismatch !== undefined ? { versionMismatch: upstream.versionMismatch } : {}),
                    locator,
                });
            }
        }
    }

    // Cross-target shared-path conflict protection & compatible action grouping (task 0175).
    const marketplaceActions = buildCompatibleMarketplaceActions(pendingTargetActions, blockedSharedPaths, rows);

    // R1: aggregate lock-tracked skill rows from the ADR-028 lock for the same scope after
    // the plugin rows; unchecked rows survive as-is and stay exit-neutral (R5).
    let skillCheckRows: SkillCheckRow[] = [];
    let skillRows: UpdateRow[] = [];
    let skillLockError: string | undefined;
    if (skillsActive) {
        const checkImpl = dependencies.checkSkills ?? checkSkills;
        const check = await checkImpl(skillNamesArg, {
            global: options.global,
            cwd: skillCwd,
            homeDir,
            env: getEnvVars(),
            ...(dependencies.fetchFn ? { fetchFn: dependencies.fetchFn } : {}),
        });
        skillCheckRows = check.rows;
        skillRows = check.rows.map(toSkillUpdateRow);
        if (!check.success && check.rows.length === 0) skillLockError = check.error ?? 'Failed to check skills';
    }

    const pluginResults = mergePluginUpdateRows(rows);
    const allRows = [...pluginResults, ...skillRows];
    // R5: one 0/1/2 contract across kinds — unavailable anywhere (including unmerged target rows) → 2, --check stale → 1.
    const exitCode = skillLockError !== undefined ? 2 : aggregateUpdateExit([...rows, ...skillRows], options.check);

    const diagnostics: string[] = [];
    if (skillLockError !== undefined) {
        const lockPath = options.global ? getGlobalLockPath(getEnvVars(), homeDir) : getLocalLockPath(skillCwd);
        diagnostics.push(`Scope inventory unavailable (${lockPath}): ${skillLockError}`);
    }

    if (options.json) {
        echo(JSON.stringify(buildUpdateEnvelope(options, allRows, exitCode, diagnostics), null, 2));
    } else {
        printGroupedRows(allRows);
        // R8: check output ends with per-status counts and the one next command; an empty
        // candidate set has no groups and no statuses to count.
        if (options.check && allRows.length > 0) echo(formatUpdateSummary(allRows));
    }

    if (options.reportOnly) return 0;
    if (skillLockError !== undefined) {
        echoError(skillLockError);
        return 2;
    }

    let skillApplyFailed = false;
    if (!options.check) {
        if (bundledStale) echo(`To upgrade superskill and its bundled plugins, run: ${NPM_UPGRADE}`);
        // R13: one `Updating <name>…` line per attempted item, then a final count of
        // successes over attempted items (stale plugins + stale skills).
        let updatedCount = 0;
        let attemptedCount = 0;
        for (const action of marketplaceActions.values()) {
            const locator = options.marketplacePath ?? action.locator;
            const pluginRootOnly = options.marketplacePath === undefined && isPluginRootOnlyLocator(locator);
            let targets: InstallTarget[] = [...action.targets];
            let materialize: GrokBotMaterialize | undefined;
            let botProvides: string[] | undefined;
            let botUnmet: GrokBotUnmetPolicy | undefined;
            if (targets.includes('grok-bot')) {
                if (action.botMaterialize === undefined || action.botMaterialize === 'plugin') {
                    // R4/R7: never guess the mode or the bundle directory — a silent
                    // bridge reinstall would switch a full-mode catalog, and a plugin
                    // bundle lives outside the roots `update` scans (task 0161 R5).
                    targets = targets.filter((target) => target !== 'grok-bot');
                    echoError(
                        action.botMaterialize === 'plugin'
                            ? `grok-bot: receipt for '${action.plugin}' records the Cursor plugin bundle mode — ` +
                                  `reinstall explicitly: superskill install ${action.plugin} --targets grok-bot --materialize plugin --plugin-dir <dir>`
                            : `grok-bot: receipt for '${action.plugin}' has no recorded materialization mode — ` +
                                  `reinstall explicitly: superskill install ${action.plugin} --targets grok-bot --materialize <bridge|full>`,
                    );
                } else {
                    materialize = action.botMaterialize;
                    botProvides = action.botProvides;
                    botUnmet = action.botUnmet;
                }
            }
            if (targets.length === 0) continue;
            attemptedCount += 1;
            echo(`Updating ${action.plugin}…`);
            // R13: a thrown reinstall failure keeps the existing propagation — it aborts the
            // run, is named on its own line by the command handler, and still exits 1.
            await installImpl(
                action.plugin,
                targets,
                {
                    marketplacePath: pluginRootOnly ? undefined : locator,
                    pluginPath: pluginRootOnly ? locator : undefined,
                    ...(action.profile !== undefined
                        ? {
                              features: action.profile.features,
                              magent: action.profile.magent,
                              prune: action.profile.prune,
                          }
                        : {}),
                    global: options.global,
                    dryRun: false,
                    verbose: false,
                    outputRoot: options.outputRoot,
                    materialize,
                    botProvides: botProvides as RuntimeRequirement[] | undefined,
                    botUnmet,
                    updateGuard: action.updateGuard,
                },
                dependencies.fetchFn ? { fetchFn: dependencies.fetchFn } : {},
            );
            updatedCount += 1;
        }
        for (const [pluginName, preservedSet] of preservedOnlyByPlugin) {
            if (preservedSet.size > 0) {
                echo(
                    `${pluginName}: preserved ${preservedSet.size} locally drifted path(s) (upstream unchanged; no files overwritten)`,
                );
            }
        }

        // R3: apply stale skills with this run's check rows as precheck — hashes are computed
        // once; unchecked/unavailable rows are never reinstalled and keep their listed reasons.
        const staleCheckRows = skillCheckRows.filter((row) => row.status === 'stale');
        if (staleCheckRows.length > 0) {
            for (const row of staleCheckRows) echo(`Updating ${row.name}…`);
            attemptedCount += staleCheckRows.length;
            const updateImpl = dependencies.updateSkills ?? updateSkills;
            const apply = await updateImpl(
                staleCheckRows.map((row) => row.name),
                {
                    global: options.global,
                    cwd: skillCwd,
                    homeDir,
                    env: getEnvVars(),
                    precheck: staleCheckRows,
                    ...(dependencies.fetchFn ? { fetchFn: dependencies.fetchFn } : {}),
                },
            );
            for (const item of apply.updated) {
                if (item.updated) {
                    updatedCount += 1;
                    echo(`${item.name}: updated`);
                } else if (item.status === 'current') {
                    echo(`${item.name}: up to date`);
                } else {
                    echoError(`${item.name}: ${item.reason ?? 'update failed'}`);
                }
            }
            // R3: a failed skill reinstall contributes to exit 1, as plugin failures do.
            skillApplyFailed = apply.updated.some((item) => item.status === 'failed' || item.status === 'unavailable');
        }
        // R13: the apply run ends with the result count; nothing attempted prints no count.
        if (attemptedCount > 0) echo(`Updated ${updatedCount} of ${attemptedCount}.`);
    }

    return !options.check && skillApplyFailed && exitCode !== 2 ? 1 : exitCode;
}

/** Map one checkSkills row onto the unified row model (R1). */
function toSkillUpdateRow(row: SkillCheckRow): UpdateRow {
    return {
        kind: 'skill',
        name: row.name,
        status: row.status,
        ...(row.reason !== undefined ? { reason: row.reason } : {}),
    };
}

/** Text rows grouped by kind: `Plugins:` first, then `Skills:` (R1). */
function printGroupedRows(rows: readonly UpdateRow[]): void {
    const plugins = rows.filter((row) => row.kind === 'plugin');
    const skills = rows.filter((row) => row.kind === 'skill');
    if (plugins.length > 0) {
        echo('Plugins:');
        for (const row of plugins) echo(formatUpdateRow(row));
    }
    if (skills.length > 0) {
        echo('Skills:');
        for (const row of skills) echo(formatUpdateRow(row));
    }
}

/** Per-status counts over a row set; shared by the text footer and the `--json` envelope summary. */
export interface UpdateSummaryCounts {
    stale: number;
    current: number;
    unchecked: number;
    legacy: number;
    unavailable: number;
}

/** Count rows per status — the single source for both summary surfaces (R8). */
export function summarizeUpdateRows(rows: readonly UpdateRow[]): UpdateSummaryCounts {
    const counts: UpdateSummaryCounts = { stale: 0, current: 0, unchecked: 0, legacy: 0, unavailable: 0 };
    for (const row of rows) counts[row.status] += 1;
    return counts;
}

/**
 * Text summary footer (R8): counts every status present and, when at least one row is
 * stale, names the one next command — bare `superskill update`.
 */
export function formatUpdateSummary(rows: readonly UpdateRow[]): string {
    const counts = summarizeUpdateRows(rows);
    const parts: string[] = [];
    if (counts.stale > 0) parts.push(`${counts.stale} stale`);
    if (counts.current > 0) parts.push(`${counts.current} up to date`);
    if (counts.unchecked > 0) parts.push(`${counts.unchecked} not checked`);
    if (counts.legacy > 0) parts.push(`${counts.legacy} legacy`);
    if (counts.unavailable > 0) parts.push(`${counts.unavailable} unavailable`);
    const run = counts.stale > 0 ? ' Run: superskill update' : '';
    return `Summary: ${parts.join(', ')}.${run}`;
}

/** Build the R4 `--check --json` envelope. */
function buildUpdateEnvelope(
    options: UpdateOptions,
    rows: readonly UpdateRow[],
    exitCode: 0 | 1 | 2,
    diagnostics: readonly string[] = [],
): UpdateJsonEnvelope {
    return {
        scope: options.global ? 'global' : 'project',
        check: true,
        rows: [...rows],
        summary: summarizeUpdateRows(rows),
        exitCode,
        ...(options.reportOnly && diagnostics.length > 0 ? { diagnostics: [...diagnostics] } : {}),
    };
}

/** Successful upstream resolution; `version` keeps marketplace-first precedence. */
interface ResolvedMarketplaceUpstream {
    ok: true;
    version: string;
    snapshot: ReturnType<typeof snapshotFiles>;
    /** Resolved local plugin root directory (local path or materialized remote cache). */
    pluginRoot: string;
    /** Git tree SHA from remote materialization, when remote. */
    resolvedRef?: string;
    /** Git commit SHA from remote materialization, when remote. */
    commitSha?: string;
    /** Set when marketplace.json and plugin.json declare different versions (R4). */
    versionMismatch?: { marketplace: string; pluginJson: string };
}

/** Failed upstream resolution; `reason` surfaces on the unavailable row (R5). */
interface FailedMarketplaceUpstream {
    ok: false;
    reason: string;
}

type MarketplaceUpstream = ResolvedMarketplaceUpstream | FailedMarketplaceUpstream;

interface PendingTargetAction {
    rowIndex: number;
    plugin: string;
    locator: string;
    target: InstallTarget;
    scopeRoot: string;
    profile?: InstallProfile;
    expectedSource: NonNullable<InstallUpdateGuard['expectedSource']>;
    evaluation?: TargetUpdateEvaluation;
    botMaterialize?: GrokBotMaterialize;
    botProvides?: string[];
    botUnmet?: GrokBotUnmetPolicy;
}

interface MarketplaceInstallAction {
    plugin: string;
    locator: string;
    targets: Set<InstallTarget>;
    profile?: InstallProfile;
    updateGuard: InstallUpdateGuard;
    /** Recorded grok-bot materialization mode from the Bot receipt (R7). */
    botMaterialize?: GrokBotMaterialize;
    /** Recorded requirement-filter options from the Bot receipt (task 0162 R5). */
    botProvides?: string[];
    botUnmet?: GrokBotUnmetPolicy;
}

/** Actions with equal keys are applied by one `install` run. */
function actionGroupKey(action: PendingTargetAction): string {
    return JSON.stringify([
        action.plugin,
        action.locator,
        action.scopeRoot,
        action.profile ?? null,
        action.expectedSource,
        action.target === 'grok-bot'
            ? {
                  materialize: action.botMaterialize ?? null,
                  provides: action.botProvides ?? null,
                  unmet: action.botUnmet ?? null,
              }
            : null,
    ]);
}

/**
 * Validate cross-target shared-path write compatibility and group compatible target actions
 * ONLY when plugin, locator, scope, literal effective profile, source identity, and grok-bot
 * options match identically (task 0175). Any target touching a path blocked by a sibling
 * conflict or colliding with another target's incompatible write plan is marked `unavailable`
 * and excluded from apply.
 */
function buildCompatibleMarketplaceActions(
    pending: readonly PendingTargetAction[],
    blockedSharedPaths: ReadonlyMap<string, { plugin: string; target: string; displayPath: string }>,
    rows: UpdateRow[],
): Map<string, MarketplaceInstallAction> {
    interface PathIntent {
        actionIndex: number;
        plugin: string;
        target: InstallTarget;
        displayPath: string;
        kind: 'write' | 'remove' | 'preserve';
        hash: string | null;
    }

    const rejected = new Map<number, { conflicts: Set<string>; reasons: string[] }>();
    const markRejected = (actionIndex: number, displayPath: string, reason: string): void => {
        const entry = rejected.get(actionIndex) ?? { conflicts: new Set<string>(), reasons: [] };
        entry.conflicts.add(displayPath);
        if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
        rejected.set(actionIndex, entry);
    };

    const groupKeys = pending.map(actionGroupKey);
    const intentsByPath = new Map<string, PathIntent[]>();

    for (let i = 0; i < pending.length; i += 1) {
        const action = pending[i];
        if (!action?.evaluation) continue;
        const evalResult = action.evaluation;
        for (const comp of evalResult.comparison.entries) {
            const normalized = evalResult.displayToNormalized.get(comp.path);
            if (!normalized) continue;
            const blocked = blockedSharedPaths.get(normalized);
            if (blocked && comp.decision !== 'conflict') {
                markRejected(
                    i,
                    comp.path,
                    `shared path '${comp.path}' is blocked by conflict on ${blocked.plugin} (${blocked.target})`,
                );
                continue;
            }
            if (comp.decision !== 'apply' && comp.decision !== 'remove' && comp.decision !== 'preserve') continue;
            const list = intentsByPath.get(normalized) ?? [];
            list.push({
                actionIndex: i,
                plugin: action.plugin,
                target: action.target,
                displayPath: comp.path,
                kind: comp.decision === 'apply' ? 'write' : comp.decision,
                hash: comp.decision === 'apply' ? comp.plannedHash : null,
            });
            intentsByPath.set(normalized, list);
        }
    }

    // Detect pairwise cross-target incompatibilities on shared paths.
    for (const intents of intentsByPath.values()) {
        if (intents.length < 2) continue;
        for (let a = 0; a < intents.length; a += 1) {
            for (let b = a + 1; b < intents.length; b += 1) {
                const left = intents[a];
                const right = intents[b];
                if (!left || !right) continue;
                // One install run writes its targets in order and the last one wins, exactly as `install`
                // does, so differing renderings (Codex `$x` vs Pi `/skill:x`) only collide across runs.
                const compatible =
                    left.kind === right.kind &&
                    (left.hash === right.hash ||
                        (left.kind === 'write' && groupKeys[left.actionIndex] === groupKeys[right.actionIndex]));
                if (!compatible) {
                    const reason =
                        `shared path '${left.displayPath}' has incompatible update plans across targets ` +
                        `(${left.plugin}:${left.target} ${left.kind} vs ${right.plugin}:${right.target} ${right.kind})`;
                    markRejected(left.actionIndex, left.displayPath, reason);
                    markRejected(right.actionIndex, right.displayPath, reason);
                }
            }
        }
    }

    // Detect cross-target `--prune` collisions where a pruning target would sweep a sibling
    // target's kept skill/command/subagent directory inside a shared flattened skills root.
    for (let a = 0; a < pending.length; a += 1) {
        const pruner = pending[a];
        if (!pruner?.evaluation || pruner.evaluation.pruneScopes.length === 0) continue;
        for (let b = 0; b < pending.length; b += 1) {
            if (a === b) continue;
            const sibling = pending[b];
            if (!sibling?.evaluation) continue;
            for (const comp of sibling.evaluation.comparison.entries) {
                if (comp.decision === 'remove' || comp.decision === 'conflict') continue;
                const normalized = sibling.evaluation.displayToNormalized.get(comp.path);
                if (!normalized) continue;
                for (const scope of pruner.evaluation.pruneScopes) {
                    const prefixWithSep = `${scope.destDir}/`;
                    if (!normalized.startsWith(prefixWithSep)) continue;
                    const firstSeg = normalized.slice(prefixWithSep.length).split('/')[0] ?? '';
                    if (!firstSeg.startsWith(scope.pluginPrefix)) continue;
                    if (scope.mappedSkillNames.has(firstSeg)) continue;
                    const reason =
                        `shared path '${comp.path}' would be pruned by ${pruner.plugin}:${pruner.target} (--prune) ` +
                        `while kept by ${sibling.plugin}:${sibling.target}`;
                    markRejected(a, comp.path, reason);
                    markRejected(b, comp.path, reason);
                }
            }
        }
    }

    // Mutate rejected target rows to `unavailable` so exit code is 2 and apply never runs for them.
    for (const [actionIndex, info] of rejected) {
        const action = pending[actionIndex];
        if (!action) continue;
        const row = rows[action.rowIndex];
        if (!row) continue;
        const conflicts = [...new Set([...(row.conflictingPaths ?? []), ...info.conflicts])].sort(utf8Sort);
        rows[action.rowIndex] = {
            ...row,
            status: 'unavailable',
            conflictingPaths: conflicts,
            reason: info.reasons.join('; '),
        };
    }

    const grouped = new Map<string, MarketplaceInstallAction>();
    const groupEffects = new Map<string, Map<string, string | null>>();
    for (let i = 0; i < pending.length; i += 1) {
        if (rejected.has(i)) continue;
        const action = pending[i];
        if (!action) continue;
        const key = actionGroupKey(action);
        let group = grouped.get(key);
        let effects = groupEffects.get(key);
        if (!group || !effects) {
            group = {
                plugin: action.plugin,
                locator: action.locator,
                targets: new Set<InstallTarget>(),
                profile: action.profile,
                updateGuard: {
                    expectedSource: action.expectedSource,
                    expectedPreimages: new Map<string, string | null>(),
                    preservedPaths: new Map<string, PreservedPathRecord>(),
                    ownedPaths: new Set<string>(),
                },
                ...(action.botMaterialize !== undefined ? { botMaterialize: action.botMaterialize } : {}),
                ...(action.botProvides !== undefined ? { botProvides: action.botProvides } : {}),
                ...(action.botUnmet !== undefined ? { botUnmet: action.botUnmet } : {}),
            };
            effects = new Map<string, string | null>();
            grouped.set(key, group);
            groupEffects.set(key, effects);
        }
        group.targets.add(action.target);
        if (action.evaluation) {
            const preimages = group.updateGuard.expectedPreimages as Map<string, string | null>;
            const preserved = group.updateGuard.preservedPaths as Map<string, PreservedPathRecord>;
            const owned = group.updateGuard.ownedPaths as Set<string>;
            for (const [p, h] of action.evaluation.expectedPreimages) preimages.set(p, h);
            for (const [p, rec] of action.evaluation.preservedPaths) preserved.set(p, rec);
            for (const p of action.evaluation.ownedPaths) owned.add(p);
            for (const comp of action.evaluation.comparison.entries) {
                const normalized = action.evaluation.displayToNormalized.get(comp.path);
                if (!normalized) continue;
                if (comp.decision === 'apply') effects.set(normalized, comp.plannedHash);
                else if (comp.decision === 'remove') effects.set(normalized, null);
            }
        }
    }

    // Chain post-group expected preimages across sequential compatible groups sharing a root
    // so an earlier group's verified identical write does not trigger false preimage drift on a later group.
    const committedEffects = new Map<string, string | null>();
    for (const [key, group] of grouped) {
        const preimages = group.updateGuard.expectedPreimages as Map<string, string | null>;
        const owned = group.updateGuard.ownedPaths as Set<string>;
        for (const [absPath] of preimages) {
            if (committedEffects.has(absPath)) {
                const chainedHash = committedEffects.get(absPath) ?? null;
                preimages.set(absPath, chainedHash);
                if (chainedHash !== null) owned.add(absPath);
            }
        }
        const effects = groupEffects.get(key);
        if (effects) {
            for (const [absPath, nextHash] of effects) {
                committedEffects.set(absPath, nextHash);
            }
        }
    }
    return grouped;
}

/** Resolve the Sand data root for Bot receipt scans; null when this host has none. */
function tryResolveSandRoot(): SandRootResolution | null {
    try {
        return resolveSandRoot({ sandData: getEnvVar('SAND_DATA'), homeDir: resolveHomeDir() });
    } catch {
        return null;
    }
}

function collectCandidates(
    scopeRoot: string,
    configured: string[],
    targets: readonly InstallTarget[],
    listBundled: () => string[],
): string[] {
    const names = new Set<string>();
    for (const name of configured) {
        try {
            assertSafePathSegment(name, 'plugin name');
            names.add(name);
        } catch {
            // Ignore unsafe configured names rather than aborting the batch.
        }
    }
    for (const name of listManifestPlugins(scopeRoot, targets)) names.add(name);
    for (const name of listBundled()) names.add(name);
    return [...names].sort(utf8Sort);
}

function listManifestPlugins(scopeRoot: string, targets: readonly InstallTarget[]): string[] {
    const root = join(resolve(scopeRoot), '.superskill', 'manifests');
    if (!existsSync(root) || !statSync(root).isDirectory()) return [];
    const plugins = new Set<string>();
    const targetNames = targets.length > 0 ? targets.map(String) : safeDirents(root);
    for (const target of targetNames) {
        try {
            assertSafePathSegment(String(target), 'target name');
        } catch {
            continue;
        }
        const targetDir = join(root, String(target));
        if (!existsSync(targetDir) || !statSync(targetDir).isDirectory()) continue;
        for (const name of safeDirents(targetDir)) plugins.add(name);
    }
    return [...plugins];
}

function readCandidateManifests(
    scopeRoot: string,
    plugin: string,
    targets: readonly InstallTarget[],
): Array<ReturnType<typeof readInstallManifest> & { target: string }> {
    const found: Array<ReturnType<typeof readInstallManifest> & { target: string }> = [];
    const root = join(resolve(scopeRoot), '.superskill', 'manifests');
    const targetNames = targets.length > 0 ? targets : safeDirents(root);
    for (const target of targetNames) {
        try {
            assertSafePathSegment(String(target), 'target name');
        } catch {
            continue;
        }
        const path = installManifestPath(scopeRoot, String(target), plugin);
        if (!existsSync(path)) continue;
        try {
            const manifest = readInstallManifest(path);
            if (manifest.plugin !== plugin || manifest.target !== String(target)) continue;
            found.push({ ...manifest, target: String(target) });
        } catch {
            // Corrupt/unsupported → skip this target file; caller treats zero readable as legacy.
        }
    }
    return found;
}

/**
 * Resolve one marketplace locator to its current upstream snapshot (R4/R5). Failures are
 * typed and carry a specific reason for the unavailable row: a missing locator directory,
 * a manifest/parse failure, or a network/registry failure. The compare version keeps
 * marketplace-first precedence; when the marketplace entry and plugin.json declare
 * different versions, `versionMismatch` names both without changing which one wins.
 * `fetchFn` (task 0145) threads the run's network seam into the remote resolver so the
 * real probe/materialize path runs in tests instead of a mocked-away lookup.
 */
async function resolveMarketplaceUpstream(
    plugin: string,
    locator: string,
    fetchFn?: typeof fetch,
): Promise<MarketplaceUpstream> {
    const fail = (reason: string): FailedMarketplaceUpstream => ({ ok: false, reason });
    const cause = (err: unknown, fallback: string): string =>
        err instanceof Error && err.message.length > 0 ? err.message : fallback;
    try {
        if (!isRemoteMarketplaceLocator(locator) && isPluginRootOnlyLocator(locator)) {
            const pluginRoot = resolve(locator);
            const version = readPluginJsonVersion(pluginRoot);
            if (!version) return fail(`plugin.json at '${locator}' declares no version`);
            const files = listRegularFilesUnder(pluginRoot);
            return { ok: true, version, snapshot: snapshotFiles(pluginRoot, files), pluginRoot };
        }
        let marketplacePath = locator;
        let resolvedRef: string | undefined;
        let commitSha: string | undefined;
        if (isRemoteMarketplaceLocator(locator)) {
            try {
                const remote = await resolveRemoteMarketplace(locator, fetchFn ? { fetchFn } : {});
                marketplacePath = remote.root;
                resolvedRef = remote.resolvedRef;
                commitSha = remote.commitSha;
            } catch (err) {
                return fail(cause(err, 'marketplace fetch failed'));
            }
        } else if (!existsSync(resolve(locator))) {
            // R21: a gone local locator directory is named as such on the row.
            return fail('locator path missing');
        }
        let resolved: ResolvedPlugin | null;
        try {
            resolved = resolvePlugin(marketplacePath, plugin);
        } catch (err) {
            return fail(cause(err, 'marketplace manifest unreadable'));
        }
        if (!resolved) return fail(`plugin '${plugin}' not found in the marketplace manifest`);
        const marketplaceVersion = readMarketplacePluginVersion(resolved.marketplaceRoot, plugin);
        const pluginJsonVersion = readPluginJsonVersion(resolved.pluginRoot);
        const version = marketplaceVersion ?? pluginJsonVersion;
        if (!version) return fail(`no version declared for plugin '${plugin}'`);
        const files = listRegularFilesUnder(resolved.pluginRoot);
        return {
            ok: true,
            version,
            snapshot: snapshotFiles(resolved.pluginRoot, files),
            pluginRoot: resolved.pluginRoot,
            ...(resolvedRef !== undefined ? { resolvedRef } : {}),
            ...(commitSha !== undefined ? { commitSha } : {}),
            ...(marketplaceVersion !== undefined &&
            pluginJsonVersion !== undefined &&
            marketplaceVersion !== pluginJsonVersion
                ? { versionMismatch: { marketplace: marketplaceVersion, pluginJson: pluginJsonVersion } }
                : {}),
        };
    } catch (err) {
        return fail(cause(err, 'upstream lookup failed'));
    }
}

async function fetchNpmLatest(executor?: ProcessExecutor): Promise<string> {
    const runner = executor ?? new NodeProcessExecutor();
    const result = await runner.run({ command: 'npm', args: ['view', NPM_PACKAGE, 'version'] });
    if (result.exitCode !== 0) {
        throw new Error(result.stderr || `npm view ${NPM_PACKAGE} version failed`);
    }
    const version = result.stdout.trim();
    if (!version) throw new Error(`npm view ${NPM_PACKAGE} version returned empty`);
    return version;
}

/** Text rows name at most this many changed paths; longer lists get `+N more` (R11). */
const MAX_TEXT_CHANGED_PATHS = 5;

/** `note: …` naming both sides of a marketplace.json/plugin.json disagreement (R9). */
function declarationNote(row: UpdateRow): string {
    const mismatch = row.versionMismatch;
    return mismatch !== undefined
        ? `note: marketplace.json declares ${mismatch.marketplace}, plugin.json declares ${mismatch.pluginJson}`
        : '';
}

/** Inline `(note: …)` form for single-line rows. */
function inlineNote(row: UpdateRow): string {
    const note = declarationNote(row);
    return note === '' ? '' : ` (${note})`;
}

/** Version delta for a marketplace stale row; equal versions are content drift (R8). */
function staleDelta(row: UpdateRow): string {
    if (row.installedVersion === undefined || row.upstreamVersion === undefined) return 'changed';
    if (row.installedVersion === row.upstreamVersion)
        return `content changed, version ${row.installedVersion} unchanged`;
    return `${row.installedVersion} → ${row.upstreamVersion}`;
}

function appendDiagnosticPathLines(lines: string[], row: UpdateRow): void {
    const addList = (label: string, paths: readonly string[] | undefined): void => {
        if (!paths || paths.length === 0) return;
        const shown = paths.slice(0, MAX_TEXT_CHANGED_PATHS);
        for (const path of shown) lines.push(`    ${label}: ${path}`);
        if (paths.length > shown.length) lines.push(`    ${label}: +${paths.length - shown.length} more`);
    };
    addList('conflict', row.conflictingPaths);
    addList('local change', row.localChangedPaths);
    addList('missing', row.missingPaths);
}

/**
 * Render one update row for text output. Equal installed/upstream versions on a stale row
 * are named as content drift; a version bump keeps the `<old> → <new>` form. Multi-file
 * drift keeps the head line short (`(<n> files changed)`) and renders the changed-path list
 * (capped at {@link MAX_TEXT_CHANGED_PATHS} with `+N more`), stale targets, and the
 * declaration note as indented continuation lines — the `--json` envelope always carries
 * every path. Single-line rows (no changed paths) keep the inline `[stale on: …]` /
 * `(note: …)` suffixes; unavailable rows name their cause after the locator.
 */
export function formatUpdateRow(row: UpdateRow): string {
    if (row.status === 'legacy') {
        return `${row.name}: installed before manifest support - run \`superskill install ${row.name}\` to adopt`;
    }
    const hasDriftDetails =
        (row.conflictingPaths?.length ?? 0) > 0 ||
        (row.localChangedPaths?.length ?? 0) > 0 ||
        (row.missingPaths?.length ?? 0) > 0;
    if (row.status === 'unchecked') {
        if (row.kind === 'skill') {
            return `${row.name}: ${row.status}: ${row.reason ?? 'unknown failure'}`;
        }
        const lines = [`${row.name}: unchecked: ${row.reason ?? 'planned output unavailable'}`];
        appendDiagnosticPathLines(lines, row);
        return lines.join('\n');
    }
    if (row.status === 'unavailable') {
        // Skill rows have no upstream locator; they name the status and reason directly.
        if (row.kind === 'skill') {
            return `${row.name}: ${row.status}: ${row.reason ?? 'unknown failure'}`;
        }
        if ((row.conflictingPaths?.length ?? 0) > 0) {
            const head = `${row.name}: unavailable: ${row.reason ?? 'conflicting local changes'}`;
            const lines = [head];
            appendDiagnosticPathLines(lines, row);
            return lines.join('\n');
        }
        const head = row.locator
            ? `${row.name}: upstream unavailable (${row.locator})`
            : `${row.name}: upstream unavailable`;
        const first = row.reason !== undefined ? `${head}: ${row.reason}` : head;
        if (!hasDriftDetails) return first;
        const lines = [first];
        appendDiagnosticPathLines(lines, row);
        return lines.join('\n');
    }
    if (row.status === 'current') {
        const head =
            row.installedVersion !== undefined
                ? `${row.name}: ${row.installedVersion} up to date`
                : `${row.name}: up to date`;
        return `${head}${inlineNote(row)}`;
    }
    if (row.channel === 'bundled') {
        const head =
            row.installedVersion !== undefined &&
            row.upstreamVersion !== undefined &&
            row.installedVersion === row.upstreamVersion &&
            hasDriftDetails
                ? `${row.name}: stale: local drift, version ${row.installedVersion} unchanged`
                : `${row.name}: stale: superskill <${row.upstreamVersion}> available (installed <${row.installedVersion}>)`;
        if (!hasDriftDetails) return head;
        const lines = [head];
        appendDiagnosticPathLines(lines, row);
        return lines.join('\n');
    }
    const staleTargets =
        row.staleTargets !== undefined && row.staleTargets.length > 0
            ? ` [stale on: ${row.staleTargets.join(', ')}]`
            : '';
    const n = row.changedPaths?.length ?? 0;
    if (n === 0 && !hasDriftDetails) return `${row.name}: stale: ${staleDelta(row)}${staleTargets}${inlineNote(row)}`;
    if (n === 0 && hasDriftDetails) {
        const delta =
            row.installedVersion !== undefined &&
            row.upstreamVersion !== undefined &&
            row.installedVersion === row.upstreamVersion
                ? `local drift, version ${row.installedVersion} unchanged`
                : staleDelta(row);
        const lines = [`${row.name}: stale: ${delta}`];
        appendDiagnosticPathLines(lines, row);
        if (row.staleTargets !== undefined && row.staleTargets.length > 0)
            lines.push(`    stale on: ${row.staleTargets.join(', ')}`);
        const note = declarationNote(row);
        if (note !== '') lines.push(`    ${note}`);
        return lines.join('\n');
    }
    // Multi-file drift: head stays a short scannable row; details hang below as continuations.
    const lines = [`${row.name}: stale: ${staleDelta(row)} (${n} files changed)`];
    const paths = row.changedPaths ?? [];
    const shown = paths.slice(0, MAX_TEXT_CHANGED_PATHS);
    for (const path of shown) lines.push(`    ${path}`);
    if (paths.length > shown.length) lines.push(`    +${paths.length - shown.length} more`);
    appendDiagnosticPathLines(lines, row);
    if (row.staleTargets !== undefined && row.staleTargets.length > 0)
        lines.push(`    stale on: ${row.staleTargets.join(', ')}`);
    const note = declarationNote(row);
    if (note !== '') lines.push(`    ${note}`);
    return lines.join('\n');
}

const PLUGIN_ROOT_MARKERS = ['skills', 'commands', 'agents', 'hooks', 'hooks.json', 'plugin.json'];

function locatorHasMarketplaceManifest(locator: string): boolean {
    if (locator.endsWith('marketplace.json')) return existsSync(resolve(locator));
    const root = resolve(locator);
    return existsSync(join(root, 'marketplace.json')) || existsSync(join(root, '.claude-plugin', 'marketplace.json'));
}

function looksLikePluginRoot(path: string): boolean {
    try {
        if (!existsSync(path) || !statSync(path).isDirectory()) return false;
        return readdirSync(path).some((entry) => PLUGIN_ROOT_MARKERS.includes(entry));
    } catch {
        return false;
    }
}

function isPluginRootOnlyLocator(locator: string): boolean {
    return looksLikePluginRoot(locator) && !locatorHasMarketplaceManifest(locator);
}

function listBundledMarketplacePlugins(): string[] {
    try {
        const pkg = resolveInstalledPackageRoot();
        if (!pkg) return [];
        return listResolvablePlugins(join(pkg, '.claude-plugin', 'marketplace.json'));
    } catch {
        return [];
    }
}

function safeDirents(dir: string): string[] {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
    const names: string[] = [];
    for (const entry of readdirSync(dir)) {
        try {
            assertSafePathSegment(entry, 'path segment');
            names.push(entry);
        } catch {
            // skip
        }
    }
    return names;
}

function isTarget(value: string): value is Target {
    return (TARGETS as readonly string[]).includes(value);
}

function utf8Sort(a: string, b: string): number {
    return Buffer.compare(Buffer.from(a, 'utf-8'), Buffer.from(b, 'utf-8'));
}
