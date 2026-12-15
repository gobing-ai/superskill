import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVars } from '@gobing-ai/superskill-core';

const CLI_ENTRY = join(import.meta.dir, '..', '..', 'src', 'index.ts');
const SKILL_FIXTURE = join(import.meta.dir, '..', 'fixtures', 'phase2', 'valid-skill.md');
const WORKDIR = mkdtempSync(join(tmpdir(), 'superskill-project-history-cli-'));

interface ProjectFixture {
    root: string;
    home: string;
    skillDir: string;
    skillPath: string;
    snapshotPath: string;
}

function makeProject(prefix: string, opts: { projectLocal?: boolean } = {}): ProjectFixture {
    const root = mkdtempSync(join(WORKDIR, prefix));
    const home = mkdtempSync(join(WORKDIR, `${prefix}-home-`));
    if (opts.projectLocal !== false) {
        mkdirSync(join(root, '.superskill'), { recursive: true });
    }
    const skillDir = join(root, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    const skillPath = join(skillDir, 'SKILL.md');
    copyFileSync(SKILL_FIXTURE, skillPath);
    return { root, home, skillDir, skillPath, snapshotPath: join(root, '.superskill', 'evaluations.snapshot.db') };
}

function runCli(args: string[], fixture: ProjectFixture, extraEnv: Record<string, string> = {}) {
    return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
        cwd: fixture.root,
        env: { ...getEnvVars(), HOME: fixture.home, ...extraEnv },
        encoding: 'utf-8',
    });
}

function historyArgs(fixture: ProjectFixture, extra: string[] = [], skillArg?: string) {
    return [
        'skill',
        'evolve',
        skillArg ?? fixture.skillDir,
        '--analyze',
        '--json',
        '--mcp-project-history',
        '--project-root',
        fixture.root,
        ...extra,
    ];
}

function historyEnv(fixture: ProjectFixture, extra: Record<string, string> = {}) {
    return { SUPERSKILL_MCP_PROJECT_ROOTS: JSON.stringify([fixture.root]), ...extra };
}

function openReadonly(path: string): Database {
    return new Database(path, { readonly: true });
}

