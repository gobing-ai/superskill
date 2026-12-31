import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
    ALL_MAP_FEATURES,
    adaptMagentForTarget,
    adaptSubagentToCodex,
    adaptSubagentToPi,
    assembleMagentContent,
    assertBotHostGlobal,
    assertSafePathSegment,
    assertSafeRootedPath,
    type BotSkillEntry,
    buildSnapshotFromEntries,
    CURSOR_PLUGIN_MANIFEST,
    checkTargetCapabilities,
    collectBotSkillEntries,
    computeContentHash,
    createPostInstallRegistry,
    describeMcpRejection,
    emitGrokBotInstall,
    FilesystemTransaction,
    fetchRepoCommitSha,
    filterGrokBotEntries,
    GROK_BOT_PLUGIN_SKILL_CAP,
    type GrokBotMaterialize,
    type GrokBotSource,
    type GrokBotUnmetPolicy,
    getEnvVar,
    getGitHubToken,
    ghAuthTokenFromCli,
    hasMcpConflict,
    INSTALL_TARGETS,
    type InstallManifestV1,
    type InstallProfile,
    type InstallSnapshot,
    type InstallTarget,
    installManifestPath,
    installMcpSource,
    installTransactionsDir,
    isInstallTarget,
    isRuntimeRequirement,
    lintGrokBotPluginEntries,
    listRegularFilesUnder,
    listResolvablePlugins,
    listRuleMarkdownFiles,
    type MapFeature,
    type MarketplaceRegistration,
    type MarketplaceSource,
    magentGlobalDir,
    magentRulesRelDir,
    mapPluginToCanonical,
    materializeRepoSubdir,
    mcpExpiresAt,
    measureAlwaysOnDescriptions,
    normalizeInstallProfile,
    type PlanTransactionPathInput,
    parseFrontmatter,
    parseGitHubRepoUrl,
    parseMcpDefinitions,
    parseRuntimeRequires,
    planGrokBotInstall,
    pluginBundleResolution,
    type RepoTree,
    RUNTIME_REQUIREMENT_GRAMMAR,
    type RuntimeRequirement,
    recordMcpObservation,
    recoverPendingTransactions,
    renderCursorPluginManifest,
    resolveMarketplaceRegistration,
    resolvePlugin,
    resolveSandRoot,
    rewriteSkillReferences,
    runPostInstallActions,
    runSkillWriter,
    type SkillWriterFeature,
    type SnapshotInputEntry,
    STAGING_DIR_NAME,
    snapshotFiles,
    TARGET_GLOBAL_SKILLS_RELDIR,
    TARGET_SKILLS_RELDIR,
    TARGETS,
    type Target,
    type TransactionSourceIdentity,
    translateSlashCommands,
    writeInstallManifest,
    writeMcpReceipt,
} from '@gobing-ai/superskill-core';
import { NodeProcessExecutor, type ProcessExecutor } from '@gobing-ai/ts-runtime';
import { echo, echoError } from '@gobing-ai/ts-utils';
import type { Command } from 'commander';
import { z } from 'zod';
import { loadConfig } from '../config';
import {
    type EmitHooksResult,
    emitAntigravityHooks,
    emitCodexHooks,
    emitHermesHooks,
    emitPiStyleHooks,
    readCanonicalHooks,
} from '../hooks';
import {
    absoluteFilesFromNativeDispatch,
    canonicalRoot,
    formatInstallFailureDetails,
    type InstallUpdateGuard,
    NATIVE_HOST_TARGETS,
    nativeFileMapsEqual,
    type PlannedInstallMutations,
    type PreservedPathRecord,
    planInstallMutations,
    readDeclaredPiExtensions,
    resolveMagentDestination,
    selectStagedMagents,
    snapshotObservableNativeFiles,
    withInstallMutationGuards,
} from '../install-transaction';
import { generateOmpHookModules, type OmpHookResult } from '../omp-hooks';
import { emitOpenCodeNativeHooks, retireLegacyOpenCodeHookFile } from '../opencode-hooks';
import {
    emitPiNativeHooks,
    listPiHookModules,
    piExtensionsDir,
    prunePiHookModules,
    prunePiShimHooks,
} from '../pi-hooks';
import { SCRIPT_STAMP_FILENAME, snapshotScriptRootFiles, writeScriptStamp } from '../script-stamp';
import { runPreInstallScan, ScanBlockedError, type ScanInstallOptions } from '../skillspector-scan';
import { cliVersion } from '../version';
import { createGrokBotRegisterAction, type GrokBotRegisterActionArgs } from './install-post-actions';

/**
 * Register the `superskill install` subcommand on the given Commander program.
 */
export function registerInstall(program: Command): void {
    program
        .command('install')
        .description(
            "Install a Claude Code plugin's skills, commands, subagents, magents, hooks, and MCP config to target coding agents",
        )
        .argument('<plugin>', 'Plugin name to install')
        .option(
            '--marketplace <locator>',
            'Marketplace locator: a path to marketplace.json or its containing directory, a GitHub repo URL, or owner/repo shorthand. ' +
                'Local-first: an existing path is local; only a non-existent owner/repo is GitHub shorthand; https:// and git@ are always remote.',
        )
        .option('--targets <list>', 'Comma-separated target agents (default: all configured)')
        .option('--no-global', 'Install to project-level instead of user-level global directories')
        .option(
            '--magent <name>',
            'Select a specific magent (main-agent config) to install; auto-selects when exactly one exists',
        )
        .option('--list-magents', 'List the main-agent packages the plugin ships and exit', false)
        .option(
            '--marketplace-source <mode>',
            'DEPRECATED: Marketplace registration source (directory or github); removal planned. Prefer --marketplace with a GitHub URL or owner/repo.',
        )
        .option('--dry-run', 'Preview without writing files', false)
        .option('--verbose', 'Print each step and file copy', false)
        .option(
            '--prune',
            'Remove leftover dest skill dirs matching <plugin>-* on flattened skills dests (shared root safe)',
            false,
        )
        .option(
            '--materialize <mode>',
            "grok-bot only: catalog materialization mode — 'bridge' (default; canonical copy + thin pointer), 'full' (everything under workflows/), or 'plugin' (Cursor-plugin bundle, requires --plugin-dir)",
        )
        .option(
            '--plugin-dir <path>',
            'grok-bot only: Cursor-plugin bundle root for --materialize plugin (resolved against the invocation directory)',
        )
        .option(
            '--bot-provides <requirement>',
            `grok-bot only: declare a runtime requirement this Bot provides (repeatable): ${RUNTIME_REQUIREMENT_GRAMMAR}`,
            (value: string, previous: string[]) => [...previous, value],
            [] as string[],
        )
        .option(
            '--bot-unmet <mode>',
            "grok-bot only: policy for entries needing an undeclared runtime — 'exclude' (default) or 'degrade'",
        )
        .option('--scan', 'Run an opt-in SkillSpector scan of the plugin source before writing any target', false)
        .option(
            '--scan-llm',
            'Allow SkillSpector semantic mode (sends plugin file contents to a model). Default scan is --no-llm.',
            false,
        )
        .option(
            '--scan-policy <warn|block>',
            'Scan policy when findings or scanner failures occur (default: warn)',
            'warn',
        )
        .option(
            '--scan-fail-on <critical|high>',
            'Count new findings at this severity or above after baseline suppression (default: critical)',
            'critical',
        )
        .option('--scan-timeout <seconds>', 'SkillSpector scan deadline in seconds (default: 300)', '300')
        .option(
            '--scan-baseline-dir <path>',
            'Directory of locally reviewed per-plugin SkillSpector baselines (default: <home>/.superskill/scan-baselines)',
        )
        .option(
            '--scan-update-baseline',
            'Refresh the local SkillSpector baseline for this plugin, then scan. Implies --scan.',
            false,
        )
        .action(async (plugin, options) => {
            try {
                const config = loadConfig();
                const resolved = resolveInstallTargets(options.targets, config.targets);
                if (resolved.botFiltered) {
                    echoError(
                        "Target 'grok-bot' is opt-in only: it is excluded from implicit selections — pass it explicitly via --targets grok-bot",
                    );
                }
                const targets = resolved.targets;
                const global = options.global !== false;
                const dryRun = options.dryRun === true;
                const verbose = options.verbose === true;
                const prune = options.prune === true;
                const materializeRaw = options.materialize as string | undefined;
                if (
                    materializeRaw !== undefined &&
                    materializeRaw !== 'bridge' &&
                    materializeRaw !== 'full' &&
                    materializeRaw !== 'plugin'
                ) {
                    echoError(`Invalid --materialize '${materializeRaw}' — expected 'bridge', 'full' or 'plugin'`);
                    process.exit(2);
                }
                if (materializeRaw !== undefined && !targets.includes('grok-bot')) {
                    echoError("--materialize applies only to target 'grok-bot'");
                    process.exit(2);
                }
                const pluginDirRaw = options.pluginDir as string | undefined;
                if (materializeRaw === 'plugin' && pluginDirRaw === undefined) {
                    echoError('--materialize plugin requires --plugin-dir <path> (the Cursor plugin bundle root)');
                    process.exit(2);
                }
                if (pluginDirRaw !== undefined && materializeRaw !== 'plugin') {
                    echoError('--plugin-dir applies only with --materialize plugin');
                    process.exit(2);
                }
                const botProvidesRaw = options.botProvides as string[];
                const botUnmetRaw = options.botUnmet as string | undefined;
                if (botProvidesRaw.length > 0 && !targets.includes('grok-bot')) {
                    echoError("--bot-provides applies only to target 'grok-bot'");
                    process.exit(2);
                }
                for (const requirement of botProvidesRaw) {
                    if (!isRuntimeRequirement(requirement)) {
                        echoError(`Invalid --bot-provides '${requirement}' — expected ${RUNTIME_REQUIREMENT_GRAMMAR}`);
                        process.exit(2);
                    }
                }
                if (botUnmetRaw !== undefined) {
                    if (botUnmetRaw !== 'exclude' && botUnmetRaw !== 'degrade') {
                        echoError(`Invalid --bot-unmet '${botUnmetRaw}' — expected 'exclude' or 'degrade'`);
                        process.exit(2);
                    }
                    if (!targets.includes('grok-bot')) {
                        echoError("--bot-unmet applies only to target 'grok-bot'");
                        process.exit(2);
                    }
                }
                const marketplaceSource = options.marketplaceSource as MarketplaceSource | undefined;
                const configuredPlugin = config.plugins.find((entry) => entry.name === plugin);
                const scan = parseScanInstallOptions(options);
                let mcpConflict = false;
                await executeInstall(plugin, targets, {
                    marketplacePath: options.marketplace,
                    pluginPath:
                        options.marketplace === undefined && configuredPlugin
                            ? resolve(configuredPlugin.path)
                            : undefined,
                    features: config.features,
                    global,
                    dryRun,
                    verbose,
                    prune,
                    materialize: materializeRaw as GrokBotMaterialize | undefined,
                    pluginDir: pluginDirRaw === undefined ? undefined : resolve(pluginDirRaw),
                    botProvides: botProvidesRaw as RuntimeRequirement[],
                    botUnmet: botUnmetRaw as GrokBotUnmetPolicy | undefined,
                    magent: options.magent as string | undefined,
                    listMagents: options.listMagents === true,
                    marketplaceSource,
                    scan,
                    onMcpConflict: () => {
                        mcpConflict = true;
                    },
                });
                if (mcpConflict) {
                    echoError(
                        'MCP conflict: the servers listed above as conflict were not written; everything else completed.',
                    );
                    // exitCode, not exit(): lets the piped report drain.
                    process.exitCode = 2;
                }
            } catch (err) {
                if (err instanceof ScanBlockedError) {
                    echoError(`Error: ${err.message}`);
                    process.exit(err.exitCode);
                }
                echo(`Error: ${err instanceof Error ? err.message : String(err)}`);
                process.exit(1);
            }
        });
}

/** Resolved execution options for one plugin installation. */
export interface InstallOptions {
    marketplacePath?: string;
    /** Direct plugin root from `superskill.jsonc`; explicit `--marketplace` takes precedence. */
    pluginPath?: string;
    /** Configured artifact classes; omitted means all. */
    features?: readonly MapFeature[];
    global: boolean;
    dryRun: boolean;
    verbose: boolean;
    outputRoot?: string;
    /** Select a specific magent by directory name; `null` suppresses magents; `undefined` auto-selects when one exists. */
    magent?: string | null;
    /** List the plugin's magent packages and exit without staging or writing anything. */
    listMagents?: boolean;
    /** Marketplace registration source: directory (local path, default) or github (owner/repo slug). */
    marketplaceSource?: MarketplaceSource;
    /** Remove or replace only dest skill dirs matching `<plugin>-*` on flattened skills dests (R4/R5). */
    prune?: boolean;
    /** grok-bot materialization mode (task 0128): bridge (default), full, or plugin (task 0161). */
    materialize?: GrokBotMaterialize;
    /** Cursor-plugin bundle root for `--materialize plugin` (already resolved against the invocation dir). */
    pluginDir?: string;
    /** Runtime requirements this Bot provides (task 0162, `--bot-provides`); validated tokens. */
    botProvides?: RuntimeRequirement[];
    /** Unmet-entry policy (task 0162, `--bot-unmet`); undefined means `exclude`. */
    botUnmet?: GrokBotUnmetPolicy;
    /** Source-identity and live-preimage guard passed from `superskill update` (task 0175). */
    updateGuard?: InstallUpdateGuard;
    /** Called when an MCP server was left out because of a conflict; the rest of the install still commits. */
    onMcpConflict?: () => void;
    /** Opt-in SkillSpector pre-install scan. Omitted or `enabled: false` leaves install unchanged. */
    scan?: ScanInstallOptions;
}

/** Parse and validate `--scan*` flags. Scan-only flags without `--scan` are usage errors, except `--scan-update-baseline` which implies `--scan`. */
export function parseScanInstallOptions(options: {
    scan?: boolean;
    scanLlm?: boolean;
    scanPolicy?: string;
    scanFailOn?: string;
    scanTimeout?: string;
    scanBaselineDir?: string;
    scanUpdateBaseline?: boolean;
}): ScanInstallOptions | undefined {
    const updateBaseline = options.scanUpdateBaseline === true;
    const enabled = options.scan === true || updateBaseline;
    const scanFlagUsed =
        options.scanLlm === true ||
        (options.scanPolicy !== undefined && options.scanPolicy !== 'warn') ||
        (options.scanFailOn !== undefined && options.scanFailOn !== 'critical') ||
        (options.scanTimeout !== undefined && options.scanTimeout !== '300') ||
        options.scanBaselineDir !== undefined;
    if (!enabled) {
        if (scanFlagUsed) {
            echoError(
                'Error: --scan-llm, --scan-policy, --scan-fail-on, --scan-timeout, and --scan-baseline-dir require --scan',
            );
            process.exit(2);
        }
        return undefined;
    }
    const policyRaw = options.scanPolicy ?? 'warn';
    if (policyRaw !== 'warn' && policyRaw !== 'block') {
        echoError(`Invalid --scan-policy '${policyRaw}' — expected 'warn' or 'block'`);
        process.exit(2);
    }
    const failOnRaw = options.scanFailOn ?? 'critical';
    if (failOnRaw !== 'critical' && failOnRaw !== 'high') {
        echoError(`Invalid --scan-fail-on '${failOnRaw}' — expected 'critical' or 'high'`);
        process.exit(2);
    }
    const timeoutSeconds = Number(options.scanTimeout ?? '300');
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds <= 0) {
        echoError(`Invalid --scan-timeout '${options.scanTimeout}' — expected a positive integer number of seconds`);
        process.exit(2);
    }
    return {
        enabled: true,
        llm: options.scanLlm === true,
        policy: policyRaw,
        failOn: failOnRaw,
        timeoutSeconds,
        updateBaseline,
        baselineDir: options.scanBaselineDir === undefined ? undefined : resolve(options.scanBaselineDir),
    };
}

interface InstallDependencies {
    runSkillWriter?: typeof runSkillWriter;
    /** Fetch impl for remote marketplace materialization. Mockable for tests. */
    fetchFn?: typeof fetch;
    /** Spawn `claude plugin marketplace add` + `claude plugin install`. Mockable for tests. */
    runClaudeInstall?: (
        registration: MarketplaceRegistration,
        marketplaceName: string,
        plugin: string,
        global: boolean,
    ) => Promise<void>;
    /** Spawn `omp plugin marketplace add` + `omp plugin install`. Mockable for tests. */
    runOmpInstall?: (
        registration: MarketplaceRegistration,
        marketplaceName: string,
        plugin: string,
        global: boolean,
    ) => Promise<void>;
    /**
     * Spawn `grok plugin marketplace add` + `grok plugin install <pluginRoot> --trust`.
     * Grok 0.2.93 installs from git URL / GitHub shorthand / local path — not
     * `plugin@marketplace`. Mockable for tests.
     */
    runGrokInstall?: (
        registration: MarketplaceRegistration,
        marketplaceName: string,
        plugin: string,
        pluginRoot: string,
    ) => Promise<void>;
    /** Process execution port behind the default native installers; tests inject a recording fake. */
    processExecutor?: ProcessExecutor;
    /**
     * Provenance writer. Production uses the core atomic writer; tests inject a
     * recording/throwing fake so manifest-write failure is observable without FS races.
     */
    writeInstallManifest?: typeof writeInstallManifest;
    /** Frozen ISO-8601 UTC timestamp for the manifest `installedAt` field. */
    nowIso?: string;
}

interface InstallResultCounts {
    skillsCount: number;
    commandsCount: number;
    subagentsCount: number;
    hooksCount: number;
}

/** Result of plugin resolution — includes marketplace metadata for Claude target. */
export interface PluginResolution {
    pluginRoot: string;
    marketplaceRoot?: string;
    marketplaceName?: string;
    /** How the plugin was resolved — bundled package vs marketplace/local locator. */
    channel: 'bundled' | 'marketplace';
    /** Marketplace entry version, else plugin.json version, else `cliVersion` for bundled. */
    upstreamVersion: string;
    /** Re-resolvable locator: explicit `--marketplace` verbatim, else an absolute local root. */
    marketplaceLocator?: string;
}

/** Remote marketplace cache root plus optional Git tree/commit SHAs from materialization. */
export interface RemoteMarketplaceResolution {
    root: string;
    resolvedRef?: string;
    commitSha?: string;
}

/** Per-target install inventory used to write one provenance manifest. */
interface TargetInstallReceipt {
    target: Target;
    scopeRoot: string;
    files: string[];
}

// ── Remote marketplace locators (R2/R3/R4/T3) ───────────────────────────────

/** Parsed GitHub marketplace locator from `--marketplace`. */
export interface RemoteMarketplaceLocator {
    owner: string;
    repo: string;
    ref: string;
    /** Optional `/tree/<ref>/<subpath>` subdir inside the repo; '' = whole repo. */
    subdir?: string;
}

/** Parse a GitHub URL (`https://github.com/owner/repo[/tree/<ref>[/subpath]]`) or `owner/repo` shorthand. */
export function parseRemoteMarketplaceLocator(locator: string): RemoteMarketplaceLocator | null {
    const treeMatch = locator.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/tree\/([^/]+)(?:\/(.*))?$/);
    if (treeMatch?.[1] && treeMatch[2] && treeMatch[3]) {
        return { owner: treeMatch[1], repo: treeMatch[2], ref: treeMatch[3], subdir: treeMatch[4] };
    }
    const gh = parseGitHubRepoUrl(locator);
    if (gh) return { owner: gh.owner, repo: gh.repo, ref: 'HEAD' };
    // owner/repo shorthand
    const shorthand = locator.match(/^([\w.-]+)\/([\w.-]+)$/);
    if (shorthand?.[1] && shorthand[2]) {
        return { owner: shorthand[1], repo: shorthand[2], ref: 'HEAD' };
    }
    return null;
}

/**
 * Local-first disambiguation (R2): an existing local path is local; only a
 * non-existent `<X>` matching `^[\w.-]+/[\w.-]+$` is GitHub shorthand; any
 * `https://`/`git@` form is always remote.
 */
export function isRemoteMarketplaceLocator(locator: string): boolean {
    if (locator.startsWith('https://') || locator.startsWith('git@')) return true;
    if (existsSync(locator)) return false;
    return /^[\w.-]+\/[\w.-]+$/.test(locator);
}

/** Base dir for materialized remote marketplaces: `~/.cache/superskill/marketplaces`. */
export function marketplaceCacheRoot(): string {
    return join(resolveHomeDir(), '.cache', 'superskill', 'marketplaces');
}

/**
 * Global bun/npm roots that may carry a marketplace manifest for an `owner/repo`
 * locator (ADR-034 amendment 2026-09-24): scoped `@owner/repo` first, then the
 * bare repo name. bun global installs only (`$BUN_INSTALL/install/global`);
 * npm/pnpm roots need a subprocess probe — add when a user needs them.
 */
function candidateNpmMarketplaceRoots(owner: string, repo: string): string[] {
    const bunInstall = getEnvVar('BUN_INSTALL') ?? join(homedir(), '.bun');
    const globalNodeModules = join(bunInstall, 'install', 'global', 'node_modules');
    return [join(globalNodeModules, `@${owner}`, repo), join(globalNodeModules, repo)];
}

// ── Marketplace cache freshness marker (task 0145) ─────────────────────────

/** Marker file published beside the materialized snapshot inside the cache root. */
const MARKETPLACE_MARKER_FILENAME = '.superskill-ref.json';

/** A Git object SHA: exactly 40 hexadecimal characters. */
const MARKETPLACE_SHA_PATTERN = /^[0-9a-f]{40}$/;

/** Validated cache-freshness marker: identity + immutable SHAs of the materialized snapshot. */
interface RemoteMarketplaceMarker {
    owner: string;
    repo: string;
    ref: string;
    /** Normalized locator subdir (trailing slashes stripped; absent is empty string). */
    subdir: string;
    /** Immutable commit the snapshot was materialized from. */
    commitSha: string;
    /** Tree SHA of that commit restricted to the locator — returned as `resolvedRef`. */
    treeSha: string;
    /** ISO-8601 timestamp of the materialization. */
    materializedAt: string;
}

/**
 * Marker schema (existing zod dependency, passthrough). Missing or malformed files mean
 * "absent marker" (legacy caches predate it); unknown fields are tolerated. Identity
 * strings, both SHAs, and the timestamp are validated — but marker fields are only ever
 * *compared* against the parsed locator, never used to build filesystem destinations.
 */
const remoteMarketplaceMarkerSchema = z
    .object({
        owner: z.string().min(1),
        repo: z.string().min(1),
        ref: z.string().min(1),
        subdir: z.string(),
        commitSha: z.string().regex(MARKETPLACE_SHA_PATTERN),
        treeSha: z.string().regex(MARKETPLACE_SHA_PATTERN),
        materializedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO timestamp'),
    })
    .passthrough();

