import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// WHY relative (0163): `plugins/cc` is not a workspace, so it has no `@<scope>/*` alias entry.
import { TARGETS } from '../../../packages/core/src/targets';
import { getEnvVars } from '../scripts/anti-hallucination/lib/env';

/**
 * Contract and argv-execution test for `plugins/cc/mcp-tools.yaml` (ADR-042, spur-new task 1447).
 * The manifest is declarative, so the risk is drift: a renamed flag, a mutating verb, a dropped
 * annotation, or a relative path that resolves inside the superskill repo instead of the caller's.
 * Static assertions pin the 1447 shape; the execution legs build argv exactly as spur's dispatcher
 * does and run it against the source CLI from a temp cwd.
 */

const PLUGIN_ROOT = join(import.meta.dir, '..');
const REPO_ROOT = join(PLUGIN_ROOT, '..', '..');
const MANIFEST_PATH = join(PLUGIN_ROOT, 'mcp-tools.yaml');
const CLI_ENTRY = join(REPO_ROOT, 'apps', 'cli', 'src', 'index.ts');
const FIXTURES = join(REPO_ROOT, 'apps', 'cli', 'tests', 'fixtures', 'phase2');

const NOUNS = ['skill', 'agent', 'command', 'hook', 'magent'] as const;
const EXPECTED_TOOLS = [
    'skill_list',
    'script_verify',
    'skill_rubric_work_order',
    'skill_analyze',
    'update_check',
    'grok_bot_doctor',
    ...NOUNS.flatMap((n) => [`${n}_validate`, `${n}_evaluate`]),
].sort();

interface ManifestTool {
    name: string;
    description: string;
    annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean };
    params?: Record<string, { type: string; description?: string; enum?: string[]; required?: boolean }>;
    command: string[];
    args?: Record<string, string[]>;
    output?: string;
    timeoutMs?: number;
}

const manifest = Bun.YAML.parse(readFileSync(MANIFEST_PATH, 'utf-8')) as {
    schema_version: number;
    tools: ManifestTool[];
};
const byName = new Map(manifest.tools.map((tool) => [tool.name, tool]));

/** Mirrors spur's `buildManifestArgv`: fixed command + one fragment per supplied param, no shell. */
function buildArgv(tool: ManifestTool, supplied: Record<string, string | boolean>): string[] {
    const argv = [...tool.command];
    for (const key of Object.keys(tool.params ?? {})) {
        const value = supplied[key];
        if (value === undefined) continue;
        const fragment = tool.args?.[key];
        if (fragment === undefined) throw new Error(`no args fragment for "${key}"`);
        for (const token of fragment) {
            if (token === '{value}') argv.push(String(value));
            else argv.push(token);
        }
    }
    return argv;
}

const workdir = mkdtempSync(join(tmpdir(), 'superskill-mcp-tools-'));

function runTool(
    toolName: string,
    supplied: Record<string, string | boolean>,
    opts: { env?: Record<string, string> } = {},
) {
    const tool = byName.get(toolName);
    if (tool === undefined) throw new Error(`unknown tool ${toolName}`);
    const argv = buildArgv(tool, supplied);
    expect(argv[0]).toBe('superskill');
    return spawnSync(process.execPath, [CLI_ENTRY, ...argv.slice(1)], {
        cwd: workdir,
        env: { ...getEnvVars(), ...opts.env },
        encoding: 'utf-8',
    });
}

afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
});