function hashDir(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    if (!existsSync(dir)) return out;
    for (const name of readdirSync(dir).sort()) {
        const p = join(dir, name);
        if (lstatSync(p).isFile()) out[name] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
    return out;
}

function saveAndPublish(fixture: ProjectFixture, target = 'claude') {
    return runCli(
        ['skill', 'evaluate', 'skills/demo', '--save', '--publish-project-history', '--target', target, '--json'],
        fixture,
    );
}

afterAll(() => {
    rmSync(WORKDIR, { recursive: true, force: true });
});

describe('project history publication', () => {
    it('persists source_path, publishes a private snapshot and returns attributable trends', () => {
        const fixture = makeProject('pub-');
        const first = saveAndPublish(fixture);
        expect(first.status).toBe(0);
        expect(existsSync(fixture.snapshotPath)).toBe(true);
        expect(lstatSync(fixture.snapshotPath).mode & 0o777).toBe(0o600);
        expect(readdirSync(join(fixture.root, '.superskill')).filter((n) => n.startsWith('.snapshot-stage-'))).toEqual(
            [],
        );

        const live = openReadonly(join(fixture.root, '.superskill', 'evaluations.db'));
        const rows = live.query('SELECT content_type, source_path, target_agent FROM evaluations').all() as Array<{
            content_type: string;
            source_path: string | null;
            target_agent: string;
        }>;
        live.close();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual({ content_type: 'skill', source_path: 'skills/demo/SKILL.md', target_agent: 'claude' });

        const second = saveAndPublish(fixture);
        expect(second.status).toBe(0);
        const snap = openReadonly(fixture.snapshotPath);
        expect((snap.query('SELECT COUNT(*) AS n FROM evaluations').get() as { n: number }).n).toBe(2);
        snap.close();

        const dirBefore = hashDir(join(fixture.root, '.superskill'));
        const analysis = runCli(historyArgs(fixture), fixture, historyEnv(fixture));
        expect(analysis.status).toBe(0);
        const report = JSON.parse(analysis.stdout) as {
            status: string;
            path: string;
            target: string;
            sampleCount: number;
            baseline: { score: number; evaluatedAt: string } | null;
            trends: unknown[];
        };
        expect(report.status).toBe('ok');
        expect(report.path).toBe('skills/demo/SKILL.md');
        expect(report.target).toBe('claude');
        expect(report.sampleCount).toBe(2);
        expect(typeof report.baseline?.score).toBe('number');
        expect(Number.isNaN(Date.parse(report.baseline?.evaluatedAt ?? ''))).toBe(false);
        expect(report.trends.length).toBeGreaterThan(0);
        expect(hashDir(join(fixture.root, '.superskill'))).toEqual(dirBefore);

        const directFile = runCli(historyArgs(fixture, [], fixture.skillPath), fixture, historyEnv(fixture));
        expect(directFile.status).toBe(0);
        expect(JSON.parse(directFile.stdout).path).toBe('skills/demo/SKILL.md');

        const otherTarget = runCli(historyArgs(fixture, ['--target', 'codex']), fixture, historyEnv(fixture));
        expect(otherTarget.status).toBe(0);
        expect(JSON.parse(otherTarget.stdout)).toEqual({
            status: 'no_history',
            path: 'skills/demo/SKILL.md',
            target: 'codex',
            sampleCount: 0,
            baseline: null,
            trends: [],
        });
    }, 60_000);

    it('returns a single-sample baseline with no trends and no_history without a snapshot', () => {
        const single = makeProject('single-');
        expect(saveAndPublish(single).status).toBe(0);
        const report = JSON.parse(runCli(historyArgs(single), single, historyEnv(single)).stdout) as {
            status: string;
            sampleCount: number;
            baseline: { score: number } | null;
            trends: unknown[];
        };
        expect(report.status).toBe('ok');
        expect(report.sampleCount).toBe(1);
        expect(report.baseline?.score).toBeGreaterThan(0);
        expect(report.trends).toEqual([]);

        const empty = makeProject('empty-');
        const none = runCli(historyArgs(empty), empty, historyEnv(empty));
        expect(none.status).toBe(0);
        expect(JSON.parse(none.stdout)).toEqual({
            status: 'no_history',
            path: 'skills/demo/SKILL.md',
            target: 'claude',
            sampleCount: 0,
            baseline: null,
            trends: [],
        });
    }, 60_000);

    it('rejects publish without --save, without a project-local store, and for a skill outside the root', () => {
        const fixture = makeProject('reject-');
        const noSave = runCli(['skill', 'evaluate', 'skills/demo', '--publish-project-history', '--json'], fixture);
        expect(noSave.status).not.toBe(0);
        expect(noSave.stderr.length).toBeGreaterThan(0);

        const nonLocal = makeProject('nonlocal-', { projectLocal: false });
        const fallback = runCli(
            ['skill', 'evaluate', 'skills/demo', '--save', '--publish-project-history', '--json'],
            nonLocal,
        );
        expect(fallback.status).not.toBe(0);
        expect(fallback.stderr.length).toBeGreaterThan(0);
        expect(existsSync(nonLocal.snapshotPath)).toBe(false);
        expect(existsSync(join(nonLocal.home, '.superskill', 'evaluations.db'))).toBe(false);

        const outside = mkdtempSync(join(WORKDIR, 'outside-skill-'));
        copyFileSync(SKILL_FIXTURE, join(outside, 'SKILL.md'));
        const rejected = runCli(
            ['skill', 'evaluate', outside, '--save', '--publish-project-history', '--json'],
            fixture,
        );
        expect(rejected.status).not.toBe(0);
        expect(rejected.stderr.length).toBeGreaterThan(0);
        expect(existsSync(fixture.snapshotPath)).toBe(false);

        const savedOutside = runCli(['skill', 'evaluate', outside, '--save', '--json'], fixture);
        expect(savedOutside.status).toBe(0);
        const live = openReadonly(join(fixture.root, '.superskill', 'evaluations.db'));
        const rows = live.query('SELECT source_path FROM evaluations ORDER BY id ASC').all() as Array<{
            source_path: string | null;
        }>;
        live.close();
        expect(rows).toHaveLength(1);
        expect(rows[0]?.source_path).toBeNull();
    }, 60_000);

    it('reads a legacy snapshot without source_path as no_history', () => {
        const fixture = makeProject('legacy-');
        const legacy = new Database(fixture.snapshotPath);
        legacy.exec('CREATE TABLE evaluations (id INTEGER PRIMARY KEY, content_name TEXT)');
        legacy.close();
        const result = runCli(historyArgs(fixture), fixture, historyEnv(fixture));
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout).status).toBe('no_history');
    }, 60_000);
});

