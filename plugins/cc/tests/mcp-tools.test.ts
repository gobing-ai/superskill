import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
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

const manifest = parse(readFileSync(MANIFEST_PATH, 'utf-8')) as { schema_version: number; tools: ManifestTool[] };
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
    it('declares schema_version 1 and exactly the 12 scoped tools', () => {
        expect(manifest.schema_version).toBe(1);
        expect(manifest.tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
        expect(byName.has('install_preview')).toBe(false);
    });

    it('every tool is read-only, idempotent, starts with the installed binary and reaches only read verbs', () => {
        const readVerbs = ['list', 'verify', 'validate', 'evaluate'];
        for (const tool of manifest.tools) {
            expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
            expect(tool.description.length).toBeGreaterThan(0);
            expect(tool.output).toBe('json');
            expect(tool.timeoutMs).toBe(30000);
            expect(tool.command[0]).toBe('superskill');
            expect(readVerbs).toContain(tool.command[2]);
            const argv = [...tool.command, ...Object.values(tool.args ?? {}).flat()];
            for (const flag of ['--save', '--ingest', '--rubric', '--history', '--auto', '--dry-run', '--apply']) {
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