describe('plugins/cc/mcp-tools.yaml — 1447 manifest contract', () => {
    it('declares schema_version 1 and exactly the 16 scoped tools', () => {
        expect(manifest.schema_version).toBe(1);
        expect(manifest.tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
        expect(byName.has('install_preview')).toBe(false);
    });

    it('every tool is read-only, idempotent, starts with the installed binary and reaches only read verbs', () => {
        const readVerbs = ['list', 'verify', 'validate', 'evaluate'];
        const fixedToolCommands: Record<string, string[]> = {
            skill_analyze: ['superskill', 'skill', 'evolve', '--analyze', '--json', '--mcp-project-history'],
            update_check: ['superskill', 'update', '--check', '--json', '--report-only'],
            grok_bot_doctor: ['superskill', 'doctor', '--targets', 'grok-bot', '--json', '--report-only'],
        };
        for (const tool of manifest.tools) {
            expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
            expect(tool.description.length).toBeGreaterThan(0);
            expect(tool.output).toBe('json');
            expect(tool.timeoutMs).toBe(30000);
            expect(tool.command[0]).toBe('superskill');
            const fixed = fixedToolCommands[tool.name];
            if (fixed !== undefined) {
                expect(tool.command).toEqual(fixed);
            } else {
                expect(readVerbs).toContain(tool.command[2]);
            }
            const argv = [...tool.command, ...Object.values(tool.args ?? {}).flat()];
            for (const flag of [
                '--save',
                '--ingest',
                '--rubric',
                '--history',
                '--auto',
                '--dry-run',
                '--apply',
                '--publish-project-history',
                '--confirm',
                '--rollback',
                '--propose-only',
                '--accept',
                '--reject',
                '--eval-gate',
                '--prune',
            ]) {
                expect(argv).not.toContain(flag);
            }
            for (const key of Object.keys(tool.params ?? {})) {
                expect(['global', 'project']).not.toContain(key);
            }
        }
    });

    it('skill_list and script_verify pin --global; skill_list takes no params', () => {
        const list = byName.get('skill_list');
        expect(list?.command).toEqual(['superskill', 'skill', 'list', '--global', '--json']);
        expect(list?.params).toBeUndefined();
        const verify = byName.get('script_verify');
        expect(verify?.command).toEqual(['superskill', 'script', 'verify', '--global', '--json']);
        expect(Object.keys(verify?.params ?? {})).toEqual(['plugin']);
        expect(verify?.params?.plugin?.required).toBe(true);
        expect(verify?.args?.plugin).toEqual(['{value}']);
    });

    it('update_check pins the argument-free global report-only command', () => {
        const tool = byName.get('update_check');
        expect(tool?.command).toEqual(['superskill', 'update', '--check', '--json', '--report-only']);
        expect(tool?.params).toBeUndefined();
        expect(tool?.args).toBeUndefined();
    });

    it('grok_bot_doctor pins the argument-free grok-bot report-only command', () => {
        const tool = byName.get('grok_bot_doctor');
        expect(tool?.command).toEqual(['superskill', 'doctor', '--targets', 'grok-bot', '--json', '--report-only']);
        expect(tool?.params).toBeUndefined();
        expect(tool?.args).toBeUndefined();
    });

    it('skill_rubric_work_order pins the fixed read-only evaluate argv and scope params', () => {
        const tool = byName.get('skill_rubric_work_order');
        expect(tool?.command).toEqual(['superskill', 'skill', 'evaluate', '--json', '--mcp-work-order']);
        expect(Object.keys(tool?.params ?? {})).toEqual(['projectRoot', 'path', 'target']);
        expect(tool?.params?.projectRoot?.required).toBe(true);
        expect(tool?.params?.path?.required).toBe(true);
        expect(tool?.params?.target?.enum).toEqual([...TARGETS]);
        expect(tool?.args).toEqual({
            projectRoot: ['--project-root', '{value}'],
            path: ['{value}'],
            target: ['--target', '{value}'],
        });
    });

    it('skill_analyze pins the fixed read-only project-history argv and scope params', () => {
        const tool = byName.get('skill_analyze');
        expect(tool?.command).toEqual([
            'superskill',
            'skill',
            'evolve',
            '--analyze',
            '--json',
            '--mcp-project-history',
        ]);
        expect(Object.keys(tool?.params ?? {})).toEqual(['projectRoot', 'path', 'target']);
        expect(tool?.params?.projectRoot?.required).toBe(true);
        expect(tool?.params?.path?.required).toBe(true);
        expect(tool?.params?.target?.enum).toEqual([...TARGETS]);
        expect(tool?.args).toEqual({
            projectRoot: ['--project-root', '{value}'],
            path: ['{value}'],
            target: ['--target', '{value}'],
        });
    });

    for (const noun of NOUNS) {
        it(`${noun} tools: absolute path, TARGETS enum, no scope param`, () => {
            for (const suffix of ['validate', 'evaluate']) {
                const tool = byName.get(`${noun}_${suffix}`);
                expect(tool?.command).toEqual(['superskill', noun, suffix, '--json']);
                expect(Object.keys(tool?.params ?? {})).toEqual(
                    suffix === 'validate' ? ['path', 'target', 'strict'] : ['path', 'target'],
                );
                expect(tool?.params?.path?.type).toBe('string');
                expect(tool?.params?.path?.required).toBe(true);
                expect(tool?.params?.path?.description?.toLowerCase()).toContain('absolute');
                expect(tool?.params?.target?.enum).toEqual([...TARGETS]);
                expect(tool?.args?.path).toEqual(['{value}']);
                expect(tool?.args?.target).toEqual(['--target', '{value}']);
                if (suffix === 'validate') {
                    expect(tool?.params?.strict?.type).toBe('boolean');
                    expect(tool?.args?.strict).toEqual(['--strict']);
                }
            }
        });
    }
});

describe('plugins/cc/mcp-tools.yaml — argv runs against the source CLI from a temp cwd', () => {
    for (const noun of NOUNS) {
        it(`${noun}_validate and ${noun}_evaluate exit 0 with JSON on stdout`, () => {
            const path = join(FIXTURES, `valid-${noun}.md`);
            const validate = runTool(`${noun}_validate`, { path, target: 'claude' });
            expect(validate.status).toBe(0);
            expect(JSON.parse(validate.stdout).valid).toBe(true);
            const evaluate = runTool(`${noun}_evaluate`, { path, target: 'claude' });
            expect(evaluate.status).toBe(0);
            expect(typeof JSON.parse(evaluate.stdout).aggregate).toBe('number');
        }, 30_000);
    }

    it('skill_list exits 0 with the global-scope JSON envelope', () => {
        const result = runTool('skill_list', {});
        expect(result.status).toBe(0);
        const parsed = JSON.parse(result.stdout) as { success: boolean; scope: string; skills: unknown[] };
        expect(parsed.success).toBe(true);
        expect(parsed.scope).toBe('global');
        expect(Array.isArray(parsed.skills)).toBe(true);
    }, 30_000);

    it('script_verify with an empty HOME_DIR exits 2 with JSON on stdout and the reason on stderr', () => {
        const home = mkdtempSync(join(workdir, 'home-'));
        const result = runTool('script_verify', { plugin: 'cc' }, { env: { HOME_DIR: home } });
        expect(result.status).toBe(2);
        expect(JSON.parse(result.stdout).status).toBe('missing_root');
        expect(result.stderr.length).toBeGreaterThan(0);
    }, 30_000);
});

const PACKAGED_RUBRIC = Bun.YAML.parse(
    readFileSync(join(REPO_ROOT, 'packages', 'core', 'src', 'rubrics', 'skill.yaml'), 'utf-8'),
) as { version: number; dimensions: Array<{ name: string; weight: number }> };
const SKILL_FIXTURE = join(FIXTURES, 'valid-skill.md');

/** Temp project root with one skill directory under `skills/demo/SKILL.md`. */
function makeProject(prefix: string): { root: string; skillDir: string } {
    const root = mkdtempSync(join(workdir, prefix));
    const skillDir = join(root, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), readFileSync(SKILL_FIXTURE, 'utf-8'));
    return { root, skillDir };
}