describe('project history error boundary', () => {
    it('rejects project history access and publication through an out-of-project data directory', () => {
        const fixture = makeProject('data-dir-', { projectLocal: false });
        const separateProject = makeProject('separate-project-');
        expect(saveAndPublish(separateProject).status).toBe(0);
        const separateData = join(separateProject.root, '.superskill');
        const before = hashDir(separateData);
        symlinkSync(separateData, join(fixture.root, '.superskill'));

        const history = runCli(historyArgs(fixture), fixture, historyEnv(fixture));
        expect(history.status).toBe(1);
        expect(history.stderr).toContain('escapes project root');
        const publication = saveAndPublish(fixture);
        expect(publication.status).toBe(1);
        expect(publication.stderr).toContain('escapes project root');
        expect(hashDir(separateData)).toEqual(before);
    }, 60_000);

    it('rejects corrupt snapshots, symlinks and SQLite sidecars', () => {
        const fixture = makeProject('errors-');
        writeFileSync(fixture.snapshotPath, 'garbage');
        const corrupt = runCli(historyArgs(fixture), fixture, historyEnv(fixture));
        expect(corrupt.status).not.toBe(0);
        expect(corrupt.stderr.length).toBeGreaterThan(0);

        const valid = makeProject('symlink-');
        expect(saveAndPublish(valid).status).toBe(0);
        const realCopy = join(WORKDIR, 'snapshot-copy.db');
        copyFileSync(valid.snapshotPath, realCopy);
        rmSync(valid.snapshotPath);
        symlinkSync(realCopy, valid.snapshotPath);
        const symlinked = runCli(historyArgs(valid), valid, historyEnv(valid));
        expect(symlinked.status).not.toBe(0);
        expect(symlinked.stderr).toContain('symbolic');

        const sidecar = makeProject('sidecar-');
        expect(saveAndPublish(sidecar).status).toBe(0);
        writeFileSync(`${sidecar.snapshotPath}-wal`, '');
        const wal = runCli(historyArgs(sidecar), sidecar, historyEnv(sidecar));
        expect(wal.status).not.toBe(0);
        expect(wal.stderr).toContain('sidecar');
    }, 60_000);

    it('rejects other evolve modes, writer flags and out-of-scope roots before dispatch', () => {
        const fixture = makeProject('modes-');
        expect(saveAndPublish(fixture).status).toBe(0);
        const base = historyArgs(fixture);
        const rejections: string[][] = [
            base.filter((arg) => arg !== '--analyze'),
            base.filter((arg) => arg !== '--json'),
            [...base, '--accept', 'p1'],
            [...base, '--rollback', 'p1', '--confirm'],
            [...base, '--from', '2026-01-01'],
            [...base, '--propose-only'],
            [...base, '--ingest', join(WORKDIR, 'proposals.json')],
            [...base, '--history'],
            [...base, '--eval-gate'],
            [...base, '--eval-gate', '--prune'],
        ];
        for (const argv of rejections) {
            const result = runCli(argv, fixture, historyEnv(fixture));
            expect(result.status).not.toBe(0);
            expect(result.stderr.length).toBeGreaterThan(0);
        }

        const relativeRoot = runCli(
            [
                'skill',
                'evolve',
                fixture.skillDir,
                '--analyze',
                '--json',
                '--mcp-project-history',
                '--project-root',
                '.',
            ],
            fixture,
            historyEnv(fixture),
        );
        expect(relativeRoot.status).not.toBe(0);
        const relativePath = runCli(
            [
                'skill',
                'evolve',
                'skills/demo',
                '--analyze',
                '--json',
                '--mcp-project-history',
                '--project-root',
                fixture.root,
            ],
            fixture,
            historyEnv(fixture),
        );
        expect(relativePath.status).not.toBe(0);

        const unlisted = runCli(historyArgs(fixture), fixture, {
            SUPERSKILL_MCP_PROJECT_ROOTS: JSON.stringify(['/tmp/not-this-project']),
        });
        expect(unlisted.status).not.toBe(0);
    }, 60_000);

    it('keeps later saves out of the published history until the next publication', () => {
        const fixture = makeProject('publication-lag-');
        expect(saveAndPublish(fixture).status).toBe(0);
        const published = readFileSync(fixture.snapshotPath);

        const later = runCli(['skill', 'evaluate', 'skills/demo', '--save', '--json'], fixture);
        expect(later.status).toBe(0);
        expect(JSON.parse(later.stdout).evaluationId).toBe(2);
        const analysis = runCli(historyArgs(fixture), fixture, historyEnv(fixture));
        expect(analysis.status).toBe(0);
        expect(JSON.parse(analysis.stdout).sampleCount).toBe(1);
        expect(readFileSync(fixture.snapshotPath).equals(published)).toBe(true);

        expect(saveAndPublish(fixture).status).toBe(0);
        const refreshed = runCli(historyArgs(fixture), fixture, historyEnv(fixture));
        expect(refreshed.status).toBe(0);
        expect(JSON.parse(refreshed.stdout).sampleCount).toBe(3);
    }, 60_000);
});
