import { Database } from 'bun:sqlite';
import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import {
    chmodSync,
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
import { createDbAdapter, type DbAdapter } from '@gobing-ai/ts-db';
import { EvaluationDao } from '../../src/store/evaluations';
import { publishProjectSnapshot, readProjectHistory } from '../../src/store/project-history';
import { evaluations } from '../../src/store/schema';

const WORKDIR = mkdtempSync(join(tmpdir(), 'superskill-project-history-'));

function makeProject(prefix: string): { root: string; dataDir: string; snapshotPath: string } {
    const root = mkdtempSync(join(WORKDIR, prefix));
    const dataDir = join(root, '.superskill');
    mkdirSync(dataDir, { recursive: true });
    return { root, dataDir, snapshotPath: join(dataDir, 'evaluations.snapshot.db') };
}

async function createStore(url: string): Promise<DbAdapter> {
    const adapter = await createDbAdapter({ driver: 'bun-sqlite', url });
    await adapter.exec(evaluations.createTableSql);
    return adapter;
}

async function seedEval(
    adapter: DbAdapter,
    overrides: Partial<Parameters<EvaluationDao['insertEvaluation']>[0]> = {},
): Promise<number> {
    return new EvaluationDao(adapter).insertEvaluation({
        content_type: 'skill',
        content_name: 'code-reviewer',
        target_agent: 'claude',
        operation: 'evaluate',
        aggregate: 0.8,
        dimensions: { completeness: { score: 0.8, note: 'ok' } },
        source_path: 'skills/demo/SKILL.md',
        ...overrides,
    });
}

function cleanupSnapshotFiles(paths: string[]): void {
    for (const p of paths) {
        rmSync(p, { recursive: true, force: true });
    }
}

afterAll(() => {
    rmSync(WORKDIR, { recursive: true, force: true });
});

describe('publishProjectSnapshot', () => {
    it('writes a private snapshot atomically and leaves no staging dirs or sidecars', async () => {
        const { root, snapshotPath } = makeProject('publish-ok-');
        const adapter = await createStore(join(root, '.superskill', 'evaluations.db'));
        await seedEval(adapter);
        await publishProjectSnapshot(adapter, root);
        expect(existsSync(snapshotPath)).toBe(true);
        expect(lstatSync(snapshotPath).mode & 0o777).toBe(0o600);
        const names = readdirSync(join(root, '.superskill'));
        expect(names.filter((name) => name.startsWith('.snapshot-stage-'))).toEqual([]);
        expect(existsSync(`${snapshotPath}-wal`)).toBe(false);
        expect(existsSync(`${snapshotPath}-shm`)).toBe(false);
        adapter.close();
    });

    it('replaces an existing snapshot with the latest published bytes', async () => {
        const { root, snapshotPath } = makeProject('publish-replace-');
        const adapter = await createStore(join(root, '.superskill', 'evaluations.db'));
        await seedEval(adapter);
        await publishProjectSnapshot(adapter, root);
        const first = readFileSync(snapshotPath);
        await seedEval(adapter, { aggregate: 0.9 });
        await publishProjectSnapshot(adapter, root);
        const second = readFileSync(snapshotPath);
        expect(second.equals(first)).toBe(false);
        const history = await readProjectHistory(root, 'skills/demo/SKILL.md', 'claude');
        expect(history?.evaluations).toHaveLength(2);
        adapter.close();
    });

    it('retains the previous snapshot when the writer export fails', async () => {
        const { root, snapshotPath } = makeProject('publish-fail-');
        writeFileSync(snapshotPath, 'previous-snapshot-bytes');
        const failing = {
            run: async () => {
                throw new Error('vacuum failed');
            },
        } as unknown as DbAdapter;
        await expect(publishProjectSnapshot(failing, root)).rejects.toThrow('vacuum failed');
        expect(readFileSync(snapshotPath, 'utf-8')).toBe('previous-snapshot-bytes');
        const names = readdirSync(join(root, '.superskill'));
        expect(names.filter((name) => name.startsWith('.snapshot-stage-'))).toEqual([]);
    });
});

describe('readProjectHistory', () => {
    let project: ReturnType<typeof makeProject>;
    let adapter: DbAdapter;

    beforeEach(async () => {
        project = makeProject('read-');
        adapter = await createStore(join(project.root, '.superskill', 'evaluations.db'));
    });

    it('returns null when the snapshot is missing', async () => {
        expect(await readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).toBeNull();
        adapter.close();
    });

    it('filters by type, source_path and target and orders by createdAt then id', async () => {
        await seedEval(adapter, { aggregate: 0.5 });
        await seedEval(adapter, { aggregate: 0.6 });
        await seedEval(adapter, { aggregate: 0.99, target_agent: 'codex' });
        await seedEval(adapter, { aggregate: 0.98, source_path: 'skills/other/SKILL.md' });
        await seedEval(adapter, { aggregate: 0.97, content_type: 'agent' });
        await publishProjectSnapshot(adapter, project.root);
        const history = await readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude');
        expect(history).not.toBeNull();
        expect(history?.evaluations).toHaveLength(2);
        expect(history?.evaluations[0]?.id).toBeLessThan(history?.evaluations[1]?.id ?? 0);
        expect(history?.baseline.score).toBe(0.6);
        expect(typeof history?.baseline.evaluatedAt).toBe('string');
        adapter.close();
    });

    it('returns null when no rows match the requested path or target', async () => {
        await seedEval(adapter);
        await publishProjectSnapshot(adapter, project.root);
        expect(await readProjectHistory(project.root, 'skills/other/SKILL.md', 'claude')).toBeNull();
        expect(await readProjectHistory(project.root, 'skills/demo/SKILL.md', 'codex')).toBeNull();
        adapter.close();
    });

    it('returns null for a legacy snapshot without source_path', async () => {
        const legacyDb = new Database(project.snapshotPath);
        legacyDb.exec('CREATE TABLE evaluations (id INTEGER PRIMARY KEY, content_name TEXT)');
        legacyDb.close();
        expect(await readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).toBeNull();
        adapter.close();
    });

    it('throws on a corrupt snapshot', async () => {
        writeFileSync(project.snapshotPath, 'not a sqlite database');
        await expect(readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).rejects.toThrow();
        adapter.close();
    });

    it('rejects a symlinked snapshot and symlinked or present SQLite sidecars', async () => {
        await seedEval(adapter);
        await publishProjectSnapshot(adapter, project.root);
        const real = join(WORKDIR, 'real-snapshot.db');
        writeFileSync(real, readFileSync(project.snapshotPath));
        rmSync(project.snapshotPath);
        symlinkSync(real, project.snapshotPath);
        await expect(readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).rejects.toThrow(/symbolic/);
        rmSync(project.snapshotPath);
        writeFileSync(project.snapshotPath, readFileSync(real));
        writeFileSync(`${project.snapshotPath}-wal`, '');
        await expect(readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).rejects.toThrow(/sidecar/);
        rmSync(`${project.snapshotPath}-wal`);
        expect(await readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).not.toBeNull();
        cleanupSnapshotFiles([real]);
        adapter.close();
    });

    it('throws on an unreadable snapshot', async () => {
        await seedEval(adapter);
        await publishProjectSnapshot(adapter, project.root);
        chmodSync(project.snapshotPath, 0o000);
        try {
            await expect(readProjectHistory(project.root, 'skills/demo/SKILL.md', 'claude')).rejects.toThrow();
        } finally {
            chmodSync(project.snapshotPath, 0o600);
            adapter.close();
        }
    });
});