/** Run the source CLI directly (bypasses the manifest argv) with an explicit environment. */
function runCliDirect(argv: string[], env: Record<string, string>, cwd = workdir) {
    return spawnSync(process.execPath, [CLI_ENTRY, ...argv], {
        cwd,
        env: { ...getEnvVars(), ...env },
        encoding: 'utf-8',
    });
}

describe('plugins/cc/mcp-tools.yaml — skill_rubric_work_order scope and packaged rubric', () => {
    it('emits the packaged rubric work order despite a home override and changes no files', () => {
        const { root, skillDir } = makeProject('proj-');
        const home = mkdtempSync(join(workdir, 'home-override-'));
        const overrideDir = join(home, '.superskill', 'rubrics');
        mkdirSync(overrideDir, { recursive: true });
        writeFileSync(
            join(overrideDir, 'skill.yaml'),
            'version: 9\ntype: skill\ndimensions:\n  - name: completeness\n    weight: 1.0\n    criterion: override\n',
        );
        const before = readFileSync(join(skillDir, 'SKILL.md'), 'utf-8');
        const result = runTool(
            'skill_rubric_work_order',
            { projectRoot: root, path: skillDir, target: 'claude' },
            { env: { HOME: home, SUPERSKILL_MCP_PROJECT_ROOTS: JSON.stringify([root]) } },
        );
        expect(result.status).toBe(0);
        const envelope = JSON.parse(result.stdout) as {
            type: string;
            content: string;
            rubric: { version: number; dimensions: Array<{ name: string; weight: number }> };
            baseline: { aggregate: number; dimensions: Record<string, { score: number }> };
        };
        expect(envelope.type).toBe('skill');
        expect(envelope.content).toBe(before);
        expect(envelope.rubric.version).toBe(PACKAGED_RUBRIC.version);
        expect(envelope.rubric.dimensions.map((d) => [d.name, d.weight])).toEqual(
            PACKAGED_RUBRIC.dimensions.map((d) => [d.name, d.weight]),
        );
        const weighted = PACKAGED_RUBRIC.dimensions.reduce((sum, dim) => {
            const baseline = envelope.baseline.dimensions[dim.name];
            if (baseline === undefined) throw new Error(`Missing baseline dimension: ${dim.name}`);
            return sum + baseline.score * dim.weight;
        }, 0);
        expect(envelope.baseline.aggregate).toBeCloseTo(weighted, 10);
        expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf-8')).toBe(before);
        expect(existsSync(join(root, '.superskill'))).toBe(false);
        expect(existsSync(join(home, '.superskill', 'evaluations.db'))).toBe(false);
    }, 30_000);

    it('rejects relative, unlisted and escaping paths while allowing an in-root symlink', () => {
        const { root, skillDir } = makeProject('proj-scope-');
        const other = makeProject('proj-other-');
        const env = { SUPERSKILL_MCP_PROJECT_ROOTS: JSON.stringify([root]) };
        symlinkSync(skillDir, join(root, 'skills', 'alias'));
        symlinkSync(other.skillDir, join(root, 'skills', 'escape'));

        const allowed = runTool(
            'skill_rubric_work_order',
            { projectRoot: root, path: join(root, 'skills', 'alias') },
            { env },
        );
        expect(allowed.status).toBe(0);
        expect(JSON.parse(allowed.stdout).content).toBe(readFileSync(join(skillDir, 'SKILL.md'), 'utf-8'));

        const denials: Array<[Record<string, string>, Record<string, string>]> = [
            [{ projectRoot: root, path: 'skills/demo' }, env],
            [{ projectRoot: 'superskill', path: skillDir }, env],
            [{ projectRoot: other.root, path: other.skillDir }, env],
            [{ projectRoot: root, path: join(root, 'skills', 'escape') }, env],
            [{ projectRoot: root, path: skillDir }, { SUPERSKILL_MCP_PROJECT_ROOTS: '' }],
            [{ projectRoot: root, path: skillDir }, { SUPERSKILL_MCP_PROJECT_ROOTS: 'not-json' }],
        ];
        for (const [supplied, toolEnv] of denials) {
            const denied = runTool('skill_rubric_work_order', supplied, { env: toolEnv });
            expect(denied.status).not.toBe(0);
            expect(denied.stderr.length).toBeGreaterThan(0);
        }
    }, 30_000);

    it('rejects incompatible evaluate modes before reading source or persisting', () => {
        const { root, skillDir } = makeProject('proj-modes-');
        const home = mkdtempSync(join(workdir, 'home-modes-'));
        const env = { HOME: home, SUPERSKILL_MCP_PROJECT_ROOTS: JSON.stringify([root]) };
        const base = ['skill', 'evaluate', '--json', '--mcp-work-order', '--project-root', root];
        const modes: string[][] = [
            [...base, '--save', skillDir],
            [...base, '--publish-project-history', skillDir],
            [...base, '--history', skillDir],
            [...base, '--rubric', join(REPO_ROOT, 'packages', 'core', 'src', 'rubrics', 'skill.yaml'), skillDir],
            [...base, '--ingest', join(workdir, 'scores.json'), skillDir],
        ];
        for (const argv of modes) {
            const result = runCliDirect(argv, env);
            expect(result.status).not.toBe(0);
            expect(result.stderr.length).toBeGreaterThan(0);
        }
        expect(existsSync(join(root, '.superskill'))).toBe(false);
        expect(existsSync(join(home, '.superskill'))).toBe(false);
    }, 30_000);
});

