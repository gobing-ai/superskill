import type { InstallSnapshot } from './install-manifest';

/** Outcome of one row's update comparison across plugin and skill kinds. */
export type UpdateRowStatus = 'stale' | 'current' | 'unchecked' | 'legacy' | 'unavailable';

/** One deterministic row in an update check or mutating run, keyed by `kind` + `name`. */
export interface UpdateRow {
    kind: 'plugin' | 'skill';
    name: string;
    status: UpdateRowStatus;
    channel?: 'bundled' | 'marketplace';
    /** Per-target identity on rows built before {@link mergePluginUpdateRows}. */
    target?: string;
    installedVersion?: string;
    upstreamVersion?: string;
    changedPaths?: string[];
    /** Owned target paths whose live bytes differ from the last installed baseline (task 0175). */
    localChangedPaths?: string[];
    /** Owned target paths recorded in the receipt that are currently absent on disk (task 0175). */
    missingPaths?: string[];
    /** Target paths with overlapping local/upstream edits or unowned collisions (task 0175). */
    conflictingPaths?: string[];
    /** Contributing stale target names on a merged 'stale' row; set only by {@link mergePluginUpdateRows}. */
    staleTargets?: string[];
    /** Declared-version conflict between the marketplace entry and plugin.json. */
    versionMismatch?: { marketplace: string; pluginJson: string };
    locator?: string;
    /** Upstream lookup failure or update refusal cause; appended on 'unavailable' / 'unchecked' rows. */
    reason?: string;
}

/** Per-path decision produced by {@link compareTargetSnapshots}. */
export type TargetPathDecision = 'unchanged' | 'apply' | 'remove' | 'preserve' | 'noop' | 'conflict';

/** Conflict category reported when {@link TargetPathDecision} is `'conflict'`. */
export type TargetConflictKind =
    | 'overlapping-edit'
    | 'deleted-locally-and-changed-upstream'
    | 'edited-locally-and-removed-upstream'
    | 'unowned-collision'
    | 'shared-config-divergence'
    | 'unsafe-path';

/** Input state for one target path in a three-way B/L/N comparison. */
export interface TargetPathState {
    /** Slash-normalized display path (relative to root). */
    path: string;
    /** Last installed hash `B` from receipt (`null` when unowned). */
    baselineHash: string | null;
    /** Live hash `L` currently on disk (`null` when absent). */
    liveHash: string | null;
    /** Planned incoming emitted hash `N` (`null` when absent from incoming plan). */
    plannedHash: string | null;
    /** True when the incoming plan will remove this owned path when absent from `plannedHash`. */
    wouldRemove?: boolean;
    /** True for shared merge/config files treated conservatively on whole-file divergence. */
    isSharedConfig?: boolean;
    /** For shared config files, whether upstream's config contribution changed since last install. */
    sharedConfigUpstreamChanged?: boolean;
    /** Present when the live destination is a symlink, special file, or root-escape path. */
    unsafeReason?: string;
}

/** Per-path outcome produced by {@link compareTargetSnapshots}. */
export interface TargetPathComparison {
    path: string;
    baselineHash: string | null;
    liveHash: string | null;
    plannedHash: string | null;
    decision: TargetPathDecision;
    conflictKind?: TargetConflictKind;
    reason?: string;
}

/** Aggregated three-way target comparison over baseline `B`, live `L`, and planned `N`. */
export interface TargetComparisonResult {
    entries: TargetPathComparison[];
    applyPaths: string[];
    removePaths: string[];
    preservedPaths: string[];
    localChangedPaths: string[];
    missingPaths: string[];
    conflictingPaths: string[];
}

/** Aggregated comparison for a candidate set. */
export interface UpdateCheckResult {
    results: UpdateRow[];
    exitCode: 0 | 1 | 2;
}

/**
 * UTF-8-byte-sorted relative paths whose per-file hashes differ between two snapshots.
 *
 * @param recorded Previously stored path → hash map.
 * @param current Fresh upstream path → hash map.
 */
export function diffChangedPaths(
    recorded: Readonly<Record<string, string>>,
    current: Readonly<Record<string, string>>,
): string[] {
    const names = new Set([...Object.keys(recorded), ...Object.keys(current)]);
    const changed: string[] = [];
    for (const name of names) {
        if (recorded[name] !== current[name]) changed.push(name);
    }
    return changed.sort((a, b) => Buffer.compare(Buffer.from(a, 'utf-8'), Buffer.from(b, 'utf-8')));
}