/** Normalized subdir identity for marker comparison: absent is '', trailing slashes stripped. */
function normalizeMarketplaceSubdir(subdir: string | undefined): string {
    return (subdir ?? '').replace(/\/+$/, '');
}

/**
 * Read the freshness marker of a materialized marketplace cache. Returns null for a
 * missing, unreadable, or schema-invalid file — an absent marker keeps the manifest-presence
 * compatibility rule for legacy/corrupt caches (task 0145 R3).
 */
function readRemoteMarketplaceMarker(cacheRoot: string): RemoteMarketplaceMarker | null {
    const markerPath = join(cacheRoot, MARKETPLACE_MARKER_FILENAME);
    if (!existsSync(markerPath)) return null;
    try {
        const parsed = remoteMarketplaceMarkerSchema.safeParse(JSON.parse(readFileSync(markerPath, 'utf-8')));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Does a parseable marker describe exactly the snapshot this locator asks for? */
function markerIdentityMatches(marker: RemoteMarketplaceMarker, parsed: RemoteMarketplaceLocator): boolean {
    return (
        marker.owner === parsed.owner &&
        marker.repo === parsed.repo &&
        marker.ref === parsed.ref &&
        normalizeMarketplaceSubdir(marker.subdir) === normalizeMarketplaceSubdir(parsed.subdir)
    );
}

/** Write the freshness marker into a staging root; published atomically with its snapshot. */
function writeRemoteMarketplaceMarker(
    destinationRoot: string,
    parsed: RemoteMarketplaceLocator,
    commitSha: string,
    treeSha: string,
): void {
    const marker: RemoteMarketplaceMarker = {
        owner: parsed.owner,
        repo: parsed.repo,
        ref: parsed.ref,
        subdir: normalizeMarketplaceSubdir(parsed.subdir),
        commitSha,
        treeSha,
        materializedAt: new Date().toISOString(),
    };
    writeFileSync(join(destinationRoot, MARKETPLACE_MARKER_FILENAME), `${JSON.stringify(marker, null, 2)}\n`);
}

/**
 * Resolve a remote marketplace locator to a local cache root (R4/R9, task 0145).
 * Every remote resolution first probes the requested ref's current commit SHA via
 * {@link fetchRepoCommitSha}; a cache whose marker records the same commit is reused
 * byte-for-byte with zero tree/blob downloads, so a warm cache can never serve a stale
 * upstream snapshot indefinitely. Cold, stale, legacy (markerless), corrupt-marker, and
 * identity-mismatched caches re-materialize the probed immutable commit into sibling
 * staging and publish it with a validated marker via a {@link FilesystemTransaction} —
 * a failed refresh preserves the previous cache. A probe failure falls back to an existing
 * manifest-bearing cache (one stderr warning; freshness stays unverified, the marker is
 * never rewritten), while cold caches and known identity mismatches fail. `resolvedRef`
 * remains the materialized tree SHA on cold and valid-marker warm returns (receipt
 * semantics, ADR-035). Every locator-derived path segment is asserted before the first
 * mkdir (AC6).
 */
export async function resolveRemoteMarketplace(
    locator: string,
    deps: { fetchFn?: typeof fetch; ghTokenRunner?: () => Promise<string | null> } = {},
): Promise<RemoteMarketplaceResolution> {
    const parsed = parseRemoteMarketplaceLocator(locator);
    if (!parsed) {
        throw new Error(
            `Unrecognized --marketplace locator '${locator}'. Expected a local path, GitHub URL, or 'owner/repo'.`,
        );
    }
    for (const seg of [parsed.owner, parsed.repo, parsed.ref]) {
        assertSafePathSegment(seg, 'marketplace locator');
    }
    // Local-npm-first (ADR-034 amendment 2026-09-24): a plain `owner/repo` shorthand
    // already downloaded as a global bun/npm package that ships a marketplace manifest
    // is served directly — no cache, no marker, no commit probe, no network. Explicit
    // GitHub URLs (even without /tree/) and ref/subdir locators always go remote.
    if (parsed.ref === 'HEAD' && !parsed.subdir && /^[\w.-]+\/[\w.-]+$/.test(locator)) {
        const localPkg = candidateNpmMarketplaceRoots(parsed.owner, parsed.repo).find(
            (root) =>
                existsSync(join(root, 'marketplace.json')) ||
                existsSync(join(root, '.claude-plugin', 'marketplace.json')),
        );
        if (localPkg) return { root: localPkg };
    }
    const cacheRoot = join(marketplaceCacheRoot(), parsed.owner, parsed.repo, parsed.ref);
    const fetchFn = deps.fetchFn ?? fetch;

    const hasCachedManifest =
        existsSync(join(cacheRoot, 'marketplace.json')) ||
        existsSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'));
    const marker = readRemoteMarketplaceMarker(cacheRoot);
    // A parseable marker describing a different owner/repo/ref/subdir is a *known* identity
    // mismatch: the bytes are a valid cache for another request, never for this one — online
    // refresh or a hard failure, never a warned fallback.
    const identityMismatch = marker !== null && !markerIdentityMatches(marker, parsed);

    // Lazy `gh auth token` fallback: private marketplaces 404 unauthenticated, which the
    // commit probe reads as "ref not found" and walks every default ref before failing.
    const token = await getGitHubToken(undefined, deps.ghTokenRunner ?? (() => ghAuthTokenFromCli()));

    // Freshness probe (R1): one commit request answers "is the warm cache current?".
    let commitSha: string;
    try {
        commitSha = await fetchRepoCommitSha(
            `${parsed.owner}/${parsed.repo}`,
            parsed.ref === 'HEAD' ? undefined : parsed.ref,
            () => token,
            fetchFn,
        );
    } catch (err) {
        const cause = err instanceof Error ? err.message : String(err);
        if (hasCachedManifest && !identityMismatch) {
            // Offline compatibility (R3): reuse old bytes with one warning. Freshness stays
            // unverified — never rewrite the marker or claim the cache is current.
            echoError(
                `Warning: could not verify freshness of marketplace '${locator}' against ${parsed.owner}/${parsed.repo}` +
                    ` (${cause}); using the cached copy at ${cacheRoot}.`,
            );
            return marker !== null
                ? { root: cacheRoot, resolvedRef: marker.treeSha, commitSha: marker.commitSha }
                : { root: cacheRoot };
        }
        throw new Error(
            `Failed to resolve marketplace '${locator}' from ${parsed.owner}/${parsed.repo}` +
                `${parsed.ref !== 'HEAD' ? `@${parsed.ref}` : ''}` +
                ` into cache ${cacheRoot}: ${cause}`,
        );
    }

    // Warm hit (AC1): the probed commit matches the marker — existing bytes are current.
    // No writes at all: bytes and the marker timestamp stay unchanged.
    if (hasCachedManifest && marker !== null && !identityMismatch && marker.commitSha === commitSha) {
        return { root: cacheRoot, resolvedRef: marker.treeSha, commitSha: marker.commitSha };
    }

    // Cold, stale, legacy, or mismatched: materialize the probed immutable commit into
    // sibling staging (R2). Pinning tree and raw downloads to the commit SHA keeps the
    // snapshot coherent even if the symbolic ref advances mid-acquisition.
    mkdirSync(dirname(cacheRoot), { recursive: true });
    const stagingRoot = mkdtempSync(`${cacheRoot}.tmp-`);
    let tree: RepoTree;
    try {
        tree = await materializeRepoSubdir(`${parsed.owner}/${parsed.repo}`, parsed.subdir ?? '', stagingRoot, {
            ref: commitSha,
            getToken: () => token,
            fetchFn,
        });
        // Never promote a snapshot without a readable manifest: the warm-cache check would
        // accept such a cache forever. Plugin/schema validation stays in resolvePlugin.
        if (
            !existsSync(join(stagingRoot, 'marketplace.json')) &&
            !existsSync(join(stagingRoot, '.claude-plugin', 'marketplace.json'))
        ) {
            throw new Error(`materialized snapshot at ${stagingRoot} has no readable marketplace.json`);
        }
        // The marker publishes together with its snapshot, so a completed promotion is
        // always marker-valid (R2).
        writeRemoteMarketplaceMarker(stagingRoot, parsed, commitSha, tree.sha);
    } catch (err) {
        rmSync(stagingRoot, { recursive: true, force: true });
        throw new Error(
            `Failed to resolve marketplace '${locator}' from ${parsed.owner}/${parsed.repo}` +
                `${parsed.ref !== 'HEAD' ? `@${parsed.ref}` : ''}` +
                ` into cache ${cacheRoot}: ${err instanceof Error ? err.message : String(err)}`,
        );
    }

    // Promotion (R4): transactional replacement with rollback — a failed rename restores
    // the previous cache; a failed rollback retains the backup and names both failures.
    // Handled-error safety only: crash atomicity and concurrent writers stay out of scope.
    const transaction = new FilesystemTransaction();
    try {
        await transaction.replace(cacheRoot, async (destination) => {
            renameSync(stagingRoot, destination);
        });
        await transaction.commit();
    } catch (promotionErr) {
        rmSync(stagingRoot, { recursive: true, force: true });
        const reason = promotionErr instanceof Error ? promotionErr.message : String(promotionErr);
        try {
            await transaction.rollback();
        } catch (rollbackErr) {
            throw new Error(
                `Failed to promote the refreshed marketplace cache for '${locator}' into ${cacheRoot}: ${reason}; ` +
                    `rollback also failed (${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}); ` +
                    `recovery data remains beside the cache under ${join(dirname(cacheRoot), '.superskill-backup-*')}.`,
            );
        }
        throw new Error(
            `Failed to promote the refreshed marketplace cache for '${locator}' into ${cacheRoot}: ${reason}; ` +
                `the previous cache was restored.`,
        );
    }
    return { root: cacheRoot, resolvedRef: tree.sha, commitSha };
}

/** Execute the full install flow: resolve → map → pipeline → skill writer → dispatch. */
export async function executeInstall(
    plugin: string,
    targets: readonly InstallTarget[],
    options: InstallOptions,
    dependencies: InstallDependencies = {},
): Promise<void> {
    const runSkillWriterImpl = dependencies.runSkillWriter ?? runSkillWriter;
    const executor = dependencies.processExecutor ?? defaultProcessExecutor;
    const runClaudeInstallImpl =
        dependencies.runClaudeInstall ?? ((r, m, p, g) => defaultRunClaudeInstall(r, m, p, g, executor));
    const runOmpInstallImpl =
        dependencies.runOmpInstall ?? ((r, m, p, g) => defaultRunOmpInstall(r, m, p, g, executor));
    const runGrokInstallImpl =
        dependencies.runGrokInstall ?? ((r, m, p, root) => defaultRunGrokInstall(r, m, p, root, executor));
    const configuredFeatures = new Set<MapFeature>(
        options.features ?? ['skills', 'commands', 'subagents', 'hooks', 'mcp'],
    );
    const hasAllFeatures = (['skills', 'commands', 'subagents', 'hooks', 'mcp'] as const).every((feature) =>
        configuredFeatures.has(feature),
    );
    // --marketplace-source is deprecated (T6/R7): one-line stderr warning,
    // behavior unchanged. Removal is planned for a future release.
    if (options.marketplaceSource !== undefined) {
        echoError(
            `Warning: --marketplace-source is deprecated and will be removed in a future release. ` +
                `Use --marketplace with a GitHub URL or 'owner/repo' instead.`,
        );
    }

    // grok-bot is install-only (task 0128 / ADR-036): partition it out before any
    // per-target writer/native logic and fail fast on its preflight contract.
    const botRequested = targets.includes('grok-bot');
    // dsh is install-only too (task 1470 / B811): it publishes one MCP loader entry into dsh's
    // headless profile patch and joins no writer/native path, so it is partitioned out here.
    const dshRequested = targets.includes('dsh');
    const execTargets = targets.filter((t): t is Target => t !== 'grok-bot' && t !== 'dsh');
    const pluginMode = options.materialize === 'plugin';
    if (pluginMode && options.pluginDir === undefined) {
        throw new Error('--materialize plugin requires --plugin-dir <path> (the Cursor plugin bundle root)');
    }
    if (!pluginMode && options.pluginDir !== undefined) {
        throw new Error('--plugin-dir applies only with --materialize plugin');
    }
    let sandRoot = null;
    if (botRequested) {
        assertBotHostGlobal(options.global);
        // A Cursor-plugin bundle lives at an operator-chosen root: no Sand root is
        // resolved or created, so plugin mode writes nothing on the Bot host (R1).
        if (!pluginMode) {
            sandRoot = resolveSandRoot({
                sandData: getEnvVar('SAND_DATA'),
                homeDir: resolveHomeDir(),
                createMissing: true,
            });
        }
    }

    const incompatibleNativeTargets = execTargets.filter(
        (target) => target === 'claude' || target === 'omp' || target === 'grok',
    );
    if (!hasAllFeatures && incompatibleNativeTargets.length > 0) {
        throw new Error(
            `Feature filtering is not supported by native plugin targets: ${incompatibleNativeTargets.join(', ')}. ` +
                'Use all features or select codex, pi, opencode, hermes or antigravity targets.',
        );
    }

    // Native targets need their host CLI. A missing one is skipped, never fatal: `claude`,
    // `omp` and `grok` are all in the default expansion (`TARGETS`), so a fresh box without
    // omp would otherwise lose the whole install — including the mapped targets that had
    // already been written but never got a manifest (`update` then reports them `legacy`).
    // The probe reads *this* machine's FS, so it only applies to a launch we own and only
    // when something is actually spawned: a dry-run writes no files, and an injected
    // executor resolves host CLIs in its own environment.
    const unavailableNative = new Map<Target, string>();
    if (!options.dryRun && ownsHostLaunch(dependencies.processExecutor)) {
        for (const { target, cli, injected } of nativeHostClis(dependencies)) {
            if (injected || !execTargets.includes(target)) continue;
            if (resolveHostCli(cli) === undefined) unavailableNative.set(target, cli);
        }
    }
    const skippedTargets: ReadonlySet<string> = new Set(unavailableNative.keys());
    const installedTargets = execTargets.filter((target) => !skippedTargets.has(target));
    // `execTargets` is empty for a grok-bot-only install (install-only target, handled below),
    // which is legitimate — only a non-empty request with nothing installable is an error.
    if (execTargets.length > 0 && installedTargets.length === 0) {
        // Nothing left to install — name every missing CLI and the PATH fix.
        throw new Error(
            `No installable targets: ${[...unavailableNative]
                .map(([target, cli]) => `'${cli}' CLI not found (target '${target}')`)
                .join(', ')}. Install the host CLI, add its directory to PATH, or pass --targets <list>`,
        );
    }
    for (const [target, cli] of unavailableNative) {
        echoError(
            `Warning: skipping target '${target}': '${cli}' CLI not found on PATH or in ${hostCliSearchDirs().join(', ')} — install ${cli} to include it`,
        );
    }

    if (options.verbose) echo(`Resolving plugin '${plugin}'...`);

    // Step 1: Resolve plugin root (+ marketplace metadata for Claude target).
    // A remote `--marketplace` locator (GitHub URL / owner/repo shorthand) is
    // materialized into a local cache root first (R2/R4); the cache root then
    // feeds the unchanged local resolve flow.
    const originalMarketplaceLocator = options.marketplacePath;
    let marketplacePath = options.marketplacePath;
    let resolvedRef: string | undefined;
    let resolvedCommitSha: string | undefined;
    let remoteCacheRoot: string | undefined;
    if (marketplacePath && isRemoteMarketplaceLocator(marketplacePath)) {
        if (options.verbose) echo(`Resolving remote marketplace '${marketplacePath}'...`);
        const remote = await resolveRemoteMarketplace(marketplacePath, { fetchFn: dependencies.fetchFn });
        marketplacePath = remote.root;
        remoteCacheRoot = remote.root;
        resolvedRef = remote.resolvedRef;
        resolvedCommitSha = remote.commitSha;
    }
    let resolution: PluginResolution;
    try {
        resolution = resolvePluginRoot(plugin, marketplacePath, options.pluginPath);
    } catch (err) {
        // Self-heal a poisoned remote cache: a historical failed cold fetch
        // left a partial tree whose manifest survived the warm-cache check.
        // Drop the cache, re-materialize once, and retry before giving up.
        if (
            !remoteCacheRoot ||
            !originalMarketplaceLocator ||
            !(err instanceof Error) ||
            !err.message.startsWith('Plugin root not found')
        ) {
            throw err;
        }
        // Only cache-owned roots may be wiped: a locally installed npm package that
        // lacks the plugin (local-npm rung, ADR-034 amendment) is a real resolution
        // failure — its bytes are user-owned, never self-heal-deletable.
        if (!remoteCacheRoot.startsWith(marketplaceCacheRoot() + sep)) throw err;
        if (options.verbose)
            echo(`Remote marketplace cache incomplete — re-materializing '${originalMarketplaceLocator}'...`);
        rmSync(remoteCacheRoot, { recursive: true, force: true });
        const remote = await resolveRemoteMarketplace(originalMarketplaceLocator, { fetchFn: dependencies.fetchFn });
        marketplacePath = remote.root;
        resolvedRef = remote.resolvedRef;
        resolvedCommitSha = remote.commitSha;
        resolution = resolvePluginRoot(plugin, marketplacePath, options.pluginPath);
    }
    if (originalMarketplaceLocator) {
        resolution.marketplaceLocator = originalMarketplaceLocator;
    }
    const pluginRoot = resolution.pluginRoot;
    if (options.updateGuard?.expectedSource) {
        assertExpectedSourceIdentity(
            plugin,
            pluginRoot,
            resolution.upstreamVersion,
            resolvedRef,
            resolvedCommitSha,
            options.updateGuard.expectedSource,
        );
    }
    // `--list-magents` answers "what can --magent take for this plugin" and returns before any
    // staging or write (precedent: `skill --list`).
    if (options.listMagents === true) {
        const magentsDir = join(pluginRoot, 'magents');
        const names = existsSync(magentsDir)
            ? readdirSync(magentsDir)
                  .filter((e) => statSync(join(magentsDir, e)).isDirectory())
                  .sort()
            : [];
        if (names.length === 0) echo(`No magents in plugin '${plugin}'`);
        for (const name of names) echo(`${name}\t${readMagentDescription(join(magentsDir, name))}`);
        return;
    }
    const outputRoot = options.outputRoot ?? (options.global ? resolveHomeDir() : process.cwd());
    // Scan the marketplace plugin source before staging or writing any target.
    if (options.scan?.enabled && options.dryRun) {
        echo('Dry run: skipping SkillSpector scan and baseline updates.');
    } else if (options.scan?.enabled) {
        await runPreInstallScan({
            source: {
                plugin,
                pluginRoot,
                marketplaceLocator:
                    resolvedCommitSha && resolution.marketplaceRoot === remoteCacheRoot
                        ? originalMarketplaceLocator
                        : undefined,
                marketplaceRoot: resolution.marketplaceRoot,
                channel: resolution.channel,
                installedPackageRoot: resolveInstalledPackageRoot(),
            },
            options: options.scan,
            homeDir: resolveHomeDir(),
            scopeRoot: outputRoot,
            extraScopeRoots: sandRoot === null ? [] : [sandRoot.dataRoot],
            verbose: options.verbose,
        });
    }
    // One instant for the shared-root stamp and every target receipt (task 0149 R1): a consumer
    // comparing stamp metadata with a receipt must not see two clocks disagree.
    const installedAt = dependencies.nowIso ?? new Date().toISOString();
    const receipts = new Map<Target, TargetInstallReceipt>();
    const addReceiptFiles = (target: Target, files: readonly string[]): void => {
        let receipt = receipts.get(target);
        if (!receipt) {
            receipt = { target, scopeRoot: outputRoot, files: [] };
            receipts.set(target, receipt);
        }
        receipt.files.push(...files);
    };

    if (options.verbose) echo(`Plugin root: ${pluginRoot}`);
    // Always-on cost is invisible at install time otherwise: every model-invocable description is
    // listed to the agent each turn. Report it so authors can see what `disable-model-invocation` saves.
    const alwaysOn = measureAlwaysOnDescriptions(pluginRoot);
    if (alwaysOn.entries > 0) {
        echo(
            `Always-on descriptions: ${alwaysOn.chars} chars across ${alwaysOn.entries} entries (${alwaysOn.userInvoked} user-invoked excluded)`,
        );
    }

    // Each install owns its staging tree so concurrent runs cannot overwrite each other.
    const stageParent = mkdtempSync(join(tmpdir(), 'superskill-install-'));
    try {
        const outputDir = join(stageParent, STAGING_DIR_NAME);
        if (options.verbose) echo(`Mapping plugin to ${STAGING_DIR_NAME}/ canonical layout...`);
        const mapResult = mapPluginToCanonical(pluginRoot, plugin, outputDir, { features: options.features });
        const mappedSkillNames = readMappedSkillNames(outputDir, plugin);
        reportUnsupportedSkillCapabilities(pluginRoot, plugin, execTargets);
        if (options.verbose) {
            echo(
                `  Skills: ${mapResult.skills}, Commands: ${mapResult.commands}, Subagents: ${mapResult.subagents}, Magents: ${mapResult.magents}, Hooks: ${mapResult.hooks}, MCP: ${mapResult.mcp}, Scripts: ${mapResult.scripts}`,
            );
        }
        // Compat gate: if the canonical hooks.json declares minCliVersion and the installed CLI is
        // older, skip ALL hook emission (pi shim, hermes merge, omp modules, codex/opencode/antigravity emitters) but
        // still install skills/commands/subagents. Hooks reference `superskill hook run <id>`; an old
        // CLI that doesn't know <id> would warn + fail open at runtime, so emitting them adds noise
        // without enforcement. Skills/commands carry their own logic and need no CLI version.
        let hooksBlockedByCliVersion = false;
        if (mapResult.hooks) {
            const canonicalHooks = readCanonicalHooks(join(outputDir));
            const floor = canonicalHooks?.minCliVersion;
            if (floor) {
                if (compareSemver(cliVersion, floor) < 0) {
                    hooksBlockedByCliVersion = true;
                    echo(
                        `Warning: plugin requires superskill ≥ ${floor}; installed CLI is ${cliVersion}. ` +
                            `Hooks will be skipped (skills/commands/subagents install normally). ` +
                            `Upgrade: npm i -g @gobing-ai/superskill@latest`,
                    );
                }
            }
        }

        // Step 2b: grok-bot emission (task 0128 / ADR-036) — flat Bot catalog into the
        // Sand data root. Bot consumes only the mapper's skill-shaped output
        // (skills/commands/subagents all fold into skills/); hooks/mcp/magents are
        // unsupported by the Bot runtime and are reported, not silently dropped.
        // Task 0161: `--materialize plugin` reuses the same entry set against a
        // Cursor-plugin bundle root instead of the Sand root.
        if (botRequested && (sandRoot || pluginMode)) {
            const skippedKinds = [
                mapResult.hooks ? 'hooks' : null,
                // A Cursor plugin bundle carries mcp.json (R2); the Bot runtime does not.
                mapResult.mcp && !pluginMode ? 'mcp' : null,
                mapResult.magents > 0 ? 'magents' : null,
                mapResult.scripts > 0 ? 'scripts' : null,
            ].filter((kind): kind is string => kind !== null);
            if (skippedKinds.length > 0) {
                echo(`grok-bot: skipping artifact classes unsupported by the Bot runtime: ${skippedKinds.join(', ')}`);
            }
            const collectedEntries = collectBotSkillEntries(join(outputDir, 'skills'));
            if (collectedEntries.length === 0) {
                throw new Error(
                    `Plugin '${plugin}' produced no skill-shaped artifacts (skills/commands/subagents) for target 'grok-bot'`,
                );
            }
            // Task 0162 R4: the Bot provides nothing by default, so an entity whose
            // instructions need an undeclared runtime is dropped (or labelled) before
            // any plan, lint or write — 0161's cap must count what is really installed.
            const parsedProvides = parseRuntimeRequires(options.botProvides);
            if (parsedProvides.invalid.length > 0) {
                throw new Error(
                    `Invalid --bot-provides ${parsedProvides.invalid.map((token) => `'${token}'`).join(', ')} — expected ${RUNTIME_REQUIREMENT_GRAMMAR}`,
                );
            }
            const botProvides = parsedProvides.requires;
            const botUnmet = options.botUnmet ?? 'exclude';
            const filteredBotEntries = filterGrokBotEntries(collectedEntries, {
                provides: botProvides,
                unmet: botUnmet,
            });
            const botEntries = filteredBotEntries.entries;
            for (const decision of filteredBotEntries.decisions) {
                echo(`grok-bot: ${decision.action} ${decision.id} (needs ${decision.unmet.join(', ')})`);
            }
            if (botEntries.length === 0) {
                const needed = [...new Set(filteredBotEntries.decisions.flatMap((decision) => decision.unmet))].sort();
                throw new Error(
                    `grok-bot: the runtime-requires filter excluded every entry (needs ${needed.join(', ')}) — ` +
                        'declare what this Bot provides with --bot-provides, or pass --bot-unmet degrade',
                );
            }
            const botSource: GrokBotSource = {
                channel: resolution.channel,
                locator: resolution.marketplaceLocator ?? '@gobing-ai/superskill',
            };
            const botMaterialize = options.materialize ?? 'bridge';
            const botInstallProfile = normalizeInstallProfile({
                features: ALL_MAP_FEATURES.filter((feature) => configuredFeatures.has(feature)),
                magent: null,
                prune: options.prune === true,
            });
            if (botMaterialize === 'plugin') {
                await installCursorPluginBundle({
                    plugin,
                    pluginRoot,
                    pluginDir: options.pluginDir as string, // validated above
                    entries: botEntries,
                    source: botSource,
                    stagingDir: outputDir,
                    stagedMcp: mapResult.mcp,
                    upstreamVersion: resolution.upstreamVersion,
                    botProvides,
                    botUnmet,
                    installProfile: botInstallProfile,
                    dryRun: options.dryRun,
                    prune: options.prune === true,
                    superskillVersion: cliVersion,
                    writeManifest: dependencies.writeInstallManifest ?? writeInstallManifest,
                });
            } else {
                if (!sandRoot) {
                    throw new Error('grok-bot bridge/full materialization requires a resolved Sand data root');
                }
                const botSandRoot = sandRoot;
                const botPlan = planGrokBotInstall({
                    entries: botEntries,
                    resolution: botSandRoot,
                    plugin,
                    source: botSource,
                    prune: options.prune === true,
                    materialize: botMaterialize,
                });
                // One construction site for handoff-action args (task 0130): dry-run and apply
                // differ only in the writer (guard vs transactional), so they cannot drift.
                const botRegisterArgs = (
                    writeTransactional: GrokBotRegisterActionArgs['writeTransactional'],
                ): GrokBotRegisterActionArgs => ({
                    plugin,
                    entries: botEntries,
                    source: botSource,
                    materialize: botMaterialize,
                    dataRoot: botSandRoot.dataRoot,
                    writeTransactional,
                });
                if (options.dryRun) {
                    for (const item of botPlan.owned) {
                        echo(`grok-bot (dry-run): ${item.kind} workflows/${item.id} (${botMaterialize})`);
                    }
                    for (const id of botPlan.skippedForeign) echo(`grok-bot (dry-run): skip foreign workflow ${id}`);
                    // R2 (task 0130): preview the registration handoff + slash caveat; the
                    // guard writer fails loudly if a preview ever attempts a write.
                    const previewRegistry = createPostInstallRegistry();
                    previewRegistry.register(
                        'grok-bot',
                        createGrokBotRegisterAction(
                            botRegisterArgs(async () => {
                                throw new Error('preview attempted a write');
                            }),
                        ),
                    );
                    const previews = await runPostInstallActions(
                        {
                            target: 'grok-bot',
                            plugin,
                            installRoot: botSandRoot.dataRoot,
                            stagingRoot: outputDir,
                            dryRun: true,
                        },
                        previewRegistry.resolve('grok-bot'),
                    );
                    for (const message of previews.flatMap((result) => result.messages)) {
                        echo(`grok-bot (dry-run): ${message}`);
                    }
                } else {
                    const nowIso = new Date().toISOString();
                    const emitted = await emitGrokBotInstall({
                        entries: botEntries,
                        resolution: botSandRoot,
                        plugin,
                        source: botSource,
                        materialize: botMaterialize,
                        superskillVersion: cliVersion,
                        nowIso,
                        prune: options.prune === true,
                        pruneCandidates: botPlan.pruneCandidates,
                        // Receipt write lives inside the emit rollback scope (R6): a
                        // manifest failure restores prior Bot workflows/canonicals.
                        finalize: (installed) =>
                            (dependencies.writeInstallManifest ?? writeInstallManifest)(
                                botSandRoot.dataRoot,
                                'grok-bot',
                                plugin,
                                {
                                    schemaVersion: 1,
                                    plugin,
                                    target: 'grok-bot',
                                    channel: resolution.channel,
                                    upstreamVersion: resolution.upstreamVersion,
                                    ...(resolution.marketplaceLocator !== undefined
                                        ? { marketplaceLocator: resolution.marketplaceLocator }
                                        : {}),
                                    ...(resolvedRef !== undefined ? { resolvedRef } : {}),
                                    installedAt: nowIso,
                                    superskillVersion: cliVersion,
                                    installed,
                                    upstream: snapshotFiles(pluginRoot, listRegularFilesUnder(pluginRoot)),
                                    grokBot: {
                                        materialize: botMaterialize,
                                        ...grokBotFilterRecord(botProvides, botUnmet),
                                    },
                                    installProfile: botInstallProfile,
                                },
                            ),
                        // R9 (task 0130): registration handoff runs inside the emit
                        // transaction/rollback boundary, before the receipt and final echo.
                        postActions: (write) => {
                            const registry = createPostInstallRegistry();
                            registry.register('grok-bot', createGrokBotRegisterAction(botRegisterArgs(write)));
                            return { actions: registry.resolve('grok-bot'), stagingRoot: outputDir };
                        },
                    });
                    if (emitted.pruned.length > 0) {
                        echo(
                            `grok-bot: pruned ${emitted.pruned.length} obsolete workflow(s): ${emitted.pruned.join(', ')}`,
                        );
                    }
                    echo(`grok-bot: ${botEntries.length} skills at ${botSandRoot.workflowsDir}`);
                    // R1 (task 0130): prepared-handoff messages only — echoed after commit,
                    // never claiming registration success (R6).
                    for (const message of emitted.postInstall.messages) echo(`grok-bot: ${message}`);
                }
            }
        }

        // Step 2c: dsh MCP loader patch (task 1470 / B811). dsh reads MCP from its profile patch,
        // not from a project file, so the plugin's staged `mcp.json` is translated into loader
        // entries and merged into `~/.dsh/profiles/headless/cordis.patch.yml`. Install-only: no
        // skill writer, no other dsh file is touched, and a dry-run only previews.
        if (dshRequested) {
            const stagedMcp = join(outputDir, 'mcp.json');
            if (!mapResult.mcp || !existsSync(stagedMcp)) {
                throw new Error(
                    `Plugin '${plugin}' produces no mcp.json — target 'dsh' publishes only the MCP loader entry`,
                );
            }
            const parsedDsh = parseMcpDefinitions(stagedMcp);
            for (const item of parsedDsh.rejected) echoError(describeMcpRejection(item));
            if (parsedDsh.servers.length === 0) {
                throw new Error(`Plugin '${plugin}' mcp.json declares no server — nothing to publish to dsh`);
            }
            // Task 0186: dsh passes the shared ownership check and writes through planDshMcpPatch.
            const dshHome = resolve(resolveHomeDir());
            const dshResult = installMcpSource({
                definitions: parsedDsh.servers,
                sourceKind: 'plugin',
                sourceLabel: plugin,
                targets: ['dsh'],
                scope: 'global',
                scopeRoot: dshHome,
                home: dshHome,
                projectRoot: resolve(process.cwd()),
                dryRun: options.dryRun === true,
            });
            for (const message of dshResult.messages) echo(message);
            if (hasMcpConflict(dshResult)) options.onMcpConflict?.();
        }

        // Step 3: Build target-specific staging inputs through the conversion pipeline.
        const targetInputRoots = new Map<Target, string>();
        for (const target of execTargets) {
            const targetInputRoot = prepareTargetInput(outputDir, target, plugin);
            targetInputRoots.set(target, targetInputRoot);
        }

        // Step 4: Prepare skill-writer features and shared dispatch metadata.
        // omp and grok install natively (marketplace add + plugin install — see dispatch loop);
        // hermes reuses opencode's skill-writer output (see ADR-010).
        const skillFeatures: SkillWriterFeature[] = [];
        if (mapResult.skills + mapResult.commands + mapResult.subagents > 0) skillFeatures.push('skills');
        // Feature G6 (task 0186): MCP writes no longer flow through rulesync — it replaces the whole
        // MCP table and deletes servers it did not generate. The shared entry writer owns them.
        const MCP_ENTRY_WRITER_TARGETS: readonly Target[] = [
            'codex',
            'pi',
            'opencode',
            'antigravity-cli',
            'antigravity-ide',
        ];
        if (execTargets.includes('hermes') && !execTargets.includes('opencode') && !targetInputRoots.has('opencode')) {
            targetInputRoots.set('opencode', prepareTargetInput(outputDir, 'opencode', plugin));
        }
        const resultCounts: InstallResultCounts = {
            skillsCount: 0,
            commandsCount: 0,
            subagentsCount: 0,
            hooksCount: 0,
        };

        // R6 dual-path hygiene: Grok loads both native plugins (/plugin:cmd) and
        // ~/.agents skills (/plugin-cmd). Warn only when both are actually installed.
        // A skipped grok (CLI absent) must not warn — it writes nothing.
        const dualPathWriterTargets = installedTargets.filter(
            (t) =>
                t === 'codex' || t === 'pi' || t === 'opencode' || t === 'antigravity-cli' || t === 'antigravity-ide',
        );
        if (options.verbose && installedTargets.includes('grok') && dualPathWriterTargets.length > 0) {
            echo(
                'Warning: installing both grok (native plugin slash /plugin:cmd) and mapped targets ' +
                    'that adapt commands into ~/.agents/skills (slash /plugin-cmd). Grok scans both; prefer ' +
                    'colon form for plugin commands.',
            );
        }

        const marketplaceName = resolution.marketplaceName ?? 'superskill';
        const marketplaceRoot = resolution.marketplaceRoot ?? process.cwd();
        const registration = resolveMarketplaceRegistration(
            marketplaceRoot,
            marketplaceName,
            options.marketplaceSource ?? 'directory',
        );
        const hookEmitResults: EmitHooksResult[] = [];
        const scopeRoot = resolve(outputRoot);
        const homeRoot = resolve(resolveHomeDir());
        const hasOpencodeInRun = installedTargets.includes('opencode');

        const observeClaudeFiles = (): string[] => {
            const files: string[] = [];
            for (const root of new Set([resolveHomeDir(), outputRoot])) {
                const claudeCache = join(root, '.claude', 'plugins', 'cache', marketplaceName, plugin);
                if (existsSync(claudeCache)) files.push(...listRegularFilesUnder(claudeCache));
            }
            const claudeScoped = join(outputRoot, '.claude', 'plugins');
            if (existsSync(claudeScoped)) files.push(...pluginPrefixedEntries(claudeScoped, plugin));
            return files;
        };

        const runUnitTargets = async (
            unitTargets: Target[],
            unitContext: {
                ownsSharedScripts: boolean;
                staleInstructions: PlannedInstallMutations['staleInstructions'];
                tx?: FilesystemTransaction;
                reconciledNative?: ReadonlyMap<
                    string,
                    ReturnType<typeof recoverPendingTransactions>['reconciledNativeDispatches'] extends Map<
                        string,
                        infer V
                    >
                        ? V
                        : never
                >;
            },
        ): Promise<PlanTransactionPathInput[]> => {
            const extraLocalWritten: PlanTransactionPathInput[] = [];
            const recordExtraLocal = (target: Target, files: readonly string[]): void => {
                if (!unitContext.tx) return;
                const realScope = existsSync(scopeRoot) ? realpathSync(scopeRoot) : scopeRoot;
                for (const file of files) {
                    const abs = resolve(file);
                    if (!existsSync(abs)) continue;
                    try {
                        const st = lstatSync(abs);
                        if (st.isSymbolicLink() || !st.isFile()) continue;
                        const realFile = realpathSync(abs);
                        if (isUnderRoot(realScope, realFile)) {
                            extraLocalWritten.push({
                                path: realFile,
                                rootKind: 'scope',
                                targets: [target],
                                operation: 'write',
                                entryKind: 'file',
                            });
                        }
                    } catch {
                        // Ignore unreadable entries here; provenance verification enforces completeness.
                    }
                }
            };

            const unitWriterTargets = unitTargets.filter(
                (t) => t !== 'claude' && t !== 'hermes' && t !== 'omp' && t !== 'grok',
            );
            if (unitTargets.includes('hermes') && !hasOpencodeInRun && !unitWriterTargets.includes('opencode')) {
                unitWriterTargets.push('opencode');
            }

            // R4/R5 (task 0114): plugin-scoped --prune on flattened skills dests — runs BEFORE
            // the skill writer so it is true clean-before-write.
            if (options.prune) {
                const outputRootPre = options.outputRoot ?? (options.global ? resolveHomeDir() : process.cwd());
                prunePluginDestSkills(outputDir, plugin, unitTargets, outputRootPre, options);
            }

            if (unitWriterTargets.length > 0) {
                const usesProjectLayout = !options.global || options.outputRoot !== undefined;
                if (!options.dryRun && usesProjectLayout) {
                    const writerRoot = options.outputRoot ?? process.cwd();
                    for (const target of unitWriterTargets) {
                        const reldir = TARGET_SKILLS_RELDIR[target];
                        if (reldir) mkdirSync(join(writerRoot, reldir), { recursive: true });
                    }
                }
                if (options.verbose) echo(`Running skill writer for ${unitWriterTargets.join(', ')}...`);
                if (skillFeatures.length > 0) {
                    for (const target of unitWriterTargets) {
                        const targetFeatures: SkillWriterFeature[] =
                            target === 'opencode' ? [...skillFeatures, 'commands'] : skillFeatures;
                        const result = await runSkillWriterImpl(
                            [target],
                            targetFeatures,
                            targetInputRoots.get(target) ?? outputDir,
                            {
                                global: options.global,
                                dryRun: options.dryRun,
                                verbose: options.verbose,
                                outputRoot: options.outputRoot,
                            },
                        );
                        resultCounts.skillsCount += result.skillsCount;
                        resultCounts.commandsCount += result.commandsCount;
                        resultCounts.subagentsCount += result.subagentsCount;
                        resultCounts.hooksCount += result.hooksCount;
                        const expanded = expandInstallPaths(outputRoot, [
                            ...result.skillsPaths,
                            ...result.commandsPaths,
                            ...result.subagentsPaths,
                            ...result.hooksPaths,
                        ]);
                        const receiptTarget =
                            target === 'opencode' && !hasOpencodeInRun && unitTargets.includes('hermes')
                                ? 'hermes'
                                : target;
                        addReceiptFiles(receiptTarget, expanded);
                        recordExtraLocal(receiptTarget, expanded);
                        if (options.verbose) {
                            const reldir = options.global
                                ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
                                : TARGET_SKILLS_RELDIR[target];
                            if (reldir) {
                                const skillsDir = options.global
                                    ? join(resolveHomeDir(), reldir)
                                    : join(process.cwd(), reldir);
                                const total = options.dryRun ? result.skillsCount : countSkillsInDir(skillsDir);
                                echo(`  ${target}: ${total} skill(s) at ${skillsDir}`);
                            }
                        }
                    }
                }
                if (options.verbose) {
                    echo(
                        `  Skills written: ${resultCounts.skillsCount}, Commands: ${resultCounts.commandsCount}, Subagents: ${resultCounts.subagentsCount}, Hooks: ${resultCounts.hooksCount}`,
                    );
                }
            }

            // Feature G6 (task 0186): MCP entries are written per target through the ownership-aware
            // entry writer. `pi` now writes Pi's own file; `superskill install`
            // keeps claude/omp/grok on their native installers and dsh on its patch action.
            const mcpWriterTargets = unitTargets.filter((target) => MCP_ENTRY_WRITER_TARGETS.includes(target));
            const stagedMcpPath = join(outputDir, 'mcp.json');
            if (
                configuredFeatures.has('mcp') &&
                mapResult.mcp &&
                mcpWriterTargets.length > 0 &&
                existsSync(stagedMcpPath)
            ) {
                const parsedMcp = parseMcpDefinitions(stagedMcpPath);
                for (const item of parsedMcp.rejected) echoError(describeMcpRejection(item));
                const mcpScope = options.global ? 'global' : 'project';
                // A failure here propagates like a hook failure: the install unit rolls back.
                const mcpResult = installMcpSource({
                    definitions: parsedMcp.servers,
                    sourceKind: 'plugin',
                    sourceLabel: plugin,
                    targets: mcpWriterTargets,
                    scope: mcpScope,
                    scopeRoot: mcpScope === 'global' ? homeRoot : scopeRoot,
                    home: homeRoot,
                    projectRoot: scopeRoot,
                    dryRun: options.dryRun === true,
                });
                for (const message of mcpResult.messages) {
                    if (options.verbose || /conflict|unsupported/.test(message)) echo(`  ${message}`);
                }
                if (hasMcpConflict(mcpResult)) options.onMcpConflict?.();
                for (const outcome of mcpResult.outcomes) {
                    if (
                        outcome.path !== null &&
                        mcpResult.writtenFiles.includes(outcome.path) &&
                        typeof outcome.target === 'string' &&
                        (TARGETS as readonly string[]).includes(outcome.target)
                    ) {
                        addReceiptFiles(outcome.target as Target, [outcome.path]);
                        recordExtraLocal(outcome.target as Target, [outcome.path]);
                    }
                }
            }

            for (const target of unitTargets) {
                // Task 0192: Codex and Antigravity hooks are merged by owner into their native hook
                // files, and `.codex/config.toml` is never written.
                if (target === 'codex' || target === 'antigravity-cli' || target === 'antigravity-ide') {
                    if (!hooksBlockedByCliVersion) {
                        const canonicalDir = stagedSourceRoot(targetInputRoots.get(target), outputDir);
                        const emitOptions = { dryRun: options.dryRun === true, global: options.global };
                        const hookResult =
                            target === 'codex'
                                ? emitCodexHooks(canonicalDir, outputRoot, emitOptions, plugin)
                                : emitAntigravityHooks(canonicalDir, outputRoot, emitOptions, plugin, target);
                        hookEmitResults.push(hookResult);
                        resultCounts.hooksCount += hookResult.count;
                        if (!options.dryRun && hookResult.files.length > 0) {
                            const expandedHooks = expandInstallPaths(outputRoot, hookResult.files);
                            addReceiptFiles(target, expandedHooks);
                            recordExtraLocal(target, expandedHooks);
                        }
                        if (options.verbose) echo(`  ${hookResult.message}`);
                    } else if (options.verbose) {
                        echo(`  ${target} hooks: skipped (CLI below plugin minCliVersion)`);
                    }
                }
                // Task 0191: OpenCode 2.x hook modules are generated per plugin (rulesync's shared
                // rulesync-hooks.js does not load there). A legacy generated file is retired here.
                if (target === 'opencode') {
                    if (!hooksBlockedByCliVersion) {
                        const hookResult = emitOpenCodeNativeHooks(
                            stagedSourceRoot(targetInputRoots.get('opencode'), outputDir),
                            outputRoot,
                            { dryRun: options.dryRun === true, global: options.global },
                            plugin,
                        );
                        hookEmitResults.push(hookResult);
                        if (!options.dryRun && hookResult.files.length > 0) {
                            addReceiptFiles(target, hookResult.files);
                            recordExtraLocal(target, hookResult.files);
                        }
                        // The legacy file is shared: only a plugin that ships hooks replaces it.
                        if (mapResult.hooks) {
                            const legacy = retireLegacyOpenCodeHookFile(
                                outputRoot,
                                options.global,
                                plugin,
                                options.dryRun === true,
                            );
                            if (legacy.state === 'removed') echo(legacy.message);
                            else if (legacy.state === 'kept-hand-edited') echoError(legacy.message);
                        }
                        if (options.verbose) echo(`  ${hookResult.message}`);
                        for (const skipped of hookResult.skipped) {
                            if (options.verbose) echo(`  opencode: ${skipped}`);
                        }
                    }
                }
                if (target === 'claude') {
                    if (options.verbose) echo('Claude Code: registering marketplace and installing plugin...');
                    if (!options.dryRun) {
                        const reconciled = unitContext.reconciledNative?.get('claude');
                        if (reconciled) {
                            unitContext.tx?.recordNativeDispatch(reconciled);
                            addReceiptFiles(target, absoluteFilesFromNativeDispatch(reconciled, scopeRoot, homeRoot));
                            echo('claude: reconciled completed native dispatch from recovery journal.');
                        } else {
                            const cacheDir = join(resolveHomeDir(), '.claude', 'plugins', 'cache', marketplaceName);
                            if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true });
                            const preObserved = snapshotObservableNativeFiles(
                                observeClaudeFiles(),
                                scopeRoot,
                                homeRoot,
                            );
                            const attemptedAt = new Date().toISOString();
                            unitContext.tx?.recordNativeDispatch({
                                target: 'claude',
                                status: 'attempted',
                                attemptedAt,
                            });
                            try {
                                await runClaudeInstallImpl(registration, marketplaceName, plugin, options.global);
                            } catch (err) {
                                const postObserved = snapshotObservableNativeFiles(
                                    observeClaudeFiles(),
                                    scopeRoot,
                                    homeRoot,
                                );
                                const changed = !nativeFileMapsEqual(
                                    preObserved?.observableFiles,
                                    postObserved?.observableFiles,
                                );
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'claude',
                                    status: changed ? 'unknown' : 'failed',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    error: err instanceof Error ? err.message : String(err),
                                    ...(postObserved
                                        ? {
                                              observableRoot: postObserved.observableRoot,
                                              observableFiles: postObserved.observableFiles,
                                          }
                                        : {}),
                                });
                                throw err;
                            }
                            const observedFiles = observeClaudeFiles();
                            const postObserved = snapshotObservableNativeFiles(observedFiles, scopeRoot, homeRoot);
                            if (postObserved) {
                                addReceiptFiles(target, postObserved.absoluteFiles);
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'claude',
                                    status: 'completed',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    observableRoot: postObserved.observableRoot,
                                    observableFiles: postObserved.observableFiles,
                                });
                            } else {
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'claude',
                                    status: 'unknown',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    error: 'Native claude installer exited 0 with no observable native receipt files',
                                });
                            }
                        }
                    }
                }

                if (target === 'hermes') {
                    const srcTarget = 'opencode';
                    const dest = join(outputRoot, '.hermes', 'skills');
                    if (options.verbose) echo(`Copying to Hermes (from the OpenCode output): ${dest}...`);
                    if (!options.dryRun) {
                        const copied = copyDirectory(
                            join(stagedSourceRoot(targetInputRoots.get(srcTarget), outputDir), 'skills'),
                            dest,
                        );
                        const owned = copied.filter((file) => isPluginOwnedPath(file, plugin, dest));
                        addReceiptFiles(target, owned);
                        recordExtraLocal(target, owned);
                    }
                    if (!hooksBlockedByCliVersion) {
                        const hookResult = emitHermesHooks(
                            stagedSourceRoot(targetInputRoots.get(srcTarget), outputDir),
                            outputRoot,
                            { dryRun: options.dryRun, global: options.global },
                            plugin,
                        );
                        hookEmitResults.push(hookResult);
                        if (hookResult.emitted && hookResult.path) {
                            const expanded = expandInstallPaths(outputRoot, [hookResult.path]);
                            addReceiptFiles(target, expanded);
                            recordExtraLocal(target, expanded);
                        }
                        if (options.verbose) echo(`  ${hookResult.message}`);
                    } else if (options.verbose) {
                        echo('  Hermes hooks: skipped (CLI below plugin minCliVersion)');
                    }
                }

                if (target === 'omp') {
                    if (options.verbose) echo('OMP: registering marketplace and installing plugin...');
                    if (!options.dryRun) {
                        const reconciled = unitContext.reconciledNative?.get('omp');
                        if (reconciled) {
                            unitContext.tx?.recordNativeDispatch(reconciled);
                            addReceiptFiles(target, absoluteFilesFromNativeDispatch(reconciled, scopeRoot, homeRoot));
                            echo('omp: reconciled completed native dispatch from recovery journal.');
                        } else {
                            const preProbe = resolveOmpInstall(marketplaceName, plugin, options.global);
                            const preObserved = preProbe.installPath
                                ? snapshotObservableNativeFiles(
                                      listRegularFilesUnder(preProbe.installPath),
                                      scopeRoot,
                                      homeRoot,
                                  )
                                : undefined;
                            const attemptedAt = new Date().toISOString();
                            unitContext.tx?.recordNativeDispatch({
                                target: 'omp',
                                status: 'attempted',
                                attemptedAt,
                            });
                            try {
                                await runOmpInstallImpl(registration, marketplaceName, plugin, options.global);
                            } catch (err) {
                                const postProbe = resolveOmpInstall(marketplaceName, plugin, options.global);
                                const postObserved = postProbe.installPath
                                    ? snapshotObservableNativeFiles(
                                          listRegularFilesUnder(postProbe.installPath),
                                          scopeRoot,
                                          homeRoot,
                                      )
                                    : undefined;
                                const changed = !nativeFileMapsEqual(
                                    preObserved?.observableFiles,
                                    postObserved?.observableFiles,
                                );
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'omp',
                                    status: changed ? 'unknown' : 'failed',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    error: err instanceof Error ? err.message : String(err),
                                    ...(postObserved
                                        ? {
                                              observableRoot: postObserved.observableRoot,
                                              observableFiles: postObserved.observableFiles,
                                          }
                                        : {}),
                                });
                                throw err;
                            }
                            const probe = resolveOmpInstall(marketplaceName, plugin, options.global);
                            const installPath = probe.installPath;
                            if (installPath) {
                                const hookResult = postInstallOmp(pluginRoot, installPath, outputDir, plugin, {
                                    ...options,
                                    skipHooks: hooksBlockedByCliVersion,
                                });
                                const ompFiles = [...listRegularFilesUnder(installPath), ...hookResult.files];
                                addReceiptFiles(target, ompFiles);
                                const postObserved = snapshotObservableNativeFiles(ompFiles, scopeRoot, homeRoot);
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'omp',
                                    status: postObserved ? 'completed' : 'unknown',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    ...(postObserved
                                        ? {
                                              observableRoot: postObserved.observableRoot,
                                              observableFiles: postObserved.observableFiles,
                                          }
                                        : { error: 'OMP install path contained no observable regular files' }),
                                });
                                if (options.verbose) echo(`  ${hookResult.message}`);
                            } else {
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'omp',
                                    status: 'unknown',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    error: 'OMP native installer exited 0 with no resolvable install receipt',
                                });
                                echo(describeEmptyOmpResolution(marketplaceName, plugin, options.global, probe));
                            }
                        }
                    }
                }

                if (target === 'grok') {
                    if (options.verbose) echo('Grok: registering marketplace and installing plugin...');
                    if (!options.dryRun) {
                        const reconciled = unitContext.reconciledNative?.get('grok');
                        if (reconciled) {
                            unitContext.tx?.recordNativeDispatch(reconciled);
                            addReceiptFiles(target, absoluteFilesFromNativeDispatch(reconciled, scopeRoot, homeRoot));
                            echo('grok: reconciled completed native dispatch from recovery journal.');
                        } else {
                            const prePath = await resolveGrokInstallPath(plugin, executor);
                            const preObserved = prePath
                                ? snapshotObservableNativeFiles(listRegularFilesUnder(prePath), scopeRoot, homeRoot)
                                : undefined;
                            const attemptedAt = new Date().toISOString();
                            unitContext.tx?.recordNativeDispatch({
                                target: 'grok',
                                status: 'attempted',
                                attemptedAt,
                            });
                            try {
                                await runGrokInstallImpl(registration, marketplaceName, plugin, pluginRoot);
                            } catch (err) {
                                const postPath = await resolveGrokInstallPath(plugin, executor);
                                const postObserved = postPath
                                    ? snapshotObservableNativeFiles(
                                          listRegularFilesUnder(postPath),
                                          scopeRoot,
                                          homeRoot,
                                      )
                                    : undefined;
                                const changed = !nativeFileMapsEqual(
                                    preObserved?.observableFiles,
                                    postObserved?.observableFiles,
                                );
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'grok',
                                    status: changed ? 'unknown' : 'failed',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    error: err instanceof Error ? err.message : String(err),
                                    ...(postObserved
                                        ? {
                                              observableRoot: postObserved.observableRoot,
                                              observableFiles: postObserved.observableFiles,
                                          }
                                        : {}),
                                });
                                throw err;
                            }
                            const grokInstallPath = await resolveGrokInstallPath(plugin, executor);
                            if (grokInstallPath) {
                                const grokFiles = listRegularFilesUnder(grokInstallPath);
                                addReceiptFiles(target, grokFiles);
                                const postObserved = snapshotObservableNativeFiles(grokFiles, scopeRoot, homeRoot);
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'grok',
                                    status: postObserved ? 'completed' : 'unknown',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    ...(postObserved
                                        ? {
                                              observableRoot: postObserved.observableRoot,
                                              observableFiles: postObserved.observableFiles,
                                          }
                                        : { error: 'Grok install path contained no observable regular files' }),
                                });
                            } else {
                                unitContext.tx?.recordNativeDispatch({
                                    target: 'grok',
                                    status: 'unknown',
                                    attemptedAt,
                                    completedAt: new Date().toISOString(),
                                    error: 'Grok native installer exited 0 but plugin list returned no install path',
                                });
                            }
                            if (options.verbose) {
                                if (grokInstallPath) {
                                    echo(`  Grok install path: ${grokInstallPath}`);
                                } else {
                                    echo(
                                        '  Grok install path not found via plugin list — install may still have succeeded',
                                    );
                                }
                            }
                        }
                    }
                }

                if (target === 'pi') {
                    const provided = readDeclaredPiExtensions(pluginRoot);
                    const desiredBasenames = provided.map((ext) => basename(ext));

                    if (provided.length > 0) {
                        const piPluginsDir = join(outputRoot, '.pi', 'agent', 'plugins', plugin);
                        if (!options.dryRun) {
                            mkdirSync(piPluginsDir, { recursive: true });
                            for (const ext of provided) {
                                const source = join(pluginRoot, ext);
                                const result = await Bun.build({
                                    entrypoints: [source],
                                    target: 'bun',
                                    format: 'esm',
                                    outdir: piPluginsDir,
                                    naming: '[name].ts',
                                    external: ['@earendil-works/pi-coding-agent'],
                                });
                                if (!result.success) {
                                    const logs = result.logs.map(String).join('\n');
                                    throw new Error(`Failed to bundle Pi extension ${ext}${logs ? `:\n${logs}` : ''}`);
                                }
                            }
                            reconcileOwnedPiPackage(outputRoot, plugin, desiredBasenames, options);
                            const pkgJson = {
                                name: plugin,
                                version: '0.1.0',
                                private: true,
                                pi: { extensions: desiredBasenames.map((name) => `./${name}`) },
                            };
                            writeFileSync(join(piPluginsDir, 'package.json'), `${JSON.stringify(pkgJson, null, 2)}\n`);
                            const bundledFiles = listRegularFilesUnder(piPluginsDir);
                            addReceiptFiles(target, bundledFiles);
                            recordExtraLocal(target, bundledFiles);
                            const piSettingsPath = join(outputRoot, '.pi', 'agent', 'settings.json');
                            try {
                                const existing = existsSync(piSettingsPath)
                                    ? (JSON.parse(readFileSync(piSettingsPath, 'utf-8')) as Record<string, unknown>)
                                    : {};
                                const packages = (existing.packages as string[]) ?? [];
                                const piAgentDir = join(outputRoot, '.pi', 'agent');
                                const packageRef = relative(piAgentDir, piPluginsDir);
                                if (!packages.includes(packageRef)) {
                                    packages.push(packageRef);
                                    existing.packages = packages;
                                    writeFileSync(piSettingsPath, `${JSON.stringify(existing, null, 2)}\n`);
                                }
                                if (existsSync(piSettingsPath)) {
                                    addReceiptFiles(target, [piSettingsPath]);
                                    recordExtraLocal(target, [piSettingsPath]);
                                }
                            } catch {
                                // settings.json read/write failure — non-fatal
                            }
                            prunePiHookModules(piExtensionsDir(outputRoot, options.global), plugin);
                            prunePiShimHooks(outputRoot, options.global, plugin);
                            if (options.verbose) echo(`  Pi extensions: installed to ${piPluginsDir}`);
                        } else {
                            reconcileOwnedPiPackage(outputRoot, plugin, desiredBasenames, options);
                        }
                    } else if (!hooksBlockedByCliVersion) {
                        reconcileOwnedPiPackage(outputRoot, plugin, [], options);
                        const hookResult = emitPiNativeHooks(
                            stagedSourceRoot(targetInputRoots.get('pi'), outputDir),
                            outputRoot,
                            { dryRun: options.dryRun, global: options.global },
                            plugin,
                        );
                        hookEmitResults.push(hookResult);
                        if (!options.dryRun && hookResult.files.length > 0) {
                            addReceiptFiles(target, hookResult.files);
                            recordExtraLocal(target, hookResult.files);
                        }
                        if (options.verbose) echo(`  ${hookResult.message}`);
                    } else {
                        reconcileOwnedPiPackage(outputRoot, plugin, [], options);
                        if (options.verbose) echo('  Pi hooks: skipped (CLI below plugin minCliVersion)');
                    }

                    const agentsDir = join(pluginRoot, 'agents');
                    if (configuredFeatures.has('subagents') && existsSync(agentsDir) && !options.dryRun) {
                        const piAgentsDir = join(outputRoot, '.pi', 'agent', 'agents');
                        mkdirSync(piAgentsDir, { recursive: true });
                        for (const entry of readdirSync(agentsDir)) {
                            if (!entry.endsWith('.md')) continue;
                            const agentName = entry.replace(/\.md$/, '');
                            const expectedName = `${plugin}-${agentName}`;
                            const source = readFileSync(join(agentsDir, entry), 'utf-8');
                            const skillExists = (bare: string) => existsSync(join(pluginRoot, 'skills', bare));
                            const adapted = adaptSubagentToPi(source, expectedName, plugin, skillExists);
                            const agentOut = join(piAgentsDir, `${expectedName}.md`);
                            writeFileSync(agentOut, adapted);
                            addReceiptFiles(target, [agentOut]);
                            recordExtraLocal(target, [agentOut]);
                        }
                        if (options.verbose) echo(`  Pi agents: dispatched to ${piAgentsDir}`);
                    }
                }

                if (target === 'codex') {
                    const agentsDir = join(pluginRoot, 'agents');
                    if (configuredFeatures.has('subagents') && existsSync(agentsDir) && !options.dryRun) {
                        const codexAgentsDir = join(outputRoot, '.codex', 'agents');
                        mkdirSync(codexAgentsDir, { recursive: true });
                        for (const entry of readdirSync(agentsDir)) {
                            if (!entry.endsWith('.md')) continue;
                            const agentName = entry.replace(/\.md$/, '');
                            const expectedName = `${plugin}-${agentName}`;
                            const source = readFileSync(join(agentsDir, entry), 'utf-8');
                            const adapted = adaptSubagentToCodex(source, expectedName, plugin);
                            const agentOut = join(codexAgentsDir, `${expectedName}.toml`);
                            writeFileSync(agentOut, adapted);
                            addReceiptFiles(target, [agentOut]);
                            recordExtraLocal(target, [agentOut]);
                        }
                        if (options.verbose) echo(`  Codex agents: dispatched to ${codexAgentsDir}`);
                    }
                }
            }

            // Step 5: Magents, plugin rules, and shared scripts for this commit unit.
            const preserved = options.updateGuard?.preservedPaths;
            const magentFiles = emitMagents(
                plugin,
                unitTargets,
                outputDir,
                outputRoot,
                options,
                preserved,
                installedTargets,
            );
            for (const [target, files] of magentFiles) {
                addReceiptFiles(target, files);
                recordExtraLocal(target, files);
            }
            const ruleFilesWritten = emitPluginRules(pluginRoot, unitTargets, outputRoot, options, preserved);
            for (const [target, files] of ruleFilesWritten) {
                addReceiptFiles(target, files);
                recordExtraLocal(target, files);
            }
            retireStaleInstructions(unitTargets, unitContext.staleInstructions, options.dryRun);
            if (unitContext.ownsSharedScripts) {
                const scriptCount = stagePluginScripts(outputDir, plugin, outputRoot, options, mapResult.scripts, {
                    resolution,
                    resolvedRef,
                    installedAt,
                });
                if (scriptCount > 0 && !options.dryRun) {
                    const scriptDest = join(outputRoot, '.agents', 'scripts', plugin);
                    const scriptFiles = listRegularFilesUnder(scriptDest);
                    for (const target of unitTargets) {
                        if (!NATIVE_HOST_TARGETS.has(target)) {
                            addReceiptFiles(target, scriptFiles);
                            recordExtraLocal(target, scriptFiles);
                        }
                    }
                }
            }
            return extraLocalWritten;
        };

        const needsSharedScriptsRoot = installedTargets.some((t) => !NATIVE_HOST_TARGETS.has(t));

        const mutationPlan = planInstallMutations({
            plugin,
            pluginRoot,
            outputDir,
            targets: installedTargets,
            targetInputRoots,
            scopeRoot,
            homeRoot,
            options,
            configuredFeatures,
            mapResult,
            hooksBlockedByCliVersion,
            mappedSkillNames,
        });

        if (options.dryRun) {
            await runUnitTargets(installedTargets, {
                ownsSharedScripts: needsSharedScriptsRoot,
                staleInstructions: mutationPlan.staleInstructions,
            });
            if (!needsSharedScriptsRoot && options.verbose && mapResult.scripts > 0) {
                echo(
                    '  Plugin scripts: native targets include scripts/ via host plugin install (no shared-root stage)',
                );
            }
            if (!options.verbose) {
                for (const result of hookEmitResults) {
                    echo(result.message);
                }
            }
            // F2 (task 0127 R2): dry-run suppresses target writes, guards, and journals.
            echo('[DRY-RUN] No files were written to install targets.');
        } else {
            if (installedTargets.length > 0) {
                const upstreamFiles = listRegularFilesUnder(pluginRoot);
                if (upstreamFiles.length === 0) {
                    throw new Error(`Install provenance inventory is empty for upstream plugin root: ${pluginRoot}`);
                }
                const upstream = snapshotFiles(pluginRoot, upstreamFiles);
                const sourceIdentity: TransactionSourceIdentity = {
                    plugin,
                    channel: resolution.channel,
                    upstreamVersion: resolution.upstreamVersion,
                    upstreamCanonicalHash: upstream.canonicalHash,
                    ...(resolution.marketplaceLocator !== undefined
                        ? { marketplaceLocator: resolution.marketplaceLocator }
                        : {}),
                    ...(resolvedRef !== undefined ? { resolvedRef } : {}),
                };
                const effectiveFeatures = ALL_MAP_FEATURES.filter((feature) => configuredFeatures.has(feature));
                const installProfileByTarget = computeEffectiveInstallProfiles({
                    plugin,
                    outputDir,
                    targets: installedTargets,
                    features: effectiveFeatures,
                    requestedMagent: options.magent,
                    prune: options.prune === true,
                });

                await withInstallMutationGuards(scopeRoot, homeRoot, mutationPlan.hasAnyHomePaths, async () => {
                    if (options.updateGuard?.expectedSource) {
                        assertExpectedSourceIdentity(
                            plugin,
                            pluginRoot,
                            resolution.upstreamVersion,
                            resolvedRef,
                            resolvedCommitSha,
                            options.updateGuard.expectedSource,
                        );
                    }
                    if (options.updateGuard?.expectedPreimages) {
                        assertExpectedLivePreimages(options.updateGuard.expectedPreimages, scopeRoot, homeRoot);
                    }
                    if (options.updateGuard?.ownedPaths) {
                        assertUnownedWriteSafety(
                            options.updateGuard.ownedPaths,
                            mutationPlan.commitUnits.flatMap((unit) => unit.plannedPaths),
                            options.updateGuard.expectedPreimages,
                            scopeRoot,
                            homeRoot,
                        );
                    }
                    const recovery = recoverPendingTransactions({
                        scopeRoot,
                        homeRoot,
                        plugin,
                        targets: installedTargets,
                        plannedPaths: mutationPlan.allPlannedPaths,
                        source: sourceIdentity,
                    });
                    const committedTargets: Target[] = [];
                    const remainingTargetsByJournal = new Map<string, Set<string>>();
                    for (const [journalPath, targetsForJournal] of recovery.supersededJournalTargets) {
                        remainingTargetsByJournal.set(journalPath, new Set(targetsForJournal));
                    }

                    for (const unit of mutationPlan.commitUnits) {
                        const tx = new FilesystemTransaction({
                            transactionsDir: installTransactionsDir(scopeRoot),
                            source: sourceIdentity,
                            targets: unit.targets,
                            scopeRoot,
                            homeRoot,
                        });
                        let backupsSnapshotted = false;
                        try {
                            for (const plannedEntry of unit.plannedPaths) {
                                tx.planPath(plannedEntry);
                            }
                            tx.prepare();
                            tx.snapshotBackups();
                            backupsSnapshotted = true;

                            const preservedSnapshots = capturePreservedUnitState(
                                options.updateGuard?.preservedPaths,
                                unit.plannedPaths,
                                scopeRoot,
                                homeRoot,
                            );

                            const extraWritten = await runUnitTargets(unit.targets, {
                                ownsSharedScripts: unit.ownsSharedScripts,
                                staleInstructions: mutationPlan.staleInstructions,
                                tx,
                                reconciledNative: recovery.reconciledNativeDispatches,
                            });
                            restorePreservedUnitState(preservedSnapshots);
                            tx.markApplied(extraWritten);
                            writeInstallProvenance({
                                plugin,
                                targets: unit.targets,
                                outputRoot,
                                pluginRoot,
                                resolution,
                                resolvedRef,
                                receipts,
                                addReceiptFiles,
                                mappedSkillNames,
                                useGlobalSkillsLayout: options.global && options.outputRoot === undefined,
                                writer: dependencies.writeInstallManifest ?? writeInstallManifest,
                                nowIso: installedAt,
                                upstream,
                                installProfileByTarget,
                                preservedPaths: options.updateGuard?.preservedPaths,
                                plannedPathsByTarget: mutationPlan.byTarget,
                                onReceiptWritten: (manifestPath) => tx.recordReceiptWritten(manifestPath),
                            });
                            const unitTargetSet = new Set<string>(unit.targets);
                            const unitSuperseded: string[] = [];
                            for (const [journalPath, pendingTargets] of remainingTargetsByJournal) {
                                const remainingAfterUnit = [...pendingTargets].filter((t) => !unitTargetSet.has(t));
                                if (remainingAfterUnit.length === 0) {
                                    unitSuperseded.push(journalPath);
                                }
                            }
                            tx.markCommitted(unitSuperseded);
                            for (const journalPath of unitSuperseded) {
                                remainingTargetsByJournal.delete(journalPath);
                            }
                            for (const pendingTargets of remainingTargetsByJournal.values()) {
                                for (const target of unit.targets) pendingTargets.delete(target);
                            }
                            committedTargets.push(...unit.targets);
                        } catch (err) {
                            const causeMessage = err instanceof Error ? err.message : String(err);
                            const rollback = backupsSnapshotted
                                ? tx.rollbackDurable(causeMessage)
                                : (() => {
                                      tx.abortPrepared();
                                      return { restoredPaths: [], failedPaths: [], nativeDispatches: [] };
                                  })();
                            const { diagnosticLines, combinedErrorMessage } = formatInstallFailureDetails({
                                causeMessage,
                                failedUnitTargets: unit.targets,
                                committedTargets,
                                rollback,
                            });
                            for (const line of diagnosticLines) echoError(line);
                            throw new Error(combinedErrorMessage);
                        }
                    }
                });

                if (!needsSharedScriptsRoot && options.verbose && mapResult.scripts > 0) {
                    echo(
                        '  Plugin scripts: native targets include scripts/ via host plugin install (no shared-root stage)',
                    );
                }
            }

            if (!options.verbose) {
                for (const result of hookEmitResults) {
                    echo(result.message);
                }
            }
            const suffix = skippedTargets.size > 0 ? ` (skipped: ${[...skippedTargets].join(', ')})` : '';
            // grok-bot is partitioned out of installedTargets, but a throw above means
            // reaching this line installed it. Count it in the summary.
            const summarized = installedTargets.length + (botRequested ? 1 : 0) + (dshRequested ? 1 : 0);
            echo(`Installed '${plugin}' to ${summarized} target(s)${suffix}.`);
        }
    } finally {
        rmSync(stageParent, { recursive: true, force: true });
    }
}

