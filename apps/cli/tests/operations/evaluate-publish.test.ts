import { afterAll, afterEach, describe, expect, it, vi } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import { createDbAdapter, type DbAdapter } from '@gobing-ai/ts-db';
import { evaluate } from '../../src/operations/evaluate';
import { evaluations } from '../../src/store/schema';

const WORKDIR = mkdtempSync(join(tmpdir(), 'superskill-evaluate-publish-'));
const FIXTURES = join(import.meta.dir, '..', 'fixtures', 'phase2');
const SKILL_FIXTURE = join(FIXTURES, 'valid-skill.md');
const AGENT_FIXTURE = join(FIXTURES, 'valid-agent.md');
const ORIGINAL_CWD = process.cwd();
const ORIGINAL_HOME = getEnvVar('HOME');
const ORIGINAL_ROOTS = getEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS');

interface Project {
    root: string;
    skillDir: string;
    skillPath: string;
}

function makeProject(prefix: string, opts: { projectLocal?: boolean } = {}): Project {
    const root = mkdtempSync(join(WORKDIR, prefix));
    if (opts.projectLocal !== false) mkdirSync(join(root, '.superskill'), { recursive: true });
    const skillDir = join(root, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    const skillPath = join(skillDir, 'SKILL.md');
    copyFileSync(SKILL_FIXTURE, skillPath);
    return { root, skillDir, skillPath };
}

async function makeAdapter(root: string): Promise<DbAdapter> {
    const adapter = await createDbAdapter({ driver: 'bun-sqlite', url: join(root, '.superskill', 'evaluations.db') });
    await adapter.exec(evaluations.createTableSql);
    return adapter;
}

afterEach(() => {
    process.chdir(ORIGINAL_CWD);
    setEnvVar('HOME', ORIGINAL_HOME);
    setEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS', ORIGINAL_ROOTS);
});

afterAll(() => {
    rmSync(WORKDIR, { recursive: true, force: true });
});

describe('evaluate publish-project-history validation', () => {
    it('rejects incompatible publish combinations before reading source', async () => {
        const project = makeProject('flags-');
        process.chdir(project.root);
        await expect(evaluate('agent', AGENT_FIXTURE, { publishProjectHistory: true, save: true })).rejects.toThrow(
            'supports only skill',
        );
        await expect(evaluate('skill', project.skillDir, { publishProjectHistory: true })).rejects.toThrow(
            'requires --save',
        );
        for (const conflict of [{ ingest: 'x' }, { rubric: 'x' }, { history: true }]) {
            await expect(
                evaluate('skill', project.skillDir, { publishProjectHistory: true, save: true, ...conflict }),
            ).rejects.toThrow('does not accept');
        }
    });

    it('rejects a non-project-local store, the home fallback and out-of-root skills', async () => {
        const home = mkdtempSync(join(WORKDIR, 'home-'));
        setEnvVar('HOME', home);

        const nonLocal = makeProject('nonlocal-', { projectLocal: false });
        process.chdir(nonLocal.root);
        await expect(evaluate('skill', nonLocal.skillDir, { publishProjectHistory: true, save: true })).rejects.toThrow(
            'project-local',
        );

        setEnvVar('HOME', home);
        const projectLocal = makeProject('out-of-root-');
        process.chdir(projectLocal.root);
        const outside = mkdtempSync(join(WORKDIR, 'outside-'));
        copyFileSync(SKILL_FIXTURE, join(outside, 'SKILL.md'));
        await expect(evaluate('skill', outside, { publishProjectHistory: true, save: true })).rejects.toThrow(
            'inside the project root',
        );
    });

    it('saves source_path, publishes a snapshot and reports publication failure separately', async () => {
        const project = makeProject('publish-ok-');
        process.chdir(project.root);
        setEnvVar('HOME', mkdtempSync(join(WORKDIR, 'home-ok-')));
        const adapter = await makeAdapter(project.root);
        const report = await evaluate('skill', project.skillDir, { publishProjectHistory: true, save: true, adapter });
        expect(report?.evaluationId).toBeGreaterThan(0);
        expect(existsSync(join(project.root, '.superskill', 'evaluations.snapshot.db'))).toBe(true);
        const rows = await adapter.queryAll<{ source_path: string | null }>('SELECT source_path FROM evaluations');
        expect(rows[0]?.source_path).toBe('skills/demo/SKILL.md');
        adapter.close();

        const failing = makeProject('publish-fail-');
        process.chdir(failing.root);
        const failingAdapter = await makeAdapter(failing.root);
        mkdirSync(join(failing.root, '.superskill', 'evaluations.snapshot.db'));
        await expect(
            evaluate('skill', failing.skillDir, { publishProjectHistory: true, save: true, adapter: failingAdapter }),
        ).rejects.toThrow(/publication failed.*score was saved/);
        const saved = await failingAdapter.queryAll<{ source_path: string | null }>(
            'SELECT source_path FROM evaluations',
        );
        expect(saved).toHaveLength(1);
        expect(saved[0]?.source_path).toBe('skills/demo/SKILL.md');
        failingAdapter.close();
    });
});

describe('evaluate attribution and MCP work order', () => {
    it('attributes source_path only for skills in a project-local store inside the root', async () => {
        const project = makeProject('attrib-');
        process.chdir(project.root);
        setEnvVar('HOME', mkdtempSync(join(WORKDIR, 'home-attrib-')));
        const adapter = await makeAdapter(project.root);
        await evaluate('skill', project.skillDir, { save: true, adapter });
        await evaluate('agent', AGENT_FIXTURE, { save: true, adapter });
        const outside = mkdtempSync(join(WORKDIR, 'outside-attrib-'));
        copyFileSync(SKILL_FIXTURE, join(outside, 'SKILL.md'));
        await evaluate('skill', join(outside, 'SKILL.md'), { save: true, adapter });
        const rows = await adapter.queryAll<{ content_type: string; source_path: string | null }>(
            'SELECT content_type, source_path FROM evaluations ORDER BY id ASC',
        );
        expect(rows[0]).toEqual({ content_type: 'skill', source_path: 'skills/demo/SKILL.md' });
        expect(rows[1]).toEqual({ content_type: 'agent', source_path: null });
        expect(rows[2]).toEqual({ content_type: 'skill', source_path: null });
        adapter.close();

        const nonLocal = makeProject('attrib-nonlocal-', { projectLocal: false });
        process.chdir(nonLocal.root);
        setEnvVar('HOME', mkdtempSync(join(WORKDIR, 'home-attrib2-')));
        const nonLocalAdapter = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await nonLocalAdapter.exec(evaluations.createTableSql);
        await evaluate('skill', nonLocal.skillDir, { save: true, adapter: nonLocalAdapter });
        const nonLocalRows = await nonLocalAdapter.queryAll<{ source_path: string | null }>(
            'SELECT source_path FROM evaluations',
        );
        expect(nonLocalRows[0]?.source_path).toBeNull();
        nonLocalAdapter.close();
    });

    it('emits the packaged work order in-process and rejects incompatible modes', async () => {
        const project = makeProject('workorder-');
        process.chdir(project.root);
        setEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS', JSON.stringify([project.root]));
        let output = '';
        const originalWrite = process.stdout.write;
        process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
            output += chunk.toString();
            return true;
        }) as typeof process.stdout.write;
        try {
            const result = await evaluate('skill', project.skillDir, { mcpWorkOrder: true, projectRoot: project.root });
            expect(result).toBeNull();
        } finally {
            process.stdout.write = originalWrite;
        }
        const envelope = JSON.parse(output) as { type: string; rubric: { version: number } };
        expect(envelope.type).toBe('skill');
        expect(envelope.rubric.version).toBe(3);

        await expect(
            evaluate('agent', AGENT_FIXTURE, { mcpWorkOrder: true, projectRoot: project.root }),
        ).rejects.toThrow('only skill');
        await expect(evaluate('skill', project.skillDir, { mcpWorkOrder: true, save: true })).rejects.toThrow(
            'does not accept --save',
        );
        await expect(evaluate('skill', project.skillDir, { mcpWorkOrder: true })).rejects.toThrow();
        await expect(
            evaluate('skill', project.skillDir, { mcpWorkOrder: true, history: true, projectRoot: project.root }),
        ).rejects.toThrow('does not accept --history');
    });
});