/**
 * Compare a recorded marketplace manifest against a freshly resolved upstream snapshot.
 * Version is compared first; equal versions fall through to the upstream canonical hash.
 *
 * @param plugin Plugin id (safe path identity, never from untrusted JSON).
 * @param recordedVersion Version stored at install.
 * @param recordedUpstream Snapshot stored at install.
 * @param currentVersion Version currently advertised by the locator.
 * @param currentUpstream Fresh source snapshot.
 */
export function compareMarketplaceManifest(
    plugin: string,
    recordedVersion: string,
    recordedUpstream: InstallSnapshot,
    currentVersion: string,
    currentUpstream: InstallSnapshot,
    locator?: string,
): UpdateRow {
    const changedPaths = diffChangedPaths(recordedUpstream.files, currentUpstream.files);
    if (recordedVersion !== currentVersion || recordedUpstream.canonicalHash !== currentUpstream.canonicalHash) {
        return {
            kind: 'plugin',
            name: plugin,
            status: 'stale',
            channel: 'marketplace',
            installedVersion: recordedVersion,
            upstreamVersion: currentVersion,
            changedPaths,
            ...(locator !== undefined ? { locator } : {}),
        };
    }
    return {
        kind: 'plugin',
        name: plugin,
        status: 'current',
        channel: 'marketplace',
        installedVersion: recordedVersion,
        upstreamVersion: currentVersion,
        ...(locator !== undefined ? { locator } : {}),
    };
}

/**
 * Compare a bundled-channel recorded version against the latest published npm version.
 *
 * @param plugin Plugin id.
 * @param recordedVersion Version stored at install (`cliVersion`).
 * @param latestVersion Result of `npm view @gobing-ai/superskill version`.
 */
export function compareBundledVersion(plugin: string, recordedVersion: string, latestVersion: string): UpdateRow {
    if (recordedVersion !== latestVersion) {
        return {
            kind: 'plugin',
            name: plugin,
            status: 'stale',
            channel: 'bundled',
            installedVersion: recordedVersion,
            upstreamVersion: latestVersion,
        };
    }
    return {
        kind: 'plugin',
        name: plugin,
        status: 'current',
        channel: 'bundled',
        installedVersion: recordedVersion,
        upstreamVersion: latestVersion,
    };
}

function sortUtf8Paths(paths: Iterable<string>): string[] {
    return [...new Set(paths)].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf-8'), Buffer.from(b, 'utf-8')));
}

/**
 * Three-way comparison per target path using last installed hash `B`, live hash `L`, and
 * planned emitted hash `N` (missing represented explicitly as `null`).
 *
 * - Owned path (`B !== null`): `L === B` applies `N` (or removes when `wouldRemove`);
 *   `N === B` preserves `L`; `L === N` is a no-op; otherwise reports conflict.
 * - Unowned path (`B === null`): allows absent (`L === null`) or identical (`L === N`),
 *   refuses overwriting differing bytes.
 * - Shared merge/config files treat whole-file divergence conservatively when upstream
 *   config inputs changed.
 *
 * @param states Target path inputs to evaluate.
 * @returns Deterministic per-path decisions and sorted diagnostic path lists.
 */