/**
 * Manifest slice recording the task 0162 filter options. Written additively: an
 * install that supplies neither flag keeps the pre-0162 receipt shape, so existing
 * receipts stay valid and reinstall exactly as before.
 */
function grokBotFilterRecord(
    provides: readonly RuntimeRequirement[],
    unmet: GrokBotUnmetPolicy,
): { provides?: string[]; unmet?: GrokBotUnmetPolicy } {
    return {
        ...(provides.length > 0 ? { provides: [...provides] } : {}),
        ...(unmet !== 'exclude' ? { unmet } : {}),
    };
}

/**
 * Emit one Cursor-plugin bundle (task 0161 R1–R4): budget/lint, foreign-bundle
 * guard, then full-mode emission against `<pluginDir>/skills` plus the two owned
 * metadata files, all inside one rollback boundary. Never touches the Sand root
 * and writes no registration handoff.
 */
async function installCursorPluginBundle(args: {
    plugin: string;
    pluginRoot: string;
    pluginDir: string;
    entries: readonly BotSkillEntry[];
    source: GrokBotSource;
    /** Staging root whose `mcp.json` the mapper produced, when `stagedMcp`. */
    stagingDir: string;
    stagedMcp: boolean;
    upstreamVersion: string;
    /** Requirements this Bot provides, recorded in the receipt (task 0162 R5). */
    botProvides: RuntimeRequirement[];
    /** Unmet-entry policy, recorded in the receipt (task 0162 R5). */
    botUnmet: GrokBotUnmetPolicy;
    /** Effective installation profile recorded in the receipt (task 0175 R2). */
    installProfile: InstallProfile;
    dryRun: boolean;
    prune: boolean;
    superskillVersion: string;
    /** Manifest writer (injectable so a forced failure can prove the rollback). */
    writeManifest: typeof writeInstallManifest;
}): Promise<void> {
    // R4: the budget and description lint run before any write, and in --dry-run.
    const lint = lintGrokBotPluginEntries(args.entries, args.plugin);
    for (const finding of lint.findings) {
        echo(`grok-bot: lint ${finding.severity} ${finding.id}: ${finding.reason}`);
    }
    if (lint.overCap) {
        throw new Error(
            `grok-bot: bundle has ${args.entries.length} skill entries, over the ${GROK_BOT_PLUGIN_SKILL_CAP}-entry Cursor plugin cap`,
        );
    }
    if (lint.findings.some((finding) => finding.severity === 'error')) {
        throw new Error('grok-bot: lint errors in the Cursor plugin bundle — nothing was written');
    }
    // R3: a manifest we did not write is someone else's bundle — never overwrite it.
    if (
        existsSync(join(args.pluginDir, CURSOR_PLUGIN_MANIFEST)) &&
        !existsSync(installManifestPath(args.pluginDir, 'grok-bot', args.plugin))
    ) {
        throw new Error(
            `grok-bot: '${args.pluginDir}' already holds a ${CURSOR_PLUGIN_MANIFEST} bundle superskill did not install — ` +
                'remove it or choose another --plugin-dir',
        );
    }
    const roots = pluginBundleResolution(args.pluginDir);
    const plan = planGrokBotInstall({
        entries: args.entries,
        resolution: roots,
        plugin: args.plugin,
        source: args.source,
        prune: args.prune,
        materialize: 'plugin',
    });
    const extraFiles = new Map<string, Buffer>();
    extraFiles.set(
        CURSOR_PLUGIN_MANIFEST,
        Buffer.from(
            renderCursorPluginManifest({
                plugin: args.plugin,
                description: readPluginJsonDescription(args.pluginRoot),
                version: SEMVER_RE.test(args.upstreamVersion) ? args.upstreamVersion : undefined,
            }),
        ),
    );
    if (args.stagedMcp) {
        // Cursor expands ${CURSOR_PLUGIN_ROOT}; the standard ${PLUGIN_ROOT} stays literal there.
        const mcp = readFileSync(join(args.stagingDir, 'mcp.json'), 'utf-8').replaceAll(
            `\${PLUGIN_ROOT}`,
            `\${CURSOR_PLUGIN_ROOT}`,
        );
        extraFiles.set('mcp.json', Buffer.from(mcp));
    }
    if (args.dryRun) {
        for (const item of plan.owned) echo(`grok-bot (dry-run): skill skills/${item.id} (plugin)`);
        for (const id of plan.skippedForeign) echo(`grok-bot (dry-run): skip foreign skill ${id}`);
        for (const rel of extraFiles.keys()) echo(`grok-bot (dry-run): write ${rel}`);
        return;
    }
    const nowIso = new Date().toISOString();
    const emitted = await emitGrokBotInstall({
        entries: args.entries,
        resolution: roots,
        plugin: args.plugin,
        source: args.source,
        materialize: 'plugin',
        superskillVersion: args.superskillVersion,
        nowIso,
        prune: args.prune,
        pruneCandidates: plan.pruneCandidates,
        extraFiles,
        // The bundle manifest lives under the bundle root and is written inside the
        // emission's rollback scope, exactly like the Sand-root receipt.
        finalize: (installed) =>
            args.writeManifest(args.pluginDir, 'grok-bot', args.plugin, {
                schemaVersion: 1,
                plugin: args.plugin,
                target: 'grok-bot',
                channel: args.source.channel,
                upstreamVersion: args.upstreamVersion,
                installedAt: nowIso,
                superskillVersion: args.superskillVersion,
                installed,
                upstream: snapshotFiles(args.pluginRoot, listRegularFilesUnder(args.pluginRoot)),
                grokBot: { materialize: 'plugin', ...grokBotFilterRecord(args.botProvides, args.botUnmet) },
                installProfile: args.installProfile,
            }),
    });
    if (emitted.pruned.length > 0) {
        echo(`grok-bot: pruned ${emitted.pruned.length} obsolete skill(s): ${emitted.pruned.join(', ')}`);
    }
    echo(`grok-bot: ${args.entries.length} skills in Cursor plugin bundle at ${args.pluginDir}`);
    // Task 0188: a generated bundle proves `generated` only — never `installed`. The receipt lands
    // under the user's home scope beside the other MCP receipts; sign-in and discovery arrive later
    // through `mcp verify --observed`.
    if (args.stagedMcp) {
        // Parse the staged (pre-substitution) definition: the bundle's Cursor root variable is a
        // Grok Bot target substitution and would reject as an unsupported reference.
        const stagedMcp = join(args.stagingDir, 'mcp.json');
        if (existsSync(stagedMcp)) {
            const parsedBundle = parseMcpDefinitions(stagedMcp);
            const home = resolveHomeDir();
            const at = nowIso;
            for (const server of parsedBundle.servers) {
                const identity = {
                    server: server.name,
                    source: join(args.pluginRoot, 'mcp.json'),
                    target: 'grok-bot',
                    scope: 'global' as const,
                    mode: 'bundle',
                };
                const receipt = recordMcpObservation(null, identity, {
                    stage: 'generated',
                    origin: 'config-readback',
                    at,
                    expiresAt: mcpExpiresAt(at),
                });
                writeMcpReceipt(home, receipt);
            }
        }
    }
}

