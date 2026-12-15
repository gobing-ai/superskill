import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import { MCP_PROJECT_ROOTS_ENV, resolveMcpSkillScope } from '../../src/commands/mcp-project-scope';

const WORKDIR = mkdtempSync(join(tmpdir(), 'superskill-mcp-scope-'));
const PREV_ROOTS = getEnvVar(MCP_PROJECT_ROOTS_ENV);

function makeProject(prefix: string): { root: string; skillDir: string } {
    const root = mkdtempSync(join(WORKDIR, prefix));
    const skillDir = join(root, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: demo\ndescription: demo skill\n---\n\nBody\n');
    return { root, skillDir };
}

function expectScopeError(projectRoot: string | undefined, path: string | undefined): void {
    expect(() => resolveMcpSkillScope(projectRoot, path)).toThrow();
}

afterEach(() => {
    setEnvVar(MCP_PROJECT_ROOTS_ENV, PREV_ROOTS);
});

afterAll(() => {
    rmSync(WORKDIR, { recursive: true, force: true });
});

describe('resolveMcpSkillScope', () => {
    it('returns canonical root, SKILL.md path and root-relative path for a permitted project directory', () => {
        const { root, skillDir } = makeProject('proj-dir-');
        setEnvVar(MCP_PROJECT_ROOTS_ENV, JSON.stringify([root]));
        const scope = resolveMcpSkillScope(root, skillDir);
        expect(scope.root).toBe(realpathSync(root));
        expect(scope.skillPath).toBe(realpathSync(join(skillDir, 'SKILL.md')));
        expect(scope.relativePath).toBe('skills/demo/SKILL.md');
    });

    it('accepts a direct SKILL.md path and an in-root symlink alias', () => {
        const { root, skillDir } = makeProject('proj-alias-');
        setEnvVar(MCP_PROJECT_ROOTS_ENV, JSON.stringify([root]));
        const direct = resolveMcpSkillScope(root, join(skillDir, 'SKILL.md'));
        expect(direct.relativePath).toBe('skills/demo/SKILL.md');
        symlinkSync(skillDir, join(root, 'skills', 'alias'));
        const alias = resolveMcpSkillScope(root, join(root, 'skills', 'alias'));
        expect(alias.relativePath).toBe('skills/demo/SKILL.md');
    });

    it('rejects missing, malformed or non-absolute allowlist configuration', () => {
        const { root, skillDir } = makeProject('proj-env-');
        const configs = [undefined, '', 'not-json', '{}', '[]', JSON.stringify(['relative/path']), JSON.stringify([1])];
        for (const config of configs) {
            setEnvVar(MCP_PROJECT_ROOTS_ENV, config);
            expectScopeError(root, skillDir);
        }
    });

    it('rejects missing arguments, relative paths, unlisted roots and missing projects', () => {
        const { root, skillDir } = makeProject('proj-deny-');
        const other = makeProject('proj-unlisted-');
        setEnvVar(MCP_PROJECT_ROOTS_ENV, JSON.stringify([root]));
        expectScopeError(undefined, skillDir);
        expectScopeError(root, undefined);
        expectScopeError('superskill', skillDir);
        expectScopeError(root, 'skills/demo');
        expectScopeError(other.root, other.skillDir);
        expectScopeError(join(WORKDIR, 'missing-project'), skillDir);
        expectScopeError(root, join(WORKDIR, 'missing-skill'));
    });

    it('rejects directories without SKILL.md and files not named SKILL.md', () => {
        const { root } = makeProject('proj-shape-');
        setEnvVar(MCP_PROJECT_ROOTS_ENV, JSON.stringify([root]));
        const emptyDir = join(root, 'skills', 'empty');
        mkdirSync(emptyDir, { recursive: true });
        expectScopeError(root, emptyDir);
        writeFileSync(join(emptyDir, 'README.md'), 'not a skill');
        expectScopeError(root, join(emptyDir, 'README.md'));
    });

    it('rejects symlinks escaping the permitted root', () => {
        const { root } = makeProject('proj-escape-');
        const outside = makeProject('proj-outside-');
        setEnvVar(MCP_PROJECT_ROOTS_ENV, JSON.stringify([root]));
        symlinkSync(outside.skillDir, join(root, 'skills', 'escape'));
        expectScopeError(root, join(root, 'skills', 'escape'));
    });
});