export function compareTargetSnapshots(states: readonly TargetPathState[]): TargetComparisonResult {
    const ordered = [...states].sort((a, b) =>
        Buffer.compare(Buffer.from(a.path, 'utf-8'), Buffer.from(b.path, 'utf-8')),
    );
    const entries: TargetPathComparison[] = [];
    const applyPaths: string[] = [];
    const removePaths: string[] = [];
    const preservedPaths: string[] = [];
    const localChangedPaths: string[] = [];
    const missingPaths: string[] = [];
    const conflictingPaths: string[] = [];

    for (const state of ordered) {
        const { path, baselineHash: b, liveHash: l, plannedHash: n } = state;

        if (state.unsafeReason !== undefined) {
            entries.push({
                path,
                baselineHash: b,
                liveHash: l,
                plannedHash: n,
                decision: 'conflict',
                conflictKind: 'unsafe-path',
                reason: state.unsafeReason,
            });
            conflictingPaths.push(path);
            continue;
        }

        if (b === null) {
            if (n === null) {
                if (l !== null && state.wouldRemove) {
                    entries.push({
                        path,
                        baselineHash: b,
                        liveHash: l,
                        plannedHash: n,
                        decision: 'conflict',
                        conflictKind: 'unowned-collision',
                        reason: 'unowned destination would be removed by --prune',
                    });
                    conflictingPaths.push(path);
                } else {
                    entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'noop' });
                }
            } else if (l === null) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'apply' });
                applyPaths.push(path);
            } else if (l === n) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'noop' });
            } else {
                entries.push({
                    path,
                    baselineHash: b,
                    liveHash: l,
                    plannedHash: n,
                    decision: 'conflict',
                    conflictKind: 'unowned-collision',
                    reason: 'unowned destination exists with different content',
                });
                conflictingPaths.push(path);
            }
            continue;
        }

        // Owned path (b !== null): a missing or edited live file is always local drift.
        if (l === null) {
            missingPaths.push(path);
        } else if (l !== b) {
            localChangedPaths.push(path);
        }

        if (state.isSharedConfig) {
            if (l === b) {
                if (n === null) {
                    if (state.wouldRemove) {
                        entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'remove' });
                        removePaths.push(path);
                    } else {
                        entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'unchanged' });
                    }
                } else if (n === b) {
                    entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'unchanged' });
                } else {
                    entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'apply' });
                    applyPaths.push(path);
                }
            } else if (n === null && !state.wouldRemove) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'preserve' });
                preservedPaths.push(path);
            } else if (state.sharedConfigUpstreamChanged === false && n !== null) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'preserve' });
                preservedPaths.push(path);
            } else if (l !== null && l === n) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'noop' });
            } else {
                entries.push({
                    path,
                    baselineHash: b,
                    liveHash: l,
                    plannedHash: n,
                    decision: 'conflict',
                    conflictKind: 'shared-config-divergence',
                    reason: 'shared config file diverged locally while upstream config changed',
                });
                conflictingPaths.push(path);
            }
            continue;
        }

        if (l === b) {
            if (n === b) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'unchanged' });
            } else if (n !== null) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'apply' });
                applyPaths.push(path);
            } else if (state.wouldRemove) {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'remove' });
                removePaths.push(path);
            } else {
                entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'unchanged' });
            }
        } else if (n === b) {
            entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'preserve' });
            preservedPaths.push(path);
        } else if (l === n) {
            entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'noop' });
        } else if (n === null && !state.wouldRemove) {
            entries.push({ path, baselineHash: b, liveHash: l, plannedHash: n, decision: 'preserve' });
            preservedPaths.push(path);
        } else if (n === null && state.wouldRemove) {
            entries.push({
                path,
                baselineHash: b,
                liveHash: l,
                plannedHash: n,
                decision: 'conflict',
                conflictKind: 'edited-locally-and-removed-upstream',
                reason: 'locally modified file would be removed by upstream update',
            });
            conflictingPaths.push(path);
        } else if (l === null) {
            entries.push({
                path,
                baselineHash: b,
                liveHash: l,
                plannedHash: n,
                decision: 'conflict',
                conflictKind: 'deleted-locally-and-changed-upstream',
                reason: 'owned file is missing locally and changed upstream',
            });
            conflictingPaths.push(path);
        } else {
            entries.push({
                path,
                baselineHash: b,
                liveHash: l,
                plannedHash: n,
                decision: 'conflict',
                conflictKind: 'overlapping-edit',
                reason: 'file modified both locally and upstream',
            });
            conflictingPaths.push(path);
        }
    }

    return {
        entries,
        applyPaths,
        removePaths,
        preservedPaths,
        localChangedPaths,
        missingPaths,
        conflictingPaths,
    };
}

/**
 * Format a concise path-specific reason string for conflicting {@link TargetPathComparison} entries.
 *
 * @param entries Comparison entries (non-conflicts are ignored).
 * @returns Human-readable conflict summary naming each conflicting path and reason.
 */
export function formatTargetConflictReason(entries: readonly TargetPathComparison[]): string {
    const conflicts = entries.filter((entry) => entry.decision === 'conflict');
    if (conflicts.length === 0) return 'conflicting local changes';
    const preview = conflicts
        .slice(0, 3)
        .map((entry) => `${entry.path} (${entry.reason ?? entry.conflictKind ?? 'conflict'})`)
        .join('; ');
    const more = conflicts.length > 3 ? `; +${conflicts.length - 3} more` : '';
    return `refusing conflicting update on ${conflicts.length} path(s): ${preview}${more}`;
}