/**
 * Default process execution port for native install steps (no-direct-process-spawn:
 * all spawning routes through ts-runtime). The stream policy preserves the old
 * `stdout/stderr: 'inherit'` behavior for checked steps; capture sites pass
 * `forceBuffered: true` per call.
 */
const defaultProcessExecutor: ProcessExecutor = new NodeProcessExecutor({ output: { mode: 'stream', isTTY: true } });

/**
 * Directories a host CLI lands in without being on `PATH`: Claude Code's native installer
 * (`~/.local/bin`), its legacy local-npm install (`~/.claude/local`), bun globals, and the
 * conventional system bin.
 */
function hostCliSearchDirs(): string[] {
    const home = resolveHomeDir();
    return [join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.bun', 'bin'), '/usr/local/bin'];
}

/**
 * True when this process owns the host CLI spawn. An injected executor (container, remote
 * runner, test recorder) resolves the CLI in its own environment; probing this machine's FS
 * for it would skip targets that exist where the launch really happens.
 */
function ownsHostLaunch(executor: ProcessExecutor | undefined): boolean {
    return (executor ?? defaultProcessExecutor) === defaultProcessExecutor;
}

/** Host CLI to spawn: the resolved absolute path for a launch we own, else the caller's name. */
function hostCliFor(executor: ProcessExecutor, target: 'claude' | 'omp' | 'grok'): string {
    return ownsHostLaunch(executor) ? requireHostCli(target, target) : target;
}

/**
 * Resolve a host CLI (`claude`/`omp`/`grok`) to an absolute path.
 *
 * `PATH` alone is not enough: the Claude Code native installer writes `~/.local/bin/claude`
 * and does not edit `PATH`, so a bare `claude` spawn fails with ENOENT on a correctly
 * installed host (and ts-runtime reports that as a signal-less null exit code, losing the cause).
 */
export function resolveHostCli(name: string): string | undefined {
    const onPath = Bun.which(name, { PATH: getEnvVar('PATH') ?? '' });
    if (onPath !== null) return onPath;
    for (const dir of hostCliSearchDirs()) {
        const candidate = join(dir, name);
        try {
            // Executable only: parity with Bun.which, which never returns a non-executable hit.
            if ((statSync(candidate).mode & 0o111) !== 0) return candidate;
        } catch {
            // Absent — try the next directory.
        }
    }
    return undefined;
}

/** Resolve a host CLI or throw an actionable error naming the install/PATH fix and the target opt-out. */
export function requireHostCli(name: string, target: Target): string {
    const resolved = resolveHostCli(name);
    if (resolved !== undefined) return resolved;
    throw new Error(
        `'${name}' CLI not found: not on PATH and not in ${hostCliSearchDirs().join(', ')}. ` +
            `Install ${name}, add its directory to PATH, or install without it: --targets <list> (drop '${target}')`,
    );
}

/** Native (host plugin) targets that need a host CLI, and whether a caller injected the installer. */
function nativeHostClis(dependencies: InstallDependencies): Array<{ target: Target; cli: string; injected: boolean }> {
    return [
        { target: 'claude', cli: 'claude', injected: dependencies.runClaudeInstall !== undefined },
        { target: 'omp', cli: 'omp', injected: dependencies.runOmpInstall !== undefined },
        { target: 'grok', cli: 'grok', injected: dependencies.runGrokInstall !== undefined },
    ];
}

/**
 * Spawn a CLI step and fail loudly on a non-zero exit. A swallowed failure here
 * would let `executeInstall` report "Installed" for a target that never installed.
 */
export async function runCheckedCommand(
    argv: [string, ...string[]],
    label: string,
    executor: ProcessExecutor = defaultProcessExecutor,
): Promise<void> {
    const result = await executor.run({ command: argv[0], args: argv.slice(1), label });
    if (result.exitCode !== 0) {
        // A signal-less null exit code means the process never started (ts-runtime drops the
        // execa ENOENT cause), so name the real reason instead of "spawn failure".
        const why =
            result.exitCode !== null
                ? `exit code ${result.exitCode}`
                : result.signal !== undefined
                  ? `signal ${result.signal}`
                  : 'command not found or not executable (spawn failed before start) — check PATH';
        throw new Error(`${label} failed with ${why}: ${argv.join(' ')}`);
    }
}

/**
 * Default Claude Code installer — registers the marketplace then installs
 * the plugin. Uses `registration.source` so `--marketplace-source github`
 * spawns `claude plugin marketplace add gobing-ai/superskill` instead of
 * a local absolute path. Exposed as a dependency so tests can mock spawns.
 */
async function defaultRunClaudeInstall(
    registration: MarketplaceRegistration,
    marketplaceName: string,
    plugin: string,
    global: boolean,
    executor: ProcessExecutor = defaultProcessExecutor,
): Promise<void> {
    // Same defense as grok/omp install helpers: marketplace + plugin key the
    // `plugin@marketplace` address and must be single path segments.
    assertSafePathSegment(marketplaceName, 'marketplace name');
    assertSafePathSegment(plugin, 'plugin name');

    // Absolute path: `PATH` may omit the native installer's `~/.local/bin`.
    const claudeCli = hostCliFor(executor, 'claude');

    // marketplace add is idempotent — if already registered, claude CLI exits 0
    // with a notice. source is either an absolute path (directory mode) or an
    // `owner/repo` slug (github mode).
    await runCheckedCommand(
        [claudeCli, 'plugin', 'marketplace', 'add', registration.source],
        'claude plugin marketplace add',
        executor,
    );

    // Install the plugin from the registered marketplace.
    await runCheckedCommand(
        [claudeCli, 'plugin', 'install', `${plugin}@${marketplaceName}`, '--scope', global ? 'user' : 'project'],
        'claude plugin install',
        executor,
    );
}

// ── OMP native install helpers (task 0073) ──────────────────────────────────

/** Minimal OMP installed_plugins.json entry shape (see vendors/.../marketplace/types.ts). */
interface OmpPluginEntry {
    scope: 'user' | 'project';
    /** Absolute path to cached plugin directory. */
    installPath: string;
}

/** Minimal OMP registry shape — MUST match ClaudePluginsRegistry for parsing compatibility. */
interface OmpPluginsRegistry {
    version: number;
    plugins: Record<string, OmpPluginEntry[]>;
}

// ── Grok native install helpers (task 0078) ─────────────────────────────────

/** Minimal entry from `grok plugin list --json` (verified Grok 0.2.93). */
export interface GrokPluginListEntry {
    status?: string;
    name: string;
    repo_key?: string;
    version?: string;
    /** Absolute path under `~/.grok/installed-plugins/`. */
    path: string;
    source?: string;
    marketplace?: string | null;
}

/**
 * Parse `grok plugin list --json` output into install entries. Returns an empty
 * array when the payload is not a JSON array (malformed / empty).
 */
export function parseGrokPluginListJson(json: string): GrokPluginListEntry[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(json) as unknown;
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) return [];
    const out: GrokPluginListEntry[] = [];
    for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.name !== 'string' || typeof rec.path !== 'string') continue;
        out.push({
            status: typeof rec.status === 'string' ? rec.status : undefined,
            name: rec.name,
            repo_key: typeof rec.repo_key === 'string' ? rec.repo_key : undefined,
            version: typeof rec.version === 'string' ? rec.version : undefined,
            path: rec.path,
            source: typeof rec.source === 'string' ? rec.source : undefined,
            marketplace: rec.marketplace === null || typeof rec.marketplace === 'string' ? rec.marketplace : undefined,
        });
    }
    return out;
}

