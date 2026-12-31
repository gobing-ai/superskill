import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MapFeature, Target } from '@gobing-ai/superskill-core';
import {
    absoluteFilesFromNativeDispatch,
    formatInstallFailureDetails,
    nativeFileMapsEqual,
    planInstallMutations,
    snapshotObservableNativeFiles,
    withInstallMutationGuards,
} from '../src/install-transaction';

describe('install-transaction helpers (0174)', () => {
    let tmp: string | undefined;

    afterEach(() => {
        if (tmp) {
            rmSync(tmp, { recursive: true, force: true });
            tmp = undefined;
        }
    });

    it('groups shared-path targets into one commit unit and keeps disjoint targets separate', () => {
        tmp = mkdtempSync(join(tmpdir(), 'superskill-tx-plan-'));
        const pluginRoot = join(tmp, 'plugins', 'demo');
        const outputDir = join(tmp, 'stage', '.superskill-stage');
        const scopeRoot = join(tmp, 'scope');
        const homeRoot = join(tmp, 'home');
        mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
        mkdirSync(join(outputDir, 'skills', 'demo-a'), { recursive: true });
        mkdirSync(scopeRoot, { recursive: true });
        mkdirSync(homeRoot, { recursive: true });
        writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
        writeFileSync(
            join(outputDir, 'skills', 'demo-a', 'SKILL.md'),
            '---\nname: demo-a\ndescription: a\n---\nbody\n',
        );

        const plan = planInstallMutations({
            plugin: 'demo',
            pluginRoot,
            outputDir,
            targets: ['codex', 'pi', 'opencode', 'claude'],
            targetInputRoots: new Map<Target, string>([
                ['codex', join(tmp, 'stage')],
                ['pi', join(tmp, 'stage')],
                ['opencode', join(tmp, 'stage')],
                ['claude', join(tmp, 'stage')],
            ]),
            scopeRoot,
            homeRoot,
            options: { global: false, outputRoot: scopeRoot },
            configuredFeatures: new Set<MapFeature>(['skills', 'commands', 'subagents', 'hooks', 'mcp']),
            mapResult: { skills: 1, commands: 0, subagents: 0, magents: 0, hooks: false, mcp: false, scripts: 0 },
            hooksBlockedByCliVersion: false,
            mappedSkillNames: new Set(['demo-a']),
        });

        expect(plan.commitUnits.map((u) => u.targets)).toEqual([['codex', 'pi'], ['opencode'], ['claude']]);
    });

    it('acquires both scope and distinct home guards in deterministic order', async () => {
        tmp = mkdtempSync(join(tmpdir(), 'superskill-tx-guards-'));
        const scopeRoot = join(tmp, 'scope');
        const homeRoot = join(tmp, 'home');
        mkdirSync(scopeRoot, { recursive: true });
        mkdirSync(homeRoot, { recursive: true });

        const result = await withInstallMutationGuards(scopeRoot, homeRoot, true, async () => 'ok');
        expect(result).toBe('ok');
    });

    it('snapshots observable native files under scope or home and compares hash maps', () => {
        tmp = mkdtempSync(join(tmpdir(), 'superskill-tx-native-'));
        const scopeRoot = join(tmp, 'scope');
        const homeRoot = join(tmp, 'home');
        const homeFile = join(homeRoot, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
        mkdirSync(scopeRoot, { recursive: true });
        mkdirSync(join(homeFile, '..'), { recursive: true });
        writeFileSync(homeFile, '{"v":1}\n');

        const obs = snapshotObservableNativeFiles([homeFile], scopeRoot, homeRoot);
        expect(obs?.observableRoot).toBe('home');
        expect(obs?.observableFiles['.claude/plugins/cache/superskill/demo/plugin.json']).toBeDefined();

        expect(nativeFileMapsEqual(obs?.observableFiles, { ...obs?.observableFiles })).toBe(true);
        expect(nativeFileMapsEqual(obs?.observableFiles, {})).toBe(false);
        expect(nativeFileMapsEqual({ a: '1' }, { b: '1' })).toBe(false);
        expect(nativeFileMapsEqual({ a: '1' }, { a: '2' })).toBe(false);

        const reconstructed = absoluteFilesFromNativeDispatch(
            {
                target: 'claude',
                status: 'completed',
                attemptedAt: '2026-01-01T00:00:00.000Z',
                observableRoot: 'home',
                observableFiles: obs?.observableFiles,
            },
            scopeRoot,
            homeRoot,
        );
        expect(reconstructed).toEqual([realpathSync(homeFile)]);
        expect(
            absoluteFilesFromNativeDispatch(
                { target: 'claude', status: 'failed', attemptedAt: '2026-01-01T00:00:00.000Z' },
                scopeRoot,
                homeRoot,
            ),
        ).toEqual([]);
    });

    it('formats partial-outcome, rollback failure, and native dispatch diagnostics without claiming host rollback', () => {
        const formatted = formatInstallFailureDetails({
            causeMessage: 'receipt write failed',
            failedUnitTargets: ['claude'],
            committedTargets: ['codex'],
            rollback: {
                restoredPaths: ['/tmp/a'],
                failedPaths: [{ path: '/tmp/b', backupPath: '/tmp/b.bak', reason: 'modified' }],
                retainedJournalPath: '/tmp/tx.json',
                nativeDispatches: [
                    { target: 'claude', status: 'completed', attemptedAt: '2026-01-01T00:00:00.000Z' },
                    { target: 'omp', status: 'unknown', attemptedAt: '2026-01-01T00:00:00.000Z' },
                    { target: 'grok', status: 'failed', attemptedAt: '2026-01-01T00:00:00.000Z', error: 'exit 1' },
                ],
            },
        });
        expect(formatted.combinedErrorMessage).toContain('receipt write failed');
        expect(formatted.combinedErrorMessage).toContain('committed target(s): codex');
        expect(formatted.combinedErrorMessage).toContain('/tmp/b');
        expect(formatted.combinedErrorMessage).toContain('backup: /tmp/b.bak');
        expect(formatted.combinedErrorMessage).toContain('not rolled back; retry will reconcile');
        expect(formatted.combinedErrorMessage).toContain('state is unknown');
        expect(formatted.combinedErrorMessage).toContain('exit 1');
        expect(formatted.combinedErrorMessage).toContain('/tmp/tx.json');
    });
});
