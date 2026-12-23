import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Feature } from 'rulesync';
import * as rulesyncModule from 'rulesync';
import { planRulesyncPaths, runRulesync } from '../src/rulesync';
import { TARGET_TO_RULESYNC_HOOKS, type Target } from '../src/targets';

describe('runRulesync', () => {
    let tmpDir: string | undefined;

    afterEach(() => {
        if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    });

    it('maps superskill targets to rulesync ToolTarget strings', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-'));
        mkdirSync(join(tmpDir, '.rulesync'), { recursive: true });

        const result = await runRulesync(['codex', 'pi'], ['skills'], tmpDir, {
            global: false,
            dryRun: true,
            verbose: false,
        });
        expect(result.skillsCount).toBe(0);
    });

    it('skips targets without a rulesync mapping', async () => {
        const result = await runRulesync(['claude', 'omp', 'hermes'], ['skills'], '.', {
            global: false,
            dryRun: true,
            verbose: false,
        });
        expect(result.skillsCount).toBe(0);
        expect(result.hasDiff).toBe(false);
    });

    it('threads outputRoot into outputRoots when provided (R1)', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-'));
        mkdirSync(join(tmpDir, '.rulesync'), { recursive: true });
        const customRoot = '/custom/output/root';

        const spy = spyOn(rulesyncModule, 'generate').mockResolvedValue({
            rulesCount: 0,
            rulesPaths: [],
            ignoreCount: 0,
            ignorePaths: [],
            mcpCount: 0,
            mcpPaths: [],
            commandsCount: 0,
            commandsPaths: [],
            subagentsCount: 0,
            subagentsPaths: [],
            skillsCount: 0,
            skillsPaths: [],
            hooksCount: 0,
            hooksPaths: [],
            permissionsCount: 0,
            permissionsPaths: [],
            skills: [],
            hasDiff: false,
        });

        // global:true here on purpose — the override must still win and force
        // rulesync global:false, because rulesync's global:true ignores outputRoots
        // and writes to $HOME (task 0045 R1 regression).
        await runRulesync(['codex'], ['skills'], tmpDir, {
            global: true,
            dryRun: true,
            verbose: false,
            outputRoot: customRoot,
        });

        const firstCall = spy.mock.calls[0];
        if (!firstCall) throw new Error('expected generate to have been called');
        const callArg = firstCall[0] as { outputRoots: string[]; global: boolean };
        expect(callArg.outputRoots).toEqual([customRoot]);
        // The override forces global:false so rulesync honors outputRoots.
        expect(callArg.global).toBe(false);
        spy.mockRestore();
    });

    it('falls back to global?homedir():cwd() when outputRoot omitted (R1)', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-'));
        mkdirSync(join(tmpDir, '.rulesync'), { recursive: true });

        const spy = spyOn(rulesyncModule, 'generate').mockResolvedValue({
            rulesCount: 0,
            rulesPaths: [],
            ignoreCount: 0,
            ignorePaths: [],
            mcpCount: 0,
            mcpPaths: [],
            commandsCount: 0,
            commandsPaths: [],
            subagentsCount: 0,
            subagentsPaths: [],
            skillsCount: 0,
            skillsPaths: [],
            hooksCount: 0,
            hooksPaths: [],
            permissionsCount: 0,
            permissionsPaths: [],
            skills: [],
            hasDiff: false,
        });

        await runRulesync(['codex'], ['skills'], tmpDir, {
            global: false,
            dryRun: true,
            verbose: false,
        });

        const firstCall = spy.mock.calls[0];
        if (!firstCall) throw new Error('expected generate to have been called');
        const callArg = firstCall[0] as { outputRoots: string[] };
        // global=false → process.cwd() (the ADR-010 derivation)
        expect(callArg.outputRoots).toEqual([process.cwd()]);
        spy.mockRestore();
    });

    // Real (non-mocked) rulesync write. This is the regression guard the mocked
    // tests could not provide: it proves skills physically land under outputRoot
    // and NOT in $HOME, even when global:true is requested. Without the
    // global-coercion fix, rulesync's global:true ignores outputRoots and this
    // test would find zero files under the override root (task 0045 R1).
    it('actually writes skills under outputRoot (not $HOME) even with global:true (R1)', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-real-'));
        const inputRoot = join(tmpDir, 'in');
        const outRoot = join(tmpDir, 'out');
        mkdirSync(join(inputRoot, '.rulesync', 'skills', 'demo-foo'), { recursive: true });
        writeFileSync(
            join(inputRoot, '.rulesync', 'skills', 'demo-foo', 'SKILL.md'),
            '---\nname: demo-foo\ndescription: real write test\n---\nbody\n',
        );

        await runRulesync(['codex'], ['skills'], inputRoot, {
            global: true,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        const found = walkForSkillFiles(outRoot);
        expect(found.length).toBeGreaterThan(0);
        expect(found.some((p) => p.includes('demo-foo'))).toBe(true);
    });

    // Regression: a zero-byte Antigravity mcp_config.json aborts the whole install —
    // rulesync's adapter JSON.parses the empty string. Project layout is the path the
    // outputRoot override exercises; without the seed it throws before writing.
    it('seeds a blank Antigravity project mcp_config.json instead of failing on an empty file', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-mcp-'));
        const inputRoot = join(tmpDir, 'in');
        const outRoot = join(tmpDir, 'out');
        mkdirSync(join(inputRoot, '.rulesync'), { recursive: true });
        writeFileSync(
            join(inputRoot, '.rulesync', 'mcp.json'),
            JSON.stringify({ mcpServers: { demo: { command: 'demo' } } }),
        );
        mkdirSync(join(outRoot, '.agents'), { recursive: true });
        writeFileSync(join(outRoot, '.agents', 'mcp_config.json'), '');

        await runRulesync(['antigravity-cli'], ['mcp'], inputRoot, {
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        const written = JSON.parse(readFileSync(join(outRoot, '.agents', 'mcp_config.json'), 'utf8')) as {
            mcpServers: Record<string, unknown>;
        };
        expect(Object.keys(written.mcpServers)).toEqual(['demo']);
    });

    // Same regression on the global layout that broke `superskill install sp`:
    // ~/.gemini/config/mcp_config.json (antigravity-cli). Runs in a child process because
    // Bun caches os.homedir() at load — HOME must be set before the process starts.
    it('seeds a blank Antigravity global mcp_config.json instead of failing on an empty file', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-mcp-global-'));
        const inputRoot = join(tmpDir, 'in');
        const fakeHome = join(tmpDir, 'home');
        mkdirSync(join(inputRoot, '.rulesync'), { recursive: true });
        writeFileSync(
            join(inputRoot, '.rulesync', 'mcp.json'),
            JSON.stringify({ mcpServers: { demo: { command: 'demo' } } }),
        );
        mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
        writeFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), '');

        const script = [
            `import { runRulesync } from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'rulesync.ts'))};`,
            `await runRulesync(['antigravity-cli'], ['mcp'], ${JSON.stringify(inputRoot)}, { global: true, dryRun: false, verbose: false });`,
        ].join('\n');
        const proc = Bun.spawnSync([process.execPath, '-e', script], {
            // Minimal env on purpose: HOME must be set before Bun loads (it caches os.homedir()).
            env: { HOME: fakeHome, HOME_DIR: fakeHome, PATH: '/usr/bin:/bin' },
        });
        expect(proc.stderr.toString()).toBe('');
        expect(proc.exitCode).toBe(0);

        const written = JSON.parse(readFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), 'utf8')) as {
            mcpServers: Record<string, unknown>;
        };
        expect(Object.keys(written.mcpServers)).toEqual(['demo']);
    });

    it('keeps explicit-invocation-only skills explicit on every host rulesync writes', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-explicit-'));
        const inputRoot = join(tmpDir, 'in');
        const skills = join(inputRoot, '.rulesync', 'skills');
        mkdirSync(join(skills, 'demo-cmd'), { recursive: true });
        mkdirSync(join(skills, 'demo-auto'), { recursive: true });
        writeFileSync(
            join(skills, 'demo-cmd', 'SKILL.md'),
            '---\nname: demo-cmd\ndescription: command\ndisable-model-invocation: true\n---\nbody\n',
        );
        // The flag in body text is documentation, not a declaration.
        writeFileSync(
            join(skills, 'demo-auto', 'SKILL.md'),
            '---\nname: demo-auto\ndescription: skill\n---\ndisable-model-invocation: true\n',
        );
        const flagInFrontmatter = (file: string) =>
            /^disable-model-invocation: true$/m.test(readFileSync(file, 'utf8').split('\n---')[0] ?? '');

        for (const [target, base] of [
            ['codex', '.agents/skills'],
            ['pi', '.agents/skills'],
            ['opencode', '.opencode/skills'],
            ['antigravity-cli', '.agents/skills'],
        ] as const) {
            const outRoot = join(tmpDir, `out-${target}`);
            const plan = planRulesyncPaths([target], ['skills'], inputRoot, { global: false, outputRoot: outRoot });
            const run = () =>
                runRulesync([target], ['skills'], inputRoot, {
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: outRoot,
                });
            await run();
            await run(); // a reinstall must not duplicate the key
            const cmd = readFileSync(join(outRoot, base, 'demo-cmd', 'SKILL.md'), 'utf8');
            expect(cmd.match(/^disable-model-invocation: true$/gm)).toHaveLength(1);
            expect(flagInFrontmatter(join(outRoot, base, 'demo-cmd', 'SKILL.md'))).toBe(true);
            expect(flagInFrontmatter(join(outRoot, base, 'demo-auto', 'SKILL.md'))).toBe(false);
            const sidecar = join(outRoot, base, 'demo-cmd', 'agents', 'openai.yaml');
            // Codex ignores the frontmatter flag and reads its own policy file.
            if (base === '.agents/skills' && target !== 'antigravity-cli') {
                expect(readFileSync(sidecar, 'utf8')).toContain('allow_implicit_invocation: false');
            } else {
                expect(existsSync(sidecar)).toBe(false);
            }
            expect(existsSync(join(outRoot, base, 'demo-auto', 'agents'))).toBe(false);
            expect(walkAllFilesRelative(outRoot).sort()).toEqual([...(plan.byTarget.get(target) ?? [])].sort());
        }
    });

    it('planRulesyncPaths matches actual emitted project paths for skills, commands, mcp, and hooks', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-plan-proj-'));
        const inputRoot = join(tmpDir, 'in');
        mkdirSync(join(inputRoot, '.rulesync', 'skills', 'demo-a'), { recursive: true });
        mkdirSync(join(inputRoot, '.rulesync', 'commands'), { recursive: true });
        writeFileSync(
            join(inputRoot, '.rulesync', 'skills', 'demo-a', 'SKILL.md'),
            '---\nname: demo-a\ndescription: plan project\n---\nbody\n',
        );
        writeFileSync(join(inputRoot, '.rulesync', 'commands', 'demo-run.md'), '---\ndescription: run\n---\nbody\n');
        writeFileSync(
            join(inputRoot, '.rulesync', 'mcp.json'),
            JSON.stringify({ mcpServers: { demo: { command: 'echo' } } }),
        );
        writeFileSync(
            join(inputRoot, '.rulesync', 'hooks.json'),
            JSON.stringify({ version: 1, hooks: { preToolUse: [{ matcher: 'Bash', command: 'echo hi' }] } }),
        );

        const targets: Target[] = ['codex', 'pi', 'opencode', 'antigravity-cli', 'antigravity-ide'];
        for (const target of targets) {
            const outRoot = join(tmpDir, `out-${target}`);
            const mainFeatures: Feature[] = target === 'opencode' ? ['skills', 'mcp', 'commands'] : ['skills', 'mcp'];
            const mainPlan = planRulesyncPaths([target], mainFeatures, inputRoot, {
                global: false,
                outputRoot: outRoot,
            });
            const hookPlan = TARGET_TO_RULESYNC_HOOKS[target]
                ? planRulesyncPaths([target], ['hooks'], inputRoot, {
                      global: false,
                      outputRoot: outRoot,
                      targetMap: TARGET_TO_RULESYNC_HOOKS,
                  })
                : undefined;

            const plannedSet = new Set([
                ...(mainPlan.byTarget.get(target) ?? []),
                ...(hookPlan?.byTarget.get(target) ?? []),
            ]);
            expect(existsSync(outRoot)).toBe(false);

            await runRulesync([target], mainFeatures, inputRoot, {
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: outRoot,
            });
            if (TARGET_TO_RULESYNC_HOOKS[target]) {
                await runRulesync([target], ['hooks'], inputRoot, {
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: outRoot,
                    targetMap: TARGET_TO_RULESYNC_HOOKS,
                });
            }

            const emittedSet = new Set(walkAllFilesRelative(outRoot));
            expect([...emittedSet].sort()).toEqual([...plannedSet].sort());
        }
    });

    it('planRulesyncPaths matches actual emitted global paths in a hermetic $HOME fixture (0174)', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-plan-global-'));
        const inputRoot = join(tmpDir, 'in');
        mkdirSync(join(inputRoot, '.rulesync', 'skills', 'demo-a'), { recursive: true });
        mkdirSync(join(inputRoot, '.rulesync', 'commands'), { recursive: true });
        writeFileSync(
            join(inputRoot, '.rulesync', 'skills', 'demo-a', 'SKILL.md'),
            '---\nname: demo-a\ndescription: plan global\n---\nbody\n',
        );
        writeFileSync(join(inputRoot, '.rulesync', 'commands', 'demo-run.md'), '---\ndescription: run\n---\nbody\n');
        writeFileSync(
            join(inputRoot, '.rulesync', 'mcp.json'),
            JSON.stringify({ mcpServers: { demo: { command: 'echo' } } }),
        );
        writeFileSync(
            join(inputRoot, '.rulesync', 'hooks.json'),
            JSON.stringify({ version: 1, hooks: { preToolUse: [{ matcher: 'Bash', command: 'echo hi' }] } }),
        );

        const targets: Target[] = ['codex', 'pi', 'opencode', 'antigravity-cli', 'antigravity-ide'];
        for (const target of targets) {
            const fakeHome = join(tmpDir, `home-${target}`);
            mkdirSync(fakeHome, { recursive: true });
            const mainFeatures: Feature[] = target === 'opencode' ? ['skills', 'mcp', 'commands'] : ['skills', 'mcp'];
            const mainPlan = planRulesyncPaths([target], mainFeatures, inputRoot, {
                global: true,
                homeDir: fakeHome,
            });
            const hookPlan = TARGET_TO_RULESYNC_HOOKS[target]
                ? planRulesyncPaths([target], ['hooks'], inputRoot, {
                      global: true,
                      homeDir: fakeHome,
                      targetMap: TARGET_TO_RULESYNC_HOOKS,
                  })
                : undefined;
            expect(mainPlan.effectiveGlobal).toBe(true);
            const planned = [
                ...new Set([...(mainPlan.byTarget.get(target) ?? []), ...(hookPlan?.byTarget.get(target) ?? [])]),
            ].sort();

            const script = [
                `import { runRulesync } from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'rulesync.ts'))};`,
                `import { TARGET_TO_RULESYNC_HOOKS } from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'targets.ts'))};`,
                `await runRulesync([${JSON.stringify(target)}], ${JSON.stringify(mainFeatures)}, ${JSON.stringify(inputRoot)}, { global: true, dryRun: false, verbose: false });`,
                TARGET_TO_RULESYNC_HOOKS[target]
                    ? `await runRulesync([${JSON.stringify(target)}], ['hooks'], ${JSON.stringify(inputRoot)}, { global: true, dryRun: false, verbose: false, targetMap: TARGET_TO_RULESYNC_HOOKS });`
                    : '',
            ].join('\n');
            const proc = Bun.spawnSync([process.execPath, '-e', script], {
                env: { HOME: fakeHome, HOME_DIR: fakeHome, PATH: '/usr/bin:/bin' },
            });
            expect(proc.stderr.toString()).toBe('');
            expect(proc.exitCode).toBe(0);

            const emitted = walkAllFilesRelative(fakeHome)
                // Exclude runtime-created HOME state (OS Library, Bun transpiler cache), not runRulesync output.
                .filter((rel) => !rel.startsWith('Library/') && !rel.startsWith('.bun/'))
                .sort();
            expect(emitted).toEqual(planned);
        }
    });

    it('dryRun:true writes zero output files even when mcp and hooks are requested', async () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-rulesync-dry-clean-'));
        const inputRoot = join(tmpDir, 'in');
        const outRoot = join(tmpDir, 'out');
        mkdirSync(join(inputRoot, '.rulesync', 'skills', 'demo-a'), { recursive: true });
        writeFileSync(
            join(inputRoot, '.rulesync', 'skills', 'demo-a', 'SKILL.md'),
            '---\nname: demo-a\ndescription: dry test\n---\nbody\n',
        );
        writeFileSync(
            join(inputRoot, '.rulesync', 'mcp.json'),
            JSON.stringify({ mcpServers: { demo: { command: 'echo' } } }),
        );
        writeFileSync(
            join(inputRoot, '.rulesync', 'hooks.json'),
            JSON.stringify({ version: 1, hooks: { preToolUse: [{ matcher: 'Bash', command: 'echo hi' }] } }),
        );

        for (const target of ['codex', 'opencode', 'antigravity-cli', 'antigravity-ide'] as Target[]) {
            await runRulesync([target], ['skills', 'mcp'], inputRoot, {
                global: false,
                dryRun: true,
                verbose: false,
                outputRoot: outRoot,
            });
            if (TARGET_TO_RULESYNC_HOOKS[target]) {
                await runRulesync([target], ['hooks'], inputRoot, {
                    global: false,
                    dryRun: true,
                    verbose: false,
                    outputRoot: outRoot,
                    targetMap: TARGET_TO_RULESYNC_HOOKS,
                });
            }
        }
        expect(existsSync(outRoot)).toBe(false);
    });
});

/** Recursively collect SKILL.md paths under a root (test helper). */
function walkForSkillFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return walkForSkillFiles(full);
        return entry.name === 'SKILL.md' ? [full] : [];
    });
}

/** Recursively collect slash-normalized relative file paths under a root (test helper). */
function walkAllFilesRelative(root: string, current = root): string[] {
    if (!existsSync(current)) return [];
    return readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
        const full = join(current, entry.name);
        if (entry.isDirectory()) return walkAllFilesRelative(root, full);
        return [relative(root, full).split(sep).join('/')];
    });
}