/**
 * Resolve an installed Grok plugin path from already-parsed list entries.
 * Prefers `status === 'installed'` when multiple rows share a name.
 */
export function resolveGrokInstallPathFromList(
    entries: readonly GrokPluginListEntry[],
    plugin: string,
): string | undefined {
    const matches = entries.filter((e) => e.name === plugin);
    if (matches.length === 0) return undefined;
    const installed = matches.find((e) => e.status === 'installed');
    return (installed ?? matches[0])?.path;
}

/**
 * Resolve the install path Grok is using for `plugin` via `grok plugin list --json`.
 * Falls back to `undefined` when the binary is missing, the list is empty, or the
 * name is absent — callers must not treat Claude-compat paths as success criteria.
 */
export async function resolveGrokInstallPath(
    plugin: string,
    executor: ProcessExecutor = defaultProcessExecutor,
): Promise<string | undefined> {
    try {
        const grokCli = ownsHostLaunch(executor) ? resolveHostCli('grok') : 'grok';
        if (grokCli === undefined) return undefined;
        const result = await executor.run({
            command: grokCli,
            args: ['plugin', 'list', '--json'],
            forceBuffered: true,
        });
        if (result.exitCode !== 0) return undefined;
        return resolveGrokInstallPathFromList(parseGrokPluginListJson(result.stdout), plugin);
    } catch {
        return undefined;
    }
}

/**
 * Default Grok installer (Grok Build ≥ 0.2.93).
 *
 * Live CLI contract (verified 2026-07-12):
 * - `grok plugin marketplace add <path|url>` — exit 1 with "already configured" on re-add
 * - `grok plugin install <source> --trust` — source is git URL / GitHub shorthand / **local path**
 *   (NOT `plugin@marketplace`); exit 1 with "already installed" on re-install
 * - Idempotency: tolerate marketplace re-add; best-effort `uninstall --confirm` then install
 *
 * No slash-dialect translation and no post-install hook rewrite — Grok loads Claude-format
 * plugins natively. `pluginRoot` is the install source (path), outside the staging tree.
 */
export async function defaultRunGrokInstall(
    registration: MarketplaceRegistration,
    marketplaceName: string,
    plugin: string,
    pluginRoot: string,
    executor: ProcessExecutor = defaultProcessExecutor,
): Promise<void> {
    assertSafePathSegment(marketplaceName, 'marketplace name');
    assertSafePathSegment(plugin, 'plugin name');

    const grokCli = hostCliFor(executor, 'grok');
    const add = await executor.run({
        command: grokCli,
        args: ['plugin', 'marketplace', 'add', registration.source],
        forceBuffered: true,
    });
    if (add.exitCode !== 0) {
        const combined = `${add.stdout}\n${add.stderr}`;
        if (!/already configured/i.test(combined)) {
            throw new Error(
                `grok plugin marketplace add failed with exit code ${add.exitCode}: grok plugin marketplace add ${registration.source}\n${combined.trim()}`,
            );
        }
    }

    // Re-install is non-idempotent without remove: "repo '…' already installed".
    // Best-effort uninstall (exit non-zero when absent — first install).
    await executor.run({
        command: grokCli,
        args: ['plugin', 'uninstall', plugin, '--confirm'],
        forceBuffered: true,
    });

    // Install from the plugin directory path (Claude-format layout). Do NOT pass
    // plugin@marketplace — Grok 0.2.93 does not accept that addressing form.
    await runCheckedCommand([grokCli, 'plugin', 'install', pluginRoot, '--trust'], 'grok plugin install', executor);
}

/**
 * Default OMP installer — registers the marketplace then installs the plugin.
 * Uses `registration.source` for github/directory mode parity with Claude.
 * Exposed as a dependency so tests can mock the spawn calls. Mirrors
 * {@link defaultRunClaudeInstall} but adds the `global` flag for scope selection.
 */
export async function defaultRunOmpInstall(
    registration: MarketplaceRegistration,
    marketplaceName: string,
    plugin: string,
    global: boolean,
    executor: ProcessExecutor = defaultProcessExecutor,
): Promise<void> {
    // The name flows into omp CLI args and the registry key; a manifest name like `..`
    // or `a/b` would corrupt the `<plugin>@<marketplace>` addressing downstream.
    // Plugin is the left half of `plugin@marketplace` — same segment rule as grok.
    assertSafePathSegment(marketplaceName, 'marketplace name');
    assertSafePathSegment(plugin, 'plugin name');

    const ompCli = hostCliFor(executor, 'omp');

    // Idempotent re-registration: `omp plugin marketplace add` exits 1 when the marketplace
    // is already registered (omp 16.x; `--force` does not bypass the check), so remove it
    // first. The remove exits 1 when the marketplace is absent — the expected first-install
    // case — so it is best-effort with output suppressed.
    await executor.run({
        command: ompCli,
        args: ['plugin', 'marketplace', 'remove', marketplaceName],
        forceBuffered: true,
    });

    await runCheckedCommand(
        [ompCli, 'plugin', 'marketplace', 'add', registration.source],
        'omp plugin marketplace add',
        executor,
    );

    // --force: reinstall over an existing registry entry AND refresh the cached plugin dir
    // (verified against omp 16.4.2: a plain install exits 1 with "already installed" and
    // never refreshes the cache, so stale source would survive a re-install without it).
    const installArgs: [string, ...string[]] = [ompCli, 'plugin', 'install', `${plugin}@${marketplaceName}`, '--force'];
    if (!global) installArgs.push('--scope', 'project');
    await runCheckedCommand(installArgs, 'omp plugin install', executor);
}

/** One consulted omp resolution root and what the host wrote there (task 0141 R1/R3). */
interface OmpResolutionProbe {
    /** Resolved plugin directory, when a resolution stage hit. */
    installPath?: string;
    /** Which stage produced `installPath`. */
    source?: 'registry' | 'cache-tree';
    /** Per-root findings in consultation order — drives the empty-resolution diagnosis. */
    consulted: Array<{ root: string; registry: 'hit' | 'absent'; tree: 'hit' | 'absent' }>;
}

/**
 * Read one root's `installed_plugins.json` and return the scope-preferred
 * `installPath` for `key`, or `undefined` when the registry is absent,
 * malformed, or lacks the key. (Stage A of `resolveOmpInstall` — the
 * omp 16.4.2-era receipt source, behaviour unchanged.)
 */
function readOmpRegistryInstallPath(ompPluginsDir: string, key: string, global: boolean): string | undefined {
    const registryPath = join(ompPluginsDir, 'installed_plugins.json');
    if (!existsSync(registryPath)) return undefined;

    let registry: OmpPluginsRegistry;
    try {
        registry = JSON.parse(readFileSync(registryPath, 'utf-8')) as OmpPluginsRegistry;
    } catch {
        return undefined;
    }

    if (typeof registry.version !== 'number' || !registry.plugins) return undefined;
    const entries = registry.plugins[key];
    if (!Array.isArray(entries) || entries.length === 0) return undefined;
    const preferredScope = global ? 'user' : 'project';
    const scoped = entries.find((e) => e.scope === preferredScope);
    return (scoped ?? entries[0])?.installPath;
}

/**
 * Enumerate one root's omp plugin cache for `<plugin>___<marketplace>___*`
 * directories — the payload layout the host writes even when it never writes
 * the registry (omp 18.1.19, task 0141). Sorted so the lexicographically
 * greatest version tail sorts last; never matches another plugin's or
 * marketplace's cache directory.
 */
function listOmpCacheTreeHits(root: string, marketplace: string, plugin: string): string[] {
    const cacheDir = join(root, '.omp', 'plugins', 'cache', 'plugins');
    if (!existsSync(cacheDir)) return [];
    const prefix = `${plugin}___${marketplace}___`;
    const hits: string[] = [];
    for (const entry of readdirSync(cacheDir)) {
        if (!entry.startsWith(prefix)) continue;
        const entryPath = join(cacheDir, entry);
        if (!existsSync(entryPath) || !statSync(entryPath).isDirectory()) continue;
        hits.push(entryPath);
    }
    return hits.sort();
}

/**
 * Two-stage omp receipt resolution (task 0141 R1/R2). Stage A reads the
 * `installed_plugins.json` registry — primary, so behaviour is unchanged
 * wherever it already works. Stage B, only when Stage A misses in every
 * root, resolves through the plugin cache tree the host actually wrote
 * under the resolved root.
 */