describe('plugins/cc/mcp-tools.yaml — skill_analyze project-scoped history', () => {
    it('returns attributed trends and rejects out-of-scope targets, paths and roots', () => {
        const project = makeProject('proj-analyze-a-');
        mkdirSync(join(project.root, '.superskill'), { recursive: true });
        const home = mkdtempSync(join(workdir, 'home-analyze-'));
        const env = { HOME: home, SUPERSKILL_MCP_PROJECT_ROOTS: JSON.stringify([project.root]) };
        for (let i = 0; i < 2; i++) {
            const save = runCliDirect(
                ['skill', 'evaluate', project.skillDir, '--save', '--publish-project-history', '--json'],
                env,
                project.root,
            );
            expect(save.status).toBe(0);
        }
        const dirBefore = readFileSync(join(project.root, '.superskill', 'evaluations.db'));
        const snapshotBefore = readFileSync(join(project.root, '.superskill', 'evaluations.snapshot.db'));

        const result = runTool(
            'skill_analyze',
            { projectRoot: project.root, path: project.skillDir, target: 'claude' },
            { env },
        );
        expect(result.status).toBe(0);
        const report = JSON.parse(result.stdout) as {
            status: string;
            path: string;
            target: string;
            sampleCount: number;
            baseline: { score: number; evaluatedAt: string };
            trends: unknown[];
        };
        expect(report.status).toBe('ok');
        expect(report.path).toBe('skills/demo/SKILL.md');
        expect(report.target).toBe('claude');
        expect(report.sampleCount).toBe(2);
        expect(typeof report.baseline.score).toBe('number');
        expect(report.trends.length).toBeGreaterThan(0);

        const codex = runTool(
            'skill_analyze',
            { projectRoot: project.root, path: project.skillDir, target: 'codex' },
            { env },
        );
        expect(codex.status).toBe(0);
        expect(JSON.parse(codex.stdout).status).toBe('no_history');

        const other = makeProject('proj-analyze-b-');
        symlinkSync(other.skillDir, join(project.root, 'skills', 'escape'));
        for (const supplied of [
            { projectRoot: project.root, path: 'skills/demo' },
            { projectRoot: other.root, path: other.skillDir },
            { projectRoot: project.root, path: join(project.root, 'skills', 'escape') },
        ]) {
            const denied = runTool('skill_analyze', supplied, { env });
            expect(denied.status).not.toBe(0);
            expect(denied.stderr.length).toBeGreaterThan(0);
        }
        expect(readFileSync(join(project.root, '.superskill', 'evaluations.db')).equals(dirBefore)).toBe(true);
        expect(readFileSync(join(project.root, '.superskill', 'evaluations.snapshot.db')).equals(snapshotBefore)).toBe(
            true,
        );
    }, 60_000);

    it('update_check exits 0 with a complete global JSON report', () => {
        const home = mkdtempSync(join(workdir, 'home-update-'));
        const result = runTool('update_check', {}, { env: { HOME_DIR: home } });
        expect(result.status).toBe(0);
        const report = JSON.parse(result.stdout) as {
            scope: string;
            check: boolean;
            exitCode: number;
            rows: unknown[];
            summary: Record<string, number>;
        };
        expect(report.scope).toBe('global');
        expect(report.check).toBe(true);
        expect(typeof report.exitCode).toBe('number');
        expect(Array.isArray(report.rows)).toBe(true);
        expect(typeof report.summary.stale).toBe('number');
    }, 30_000);

    it('grok_bot_doctor returns process success for unavailable and available reports', () => {
        const home = mkdtempSync(join(workdir, 'home-doctor-'));
        const env = { HOME_DIR: home, SAND_DATA: join(home, 'sand-data') };
        const unavailable = runTool('grok_bot_doctor', {}, { env });
        expect(unavailable.status).toBe(0);
        expect((JSON.parse(unavailable.stdout) as { available: boolean }).available).toBe(false);
        mkdirSync(join(home, 'sand-data'), { recursive: true });
        const available = runTool('grok_bot_doctor', {}, { env });
        expect(available.status).toBe(0);
        const report = JSON.parse(available.stdout) as { available: boolean; issues: unknown[] };
        expect(report.available).toBe(true);
        expect(Array.isArray(report.issues)).toBe(true);
    }, 30_000);
});
