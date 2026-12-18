import { describe, expect, it } from 'bun:test';
import {
    aggregateUpdateExit,
    buildUpdateCheckResult,
    compareBundledVersion,
    compareMarketplaceManifest,
    compareTargetSnapshots,
    diffChangedPaths,
    formatTargetConflictReason,
    mergePluginUpdateRows,
} from '../../src/operations/update';

const snap = (files: Record<string, string>, canonicalHash: string) => ({ files, canonicalHash });

describe('update comparison', () => {
    it('diffs changed paths in UTF-8 byte order including added and removed files', () => {
        expect(diffChangedPaths({ 'z.md': '1', 'a.md': '1' }, { 'a.md': '2', 'b.md': '1' })).toEqual([
            'a.md',
            'b.md',
            'z.md',
        ]);
    });

    it('reports marketplace stale on version mismatch and names current changed paths once', () => {
        const result = compareMarketplaceManifest(
            'cc',
            '1.0.0',
            snap({ 'skills/a.md': 'aaa' }, 'h1'),
            '1.1.0',
            snap({ 'skills/a.md': 'bbb', 'skills/b.md': 'ccc' }, 'h2'),
            '/tmp/market',
        );
        expect(result.status).toBe('stale');
        expect(result.upstreamVersion).toBe('1.1.0');
        expect(result.changedPaths).toEqual(['skills/a.md', 'skills/b.md']);
        expect(result.locator).toBe('/tmp/market');
    });

    it('uses canonical hash as the equal-version tie-breaker', () => {
        const stale = compareMarketplaceManifest(
            'cc',
            '1.0.0',
            snap({ 'a.md': '1' }, 'old'),
            '1.0.0',
            snap({ 'a.md': '2' }, 'new'),
        );
        expect(stale.status).toBe('stale');
        const current = compareMarketplaceManifest(
            'cc',
            '1.0.0',
            snap({ 'a.md': '1' }, 'same'),
            '1.0.0',
            snap({ 'a.md': '1' }, 'same'),
        );
        expect(current.status).toBe('current');
        expect(current.changedPaths).toBeUndefined();
    });

    it('compares bundled versions without a path diff', () => {
        expect(compareBundledVersion('cc', '0.3.19', '0.4.0').status).toBe('stale');
        expect(compareBundledVersion('cc', '0.3.19', '0.3.19').status).toBe('current');
    });

    it('merges per-target rows into one plugin row preferring stale over current', () => {
        const merged = mergePluginUpdateRows([
            { kind: 'plugin', name: 'beta', status: 'current' },
            { kind: 'plugin', name: 'alpha', status: 'current', changedPaths: [] },
            { kind: 'plugin', name: 'alpha', status: 'stale', changedPaths: ['b.md'], upstreamVersion: '2' },
            { kind: 'plugin', name: 'alpha', status: 'stale', changedPaths: ['a.md'] },
        ]);
        expect(merged.map((row) => row.name)).toEqual(['alpha', 'beta']);
        expect(merged[0]?.status).toBe('stale');
        expect(merged[0]?.changedPaths).toEqual(['a.md', 'b.md']);
        expect(merged[0]?.upstreamVersion).toBe('2');
    });

    it('keeps a stale sibling when a bundled lookup is unavailable, and still exits 2', () => {
        const rows = [
            {
                kind: 'plugin' as const,
                name: 'cc',
                status: 'unavailable' as const,
                channel: 'bundled' as const,
                locator: '@gobing-ai/superskill',
            },
            {
                kind: 'plugin' as const,
                name: 'cc',
                status: 'stale' as const,
                channel: 'marketplace' as const,
                changedPaths: ['skills/a.md'],
                locator: '/tmp/market',
            },
        ];
        const merged = mergePluginUpdateRows(rows);
        expect(merged).toHaveLength(1);
        expect(merged[0]?.status).toBe('stale');
        expect(merged[0]?.channel).toBe('marketplace');
        expect(buildUpdateCheckResult(rows, true).exitCode).toBe(2);
    });

    it('derives staleTargets from contributing stale targets when only some targets are stale (R2)', () => {
        const merged = mergePluginUpdateRows([
            { kind: 'plugin', name: 'alpha', status: 'stale', target: 'claude', upstreamVersion: '2' },
            { kind: 'plugin', name: 'alpha', status: 'current', target: 'codex' },
        ]);
        expect(merged).toHaveLength(1);
        expect(merged[0]?.status).toBe('stale');
        expect(merged[0]?.staleTargets).toEqual(['claude']);
        // Rows that never went stale carry no target list; stale rows without a
        // per-target identity cannot name one.
        expect(
            mergePluginUpdateRows([{ kind: 'plugin', name: 'a', status: 'current', target: 'codex' }])[0]?.staleTargets,
        ).toBeUndefined();
        expect(
            mergePluginUpdateRows([{ kind: 'plugin', name: 'a', status: 'stale' }])[0]?.staleTargets,
        ).toBeUndefined();
    });

    it('selects exit 2 over stale 1, and 0 when only legacy/current rows exist', () => {
        expect(
            aggregateUpdateExit(
                [
                    { kind: 'plugin', name: 'a', status: 'stale' },
                    { kind: 'plugin', name: 'b', status: 'unavailable' },
                ],
                true,
            ),
        ).toBe(2);
        expect(aggregateUpdateExit([{ kind: 'plugin', name: 'a', status: 'stale' }], true)).toBe(1);
        expect(aggregateUpdateExit([{ kind: 'plugin', name: 'a', status: 'stale' }], false)).toBe(0);
        expect(
            aggregateUpdateExit(
                [
                    { kind: 'plugin', name: 'a', status: 'legacy' },
                    { kind: 'plugin', name: 'b', status: 'current' },
                ],
                true,
            ),
        ).toBe(0);
        expect(buildUpdateCheckResult([{ kind: 'plugin', name: 'z', status: 'stale' }], true).exitCode).toBe(1);
    });

    it('merges localChangedPaths, missingPaths, conflictingPaths and ranks unchecked above current (0175)', () => {
        const merged = mergePluginUpdateRows([
            {
                kind: 'plugin',
                name: 'demo',
                status: 'current',
                target: 'codex',
                installedVersion: '1.0.0',
                upstreamVersion: '1.0.0',
            },
            {
                kind: 'plugin',
                name: 'demo',
                status: 'unchecked',
                target: 'claude',
                reason: "native target 'claude' has no planned emitted output",
                localChangedPaths: ['.claude/rules/r.md'],
                missingPaths: ['.claude/rules/gone.md'],
            },
        ]);
        expect(merged).toHaveLength(1);
        expect(merged[0]?.status).toBe('unchecked');
        expect(merged[0]?.localChangedPaths).toEqual(['.claude/rules/r.md']);
        expect(merged[0]?.missingPaths).toEqual(['.claude/rules/gone.md']);
        expect(merged[0]?.reason).toContain("native target 'claude'");

        const withConflict = mergePluginUpdateRows([
            { kind: 'plugin', name: 'demo', status: 'stale', target: 'pi', changedPaths: ['a.md'] },
            {
                kind: 'plugin',
                name: 'demo',
                status: 'unavailable',
                target: 'codex',
                conflictingPaths: ['.agents/rules/r.md'],
                reason: 'conflict',
            },
        ]);
        expect(withConflict[0]?.status).toBe('stale');
        expect(withConflict[0]?.conflictingPaths).toEqual(['.agents/rules/r.md']);
        expect(
            buildUpdateCheckResult(
                [
                    { kind: 'plugin', name: 'demo', status: 'stale', target: 'pi' },
                    {
                        kind: 'plugin',
                        name: 'demo',
                        status: 'unavailable',
                        target: 'codex',
                        conflictingPaths: ['r.md'],
                    },
                ],
                true,
            ).exitCode,
        ).toBe(2);
    });

    it('implements the complete B/L/N three-way matrix including unowned collisions, removals, shared configs, and unsafe paths (0175 R1/R3)', () => {
        const h1 = '1'.repeat(64);
        const h2 = '2'.repeat(64);
        const h3 = '3'.repeat(64);
        const result = compareTargetSnapshots([
            // Owned paths
            { path: '01-unchanged.md', baselineHash: h1, liveHash: h1, plannedHash: h1 },
            { path: '02-apply.md', baselineHash: h1, liveHash: h1, plannedHash: h2 },
            { path: '03-remove-pruned.md', baselineHash: h1, liveHash: h1, plannedHash: null, wouldRemove: true },
            { path: '04-keep-unpruned.md', baselineHash: h1, liveHash: h1, plannedHash: null, wouldRemove: false },
            { path: '05-preserve-local-edit.md', baselineHash: h1, liveHash: h2, plannedHash: h1 },
            { path: '06-preserve-missing.md', baselineHash: h1, liveHash: null, plannedHash: h1 },
            { path: '07-converged.md', baselineHash: h1, liveHash: h2, plannedHash: h2 },
            { path: '08-both-absent.md', baselineHash: h1, liveHash: null, plannedHash: null },
            { path: '09-conflict-overlap.md', baselineHash: h1, liveHash: h2, plannedHash: h3 },
            { path: '10-conflict-deleted-changed.md', baselineHash: h1, liveHash: null, plannedHash: h2 },
            {
                path: '11-conflict-edited-removed.md',
                baselineHash: h1,
                liveHash: h2,
                plannedHash: null,
                wouldRemove: true,
            },
            {
                path: '12-preserve-edited-unpruned.md',
                baselineHash: h1,
                liveHash: h2,
                plannedHash: null,
                wouldRemove: false,
            },
            // Unowned paths
            { path: '13-unowned-absent.md', baselineHash: null, liveHash: null, plannedHash: h1 },
            { path: '14-unowned-identical.md', baselineHash: null, liveHash: h1, plannedHash: h1 },
            { path: '15-unowned-collision.md', baselineHash: null, liveHash: h2, plannedHash: h1 },
            { path: '16-unowned-noop.md', baselineHash: null, liveHash: null, plannedHash: null },
            // Shared config files
            {
                path: '17-shared-clean-apply.toml',
                baselineHash: h1,
                liveHash: h1,
                plannedHash: h2,
                isSharedConfig: true,
                sharedConfigUpstreamChanged: true,
            },
            {
                path: '18-shared-local-edit-upstream-unchanged.toml',
                baselineHash: h1,
                liveHash: h2,
                plannedHash: h3,
                isSharedConfig: true,
                sharedConfigUpstreamChanged: false,
            },
            {
                path: '19-shared-diverged-conflict.toml',
                baselineHash: h1,
                liveHash: h2,
                plannedHash: h3,
                isSharedConfig: true,
                sharedConfigUpstreamChanged: true,
            },
            // Unsafe destination
            {
                path: '20-unsafe-symlink.md',
                baselineHash: h1,
                liveHash: null,
                plannedHash: h2,
                unsafeReason: 'symlink refused',
            },
        ]);

        const byPath = new Map(result.entries.map((entry) => [entry.path, entry]));
        expect(byPath.get('01-unchanged.md')?.decision).toBe('unchanged');
        expect(byPath.get('02-apply.md')?.decision).toBe('apply');
        expect(byPath.get('03-remove-pruned.md')?.decision).toBe('remove');
        expect(byPath.get('04-keep-unpruned.md')?.decision).toBe('unchanged');
        expect(byPath.get('05-preserve-local-edit.md')?.decision).toBe('preserve');
        expect(byPath.get('06-preserve-missing.md')?.decision).toBe('preserve');
        expect(byPath.get('07-converged.md')?.decision).toBe('noop');
        expect(byPath.get('08-both-absent.md')?.decision).toBe('noop');
        expect(byPath.get('09-conflict-overlap.md')).toMatchObject({
            decision: 'conflict',
            conflictKind: 'overlapping-edit',
        });
        expect(byPath.get('10-conflict-deleted-changed.md')).toMatchObject({
            decision: 'conflict',
            conflictKind: 'deleted-locally-and-changed-upstream',
        });
        expect(byPath.get('11-conflict-edited-removed.md')).toMatchObject({
            decision: 'conflict',
            conflictKind: 'edited-locally-and-removed-upstream',
        });
        expect(byPath.get('12-preserve-edited-unpruned.md')?.decision).toBe('preserve');
        expect(byPath.get('13-unowned-absent.md')?.decision).toBe('apply');
        expect(byPath.get('14-unowned-identical.md')?.decision).toBe('noop');
        expect(byPath.get('15-unowned-collision.md')).toMatchObject({
            decision: 'conflict',
            conflictKind: 'unowned-collision',
        });
        expect(byPath.get('16-unowned-noop.md')?.decision).toBe('noop');
        expect(byPath.get('17-shared-clean-apply.toml')?.decision).toBe('apply');
        expect(byPath.get('18-shared-local-edit-upstream-unchanged.toml')?.decision).toBe('preserve');
        expect(byPath.get('19-shared-diverged-conflict.toml')).toMatchObject({
            decision: 'conflict',
            conflictKind: 'shared-config-divergence',
        });
        expect(byPath.get('20-unsafe-symlink.md')).toMatchObject({
            decision: 'conflict',
            conflictKind: 'unsafe-path',
        });

        expect(result.applyPaths).toEqual(['02-apply.md', '13-unowned-absent.md', '17-shared-clean-apply.toml']);
        expect(result.removePaths).toEqual(['03-remove-pruned.md']);
        expect(result.preservedPaths).toEqual([
            '05-preserve-local-edit.md',
            '06-preserve-missing.md',
            '12-preserve-edited-unpruned.md',
            '18-shared-local-edit-upstream-unchanged.toml',
        ]);
        expect(result.missingPaths).toEqual([
            '06-preserve-missing.md',
            '08-both-absent.md',
            '10-conflict-deleted-changed.md',
        ]);
        expect(result.conflictingPaths).toEqual([
            '09-conflict-overlap.md',
            '10-conflict-deleted-changed.md',
            '11-conflict-edited-removed.md',
            '15-unowned-collision.md',
            '19-shared-diverged-conflict.toml',
            '20-unsafe-symlink.md',
        ]);

        const reason = formatTargetConflictReason(result.entries);
        expect(reason).toContain('refusing conflicting update on 6 path(s)');
        expect(reason).toContain('09-conflict-overlap.md');
        expect(reason).toContain('+3 more');
        expect(formatTargetConflictReason([])).toBe('conflicting local changes');

        // Regression (0175 Finding 1b & Finding 2):
        // (a) Shared config seeded with live operator keys produces L === N while L !== B and
        // sharedConfigUpstreamChanged === false -> must classify as 'preserve' (not 'noop').
        // (b) Unowned file in a --prune sweep (B === null, N === null, L !== null, wouldRemove: true)
        // -> must classify as 'conflict' (unowned-collision).
        const reg = compareTargetSnapshots([
            {
                path: '.codex/config.toml',
                baselineHash: h1,
                liveHash: h2,
                plannedHash: h2,
                isSharedConfig: true,
                sharedConfigUpstreamChanged: false,
            },
            {
                path: '.agents/skills/demo-c1/SKILL.md',
                baselineHash: null,
                liveHash: h1,
                plannedHash: null,
                wouldRemove: true,
            },
        ]);
        expect(reg.entries[0]).toMatchObject({
            path: '.agents/skills/demo-c1/SKILL.md',
            decision: 'conflict',
            conflictKind: 'unowned-collision',
        });
        expect(reg.entries[1]).toMatchObject({ path: '.codex/config.toml', decision: 'preserve' });
        expect(reg.preservedPaths).toEqual(['.codex/config.toml']);
        expect(reg.localChangedPaths).toEqual(['.codex/config.toml']);
        expect(reg.conflictingPaths).toEqual(['.agents/skills/demo-c1/SKILL.md']);
    });
});