function resolveOmpInstall(marketplace: string, plugin: string, global: boolean): OmpResolutionProbe {
    const key = `${plugin}@${marketplace}`;
    const roots = [...new Set(global ? [resolveHomeDir()] : [process.cwd(), resolveHomeDir()])];
    const probed = roots.map((root) => ({
        root,
        registryPath: readOmpRegistryInstallPath(join(root, '.omp', 'plugins'), key, global),
        treeHits: listOmpCacheTreeHits(root, marketplace, plugin),
    }));
    const consulted: OmpResolutionProbe['consulted'] = probed.map(({ root, registryPath, treeHits }) => ({
        root,
        registry: registryPath !== undefined ? 'hit' : 'absent',
        tree: treeHits.length > 0 ? 'hit' : 'absent',
    }));

    // Stage A (primary): registry entry keyed `plugin@marketplace`, scope-preferred.
    const registryHit = probed.find((p) => p.registryPath !== undefined);
    if (registryHit?.registryPath !== undefined) {
        return { installPath: registryHit.registryPath, source: 'registry', consulted };
    }
    // Stage B (fallback): the cache tree the host wrote without a registry.
    const treeHit = probed.find((p) => p.treeHits.length > 0);
    const best = treeHit?.treeHits.at(-1);
    if (treeHit && best !== undefined) {
        return { installPath: best, source: 'cache-tree', consulted };
    }
    return { consulted };
}

/**
 * Build the diagnostic emitted when omp receipt resolution comes back empty
 * (task 0141 R1/R3): one line naming every consulted root and what the host
 * wrote there. When the process home diverges from the resolved `HOME_DIR`,
 * the real home is probed too and named when receipts exist under it —
 * diagnosis only; foreign-root receipts are never adopted into the manifest.
 */
function describeEmptyOmpResolution(
    marketplace: string,
    plugin: string,
    global: boolean,
    probe: OmpResolutionProbe,
): string {
    const findings = probe.consulted
        .map(({ root, registry, tree }) => `${root} (registry ${registry}, plugin cache tree ${tree})`)
        .join('; ');
    let message = `OMP: no install receipts resolved for '${plugin}@${marketplace}' — ${findings}`;
    const realHome = homedir();
    if (realHome !== resolveHomeDir()) {
        const realRegistry = readOmpRegistryInstallPath(
            join(realHome, '.omp', 'plugins'),
            `${plugin}@${marketplace}`,
            global,
        );
        const realTree = listOmpCacheTreeHits(realHome, marketplace, plugin);
        if (realRegistry !== undefined || realTree.length > 0) {
            message +=
                `; omp resolved its home independently of $HOME — receipts exist under ${realHome}` +
                ' (diagnostic only, not adopted)';
        }
    }
    return message;
}

/**
 * Resolve the install path for an omp plugin (task 0141): prefer the OMP
 * registry — `~/.omp/plugins/installed_plugins.json` (global) or
 * `.omp/plugins/installed_plugins.json` (project), keyed by
 * `plugin@marketplace` — then fall back to the plugin cache tree the host
 * wrote under the resolved root. Returns `undefined` when neither source
 * resolves.
 */
export function resolveOmpInstallPath(marketplace: string, plugin: string, global: boolean): string | undefined {
    return resolveOmpInstall(marketplace, plugin, global).installPath;
}

/**
 * Post-process an OMP-cached plugin install path: (R2) copy `plugin.json` into
 * `.claude-plugin/plugin.json` so the claude-plugins provider validates the manifest;
 * (R3) generate JS hook modules under `hooks/pre/` + `hooks/post/` from the canonical
 * hooks.json; (R4) translate slash command markdown to OMP dialect.
 */
export function postInstallOmp(
    pluginRoot: string,
    installPath: string,
    hooksSourceDir: string,
    plugin: string,
    options: { dryRun: boolean; verbose: boolean; skipHooks?: boolean },
): OmpHookResult {
    // R2: manifest copy — .claude-plugin/plugin.json
    const manifestDir = join(installPath, '.claude-plugin');
    const sourceManifest = join(pluginRoot, 'plugin.json');
    if (existsSync(sourceManifest)) {
        mkdirSync(manifestDir, { recursive: true });
        copyFileSync(sourceManifest, join(manifestDir, 'plugin.json'));
        if (options.verbose) echo(`  OMP manifest: copied plugin.json → ${join(manifestDir, 'plugin.json')}`);
    }

    // R3: generate hook modules from canonical hooks.json. Skipped when the CLI is below the
    // plugin's minCliVersion — the modules would call `superskill hook run <id>` the old CLI
    // doesn't know. R2 (manifest) and R4 (command translation) still run unconditionally.
    let hookResult: OmpHookResult;
    if (options.skipHooks) {
        if (options.verbose) echo('  OMP hooks: skipped (CLI below plugin minCliVersion)');
        hookResult = { count: 0, files: [], message: 'OMP hooks skipped (CLI below plugin minCliVersion)' };
    } else {
        hookResult = generateOmpHookModules(hooksSourceDir, installPath, plugin);
    }

    // R4: slash command dialect translation on installed commands/
    transformMarkdownDirectory(join(installPath, 'commands'), 'omp', plugin);
    return hookResult;
}

/**
 * One-line description of a magent package for `--list-magents`: the first non-blank,
 * non-heading line of its `README.md`, trimmed and capped at 100 characters (empty when the
 * package ships no README).
 */
function readMagentDescription(pkgDir: string): string {
    const readme = join(pkgDir, 'README.md');
    if (!existsSync(readme)) return '';
    for (const line of readFileSync(readme, 'utf-8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        return trimmed.slice(0, 100);
    }
    return '';
}

/**
 * Per-target magent emission from staged `.superskill-stage/magents/`.
 *
 * Every target gets one self-contained file: assemble (concat or single-file) + shim.
 * `runTargets` is every target of the whole install; `targets` may be one commit unit of it.
 * Plugin rules (`plugins/<plugin>/rules/`) are emitted separately via
 * {@link emitPluginRules} — not from the magent package.
 */
export function emitMagents(
    plugin: string,
    targets: Target[],
    outputDir: string,
    outputRoot: string,
    options: InstallOptions,
    preservedPaths?: ReadonlyMap<string, PreservedPathRecord>,
    runTargets: readonly Target[] = targets,
): Map<Target, string[]> {
    const written = new Map<Target, string[]>();
    if (options.magent === null) return written;
    const stagedRoot = join(outputDir, 'magents');
    if (!existsSync(stagedRoot)) return written;
    const staged = readdirSync(stagedRoot)
        .filter((e) => {
            const stat = lstatSync(join(stagedRoot, e));
            return stat.isDirectory();
        })
        // Sorted, not readdir order: the selection message and the `--magent` match are user-facing
        // output, and ext4 returns directory entries in a different order than APFS (caught by CI).
        .sort();
    if (staged.length === 0) return written;

    // Selection policy (plugins without magents must no-op cleanly):
    // - --magent <name> → require a match (exact, plugin-prefixed, or suffix bare name).
    // - magent === null → explicit suppression (replayed from installProfile).
    // - no --magent → auto-select exactly one staged package; with several, print the choices
    //   and write nothing (the user must learn why no main-agent file appeared).
    // - zero staged → silent no-op (verbose note).
    let selected: string[];
    if (options.magent) {
        const wanted = options.magent;
        const match =
            staged.find((s) => s === wanted) ??
            staged.find((s) => s === `${plugin}-${wanted}`) ??
            staged.find((s) => s.endsWith(`-${wanted}`));
        if (!match) {
            throw new Error(
                `Magent '${wanted}' not found. Staged magents: ${staged.join(', ') || '(none)'}. ` +
                    `Use the bare name (e.g. 'team-stark-children') or '<plugin>-<name>'. ` +
                    `Omit --magent when the plugin has no main-agent package.`,
            );
        }
        selected = [match];
    } else {
        const pluginOwned = staged.filter((s) => s === plugin || s.startsWith(`${plugin}-`));
        if (pluginOwned.length === 1) {
            const [only] = pluginOwned;
            if (!only) return written;
            selected = [only];
        } else if (pluginOwned.length === 0) {
            if (options.verbose) {
                echo(`  Magents: none staged for '${plugin}' — skipping main-agent emission`);
            }
            return written;
        } else {
            const names = pluginOwned.map((s) => (s === plugin ? s : s.slice(plugin.length + 1)));
            echo(`  Magents: ${names.join(', ')} available — pass --magent <name> to install one`);
            return written;
        }
    }

    let emitted = 0;
    for (const target of targets) {
        for (const magentDir of selected) {
            const sourceDir = join(stagedRoot, magentDir);
            const assembly = assembleMagentContent(sourceDir, target);
            if (!assembly) {
                if (options.verbose) {
                    echo(`  ${target}: no magent content in ${magentDir}/ — skipping`);
                }
                continue;
            }
            const destination = resolveMagentDestination(
                { plugin, global: options.global, scopeRoot: outputRoot, homeRoot: resolveHomeDir() },
                target,
                runTargets,
            );
            if (destination.skipReason !== undefined) {
                echo(`  ${target}: main-agent file not written — ${destination.skipReason}`);
                continue;
            }
            const destPath = destination.path;
            if (options.verbose) {
                const agentsSource = assembly.sources.find((s) => /(?:^|\/)(?:AGENTS|CLAUDE)(?:\.[^/]+)?\.md$/.test(s));
                const primary = agentsSource ?? assembly.sources[assembly.sources.length - 1] ?? sourceDir;
                const relSource = primary.replace(`${process.cwd()}/`, '');
                echo(`  ${target}: magent ${magentDir} → ${destPath} (from ${relSource})`);
            }
            if (!options.dryRun) {
                if (!isPathPreserved(destPath, preservedPaths)) {
                    const adapted = adaptMagentForTarget(assembly.content, plugin, target);
                    mkdirSync(dirname(destPath), { recursive: true });
                    writeFileSync(destPath, adapted);
                }
                const destFiles = written.get(target) ?? [];
                destFiles.push(destPath);
                written.set(target, destFiles);
            }
            emitted++;
        }
    }
    if (options.verbose && emitted > 0) {
        echo(`  Magents emitted: ${emitted}`);
    }
    return written;
}

/**
 * Copy plugin-level `plugins/<plugin>/rules/*.md` into each target's rules
 * directory when supported. Independent of magent selection — rules are
 * distribution constraints for the plugin, not persona layers.
 */
export function emitPluginRules(
    pluginRoot: string,
    targets: Target[],
    outputRoot: string,
    options: InstallOptions,
    preservedPaths?: ReadonlyMap<string, PreservedPathRecord>,
): Map<Target, string[]> {
    const written = new Map<Target, string[]>();
    const rulesDir = join(pluginRoot, 'rules');
    const ruleFiles = listRuleMarkdownFiles(rulesDir);
    if (ruleFiles.length === 0) return written;

    for (const target of targets) {
        const rel = magentRulesRelDir(target, { global: options.global });
        if (!rel) {
            if (options.verbose) {
                echo(`  ${target}: ${ruleFiles.length} plugin rule(s) skipped (no rules directory for this target)`);
            }
            continue;
        }
        const destRoot = options.global ? magentGlobalDir(target, resolveHomeDir()) : outputRoot;
        const rulesDest = join(destRoot, rel);
        if (options.verbose) {
            echo(`  ${target}: plugin rules → ${rulesDest} (${ruleFiles.length} file(s))`);
        }
        if (options.dryRun) continue;
        const destFiles: string[] = [];
        for (const src of ruleFiles) {
            const name = src.split(/[/\\]/).pop() ?? 'rule.md';
            const destPath = join(rulesDest, name);
            if (!isPathPreserved(destPath, preservedPaths)) {
                mkdirSync(rulesDest, { recursive: true });
                copyFileSync(src, destPath);
            }
            destFiles.push(destPath);
        }
        written.set(target, destFiles);
        if (options.global) retireDoubledGlobalRules(target, resolveHomeDir(), rulesDest, ruleFiles);
    }
    return written;
}

/**
 * Remove plugin rule files a previous global install wrote to the doubled path
 * (`<magentGlobalDir>` + the project-relative rules dir). Only regular files whose
 * basename this plugin is installing and whose bytes still match the plugin source
 * are removed. Anything else at that path is left, with a note.
 */
function retireDoubledGlobalRules(
    target: Target,
    homeDir: string,
    correctDir: string,
    sources: readonly string[],
): void {
    const globalRoot = magentGlobalDir(target, homeDir);
    const projectRel = magentRulesRelDir(target);
    if (!projectRel) return;
    const legacyDir = join(globalRoot, projectRel);
    if (resolve(legacyDir) === resolve(correctDir) || !existsSync(legacyDir)) return;

    const ownedNames = new Set(sources.map((src) => basename(src)));
    let removed = 0;
    for (const name of ownedNames) {
        const legacyPath = join(legacyDir, name);
        if (!existsSync(legacyPath)) continue;
        let legacyStat: ReturnType<typeof lstatSync>;
        try {
            legacyStat = lstatSync(legacyPath);
        } catch {
            continue;
        }
        if (!legacyStat.isFile()) {
            echo(`Plugin rules: left ${legacyPath} in place (not a superskill-owned rule file).`);
            continue;
        }
        const source = sources.find((src) => basename(src) === name);
        if (!source) continue;
        // An unreadable legacy copy is left alone: this is a cleanup of files superskill wrote,
        // and a permission error on one of them must not abort an otherwise successful install.
        let identical: boolean;
        try {
            identical = readFileSync(legacyPath).equals(readFileSync(source));
        } catch {
            echo(`Plugin rules: left ${legacyPath} in place (unreadable — not confirmed as a superskill-owned copy).`);
            continue;
        }
        if (!identical) {
            echo(
                `Plugin rules: left ${legacyPath} in place (content differs from the plugin rule); ` +
                    `the loaded copy is ${join(correctDir, name)}.`,
            );
            continue;
        }
        try {
            rmSync(legacyPath);
        } catch {
            echo(`Plugin rules: could not remove ${legacyPath} — remove it by hand; it is superseded.`);
            continue;
        }
        removed++;
    }
    if (removed > 0) {
        echo(
            `Plugin rules: removed ${removed} superseded file(s) from ${legacyDir} ` +
                `(global rules now live at ${correctDir}).`,
        );
    }
    removeEmptyDir(legacyDir);
    const extra = dirname(legacyDir);
    if (extra !== resolve(globalRoot) && extra !== globalRoot) removeEmptyDir(extra);
}

/** Delete the superseded instruction files the install plan found, and name the edited ones it keeps. */
function retireStaleInstructions(
    targets: readonly Target[],
    stale: PlannedInstallMutations['staleInstructions'],
    dryRun: boolean,
): void {
    const paths = (kind: 'remove' | 'edited') => new Set(targets.flatMap((target) => stale.get(target)?.[kind] ?? []));
    for (const path of paths('remove')) {
        echo(`Instructions: ${dryRun ? 'would remove' : 'removed'} superseded ${path}`);
        if (dryRun) continue;
        rmSync(path);
        if (basename(dirname(path)) === 'rules') removeEmptyDir(dirname(path));
    }
    for (const path of paths('edited')) {
        echo(`Instructions: left ${path} in place (edited since install; no longer managed). Remove it if unwanted.`);
    }
}

/** Remove `dir` when it exists and has no entries. A non-empty directory is left alone. */
function removeEmptyDir(dir: string): void {
    if (!existsSync(dir)) return;
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return;
    }
    if (entries.length === 0) rmdirSync(dir);
}

interface OwnedPiPackage {
    ours: boolean;
    basenames: string[];
}

/** package.json superskill wrote for a Pi plugin package: `name` is the plugin and `pi.extensions` is a string array. */
function readOwnedPiPackage(pluginDir: string, plugin: string): OwnedPiPackage {
    const pkgPath = join(pluginDir, 'package.json');
    if (!existsSync(pkgPath)) return { ours: false, basenames: [] };
    let parsed: unknown;
    try {
        if (!lstatSync(pkgPath).isFile()) return { ours: false, basenames: [] };
        parsed = JSON.parse(readFileSync(pkgPath, 'utf-8'));
    } catch {
        return { ours: false, basenames: [] };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ours: false, basenames: [] };
    const record = parsed as Record<string, unknown>;
    if (record.name !== plugin) return { ours: false, basenames: [] };
    const pi = record.pi;
    if (!pi || typeof pi !== 'object' || Array.isArray(pi)) return { ours: false, basenames: [] };
    const extensions = (pi as Record<string, unknown>).extensions;
    if (!Array.isArray(extensions)) return { ours: false, basenames: [] };
    const basenames: string[] = [];
    for (const entry of extensions) {
        if (typeof entry !== 'string' || entry.includes('..')) continue;
        const base = basename(entry);
        if (!base || base === '.' || base === '..') continue;
        basenames.push(base);
    }
    return { ours: true, basenames };
}

interface PiPackageLayout {
    agentDir: string;
    pluginDir: string;
    settingsPath: string;
    packageRef: string;
}

function piPackageLayout(outputRoot: string, plugin: string): PiPackageLayout {
    const agentDir = join(outputRoot, '.pi', 'agent');
    const pluginDir = join(agentDir, 'plugins', plugin);
    return {
        agentDir,
        pluginDir,
        settingsPath: join(agentDir, 'settings.json'),
        packageRef: relative(agentDir, pluginDir),
    };
}

function piEntryPath(entry: string, agentDir: string): string {
    return isAbsolute(entry) ? resolve(entry) : resolve(agentDir, entry);
}

function isPiDirectoryEntry(entry: string, layout: PiPackageLayout): boolean {
    const normalized = entry.replace(/\\/g, '/').replace(/\/+$/, '');
    const ref = layout.packageRef.replace(/\\/g, '/');
    if (normalized === ref || normalized === `./${ref}`) return true;
    try {
        return piEntryPath(entry, layout.agentDir) === resolve(layout.pluginDir);
    } catch {
        return false;
    }
}

function isPiOwnedFileEntry(entry: string, layout: PiPackageLayout, stale: ReadonlySet<string>): boolean {
    if (!stale.has(basename(entry))) return false;
    try {
        return dirname(piEntryPath(entry, layout.agentDir)) === resolve(layout.pluginDir);
    } catch {
        return false;
    }
}

/**
 * Reconcile the Pi package install superskill owns for `plugin`
 * (`<root>/.pi/agent/plugins/<plugin>` and its `settings.json` `packages` entry).
 *
 * `desiredBasenames` is what the plugin provides now. Extension files listed in a
 * package.json we wrote (`name` equals the plugin and `pi.extensions` is a string
 * array) and absent from that set are removed. The directory `packages` entry is
 * removed only when the plugin provides nothing and that package.json is ours.
 * Other `packages` entries, and files not listed in our package.json, stay.
 */
export function reconcileOwnedPiPackage(
    outputRoot: string,
    plugin: string,
    desiredBasenames: readonly string[],
    options: { dryRun: boolean; verbose: boolean },
): void {
    const layout = piPackageLayout(outputRoot, plugin);
    try {
        if (existsSync(layout.pluginDir) && lstatSync(layout.pluginDir).isSymbolicLink()) return;
    } catch {
        return;
    }
    const owned = readOwnedPiPackage(layout.pluginDir, plugin);
    if (!owned.ours) return;

    const desired = new Set(desiredBasenames);
    const stale = owned.basenames.filter((name) => !desired.has(name));
    const staleSet = new Set(stale);
    const dropDirectory = desiredBasenames.length === 0;
    const removedFiles: string[] = [];

    for (const name of stale) {
        const filePath = join(layout.pluginDir, name);
        if (!existsSync(filePath)) continue;
        let st: ReturnType<typeof lstatSync>;
        try {
            st = lstatSync(filePath);
        } catch {
            continue;
        }
        if (!st.isFile()) {
            if (options.verbose) echo(`Pi: left ${filePath} in place (not a regular file superskill installed).`);
            continue;
        }
        removedFiles.push(filePath);
        if (!options.dryRun) rmSync(filePath);
    }

    const pkgPath = join(layout.pluginDir, 'package.json');
    let removedPackage = false;
    if (dropDirectory && existsSync(pkgPath)) {
        try {
            if (lstatSync(pkgPath).isFile()) {
                removedPackage = true;
                if (!options.dryRun) rmSync(pkgPath);
            }
        } catch {
            // unreadable package.json — leave it
        }
    }
    if (!options.dryRun && dropDirectory) removeEmptyDir(layout.pluginDir);

    let removedSettings = false;
    if (existsSync(layout.settingsPath)) {
        try {
            const parsed = JSON.parse(readFileSync(layout.settingsPath, 'utf-8')) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const existing = parsed as Record<string, unknown>;
                if (Array.isArray(existing.packages)) {
                    const next = existing.packages.filter((entry) => {
                        if (typeof entry !== 'string') return true;
                        if (dropDirectory && isPiDirectoryEntry(entry, layout)) return false;
                        if (isPiOwnedFileEntry(entry, layout, staleSet)) return false;
                        return true;
                    });
                    if (JSON.stringify(next) !== JSON.stringify(existing.packages)) {
                        removedSettings = true;
                        if (!options.dryRun) {
                            existing.packages = next;
                            writeFileSync(layout.settingsPath, `${JSON.stringify(existing, null, 2)}\n`);
                        }
                    }
                }
            }
        } catch {
            // unparseable settings.json — leave it; owned files are still reconciled
        }
    }

    if (removedFiles.length > 0 || removedPackage || removedSettings) {
        const detail = [
            removedFiles.length > 0 ? `${removedFiles.length} extension file(s)` : null,
            removedPackage ? 'package.json' : null,
            removedSettings ? `settings entry ${layout.packageRef}` : null,
        ]
            .filter((part): part is string => part !== null)
            .join(', ');
        const verb = options.dryRun ? 'would remove' : 'removed';
        echo(`Pi: ${verb} superseded package install for '${plugin}' (${detail}).`);
    }
}

/**
 * Stage plugin-level scripts from the canonical .superskill-stage/scripts/<plugin>/ tree
 * to the shared agents scripts root (~/.agents/scripts/<plugin>/ or project twin).
 *
 * Called once per install when the target set includes a skill writer target or Hermes — not per
 * target (dedup when installing `--targets all`). Native-only installs never call this
 * (caller gates on target class). File count comes from {@link MapResult.scripts} so
 * we do not re-walk the tree (mapper already counted).
 *
 * A plugin's sibling `lib/` is staged inside that tree (`<plugin>/lib/`), so relative entrypoint
 * imports resolve without a shared `scripts/lib/` leaf. A shared leaf left by a pre-0.4 install is
 * reported as removable and otherwise left alone — this installer never reads it again.
 *
 * After the copy the shared root carries a schema-v1 stamp (task 0149 R1) built from the same
 * resolved source metadata and `installedAt` instant as the target receipts. The stamp is
 * metadata, not script content: it is never part of the returned/reported count, and a source
 * file that would occupy its reserved path is rejected before the destructive replace (R4).
 *
 * @param outputDir  The .superskill-stage/ staging root produced by {@link mapPluginToCanonical}.
 * @param pluginName The plugin prefix (e.g. "cc").
 * @param outputRoot The global home dir or project cwd/outputRoot override.
 * @param options    Install options for dryRun/verbose gating.
 * @param stagedFileCount Mapper-reported file count for verbose logging.
 * @param provenance Resolved source metadata plus the install's single `installedAt` instant.
 * @returns Number of files staged, or 0 when no plugin-level scripts exist.
 */
