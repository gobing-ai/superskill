import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Spawn from a temp cwd, mirroring the MCP dispatcher: the caller's project is not the CLI's cwd.
const CLI = join(import.meta.dir, '..', '..', 'src', 'index.ts');
const VALID_DIR = join(import.meta.dir, '..', 'fixtures', 'phase2');
const NOUNS = ['skill', 'agent', 'command', 'hook', 'magent'];

function runValidate(noun: string, target: string, cwd: string) {
    return spawnSync(process.execPath, [CLI, noun, 'validate', target, '--json'], { cwd, encoding: 'utf-8' });
}

const workdir = mkdtempSync(join(tmpdir(), 'superskill-validate-streams-'));
const invalidFile = join(workdir, 'bad.md');
writeFileSync(invalidFile, '---\nname: bad\ndescription: 123\n---\n\nbody\n');

afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
});

describe('validate --json routes its stream by exit code', () => {
    for (const noun of NOUNS) {
        it(`${noun}: a valid result exits 0 with JSON on stdout and empty stderr`, () => {
            const r = runValidate(noun, join(VALID_DIR, `valid-${noun}.md`), workdir);
            expect(r.stderr).toBe('');
            expect(r.status).toBe(0);
            expect(JSON.parse(r.stdout).valid).toBe(true);
        }, 30000);

        it(`${noun}: an invalid result exits 1 with empty stdout and JSON on stderr`, () => {
            const r = runValidate(noun, invalidFile, workdir);
            expect(r.stdout).toBe('');
            expect(r.status).toBe(1);
            expect(JSON.parse(r.stderr).valid).toBe(false);
        }, 30000);
    }

    it('skill: a missing file exits 2 with empty stdout and its finding JSON on stderr', () => {
        const r = runValidate('skill', join(workdir, 'missing.md'), workdir);
        expect(r.stdout).toBe('');
        expect(r.status).toBe(2);
        expect(JSON.parse(r.stderr).findings[0].field).toBe('_file');
    }, 30000);
});