/**
 * Collapse per-target rows into one row per name. Rank is stale > unavailable >
 * unchecked > current > legacy so a mixed-channel plugin still re-installs and an
 * unchecked native target is never hidden behind a current sibling. When the merged
 * status is 'stale', staleTargets carries the contributing stale target names.
 * {@link buildUpdateCheckResult} computes the exit code from the unmerged rows so
 * a sibling unavailable still yields 2.
 *
 * @param rows Rows that may repeat a name across targets.
 */
export function mergePluginUpdateRows(rows: readonly UpdateRow[]): UpdateRow[] {
    const rank: Record<UpdateRowStatus, number> = {
        stale: 4,
        unavailable: 3,
        unchecked: 2,
        current: 1,
        legacy: 0,
    };
    const byName = new Map<string, UpdateRow>();
    const staleTargets = new Map<string, string[]>();
    for (const row of rows) {
        if (row.status === 'stale' && row.target !== undefined) {
            const seen = staleTargets.get(row.name) ?? [];
            if (!seen.includes(row.target)) seen.push(row.target);
            staleTargets.set(row.name, seen);
        }
        const existing = byName.get(row.name);
        if (!existing) {
            byName.set(row.name, {
                ...row,
                ...(row.changedPaths !== undefined ? { changedPaths: [...row.changedPaths] } : {}),
                ...(row.localChangedPaths !== undefined ? { localChangedPaths: [...row.localChangedPaths] } : {}),
                ...(row.missingPaths !== undefined ? { missingPaths: [...row.missingPaths] } : {}),
                ...(row.conflictingPaths !== undefined ? { conflictingPaths: [...row.conflictingPaths] } : {}),
            });
            continue;
        }
        const rowWins = rank[row.status] >= rank[existing.status];
        const next: UpdateRow = rowWins ? { ...row } : { ...existing };
        const mergePathList = (a?: readonly string[], b?: readonly string[]): string[] | undefined => {
            const combined = sortUtf8Paths([...(a ?? []), ...(b ?? [])]);
            return combined.length > 0 ? combined : undefined;
        };
        const changed = mergePathList(existing.changedPaths, row.changedPaths);
        if (changed !== undefined) next.changedPaths = changed;
        else delete next.changedPaths;
        const localChanged = mergePathList(existing.localChangedPaths, row.localChangedPaths);
        if (localChanged !== undefined) next.localChangedPaths = localChanged;
        else delete next.localChangedPaths;
        const missing = mergePathList(existing.missingPaths, row.missingPaths);
        if (missing !== undefined) next.missingPaths = missing;
        else delete next.missingPaths;
        const conflicting = mergePathList(existing.conflictingPaths, row.conflictingPaths);
        if (conflicting !== undefined) next.conflictingPaths = conflicting;
        else delete next.conflictingPaths;
        if (rowWins) {
            next.installedVersion = row.installedVersion ?? existing.installedVersion;
            next.upstreamVersion = row.upstreamVersion ?? existing.upstreamVersion;
            next.locator = row.locator ?? existing.locator;
            next.channel = row.channel ?? existing.channel;
            next.reason = row.reason ?? existing.reason;
        } else {
            next.reason = existing.reason ?? row.reason;
        }
        byName.set(row.name, next);
    }
    return [...byName.values()]
        .sort((a, b) => Buffer.compare(Buffer.from(a.name, 'utf-8'), Buffer.from(b.name, 'utf-8')))
        .map((row) => {
            const targets = staleTargets.get(row.name);
            return row.status === 'stale' && targets !== undefined && targets.length > 0
                ? { ...row, staleTargets: targets }
                : row;
        });
}

/**
 * Aggregate exit code: any unavailable → 2; else check-mode stale → 1; else 0.
 * Legacy/current rows never fail the command.
 *
 * @param results Merged per-plugin rows.
 * @param checkMode When false, stale rows do not force exit 1 (mutating mode exits 0 after action).
 */
export function aggregateUpdateExit(results: readonly UpdateRow[], checkMode: boolean): 0 | 1 | 2 {
    if (results.some((row) => row.status === 'unavailable')) return 2;
    if (checkMode && results.some((row) => row.status === 'stale')) return 1;
    return 0;
}

/**
 * Build the structured check result from merged rows.
 *
 * @param results Merged per-plugin rows.
 * @param checkMode Whether `--check` is active.
 */
export function buildUpdateCheckResult(results: readonly UpdateRow[], checkMode: boolean): UpdateCheckResult {
    const merged = mergePluginUpdateRows(results);
    return { results: merged, exitCode: aggregateUpdateExit(results, checkMode) };
}