function stagePluginScripts(
    outputDir: string,
    pluginName: string,
    outputRoot: string,
    options: InstallOptions,
    stagedFileCount: number,
    provenance: { resolution: PluginResolution; resolvedRef?: string; installedAt: string },
): number {
    // pluginName is the leaf of a recursive rmSync target under .agents/scripts/.
    assertSafePathSegment(pluginName, 'plugin name');
    const stagedSource = join(outputDir, 'scripts', pluginName);
    if (!existsSync(stagedSource)) return 0;

    // R4: fail before the replace below. The stamp is install metadata living at the root of the
    // same directory, so a colliding source script would be erased (or worse, silently overwritten)
    // by the stamp write that follows the copy.
    if (existsSync(join(stagedSource, SCRIPT_STAMP_FILENAME))) {
        throw new Error(
            `Plugin '${pluginName}' ships a script at the reserved stamp path '${SCRIPT_STAMP_FILENAME}'. ` +
                `Rename the source script; '${SCRIPT_STAMP_FILENAME}' is reserved for install metadata.`,
        );
    }

    const dest = join(outputRoot, '.agents', 'scripts', pluginName);

    if (options.verbose) {
        echo(`  Plugin scripts: staging ${stagedFileCount} file(s) to ${dest}`);
    }

    if (options.dryRun) return stagedFileCount;

    // Replace only <plugin>/ subdir — never the entire .agents/scripts/ tree (other plugins).
    // The staged tree now carries the plugin's sibling lib/ too, so replacing the whole subtree
    // also removes lib files a newer plugin version dropped.
    if (existsSync(dest)) {
        rmSync(dest, { recursive: true, force: true });
    }
    copyDirectory(stagedSource, dest);

    // Pre-0.4 installs staged a plugin's lib/ at the shared scripts root; staged entrypoints now
    // resolve `<plugin>/lib/`. That path is dead weight, but it may hold operator files, so it is
    // flagged rather than deleted.
    const legacySharedLib = join(outputRoot, '.agents', 'scripts', 'lib');
    if (existsSync(legacySharedLib)) {
        echo(`  Legacy shared script lib ${legacySharedLib} is no longer used — safe to remove.`);
    }

    // Hook deadlines must survive flattened installs, whose root has no plugin manifest tree.
    const hookConfig = join(outputDir, 'hooks.json');
    const hooksDir = join(dest, 'hooks');
    if (existsSync(hooksDir) && statSync(hooksDir).isDirectory() && existsSync(hookConfig)) {
        copyFileSync(hookConfig, join(hooksDir, 'hooks.json'));
    }

    // Snapshot before writing, so the stamp can never hash itself. No staged regular file → no
    // stamp (R1: only an install that actually stages a script gets a shared-root receipt).
    const files = snapshotScriptRootFiles(dest);
    if (Object.keys(files).length > 0) {
        writeScriptStamp(dest, {
            plugin: pluginName,
            upstreamVersion: provenance.resolution.upstreamVersion,
            ...(provenance.resolution.marketplaceLocator !== undefined
                ? { marketplaceLocator: provenance.resolution.marketplaceLocator }
                : {}),
            ...(provenance.resolvedRef !== undefined ? { resolvedRef: provenance.resolvedRef } : {}),
            superskillVersion: cliVersion,
            installedAt: provenance.installedAt,
            files,
        });
    }

    return stagedFileCount;
}

/** Flattened skills targets whose dest is a shared/own skills root (not a native plugin tree). */
const FLATTENED_PRUNE_TARGETS: readonly Target[] = [
    'codex',
    'pi',
    'opencode',
    'antigravity-cli',
    'antigravity-ide',
    'hermes',
];

/**
 * Plugin-scoped `--prune` on flattened skills dests (R4/R5, task 0114).
 *
 * For each flattened skills dest this run writes, in two phases:
 *
 * 1. **Replace** dest dirs whose name is in the mapped set (clean-before-write) so
 *    intra-dir leftovers from a prior install disappear. The current install then
 *    rewrites them; callers run this before the skill writer runs, so we only
 *    delete — the mapped content is already on disk in `.superskill-stage/`.
 * 2. **Remove** dest dirs matching `^<plugin>-` that are NOT in the mapped set
 *    (orphans: renamed/deleted source entities).
 *
 * Dest dirs not starting with `<plugin>-` (other plugins) are never touched. Native
 * plugin-tree dests (claude/omp/grok) own their own trees and are pruned by their
 * host plugin CLIs, not here.
 *
 * @param outputDir   `.superskill-stage/` staging root holding the mapped `<plugin>-*` name set.
 * @param plugin      Plugin prefix (e.g. `sp`).
 * @param targets     Requested install targets (prune only applies to flattened ones).
 * @param outputRoot  Global `$HOME` or project cwd/outputRoot override.
 * @param options     Install options for dryRun/verbose gating.
 */
function prunePluginDestSkills(
    outputDir: string,
    plugin: string,
    targets: Target[],
    outputRoot: string,
    options: InstallOptions,
): void {
    // plugin is the leaf prefix of a recursive rmSync target under a shared skills root.
    assertSafePathSegment(plugin, 'plugin name');

    const mappedNames = readMappedSkillNames(outputDir, plugin);
    if (mappedNames.size === 0) {
        if (options.verbose) echo(`  --prune: no mapped skills for '${plugin}' — nothing to prune`);
        return;
    }

    // Build the deduped set of dest dirs this install touches (by absolute path).
    // codex & pi share `~/.agents/skills` via the codexcli target; hermes writes
    // `~/.hermes/skills` via an opencode copy. Dedupe by resolved path.
    const destDirs = new Set<string>();
    const flattened = targets.filter((t) => (FLATTENED_PRUNE_TARGETS as readonly string[]).includes(t));
    const home = resolveHomeDir();
    for (const target of flattened) {
        const reldir = options.global
            ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
            : TARGET_SKILLS_RELDIR[target];
        if (!reldir) continue;
        // hermes is project-mode-only in practice but the reldir map covers both; resolve against outputRoot.
        const base = options.outputRoot ?? (options.global ? home : process.cwd());
        destDirs.add(resolve(base, reldir));
        if (target === 'hermes') destDirs.add(resolve(outputRoot, '.hermes', 'skills'));
    }
    if (destDirs.size === 0) return;

    const prefix = `${plugin}-`;
    let removed = 0;
    let replaced = 0;
    for (const destDir of destDirs) {
        if (!existsSync(destDir)) continue;
        for (const entry of readdirSync(destDir)) {
            if (!entry.startsWith(prefix)) continue; // other plugins' dest dirs are untouchable
            const target = join(destDir, entry);
            if (!statSync(target).isDirectory()) continue;
            if (options.dryRun) {
                if (mappedNames.has(entry)) replaced++;
                else removed++;
                continue;
            }
            // Replace OR remove — both delete first; mapped dirs are re-written by the current install.
            rmSync(target, { recursive: true, force: true });
            if (mappedNames.has(entry)) replaced++;
            else removed++;
        }
    }
    if (options.verbose) {
        echo(`  --prune: removed ${removed} orphan dir(s), replaced ${replaced} dir(s) for '${plugin}'`);
    }
}

/** Read the `<plugin>-*` skill dir names this install mapped into `.superskill-stage/skills/`. */
function readMappedSkillNames(outputDir: string, plugin: string): Set<string> {
    assertSafePathSegment(plugin, 'plugin name');
    const skillsStaging = join(outputDir, 'skills');
    const names = new Set<string>();
    if (!existsSync(skillsStaging)) return names;
    const prefix = `${plugin}-`;
    for (const entry of readdirSync(skillsStaging)) {
        if (entry.startsWith(prefix) && statSync(join(skillsStaging, entry)).isDirectory()) {
            names.add(entry);
        }
    }
    return names;
}

/** Report target capability/invocation warnings for original plugin skills before target writes. */
function reportUnsupportedSkillCapabilities(pluginRoot: string, plugin: string, targets: readonly Target[]): void {
    const skillsDir = join(pluginRoot, 'skills');
    if (!existsSync(skillsDir) || targets.length === 0) return;

    const cliCache = new Map<string, boolean>();
    const resolveCli = (cliName: string): boolean => {
        const cached = cliCache.get(cliName);
        if (cached !== undefined) return cached;
        const found = Bun.which(cliName) !== null;
        cliCache.set(cliName, found);
        return found;
    };

    for (const entry of readdirSync(skillsDir).sort()) {
        const entryPath = join(skillsDir, entry);
        let st: ReturnType<typeof lstatSync>;
        try {
            st = lstatSync(entryPath);
        } catch {
            continue;
        }
        if (st.isSymbolicLink()) continue;

        let skillName: string | null = null;
        let skillFile: string | null = null;
        if (st.isFile() && entry.endsWith('.md')) {
            skillName = `${plugin}-${entry.replace(/\.md$/, '')}`;
            skillFile = entryPath;
        } else if (st.isDirectory()) {
            const candidate = join(entryPath, 'SKILL.md');
            if (existsSync(candidate) && lstatSync(candidate).isFile()) {
                skillName = `${plugin}-${entry}`;
                skillFile = candidate;
            }
        }
        if (!skillName || !skillFile) continue;

        let data: Record<string, unknown>;
        try {
            data = parseFrontmatter(readFileSync(skillFile, 'utf-8')).data;
        } catch {
            continue;
        }

        for (const target of targets) {
            for (const finding of checkTargetCapabilities('skill', data, target, { resolveCli })) {
                echo(`Warning (${skillName} → ${target}): ${finding.message}`);
            }
        }
    }
}

/** Parse a comma-separated targets string. Returns all targets when undefined or "all". Throws on unknown targets. */
export function parseTargets(raw: string | undefined): Target[] {
    if (!raw) return [...TARGETS];
    if (raw === 'all') return [...TARGETS];
    const requested = raw
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    for (const t of requested) {
        if (!(TARGETS as readonly string[]).includes(t)) {
            throw new Error(`Unknown target '${t}'. Valid targets: ${TARGETS.join(', ')}`);
        }
    }
    return requested as Target[];
}

/**
 * Parse an explicit `--targets` list against the install-target union (task 0128
 * / ADR-036). Bare `all` and an omitted list expand to the nine execution
 * targets only — grok-bot is opt-in and never joins a default expansion; a
 * combined `all,<t>` stays invalid (same shape as parseTargets).
 */
export function parseInstallTargets(raw: string): InstallTarget[] {
    if (raw === 'all') return [...TARGETS];
    const requested = raw
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    for (const t of requested) {
        if (!isInstallTarget(t)) {
            throw new Error(`Unknown target '${t}'. Valid targets: ${INSTALL_TARGETS.join(', ')}`);
        }
    }
    return requested as InstallTarget[];
}

/**
 * Shared target-selection policy for install/update (task 0128 R1). An explicit
 * CLI list wins verbatim (via parseInstallTargets). Without one, configured
 * targets are honored, but a configured grok-bot can never enable itself: it is
 * filtered with guidance, and a selection that becomes empty fails instead of
 * silently installing nothing (or, worse, silently expanding to all targets).
 */
export function resolveInstallTargets(
    raw: string | undefined,
    configTargets: readonly string[],
): { targets: InstallTarget[]; botFiltered: boolean } {
    if (raw !== undefined) return { targets: parseInstallTargets(raw), botFiltered: false };
    if (configTargets.length === 0) return { targets: [...TARGETS], botFiltered: false };
    const configured = configTargets.filter((t) => isInstallTarget(t));
    const filtered = configured.filter((t): t is Target => (TARGETS as readonly string[]).includes(t));
    const botFiltered = configured.some((t) => t === 'grok-bot');
    if (filtered.length === 0) {
        throw new Error(
            `Configured targets contain only 'grok-bot', which is install-only and opt-in. ` +
                `Re-run with an explicit --targets list (e.g. --targets grok-bot) to install to Grok Bot, ` +
                `or add execution targets to superskill.jsonc.`,
        );
    }
    return { targets: filtered, botFiltered };
}

/**
 * Locate the CLI's own installed package root for self-location (R6/T5).
 *
 * In `bun build --target bun` output, `import.meta.dir` is the real `dist/`
 * path (already symlink-resolved), so its parent is the package root. A
 * `--compile` binary reports the virtual `/$bunfs/root`, and a dev-repo run
 * points at `apps/cli` — both must fall through silently (return null), never
 * throw ENOENT from `realpathSync`. Accepts explicit `candidates` for tests.
 */
export function resolveInstalledPackageRoot(candidates?: string[]): string | null {
    const roots: string[] = candidates ?? [];
    if (!candidates) {
        if (import.meta.dir) {
            roots.push(resolve(import.meta.dir, '..'));
        }
        // Defensive fallback: argv[1] is already real-path'd under bun, so the
        // realpath is belt-and-braces for a future node-hosted bin.
        if (process.argv[1]) {
            try {
                roots.push(resolve(realpathSync(process.argv[1]), '..'));
            } catch {
                // virtual/non-existent path (--compile) — skip silently
            }
        }
    }
    for (const root of roots) {
        if (root.startsWith('/$bunfs')) continue; // --compile virtual root
        try {
            if (existsSync(root) && statSync(root).isDirectory()) return root;
        } catch {}
    }
    return null;
}

/**
 * Resolve a plugin to its root directory and marketplace metadata.
 *
 * Tries the marketplace manifest first (via {@link resolvePlugin}), then falls
 * back to `plugins/<name>/plugin.json`. Throws when neither resolves.
 *
 * Returns {@link PluginResolution} which includes `marketplaceRoot` and
 * `marketplaceName` when resolved via a marketplace manifest — needed by the
 * Claude target to register the local marketplace before installing.
 */
export function resolvePluginRoot(
    plugin: string,
    marketplacePath?: string,
    configuredPluginPath?: string,
): PluginResolution {
    // Fail before any FS probe: join('plugins', plugin) normalizes `../x` out of
    // plugins/ and would resolve a sibling/ancestor tree that happens to look like
    // a plugin. mapPluginToCanonical also asserts, but resolvePluginRoot is public
    // and must not return an escaped pluginRoot on its own.
    assertSafePathSegment(plugin, 'plugin name');
    if (configuredPluginPath && !marketplacePath) {
        const pluginRoot = resolve(configuredPluginPath);
        if (
            existsSync(pluginRoot) &&
            statSync(pluginRoot).isDirectory() &&
            readdirSync(pluginRoot).some((entry) =>
                ['skills', 'commands', 'agents', 'hooks', 'hooks.json', 'plugin.json'].includes(entry),
            )
        ) {
            return withSourceMeta(plugin, { pluginRoot }, 'marketplace');
        }
        throw new Error(`Configured path for plugin '${plugin}' is not a plugin directory: ${pluginRoot}`);
    }
    const resolved = resolvePlugin(marketplacePath, plugin);
    if (resolved) {
        const manifestRoot = resolved.marketplaceRoot;
        const manifestPath = join(manifestRoot, '.claude-plugin', 'marketplace.json');
        let marketplaceName: string | undefined;
        if (existsSync(manifestPath)) {
            try {
                const raw = readFileSync(manifestPath, 'utf-8');
                const parsed = JSON.parse(raw) as { name?: string };
                marketplaceName = parsed.name;
            } catch {
                // Non-fatal — fallback to 'superskill' in executeInstall
            }
            // The name keys recursive cache deletes under $HOME (.claude/.omp plugin caches).
            // A hostile manifest name like `../../..` would resolve those deletes to $HOME
            // itself — reject anything that is not a single path segment, loudly (outside
            // the parse catch so it is never swallowed as "no name").
            if (marketplaceName !== undefined) {
                assertSafePathSegment(marketplaceName, 'marketplace name');
            }
        }
        return withSourceMeta(
            plugin,
            { pluginRoot: resolved.pluginRoot, marketplaceRoot: manifestRoot, marketplaceName },
            'marketplace',
        );
    }

    // Step 4: installed package root self-location (R6/T5). Probes the bundled
    // package for `.claude-plugin/marketplace.json` then `plugins/<name>`, so a
    // registry install works from any CWD with zero flags. Falls through
    // silently for --compile binaries (/bunfs virtual root) and dev-repo runs.
    const installedRoot = resolveInstalledPackageRoot();
    if (installedRoot) {
        const pkgManifest = join(installedRoot, '.claude-plugin', 'marketplace.json');
        if (existsSync(pkgManifest)) {
            const pkgResolved = resolvePlugin(pkgManifest, plugin);
            if (pkgResolved) {
                return withSourceMeta(
                    plugin,
                    { pluginRoot: pkgResolved.pluginRoot, marketplaceRoot: pkgResolved.marketplaceRoot },
                    'bundled',
                );
            }
        }
        const pkgFallback = join(installedRoot, 'plugins', plugin);
        if (
            existsSync(pkgFallback) &&
            readdirSync(pkgFallback).some((d) => ['skills', 'commands', 'agents', 'hooks', 'hooks.json'].includes(d))
        ) {
            return withSourceMeta(plugin, { pluginRoot: pkgFallback }, 'bundled');
        }
    }

    const fallback = join('plugins', plugin);
    if (
        existsSync(fallback) &&
        readdirSync(fallback).some((d) => ['skills', 'commands', 'agents', 'hooks', 'hooks.json'].includes(d))
    )
        return withSourceMeta(plugin, { pluginRoot: resolve(fallback) }, 'marketplace');

    const available = listResolvablePlugins(marketplacePath);
    const msg =
        available.length > 0
            ? `Available: ${available.join(', ')}`
            : 'No marketplace manifest found and no plugins/<name>/ directory.';
    throw new Error(`Plugin '${plugin}' not found. ${msg}`);
}

/** Prepares a target-transformed canonical input layout — copies source into
 * `$sourceRoot/.targets/$target/.superskill-stage` and applies markdown transforms.
 * Returns the target root path consumed by {@link runSkillWriter} and the hook emitters.
 *
 * @param pluginName  Plugin prefix (e.g. `cc`) for scoped colon-reference
 *                   rewriting (`pluginName:foo` → `pluginName-foo`). */
export function prepareTargetInput(sourceRoot: string, target: Target, pluginName: string): string {
    return stageTargetInput(sourceRoot, target, pluginName, STAGING_DIR_NAME);
}

/** @deprecated Use prepareTargetInput. Older callers read the transformed tree under .rulesync. */
export function prepareTargetRulesyncInput(sourceRoot: string, target: Target, pluginName: string): string {
    return stageTargetInput(sourceRoot, target, pluginName, '.rulesync');
}

function stageTargetInput(sourceRoot: string, target: Target, pluginName: string, directory: string): string {
    const targetRoot = join(sourceRoot, '.targets', target);
    const targetStage = join(targetRoot, directory);
    rmSync(targetRoot, { recursive: true, force: true });
    copyDirectory(sourceRoot, targetStage, { skipDirectoryNames: new Set(['.targets']) });
    transformCanonicalMarkdown(targetStage, target, pluginName);
    return targetRoot;
}

function stagedSourceRoot(inputRoot: string | undefined, fallbackRoot: string): string {
    if (!inputRoot) return fallbackRoot;
    return join(inputRoot, STAGING_DIR_NAME);
}

function withSourceMeta(
    plugin: string,
    base: { pluginRoot: string; marketplaceRoot?: string; marketplaceName?: string },
    channel: 'bundled' | 'marketplace',
): PluginResolution {
    const upstreamVersion =
        channel === 'bundled'
            ? cliVersion
            : (readMarketplacePluginVersion(base.marketplaceRoot, plugin) ??
              readPluginJsonVersion(base.pluginRoot) ??
              cliVersion);
    return {
        ...base,
        channel,
        upstreamVersion,
        ...(channel === 'marketplace' ? { marketplaceLocator: resolve(base.marketplaceRoot ?? base.pluginRoot) } : {}),
    };
}

/** Read a plugin version from either supported local marketplace-manifest path. */
export function readMarketplacePluginVersion(marketplaceRoot: string | undefined, plugin: string): string | undefined {
    if (!marketplaceRoot) return undefined;
    for (const candidate of [
        join(marketplaceRoot, '.claude-plugin', 'marketplace.json'),
        join(marketplaceRoot, 'marketplace.json'),
    ]) {
        if (!existsSync(candidate)) continue;
        try {
            const parsed = JSON.parse(readFileSync(candidate, 'utf-8')) as {
                plugins?: Array<{ name?: string; version?: string }>;
            };
            const version = parsed.plugins?.find((entry) => entry.name === plugin)?.version;
            if (typeof version === 'string' && version.length > 0) return version;
        } catch {
            // Unparseable marketplace file — try the next candidate.
        }
    }
    return undefined;
}

/** Upstream version is only declared in a Cursor plugin manifest when it is a plain semver. */
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** Read the optional version from a plugin root's `plugin.json`. */
export function readPluginJsonVersion(pluginRoot: string): string | undefined {
    const manifestPath = join(pluginRoot, 'plugin.json');
    if (!existsSync(manifestPath)) return undefined;
    try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { version?: string };
        if (typeof parsed.version === 'string' && parsed.version.length > 0) return parsed.version;
    } catch {
        return undefined;
    }
    return undefined;
}

/** Read the optional description from a plugin root's `plugin.json` (Cursor plugin manifest). */
export function readPluginJsonDescription(pluginRoot: string): string | undefined {
    const manifestPath = join(pluginRoot, 'plugin.json');
    if (!existsSync(manifestPath)) return undefined;
    try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { description?: string };
        if (typeof parsed.description === 'string' && parsed.description.length > 0) return parsed.description;
    } catch {
        return undefined;
    }
    return undefined;
}

/**
 * Emit hooks for a single surrogate target (pi/omp/hermes). Factored from the install loop so `superskill hook emit` can reuse
 * it for single-target emission without re-running the full install pipeline.
 *
 * Returns the {@link EmitHooksResult} from the underlying emit function. For
 * non-surrogate targets (codex/opencode/antigravity/claude) returns `null` —
 * those are emitted by their native hook emitters.
 */
export function emitHooksForSurrogateTarget(
    target: Target,
    canonicalDir: string,
    outputRoot: string,
    options: { dryRun: boolean; global: boolean },
    plugin: string,
): EmitHooksResult | null {
    if (target === 'pi') {
        return emitPiNativeHooks(canonicalDir, outputRoot, options, plugin);
    }
    if (target === 'omp') {
        return emitPiStyleHooks(canonicalDir, outputRoot, '.omp', 'omp', options, plugin);
    }
    if (target === 'hermes') {
        return emitHermesHooks(canonicalDir, outputRoot, options, plugin);
    }
    return null;
}

