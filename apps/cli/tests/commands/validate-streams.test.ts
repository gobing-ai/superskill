import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

    it('skill: a valid result with warnings exits 0 on stdout in text mode (the case the old text compare sent to stderr)', () => {
        const warnFile = join(workdir, 'warn.md');
        writeFileSync(
            warnFile,
            `${readFileSync(join(VALID_DIR, 'valid-skill.md'), 'utf-8')}\nSee [missing](./nope.md).\n`,
        );
        const r = spawnSync(process.execPath, [CLI, 'skill', 'validate', warnFile], {
            cwd: workdir,
            encoding: 'utf-8',
        });
        expect(r.stderr).toBe('');
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('[WARNING] _links');
    }, 30000);

    it('skill: a missing file exits 2 with empty stdout and its finding JSON on stderr', () => {
        const r = runValidate('skill', join(workdir, 'missing.md'), workdir);
        expect(r.stdout).toBe('');
        expect(r.status).toBe(2);
        expect(JSON.parse(r.stderr).findings[0].field).toBe('_file');
    }, 30000);
});
