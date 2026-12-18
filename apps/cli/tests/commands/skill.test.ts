import { describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgram } from '../../src/cli';
import { registerSkill, skillValidate } from '../../src/commands/skill';

describe('registerSkill', () => {
    it('registers skill command with 5 operations', () => {
        const program = createProgram();
        // Registration is side-effect on the program object
        // verify it doesn't throw
        expect(() => registerSkill(new (program.constructor as typeof import('commander').Command)())).not.toThrow();
    });

    it('skillValidate honors --layout portable vs plugin and rejects invalid layout values', async () => {
        const root = mkdtempSync(join(tmpdir(), 'superskill-skill-cmd-'));
        const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            const skillDir = join(root, 'plugins', 'pstack', 'skills', 'poteto-mode');
            mkdirSync(join(skillDir, 'scripts'), { recursive: true });
            writeFileSync(join(skillDir, 'scripts', 'run.sh'), '#!/bin/sh\n');
            const skillMd = join(skillDir, 'SKILL.md');
            writeFileSync(skillMd, '---\nname: poteto-mode\ndescription: Rigorous workflow\n---\n\nBody.\n');

            expect(await skillValidate({ nameOrPath: skillMd, layout: 'plugin', json: true })).toBe(1);
            expect(await skillValidate({ nameOrPath: skillMd, layout: 'portable', json: true })).toBe(0);
            await expect(skillValidate({ nameOrPath: skillMd, layout: 'bogus' })).rejects.toThrow('Invalid --layout');
        } finally {
            stdoutSpy.mockRestore();
            stderrSpy.mockRestore();
            rmSync(root, { recursive: true, force: true });
        }
    });
});