function transformCanonicalMarkdown(root: string, target: Target, pluginName: string): void {
    // Only skills/ exists now - commands and subagents are adapted into skill
    // directories by the mapper. Slash-command dialect translation and scoped
    // reference rewriting apply on the per-target pass. Pi and Codex additionally
    // receive native agent files (TOML/MD) via the dual-emit dispatch above.
    transformMarkdownDirectory(join(root, 'skills'), target, pluginName);
}

function transformMarkdownDirectory(dir: string, target: Target, pluginName: string): void {
    if (!existsSync(dir)) return;

    for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        const stats = statSync(path);
        if (stats.isDirectory()) {
            transformMarkdownDirectory(path, target, pluginName);
            continue;
        }
        if (!entry.endsWith('.md')) continue;

        const content = readFileSync(path, 'utf-8');
        // Translate slash commands to the target dialect, then apply scoped
        // reference rewriting as a safety net (the mapper already rewrites most
        // refs; this catches any residual `plugin:name` colons). Frontmatter
        // adaptation is already applied by the mapper.
        const slashTranslated = translateSlashCommands(content, target);
        const transformed = rewriteSkillReferences(slashTranslated, pluginName);
        writeFileSync(path, transformed);
    }
}

/** Recursively copy a directory while ignoring symlinks and configured directory names. */
export function copyDirectory(
    source: string,
    destination: string,
    options: { skipDirectoryNames?: Set<string> } = {},
): string[] {
    if (!existsSync(source)) return [];

    mkdirSync(destination, { recursive: true });
    const written: string[] = [];
    for (const entry of readdirSync(source)) {
        if (options.skipDirectoryNames?.has(entry)) continue;

        const sourcePath = join(source, entry);
        const destinationPath = join(destination, entry);
        const stat = lstatSync(sourcePath);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
            written.push(...copyDirectory(sourcePath, destinationPath, options));
        } else {
            copyFileSync(sourcePath, destinationPath);
            written.push(destinationPath);
        }
    }
    return written;
}

function expandInstallPaths(scopeRoot: string, paths: readonly string[]): string[] {
    const files: string[] = [];
    for (const p of paths) {
        const abs = isAbsolute(p) ? p : join(scopeRoot, p);
        if (!existsSync(abs)) continue;
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
            files.push(...listRegularFilesUnder(abs));
            continue;
        }
        if (st.isFile()) files.push(abs);
    }
    return files;
}

/**
 * True when the first path segment of `absPath` under `skillsRoot` is `plugin`
 * or starts with `plugin-`. Ancestors of `skillsRoot` do not count. A path that
 * escapes `skillsRoot` is not owned.
 */
export function isPluginOwnedPath(absPath: string, plugin: string, skillsRoot: string): boolean {
    const rel = relative(skillsRoot, absPath);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false;
    const name = rel.split(/[/\\]/).filter((segment) => segment.length > 0)[0] ?? '';
    return name === plugin || name.startsWith(`${plugin}-`);
}

function enumeratePluginOwnedDests(
    target: Target,
    plugin: string,
    scopeRoot: string,
    mappedSkillNames: ReadonlySet<string>,
    useGlobalSkillsLayout: boolean,
): string[] {
    const files: string[] = [];
    const skillsRel = useGlobalSkillsLayout
        ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
        : TARGET_SKILLS_RELDIR[target];
    if (skillsRel) {
        const skillsDir = join(scopeRoot, skillsRel);
        for (const name of mappedSkillNames) {
            const dest = join(skillsDir, name);
            if (existsSync(dest)) files.push(...listRegularFilesUnder(dest));
        }
    }
    if (target === 'hermes') {
        files.push(...pluginPrefixedEntries(join(scopeRoot, '.hermes', 'skills'), plugin));
    }
    if (target === 'pi') {
        files.push(...pluginPrefixedEntries(join(scopeRoot, '.pi', 'agent', 'agents'), plugin));
        const piPluginDir = join(scopeRoot, '.pi', 'agent', 'plugins', plugin);
        if (existsSync(piPluginDir)) files.push(...listRegularFilesUnder(piPluginDir));
        files.push(...listPiHookModules(piExtensionsDir(scopeRoot, useGlobalSkillsLayout), plugin));
    }
    if (target === 'codex') {
        files.push(...pluginPrefixedEntries(join(scopeRoot, '.codex', 'agents'), plugin));
    }
    if (target === 'claude') {
        const claudeRoot = join(scopeRoot, '.claude', 'plugins');
        files.push(...pluginPrefixedEntries(claudeRoot, plugin));
    }
    if (target === 'omp') {
        const ompRoot = join(scopeRoot, '.omp', 'plugins');
        files.push(...pluginPrefixedEntries(ompRoot, plugin));
    }
    if (target === 'grok') {
        const grokRoot = join(scopeRoot, '.grok');
        if (existsSync(grokRoot)) files.push(...pluginPrefixedEntries(grokRoot, plugin));
    }
    const scriptsDir = join(scopeRoot, '.agents', 'scripts', plugin);
    if (existsSync(scriptsDir) && target !== 'claude' && target !== 'omp' && target !== 'grok') {
        files.push(...listRegularFilesUnder(scriptsDir));
    }
    return files;
}

function pluginPrefixedEntries(dir: string, plugin: string): string[] {
    if (!existsSync(dir)) return [];
    const files: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry !== plugin && !entry.startsWith(`${plugin}-`)) continue;
        const full = join(dir, entry);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) files.push(...listRegularFilesUnder(full));
        else if (st.isFile()) files.push(full);
    }
    return files;
}

/**
 * True when realpath-normalized `abs` is a strict descendant of realpath-normalized `root`.
 * The scope test for provenance receipts (task 0140 R3); both sides are already `realpathSync`'d.
 */
function isUnderRoot(root: string, abs: string): boolean {
    const rel = relative(root, abs);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function isPathPreserved(destPath: string, preservedPaths?: ReadonlyMap<string, PreservedPathRecord>): boolean {
    if (!preservedPaths || preservedPaths.size === 0) return false;
    return preservedPaths.has(canonicalRoot(destPath));
}

function assertExpectedSourceIdentity(
    plugin: string,
    pluginRoot: string,
    upstreamVersion: string,
    resolvedRef: string | undefined,
    resolvedCommitSha: string | undefined,
    expected: NonNullable<InstallUpdateGuard['expectedSource']>,
): void {
    const upstreamFiles = listRegularFilesUnder(pluginRoot);
    const freshUpstream = snapshotFiles(pluginRoot, upstreamFiles);
    if (
        upstreamVersion !== expected.upstreamVersion ||
        freshUpstream.canonicalHash !== expected.upstreamCanonicalHash ||
        (expected.resolvedRef !== undefined && resolvedRef !== expected.resolvedRef) ||
        (expected.commitSha !== undefined && resolvedCommitSha !== expected.commitSha)
    ) {
        throw new Error(
            `Source drift detected for plugin '${plugin}' before apply: reviewed source identity ` +
                `(${expected.upstreamVersion}, ${expected.upstreamCanonicalHash.slice(0, 12)}` +
                `${expected.resolvedRef ? `, ref ${expected.resolvedRef.slice(0, 12)}` : ''}) changed to ` +
                `(${upstreamVersion}, ${freshUpstream.canonicalHash.slice(0, 12)}` +
                `${resolvedRef ? `, ref ${resolvedRef.slice(0, 12)}` : ''}) — re-run superskill update to review the new source.`,
        );
    }
}

function assertExpectedLivePreimages(
    expectedPreimages: ReadonlyMap<string, string | null>,
    scopeRoot: string,
    homeRoot: string,
): void {
    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    for (const [absPath, expectedHash] of expectedPreimages) {
        const rootKind = isUnderRoot(realScope, absPath) ? 'scope' : isUnderRoot(realHome, absPath) ? 'home' : 'scope';
        const rootDir = rootKind === 'home' ? realHome : realScope;
        const safe = assertSafeRootedPath(rootDir, absPath, rootKind);
        let liveHash: string | null = null;
        if (existsSync(safe.normalizedPath)) {
            const st = lstatSync(safe.normalizedPath);
            if (st.isSymbolicLink() || !st.isFile()) {
                throw new Error(
                    `Live preimage changed before apply for '${safe.normalizedPath}' (not a regular file) — re-run superskill update to review current local state.`,
                );
            }
            liveHash = computeContentHash(readFileSync(safe.normalizedPath));
        }
        if (liveHash !== expectedHash) {
            throw new Error(
                `Live preimage changed before apply for '${safe.normalizedPath}' — re-run superskill update to review current local state.`,
            );
        }
    }
}

function assertUnownedWriteSafety(
    ownedPaths: ReadonlySet<string>,
    plannedPaths: readonly PlanTransactionPathInput[],
    expectedPreimages: ReadonlyMap<string, string | null> | undefined,
    scopeRoot: string,
    homeRoot: string,
): void {
    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    for (const entry of plannedPaths) {
        if (entry.operation !== 'write' || entry.entryKind !== 'file') continue;
        const rootDir = entry.rootKind === 'home' ? realHome : realScope;
        const safe = assertSafeRootedPath(rootDir, entry.path, entry.rootKind);
        if (ownedPaths.has(safe.normalizedPath)) continue;
        if (!existsSync(safe.normalizedPath)) continue;
        const st = lstatSync(safe.normalizedPath);
        if (st.isSymbolicLink() || !st.isFile()) {
            throw new Error(
                `Unowned destination collision before apply for '${safe.normalizedPath}' (not a regular file) — refusing to overwrite.`,
            );
        }
        const liveHash = computeContentHash(readFileSync(safe.normalizedPath));
        const reviewedPreimage = expectedPreimages?.get(safe.normalizedPath);
        if (reviewedPreimage === undefined || reviewedPreimage === null || reviewedPreimage !== liveHash) {
            throw new Error(
                `Unowned destination collision before apply for '${safe.normalizedPath}' — refusing to overwrite unowned file.`,
            );
        }
    }
}

function computeEffectiveInstallProfiles(args: {
    plugin: string;
    outputDir: string;
    targets: readonly Target[];
    features: readonly MapFeature[];
    requestedMagent: string | null | undefined;
    prune: boolean;
}): Map<Target, InstallProfile> {
    const profiles = new Map<Target, InstallProfile>();
    const selectedMagents = selectStagedMagents(args.outputDir, args.plugin, args.requestedMagent);
    const stagedDir = selectedMagents[0];
    const bareMagent =
        stagedDir === undefined
            ? null
            : stagedDir.startsWith(`${args.plugin}-`)
              ? stagedDir.slice(args.plugin.length + 1)
              : stagedDir;
    for (const target of args.targets) {
        let targetMagent: string | null = null;
        if (stagedDir !== undefined && bareMagent !== null) {
            const sourceDir = join(args.outputDir, 'magents', stagedDir);
            if (assembleMagentContent(sourceDir, target) !== null) targetMagent = bareMagent;
        }
        profiles.set(
            target,
            normalizeInstallProfile({
                features: args.features,
                magent: targetMagent,
                prune: args.prune,
            }),
        );
    }
    return profiles;
}

interface PreservedUnitSnapshot {
    normalizedPath: string;
    liveBytes: Buffer | null;
}

function capturePreservedUnitState(
    preservedPaths: ReadonlyMap<string, PreservedPathRecord> | undefined,
    unitPlannedPaths: readonly PlanTransactionPathInput[],
    scopeRoot: string,
    homeRoot: string,
): PreservedUnitSnapshot[] {
    if (!preservedPaths || preservedPaths.size === 0) return [];
    const realScope = canonicalRoot(scopeRoot);
    const realHome = canonicalRoot(homeRoot);
    const unitNormalized = unitPlannedPaths.map((entry) => {
        const rootPath = entry.rootKind === 'home' ? realHome : realScope;
        return assertSafeRootedPath(rootPath, entry.path, entry.rootKind).normalizedPath;
    });
    const snapshots: PreservedUnitSnapshot[] = [];
    for (const record of preservedPaths.values()) {
        const belongs = unitNormalized.some(
            (planned) => planned === record.normalizedPath || record.normalizedPath.startsWith(`${planned}${sep}`),
        );
        if (!belongs) continue;
        const liveBytes = existsSync(record.normalizedPath) ? readFileSync(record.normalizedPath) : null;
        snapshots.push({ normalizedPath: record.normalizedPath, liveBytes });
    }
    return snapshots;
}

function restorePreservedUnitState(snapshots: readonly PreservedUnitSnapshot[]): void {
    for (const snap of snapshots) {
        if (snap.liveBytes === null) {
            if (existsSync(snap.normalizedPath)) {
                rmSync(snap.normalizedPath, { force: true });
            }
        } else {
            const needsRestore =
                !existsSync(snap.normalizedPath) || !readFileSync(snap.normalizedPath).equals(snap.liveBytes);
            if (needsRestore) {
                mkdirSync(dirname(snap.normalizedPath), { recursive: true });
                writeFileSync(snap.normalizedPath, snap.liveBytes);
            }
        }
    }
}

function writeInstallProvenance(args: {
    plugin: string;
    targets: Target[];
    outputRoot: string;
    pluginRoot: string;
    resolution: PluginResolution;
    resolvedRef?: string;
    receipts: Map<Target, TargetInstallReceipt>;
    addReceiptFiles: (target: Target, files: readonly string[]) => void;
    mappedSkillNames: ReadonlySet<string>;
    useGlobalSkillsLayout: boolean;
    writer: typeof writeInstallManifest;
    nowIso: string;
    upstream?: InstallSnapshot;
    installProfileByTarget?: ReadonlyMap<Target, InstallProfile>;
    preservedPaths?: ReadonlyMap<string, PreservedPathRecord>;
    plannedPathsByTarget?: ReadonlyMap<Target, PlanTransactionPathInput[]>;
    onReceiptWritten?: (manifestPath: string) => void;
}): void {
    let upstream = args.upstream;
    if (!upstream) {
        const upstreamFiles = listRegularFilesUnder(args.pluginRoot);
        if (upstreamFiles.length === 0) {
            throw new Error(`Install provenance inventory is empty for upstream plugin root: ${args.pluginRoot}`);
        }
        upstream = snapshotFiles(args.pluginRoot, upstreamFiles);
    }
    for (const target of args.targets) {
        args.addReceiptFiles(
            target,
            enumeratePluginOwnedDests(
                target,
                args.plugin,
                args.outputRoot,
                args.mappedSkillNames,
                args.useGlobalSkillsLayout,
            ),
        );
        const collected = args.receipts.get(target)?.files ?? [];
        const collectedCanonical = new Set<string>();
        const seen = new Set<string>();
        for (const file of collected) {
            const abs = resolve(file);
            collectedCanonical.add(canonicalRoot(abs));
            if (!existsSync(abs)) continue;
            const st = lstatSync(abs);
            // lstat before realpath, so a symlinked file stays excluded.
            if (st.isSymbolicLink() || !st.isFile()) continue;
            seen.add(realpathSync(abs));
        }
        const resolvedScopeRoot = resolve(args.outputRoot);
        const realScopeRoot = existsSync(resolvedScopeRoot) ? realpathSync(resolvedScopeRoot) : resolvedScopeRoot;
        const homeDir = resolveHomeDir();
        const realHomeRoot = existsSync(homeDir) ? realpathSync(homeDir) : undefined;
        const plannedForTarget = args.plannedPathsByTarget?.get(target) ?? [];
        const targetPlannedNormalized = new Set<string>(
            plannedForTarget.map((entry) => {
                const root = entry.rootKind === 'home' ? (realHomeRoot ?? resolve(homeDir)) : realScopeRoot;
                return assertSafeRootedPath(root, entry.path, entry.rootKind).normalizedPath;
            }),
        );
        const preservedForRoot = (rootKind: 'scope' | 'home'): Map<string, PreservedPathRecord> => {
            const out = new Map<string, PreservedPathRecord>();
            if (!args.preservedPaths) return out;
            for (const record of args.preservedPaths.values()) {
                if (record.rootKind !== rootKind) continue;
                const belongs =
                    collectedCanonical.has(record.normalizedPath) ||
                    targetPlannedNormalized.has(record.normalizedPath) ||
                    [...targetPlannedNormalized].some((planned) =>
                        record.normalizedPath.startsWith(`${planned}${sep}`),
                    );
                if (belongs) out.set(record.normalizedPath, record);
            }
            return out;
        };

        const inScope = [...seen].filter((abs) => isUnderRoot(realScopeRoot, abs));
        const scopePreserved = preservedForRoot('scope');
        let installed: InstallManifestV1['installed'];
        let installedRoot: InstallManifestV1['installedRoot'];
        if (inScope.length > 0 || scopePreserved.size > 0) {
            if (scopePreserved.size > 0) {
                const entries: SnapshotInputEntry[] = [];
                for (const abs of inScope) {
                    if (scopePreserved.has(abs)) continue;
                    const rel = relative(realScopeRoot, abs).split(sep).join('/');
                    if (rel.startsWith('.superskill/') || rel.endsWith('/.superskill-manifest.json')) continue;
                    entries.push({ path: rel, contents: readFileSync(abs) });
                }
                for (const record of scopePreserved.values()) {
                    entries.push(
                        record.pristineBytes !== undefined
                            ? { path: record.relativePath, contents: record.pristineBytes }
                            : { path: record.relativePath, hash: record.baselineHash },
                    );
                }
                installed = buildSnapshotFromEntries(entries);
            } else {
                installed = snapshotFiles(realScopeRoot, inScope);
            }
        } else {
            // Native host installers materialize plugin content under the user home even at
            // project scope, so every receipt is out of scope and the in-scope inventory is
            // empty. Snapshot the home-rooted tree those targets only, and say so in the
            // manifest (task 0140 R1/R2/R4).
            const isNativeHostTarget = target === 'claude' || target === 'omp' || target === 'grok';
            const nativeHomeRoot = isNativeHostTarget ? realHomeRoot : undefined;
            const inHome =
                nativeHomeRoot === undefined ? [] : [...seen].filter((abs) => isUnderRoot(nativeHomeRoot, abs));
            const homePreserved =
                nativeHomeRoot === undefined ? new Map<string, PreservedPathRecord>() : preservedForRoot('home');
            if (nativeHomeRoot === undefined || (inHome.length === 0 && homePreserved.size === 0)) {
                throw new Error(
                    `Install provenance inventory did not resolve any installed files for plugin '${args.plugin}' target '${target}'`,
                );
            }
            if (homePreserved.size > 0) {
                const entries: SnapshotInputEntry[] = [];
                for (const abs of inHome) {
                    if (homePreserved.has(abs)) continue;
                    const rel = relative(nativeHomeRoot, abs).split(sep).join('/');
                    if (rel.startsWith('.superskill/') || rel.endsWith('/.superskill-manifest.json')) continue;
                    entries.push({ path: rel, contents: readFileSync(abs) });
                }
                for (const record of homePreserved.values()) {
                    entries.push(
                        record.pristineBytes !== undefined
                            ? { path: record.relativePath, contents: record.pristineBytes }
                            : { path: record.relativePath, hash: record.baselineHash },
                    );
                }
                installed = buildSnapshotFromEntries(entries);
            } else {
                installed = snapshotFiles(nativeHomeRoot, inHome);
            }
            installedRoot = 'home';
        }
        const installProfile = args.installProfileByTarget?.get(target);
        const manifest: InstallManifestV1 = {
            schemaVersion: 1,
            plugin: args.plugin,
            target,
            channel: args.resolution.channel,
            upstreamVersion: args.resolution.upstreamVersion,
            ...(args.resolution.marketplaceLocator !== undefined
                ? { marketplaceLocator: args.resolution.marketplaceLocator }
                : {}),
            ...(args.resolvedRef !== undefined ? { resolvedRef: args.resolvedRef } : {}),
            installedAt: args.nowIso,
            superskillVersion: cliVersion,
            installed,
            upstream,
            ...(installedRoot !== undefined ? { installedRoot } : {}),
            ...(installProfile !== undefined ? { installProfile } : {}),
        };
        const writtenPath = args.writer(args.outputRoot, target, args.plugin, manifest);
        if (typeof writtenPath === 'string' && existsSync(writtenPath)) {
            args.onReceiptWritten?.(writtenPath);
        }
    }
}

/**
 * Home directory for global installs: prefer the `HOME_DIR`
 * environment variable, fall back to `os.homedir()`. Both `countSkillsInDir`
 * and the writers use this so the per-target count reflects what was
 * actually written, even when the test process sets `HOME_DIR` to a sandbox.
 * (Node's `os.homedir()` honors `HOME`, not `HOME_DIR` — using it directly
 * would make the verbose echo inspect a different directory.)
 */
export function resolveHomeDir(): string {
    return getEnvVar('HOME_DIR') ?? homedir();
}

/**
 * Count real child directories of `skillsDir` that contain `SKILL.md`.
 * Symlinks are skipped. A stat failure on one entry is skipped. A missing
 * `skillsDir` returns 0.
 */
export function countSkillsInDir(skillsDir: string): number {
    if (!existsSync(skillsDir)) return 0;
    let count = 0;
    for (const entry of readdirSync(skillsDir)) {
        const entryPath = join(skillsDir, entry);
        try {
            const st = lstatSync(entryPath);
            if (!st.isDirectory()) continue;
        } catch {
            continue;
        }
        if (existsSync(join(entryPath, 'SKILL.md'))) count++;
    }
    return count;
}

/**
 * Compare two version strings of the form `MAJOR.MINOR.PATCH[-prerelease]`.
 * Returns negative if `a < b`, zero if equal, positive if `a > b`. Non-numeric core segments
 * coerce to 0 (so a malformed floor like `garbage` reads as `0.0.0` — it won't block a real
 * CLI version, the safe default for a field the plugin author controls). This is a minimal
 * semver-ish compare — not a full semver implementation (no build metadata, no precedence rules
 * for mixed prerelease types), sufficient for the `minCliVersion` floor check where the plugin
 * author sets the floor.
 */
export function compareSemver(a: string, b: string): number {
    const parse = (v: string): { core: number[]; pre: string[] } => {
        const [head, ...rest] = v.split('-');
        const core = (head ?? '').split('.').map((n) => Number.parseInt(n, 10));
        const pre = rest
            .join('-')
            .split('.')
            .filter((s) => s.length > 0);
        return { core: core.map((n) => (Number.isFinite(n) ? n : 0)), pre };
    };
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) {
        const diff = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
        if (diff !== 0) return diff;
    }
    // A version with no prerelease is greater than one with a prerelease (1.0.0 > 1.0.0-beta).
    if (pa.pre.length === 0 && pb.pre.length > 0) return 1;
    if (pa.pre.length > 0 && pb.pre.length === 0) return -1;
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
        const sa = pa.pre[i] ?? '';
        const sb = pb.pre[i] ?? '';
        if (sa === sb) continue;
        const na = Number.parseInt(sa, 10);
        const nb = Number.parseInt(sb, 10);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return sa < sb ? -1 : 1;
    }
    return 0;
}
