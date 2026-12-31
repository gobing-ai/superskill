import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SkillWriterOptions, Target } from '@gobing-ai/superskill-core';
import {
    computeContentHash,
    getEnvVar,
    getEnvVars,
    installManifestPath,
    mapPluginToRulesync,
    mcpOwnershipPath,
    parseFrontmatter,
    planSkillWrites,
    readInstallManifest,
    removeEnvVar,
    setEnvVar,
    validate,
} from '@gobing-ai/superskill-core';
import { hookScriptTimeoutMs, resolveHookScript } from '../../src/commands/hook-run';
import { executeInstall, prepareTargetRulesyncInput } from '../../src/commands/install';
import { runMcpMutateAction } from '../../src/commands/mcp';
import { cliVersion } from '../../src/version';

const FIXTURE_DIR = join(import.meta.dir, '..', 'fixtures', 'plugin-min');

function copyDirSync(src: string, dest: string): void {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(src)) {
        const srcPath = join(src, entry);
        const destPath = join(dest, entry);
        if (statSync(srcPath).isDirectory()) {
            copyDirSync(srcPath, destPath);
        } else {
            copyFileSync(srcPath, destPath);
        }
    }
}

describe('executeInstall', () => {
    let tmpDir: string;

    beforeEach(() => {
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
        mock.restore();
        if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    });

    function setupPluginDir(): { pluginDir: string; marketplacePath: string } {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-int-'));
        const pluginDir = join(tmpDir, 'plugins', 'demo');
        copyDirSync(FIXTURE_DIR, pluginDir);

        // Create marketplace.json with absolute path
        const claudePluginDir = join(tmpDir, '.claude-plugin');
        mkdirSync(claudePluginDir, { recursive: true });
        writeFileSync(
            join(claudePluginDir, 'marketplace.json'),
            JSON.stringify({ plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );

        return { pluginDir, marketplacePath: join(claudePluginDir, 'marketplace.json') };
    }

    it('keeps the legacy mapper and target staging layout readable by the writer', () => {
        const { pluginDir } = setupPluginDir();
        const outputDir = join(tmpDir, '.rulesync');
        mapPluginToRulesync(pluginDir, 'demo', outputDir);
        const input = prepareTargetRulesyncInput(outputDir, 'codex', 'demo');
        expect(existsSync(join(input, '.rulesync', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        const plan = planSkillWrites(['codex'], ['skills'], input, { global: false });
        expect(plan.files.map((file) => file.relPath)).toContain('.agents/skills/demo-a/SKILL.md');
    });

    it('resolves plugin via marketplace and cleans staging after target mapping', async () => {
        const { marketplacePath } = setupPluginDir();

        let capturedOptions: SkillWriterOptions | undefined;
        const inputRoots: string[] = [];
        const featureSets: string[][] = [];
        const mockRunSkillWriter = async (
            _targets: Target[],
            _features: string[],
            inputRoot: string,
            options: SkillWriterOptions,
        ) => {
            capturedOptions = options;
            inputRoots.push(inputRoot);
            featureSets.push(_features);
            const staged = join(inputRoot, '.superskill-stage');
            // Staging exists only while the installer invokes its target adapter.
            expect(existsSync(join(staged, 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
            expect(existsSync(join(staged, 'skills', 'demo-run', 'SKILL.md'))).toBe(true);
            expect(existsSync(join(staged, 'skills', 'demo-coder', 'SKILL.md'))).toBe(true);
            // Commands are published to the canonical commands/ tree; the
            // per-target feature gate below decides which targets emit them.
            expect(existsSync(join(staged, 'commands', 'demo-run.md'))).toBe(true);
            expect(existsSync(join(staged, 'subagents'))).toBe(false);
            return {
                commandsCount: 1,
                commandsPaths: [],
                subagentsCount: 1,
                subagentsPaths: [],
                skillsCount: 2,
                skillsPaths: [],
                hooksCount: 0,
                hooksPaths: [],
            };
        };

        await executeInstall(
            'demo',
            ['codex', 'pi'],
            { marketplacePath, global: true, dryRun: true, verbose: false },
            { runSkillWriter: mockRunSkillWriter },
        );

        expect(inputRoots).toHaveLength(2);
        for (const inputRoot of inputRoots) expect(existsSync(inputRoot)).toBe(false);

        // Scoping guard: codex/pi get commands only via their ~/.agents/skills
        // adaptation (slash /plugin-cmd), so `commands` must NOT be handed to
        // the skill writer for them — only opencode needs the native command files.
        expect(featureSets.every((features) => !features.includes('commands'))).toBe(true);

        // Verify the skill writer called with correct options (ADR-010)
        expect(capturedOptions).toBeDefined();
        expect(capturedOptions?.global).toBe(true);
        expect(capturedOptions?.dryRun).toBe(true);
    });

    it('passes skills feature to the skill writer; hooks pass is skipped for a hookless plugin (task 0151 two-pass split)', async () => {
        const { marketplacePath } = setupPluginDir();

        const allCapturedFeatures: string[][] = [];
        const mockRunSkillWriter = async (_targets: Target[], features: string[]) => {
            allCapturedFeatures.push([...features]);
            return {
                commandsCount: 0,
                commandsPaths: [],
                subagentsCount: 0,
                subagentsPaths: [],
                skillsCount: 0,
                skillsPaths: [],
                hooksCount: 0,
                hooksPaths: [],
            };
        };

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: true, verbose: false },
            { runSkillWriter: mockRunSkillWriter },
        );
        // A hookless plugin only needs a single skills pass.
        expect(allCapturedFeatures).toEqual([['skills']]);
        expect(allCapturedFeatures.some((f) => f.includes('hooks'))).toBe(false);
    });

    it('0186: plugin MCP entries bypass the skill writer', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Add an mcp.json so the mapper reports mcp: true
        writeFileSync(join(pluginDir, 'mcp.json'), JSON.stringify({ mcpServers: {} }));

        const allCapturedFeatures: string[][] = [];
        const mockRunSkillWriter = async (_targets: Target[], features: string[]) => {
            allCapturedFeatures.push([...features]);
            return {
                commandsCount: 0,
                commandsPaths: [],
                subagentsCount: 0,
                subagentsPaths: [],
                skillsCount: 0,
                skillsPaths: [],
                hooksCount: 0,
                hooksPaths: [],
            };
        };

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: true, verbose: false },
            { runSkillWriter: mockRunSkillWriter },
        );
        // Task 0186: the MCP entry writer handles servers separately.
        expect(allCapturedFeatures).toEqual([['skills']]);
        expect(allCapturedFeatures.some((f) => f.includes('mcp'))).toBe(false);
    });

    it('0186 AC1: install keeps a pre-existing user MCP server in the codex config (fails before the fix)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        writeFileSync(
            join(pluginDir, 'mcp.json'),
            JSON.stringify({ mcpServers: { demo: { command: 'node', args: ['demo.js'] } } }),
        );
        const outRoot = join(tmpDir, 'mcp-preserve');
        mkdirSync(join(outRoot, '.codex'), { recursive: true });
        const config = join(outRoot, '.codex', 'config.toml');
        const before = '# user comment\nmodel = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"\nargs = ["mine.js"]\n';
        writeFileSync(config, before);
        const fakeHome = join(tmpDir, 'home-mcp');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        try {
            await executeInstall('demo', ['codex'], {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: outRoot,
            });
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
        const after = readFileSync(config, 'utf-8');
        expect(after).toContain('# user comment');
        expect(after).toContain('[mcp_servers.mine]');
        expect(after).toContain('[mcp_servers.demo]');
    });

    it('0186: install names a rejected MCP server and fails, rolled back, when MCP state is damaged', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        writeFileSync(
            join(pluginDir, 'mcp.json'),
            JSON.stringify({
                mcpServers: { demo: { command: 'node' }, bad: { command: 'node', env: { TOKEN: 'x' } } },
            }),
        );
        const fakeHome = join(tmpDir, 'home-mcp-failure');
        mkdirSync(fakeHome, { recursive: true });
        const errors = spyOn(process.stderr, 'write').mockImplementation(() => true);
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        const run = () =>
            executeInstall('demo', ['codex'], { marketplacePath, global: true, dryRun: false, verbose: false });
        const config = join(fakeHome, '.codex', 'config.toml');
        try {
            const ownership = mcpOwnershipPath(fakeHome);
            mkdirSync(join(ownership, '..'), { recursive: true });
            writeFileSync(ownership, '{broken');
            await expect(run()).rejects.toThrow(ownership);
            expect(existsSync(config)).toBe(false);
            expect(existsSync(join(fakeHome, '.agents', 'skills', 'demo-a'))).toBe(false);
            rmSync(ownership);
            errors.mockClear();
            await run();
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
        const stderr = errors.mock.calls.map(([chunk]) => String(chunk)).join('');
        expect(stderr).toContain("'bad'): embedded-secret");
        expect(readFileSync(config, 'utf-8')).toContain('[mcp_servers.demo]');
    });

    it('0186: `mcp uninstall <plugin root>` removes the server `superskill install` added, and `mcp install` adds no second owner', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        mkdirSync(join(pluginDir, '.claude-plugin'), { recursive: true });
        writeFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo' }));
        writeFileSync(join(pluginDir, 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node' } } }));
        const home = join(tmpDir, 'home-mcp-owner');
        mkdirSync(join(home, '.codex'), { recursive: true });
        const config = join(home, '.codex', 'config.toml');
        const before = '[mcp_servers.mine]\ncommand = "u"\n';
        writeFileSync(config, before);
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', home);
        const exits: number[] = [];
        const mutate = (mode: 'install' | 'uninstall') => {
            try {
                runMcpMutateAction(
                    mode,
                    pluginDir,
                    { targets: 'codex', json: true },
                    (code) => {
                        exits.push(code);
                        throw new Error('exit');
                    },
                    { home, projectRoot: tmpDir },
                );
            } catch (error) {
                if ((error as Error).message !== 'exit') throw error;
            }
        };
        try {
            await executeInstall('demo', ['codex'], { marketplacePath, global: true, dryRun: false, verbose: false });
            expect(readFileSync(config, 'utf-8')).toContain('[mcp_servers.demo]');
            mutate('install');
            mutate('uninstall');
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
        expect(exits).toEqual([0, 0]);
        expect(readFileSync(config, 'utf-8')).toBe(before);
    });

    // Ways this can fail: exit stays 0; the conflict rolls the plugin back; the user's entry is overwritten;
    // another target's server is skipped; a clean install or reinstall starts exiting non-zero.
    it('`superskill install` exits 2 on an MCP conflict, keeps the user entry and still installs the rest', () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        writeFileSync(join(pluginDir, 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node' } } }));
        const home = join(tmpDir, 'home-mcp-conflict');
        mkdirSync(join(home, '.codex'), { recursive: true });
        const config = join(home, '.codex', 'config.toml');
        const mine = '[mcp_servers.demo]\ncommand = "mine"\n';
        writeFileSync(config, mine);
        const run = (...extra: string[]) => {
            const cli = join(import.meta.dir, '..', '..', 'src', 'index.ts');
            const args = [cli, 'install', 'demo', '--marketplace', marketplacePath, '--targets', 'codex,pi', ...extra];
            const proc = spawnSync(process.execPath, args, {
                cwd: tmpDir,
                env: { ...getEnvVars(), HOME_DIR: home },
                encoding: 'utf-8',
            });
            return { exit: proc.status, stdout: proc.stdout, stderr: proc.stderr };
        };

        expect(run('--dry-run').exit).toBe(2);
        const conflicted = run();
        expect(conflicted.exit).toBe(2);
        expect(conflicted.stdout).toContain('unowned-entry');
        expect(conflicted.stdout).toContain("Installed 'demo'");
        expect(conflicted.stderr).toContain('MCP conflict');
        expect(readFileSync(config, 'utf-8')).toBe(mine);
        expect(readFileSync(join(home, '.pi', 'agent', 'mcp.json'), 'utf-8')).toContain('"demo"');
        expect(existsSync(join(home, '.agents', 'skills', 'demo-a'))).toBe(true);
        expect(existsSync(installManifestPath(home, 'codex', 'demo'))).toBe(true);

        rmSync(config);
        expect(run().exit).toBe(0);
        expect(run().exit).toBe(0);
        expect(readFileSync(config, 'utf-8')).toContain('[mcp_servers.demo]');
    });

    it('filters out claude/hermes/omp from the skill writer call', async () => {
        const { marketplacePath } = setupPluginDir();

        const capturedTargets: Target[] = [];
        const mockRunSkillWriter = async (targets: Target[]) => {
            capturedTargets.push(...targets);
            return {
                commandsCount: 0,
                commandsPaths: [],
                subagentsCount: 0,
                subagentsPaths: [],
                skillsCount: 0,
                skillsPaths: [],
                hooksCount: 0,
                hooksPaths: [],
            };
        };

        await executeInstall(
            'demo',
            ['claude', 'hermes', 'omp', 'codex'],
            // The repo's own CLAUDE.md is a symlink, which planning refuses; preview into a clean root.
            { marketplacePath, global: false, dryRun: true, verbose: false, outputRoot: join(tmpDir, 'filter-out') },
            { runSkillWriter: mockRunSkillWriter },
        );
        expect(capturedTargets).toEqual(['codex', 'opencode']);
    });

    it('runs pipeline transforms before the skill writer (commands adapted as skills)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Use demo: prefix so the scoped rewriter catches it (plugin = 'demo')
        writeFileSync(join(pluginDir, 'commands', 'run.md'), 'Use demo:dev-run\n/demo:dev-run 0004\n');

        // F2 (task 0127 R2): the staging root is invocation-local and cleaned after
        // executeInstall, so the transformed tree is observed from inside the injected
        // the writer call rather than from the filesystem afterwards.
        let capturedInputRoot = '';
        let skillContent = '';
        const mockRunSkillWriter = async (_targets: Target[], _features: string[], inputRoot: string) => {
            capturedInputRoot = inputRoot;
            skillContent = readFileSync(
                join(inputRoot, '.superskill-stage', 'skills', 'demo-run', 'SKILL.md'),
                'utf-8',
            );
            return {
                commandsCount: 0,
                commandsPaths: [],
                subagentsCount: 0,
                subagentsPaths: [],
                skillsCount: 0,
                skillsPaths: [],
                hooksCount: 0,
                hooksPaths: [],
            };
        };

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: true, verbose: false },
            { runSkillWriter: mockRunSkillWriter },
        );

        // Same relative `.superskill-stage/.targets/<target>` shape under the ephemeral parent.
        expect(capturedInputRoot.endsWith(join('.superskill-stage', '.targets', 'codex'))).toBe(true);
        // Command is now adapted as a skill directory, not a flat .md in commands/
        // R6 (task 0126): generated YAML names are emitted only as quoted scalars.
        expect(skillContent).toContain('name: "demo-run"');
        expect(skillContent).toContain('disable-model-invocation: true');
        // demo:dev-run → demo-dev-run (scoped to plugin prefix)
        expect(skillContent).toContain('Use demo-dev-run');
        // Slash command translation: /demo:dev-run → $demo-dev-run (codex dialect).
        // Slash translation runs in transformMarkdownDirectory; the mapper must
        // leave the `:` intact (not pre-rewrite it) so the translator can match.
        expect(skillContent).toContain('$demo-dev-run 0004');
    });

    it('copies superskill-owned target output when not dry-run', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'out');

        await executeInstall(
            'demo',
            ['hermes', 'omp'],
            {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: outRoot,
            },
            {
                // OMP native install spawns the `omp` binary — mock it so the test stays hermetic.
                // resolveOmpInstallPath returns undefined (no registry written) so post-install is skipped.
                runOmpInstall: async () => {},
            },
        );

        expect(existsSync(join(outRoot, '.hermes', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        // OMP skills are now installed natively via the omp CLI, not copied to .agents/skills/
        expect(existsSync(join(outRoot, '.agents', 'skills', 'demo-b', 'SKILL.md'))).toBe(false);
    });

    it('throws when plugin not found', () => {
        const promise = executeInstall('nonexistent', ['codex'], { global: false, dryRun: true, verbose: false });
        expect(promise).rejects.toThrow("Plugin 'nonexistent' not found");
    });

    it('dry-run mode prints message', async () => {
        const { marketplacePath } = setupPluginDir();

        const mockRunSkillWriter = async () => ({
            commandsCount: 0,
            commandsPaths: [],
            subagentsCount: 0,
            subagentsPaths: [],
            skillsCount: 0,
            skillsPaths: [],
            hooksCount: 0,
            hooksPaths: [],
        });

        const writeCalls: string[] = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk: unknown) => {
            writeCalls.push(String(chunk));
            return true;
        };

        try {
            await executeInstall(
                'demo',
                ['codex'],
                { marketplacePath, global: false, dryRun: true, verbose: false },
                { runSkillWriter: mockRunSkillWriter },
            );
        } finally {
            process.stdout.write = origWrite;
        }

        expect(writeCalls.join('')).toContain('[DRY-RUN]');
    });

    it('R1: skills land under a custom outputRoot, not $HOME/cwd', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'r1-out');

        // Real skill writer (no mock) — project mode, codex target. Plugin 'demo'
        // ships skills/demo-a and demo-b (from the plugin-min fixture).
        await executeInstall('demo', ['codex'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        // Skills MUST land under the custom outputRoot (R1 acceptance)
        // codex project-mode reldir is .agents/skills (verified empirically)
        expect(existsSync(join(outRoot, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(outRoot, '.agents', 'skills', 'demo-b', 'SKILL.md'))).toBe(true);

        // Anti-pollution: nothing written to the real $HOME or cwd
        // (tmpDir is isolated; outRoot is under tmpDir, so this proves no leak outside outRoot)
        expect(existsSync(join(tmpDir, '.agents'))).toBe(false);
    });

    it('R2: project-mode install from a clean cwd does not crash with ENOENT', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'r2-clean'); // no pre-existing .agents/skills/

        // Before R2, this threw: ENOENT mkdir '.agents/skills/...' because rulesync
        // mkdirs the leaf non-recursively and the parent didn't exist in project mode.
        // executeInstall now pre-creates per-target parents via TARGET_SKILLS_RELDIR.
        await expect(
            executeInstall('demo', ['codex'], {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: outRoot,
            }),
        ).resolves.toBeUndefined();

        // Skill exists — the install actually completed, not just survived
        expect(existsSync(join(outRoot, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
    });
    it('R3 (task 0072): antigravity-cli global install lands at ~/.gemini/antigravity-cli/skills/', async () => {
        const { marketplacePath } = setupPluginDir();
        // Isolate global skill writes from the real home directory.
        const fakeHome = join(tmpDir, 'fake-home-agy');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        try {
            await executeInstall('demo', ['antigravity-cli'], {
                marketplacePath,
                global: true,
                dryRun: false,
                verbose: false,
            });
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }

        // antigravity-cli global reldir: .gemini/antigravity-cli/skills (verified against
        // rulesync 8.28.1 vendors/rulesync/src/features/skills/antigravity-cli-skill.ts).
        expect(existsSync(join(fakeHome, '.gemini', 'antigravity-cli', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(fakeHome, '.gemini', 'antigravity-cli', 'skills', 'demo-b', 'SKILL.md'))).toBe(true);
        // Nothing under ~/.agents/skills/ for the antigravity target (that path is codex/pi/omp).
        expect(existsSync(join(fakeHome, '.agents', 'skills', 'demo-a'))).toBe(false);
    });

    it('R3 (task 0072): antigravity-ide global install lands at ~/.gemini/config/skills/', async () => {
        const { marketplacePath } = setupPluginDir();
        const fakeHome = join(tmpDir, 'fake-home-ide');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        try {
            await executeInstall('demo', ['antigravity-ide'], {
                marketplacePath,
                global: true,
                dryRun: false,
                verbose: false,
            });
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }

        // antigravity-ide global reldir: .gemini/config/skills (verified against
        // vendors/rulesync/src/features/skills/antigravity-ide-skill.ts).
        expect(existsSync(join(fakeHome, '.gemini', 'config', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(fakeHome, '.gemini', 'config', 'skills', 'demo-b', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(fakeHome, '.agents', 'skills', 'demo-a'))).toBe(false);
    });

    it('R3 (task 0072): antigravity-cli project install lands at <cwd>/.agents/skills/', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'r3-antigravity-proj');

        // Project mode: antigravity shares codexcli's .agents/skills reldir
        // (ANTIGRAVITY_SKILLS_DIR_PATH in antigravity-shared-skill.ts).
        await executeInstall('demo', ['antigravity-cli'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });
        expect(existsSync(join(outRoot, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
    });

    it('R3 (task 0072): codex/pi still land at ~/.agents/skills/ (regression guard)', async () => {
        const { marketplacePath } = setupPluginDir();
        const fakeHome = join(tmpDir, 'fake-home-codex');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        try {
            await executeInstall('demo', ['codex', 'pi'], {
                marketplacePath,
                global: true,
                dryRun: false,
                verbose: false,
            });
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }

        // codex/pi share codexcli → global reldir .agents/skills. (omp no longer uses this
        // path — it's installed natively via the omp CLI as of task 0073.)
        expect(existsSync(join(fakeHome, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(fakeHome, '.agents', 'skills', 'demo-b', 'SKILL.md'))).toBe(true);
    });

    it('verbose install does not double-echo hook-emit results (pi/hermes each printed once)', async () => {
        // Regression test for the bug where the per-target verbose echo at the dispatch site
        // AND the post-loop unconditional echo at install.ts:296-299 both fired in --verbose
        // mode, producing duplicated pi/hermes lines. The fix gates the post-loop echo on
        // `!options.verbose`; verbose mode already echoes each result at the dispatch site.
        // (OMP no longer goes through hook-emit — it's installed natively as of task 0073.)
        const { marketplacePath } = setupPluginDir();
        const fakeHome = join(tmpDir, 'fake-home-verbose');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);

        // Capture stdout into a string buffer.
        const chunks: string[] = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk: unknown) => {
            chunks.push(typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf-8'));
            return true;
        };

        try {
            await executeInstall(
                'demo',
                ['pi', 'omp', 'hermes'],
                {
                    marketplacePath,
                    global: true,
                    dryRun: false,
                    verbose: true,
                },
                {
                    // OMP native install spawns the `omp` binary — mock for hermetic testing.
                    runOmpInstall: async () => {},
                },
            );
        } finally {
            process.stdout.write = origWrite;
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
        const output = chunks.join('');
        // Two semantically distinct kinds of line both start with the per-target prefix in
        // verbose mode:
        //   1. The per-target RULESYNC line (added in this revision): "<target>: N skill(s) at <path>"
        //   2. The HOOK-EMIT line at the dispatch site: "<target>: N hook(s) emitted" or the
        //      "no hooks" variant — gated to fire once per target by the post-loop echo
        //      suppression at install.ts (R-suppress).
        // Both should appear exactly once in verbose mode. We assert each independently.
        const piSkillLines = output.match(/^\s*pi: \d+ skill\(s\) at .+$/gm) ?? [];
        const piHookLines =
            output.match(/^\s*pi: (?:no hooks in plugin|no mappable hooks|.+? hook\(s\) emitted)/gm) ?? [];
        const hermesSkillLines = output.match(/^\s*hermes: \d+ skill\(s\) at .+$/gm) ?? [];
        const hermesHookLines =
            output.match(/^\s*hermes: (?:no hooks in plugin|no hooks to install|.+? hook\(s\) copied)/gm) ?? [];
        expect(piSkillLines).toHaveLength(1);
        expect(piHookLines).toHaveLength(1);
        expect(hermesSkillLines).toHaveLength(0);
        expect(hermesHookLines).toHaveLength(1);
        // OMP is now installed natively — verbose output shows the native install message,
        // not a hook-emit line.
        expect(output).toContain('OMP: registering marketplace and installing plugin');
        // Sanity: the per-target verbose copy-marker is present (verbose is on, so the
        // dispatch-site "Copying to Hermes" line is emitted — was not over-suppressed).
        expect(output).toContain('Copying to Hermes');
    });

    it('non-verbose install still surfaces hook-emit results for pi/hermes (omp emits one diagnostic line)', async () => {
        // Companion test: when --verbose is off, the post-loop echo at install.ts is
        // the ONLY place hook results surface (gated on `!options.verbose`). Pi and hermes
        // each push to hookEmitResults and appear once via the post-loop echo.
        // OMP is installed natively as of task 0073 — its messages are verbose-only.
        // Task 0141 R1/R3: an empty omp receipt resolution additionally emits ONE
        // unconditional diagnostic line (verbose off included) naming the consulted
        // root, so non-verbose omp output is exactly that single line.
        const { marketplacePath } = setupPluginDir();
        const fakeHome = join(tmpDir, 'fake-home-quiet');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);

        const chunks: string[] = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk: unknown) => {
            chunks.push(typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf-8'));
            return true;
        };

        try {
            await executeInstall(
                'demo',
                ['pi', 'omp', 'hermes'],
                {
                    marketplacePath,
                    global: true,
                    dryRun: false,
                    verbose: false,
                },
                {
                    // OMP native install spawns the `omp` binary — mock for hermetic testing.
                    runOmpInstall: async () => {},
                },
            );
        } finally {
            process.stdout.write = origWrite;
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }

        const output = chunks.join('');
        // Pi and hermes each appear once via the post-loop echo (non-verbose path).
        const piLines = output.match(/^\s*pi: .*$/gm) ?? [];
        const hermesLines = output.match(/^\s*hermes: .*$/gm) ?? [];
        expect(piLines).toHaveLength(1);
        expect(hermesLines).toHaveLength(1);
        // Task 0141: the empty receipt resolution emits exactly ONE unconditional
        // diagnostic line in non-verbose mode (the verbose-only registration line is
        // still suppressed), naming the consulted root and what the host wrote there.
        const ompLines = output.match(/^\s*[Oo][Mm][Pp]: .*$/gm) ?? [];
        expect(ompLines).toHaveLength(1);
        expect(ompLines[0]).toContain('no install receipts resolved for');
        // And the per-target verbose copy-marker is NOT present (verbose is off).
        expect(output).not.toContain('Copying to Hermes');
    });

    it('verbose install reports actual on-disk skill count, not the change count', async () => {
        // Regression test: a re-install with no diff used to print "0 skill(s) at <path>"
        // (because an unchanged run writes nothing), which is misleading. The
        // fix walks the target's skills dir after runSkillWriter and reports the actual
        // count of directories containing SKILL.md. In dry-run, falls back to the
        // diff count (the dir doesn't exist yet).
        const { marketplacePath } = setupPluginDir();
        const fakeHome = join(tmpDir, 'fake-home-actualcount');
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);

        const chunks: string[] = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk: unknown) => {
            chunks.push(typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf-8'));
            return true;
        };

        try {
            // First install — populates the dir.
            await executeInstall('demo', ['codex'], {
                marketplacePath,
                global: true,
                dryRun: false,
                verbose: true,
            });
            // Second install — re-run; unchanged skills still count.
            await executeInstall('demo', ['codex'], {
                marketplacePath,
                global: true,
                dryRun: false,
                verbose: true,
            });
        } finally {
            process.stdout.write = origWrite;
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }

        const output = chunks.join('');
        // Both runs print "<target>: N skill(s) at <path>" — the count must be the same
        // (the actual on-disk count, not a diff that decays to 0 on the second run).
        const codexLines = output.match(/^\s*codex: \d+ skill\(s\) at .+$/gm) ?? [];
        expect(codexLines).toHaveLength(2);
        // And both lines must report the SAME count — the actual inventory, not a
        // transient diff. The fixture plugin-min ships 2 skills (demo-a, demo-b), but
        // after the first run + cleanup, we expect at least 2 (the two source skills
        // were adapted). Filter to digits and assert non-zero + equal.
        const counts = codexLines.map((line) => Number(line.match(/codex: (\d+)/)?.[1] ?? '0'));
        expect(counts[0]).toBeGreaterThan(0);
        expect(counts[1]).toBe(counts[0]);
    });
    // ─── Task 0081: magents/ (main-agent config) install scenarios ───
    // The plugin-min fixture ships one magent: my-agent/ (common AGENTS.md +
    // AGENTS.claude.md override). Multi-magent tests (AC6/AC8) add foo/ and
    // bar/ dynamically. These cover the eight acceptance scenarios in docs/tasks/0081.

    it('0081 AC1: plugin without magents installs normally (zero count, no extra files)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Strip the magents/ dir so this plugin has none
        rmSync(join(pluginDir, 'magents'), { recursive: true, force: true });
        const outRoot = join(tmpDir, 'ac1-out');

        await executeInstall('demo', ['pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        // No magent output files at the project root
        expect(existsSync(join(outRoot, 'AGENTS.md'))).toBe(false);
    });

    it('0156 AC4: several plugin personas without --magent list the choices and write nothing', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // A second persona under the PLUGIN tree (ADR-041) — the only discovery root.
        const second = join(pluginDir, 'magents', 'second-agent');
        mkdirSync(second, { recursive: true });
        writeFileSync(join(second, 'AGENTS.md'), '# second persona\n');
        const outRoot = join(tmpDir, 'ac4-out');
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
            captured.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
            return true;
        });

        await executeInstall('demo', ['pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });
        spy.mockRestore();

        // Exactly one non-verbose stdout line naming both bare names (prefix stripped).
        const lines = captured
            .join('')
            .split('\n')
            .filter((l) => l.includes('Magents:'));
        expect(lines).toEqual(['  Magents: my-agent, second-agent available — pass --magent <name> to install one']);
        // Nothing was written: the user must learn why no main-agent file appeared.
        expect(existsSync(join(outRoot, 'AGENTS.md'))).toBe(false);
        expect(existsSync(join(outRoot, 'CLAUDE.md'))).toBe(false);
    });

    it('0156 AC3 negative: a marketplace-root magents/ directory is not a discovery root', async () => {
        // ADR-041: persona packages are plugin-owned. A leftover root `magents/` next to the
        // plugins must NOT be staged, or `install sp` would overwrite AGENTS.md with a
        // persona the plugin never shipped.
        const { marketplacePath, pluginDir } = setupPluginDir();
        rmSync(join(pluginDir, 'magents'), { recursive: true, force: true });
        // marketplacePath is …/.claude-plugin/marketplace.json → root is two levels up
        const marketplaceRoot = join(marketplacePath, '..', '..');
        const bare = join(marketplaceRoot, 'magents', 'team-stark-children');
        mkdirSync(bare, { recursive: true });
        writeFileSync(join(bare, 'AGENTS.md'), '# bare marketplace persona\n');
        const outRoot = join(tmpDir, 'root-magent-negative-out');

        await executeInstall('demo', ['pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        expect(existsSync(join(outRoot, 'AGENTS.md'))).toBe(false);
    });

    it('0156 AC7: --list-magents prints one name<TAB>description line per package and writes nothing', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const second = join(pluginDir, 'magents', 'second-agent');
        mkdirSync(second, { recursive: true });
        writeFileSync(join(second, 'AGENTS.md'), '# second persona\n');
        writeFileSync(
            join(second, 'README.md'),
            '# second-agent\n\nA travel-planning persona.\n\nLonger detail that must not be printed.\n',
        );
        const outRoot = join(tmpDir, 'ac7-out');
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
            captured.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
            return true;
        });

        await executeInstall('demo', ['pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
            listMagents: true,
        });
        spy.mockRestore();

        const out = captured.join('');
        // `my-agent` ships no README, so its description cell is empty but the line still appears.
        expect(out).toContain('my-agent\t\n');
        expect(out).toContain('second-agent\tA travel-planning persona.\n');
        expect(out).not.toContain('Longer detail');
        // Nothing was staged or written.
        expect(existsSync(outRoot) && readdirSync(outRoot).length > 0).toBe(false);
    });

    it('0156 AC7: --list-magents says so when the plugin ships no persona', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        rmSync(join(pluginDir, 'magents'), { recursive: true, force: true });
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
            captured.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
            return true;
        });

        await executeInstall('demo', ['pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: join(tmpDir, 'ac7-empty-out'),
            listMagents: true,
        });
        spy.mockRestore();

        expect(captured.join('')).toContain("No magents in plugin 'demo'");
    });

    it('0156 AC5: personas coexist by install scope', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const second = join(pluginDir, 'magents', 'second-agent');
        mkdirSync(second, { recursive: true });
        writeFileSync(join(second, 'CLAUDE.md'), '@IDENTITY.md\n@SOUL.md\n');
        writeFileSync(join(second, 'IDENTITY.md'), '# Second identity\n');
        writeFileSync(join(second, 'SOUL.md'), '# Second soul\n');

        const fakeHome = join(tmpDir, 'ac5-home');
        const projectRoot = join(tmpDir, 'ac5-project');
        mkdirSync(fakeHome, { recursive: true });
        mkdirSync(projectRoot, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        try {
            await executeInstall(
                'demo',
                ['claude'],
                { marketplacePath, global: true, dryRun: false, verbose: false, magent: 'my-agent' },
                { runSkillWriter: async () => mockEmptySkillWriterResult(), runClaudeInstall: async () => {} },
            );
            const globalEntry = join(fakeHome, '.claude', 'CLAUDE.md');
            expect(existsSync(globalEntry)).toBe(true);
            const globalBytes = readFileSync(globalEntry, 'utf-8');
            expect(globalBytes).toContain('Claude-tuned');

            await executeInstall(
                'demo',
                ['claude'],
                {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: projectRoot,
                    magent: 'second-agent',
                },
                { runSkillWriter: async () => mockEmptySkillWriterResult(), runClaudeInstall: async () => {} },
            );
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }

        // The project scope carries B; the global scope still carries A, byte for byte.
        expect(readFileSync(join(projectRoot, 'CLAUDE.md'), 'utf-8')).toBe('# Second identity\n\n# Second soul\n');
        expect(readFileSync(join(fakeHome, '.claude', 'CLAUDE.md'), 'utf-8')).toContain('Claude-tuned');
    });

    it('0156 AC6: switching personas in one scope loads only the new persona', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const second = join(pluginDir, 'magents', 'second-agent');
        mkdirSync(second, { recursive: true });
        writeFileSync(join(second, 'CLAUDE.md'), '@IDENTITY.md\n@SOUL.md\n');
        writeFileSync(join(second, 'IDENTITY.md'), '# Second identity\n');
        writeFileSync(join(second, 'SOUL.md'), '# Second soul\n');
        const outRoot = join(tmpDir, 'ac6-out');
        const deps = { runSkillWriter: async () => mockEmptySkillWriterResult(), runClaudeInstall: async () => {} };

        await executeInstall(
            'demo',
            ['claude'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot, magent: 'my-agent' },
            deps,
        );
        expect(readFileSync(join(outRoot, 'CLAUDE.md'), 'utf-8')).toContain('Claude-tuned');

        await executeInstall(
            'demo',
            ['claude'],
            {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: outRoot,
                magent: 'second-agent',
            },
            deps,
        );

        // CLAUDE.md alone decides what loads: it is B's layers, flattened, with nothing beside it.
        expect(readFileSync(join(outRoot, 'CLAUDE.md'), 'utf-8')).toBe('# Second identity\n\n# Second soul\n');
        expect(existsSync(join(outRoot, 'IDENTITY.md'))).toBe(false);
    });

    it('0081 AC2: common AGENTS.md is selected as fallback for pi', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'ac2-out');

        await executeInstall('demo', ['pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        // The single magent (my-agent) auto-selects; pi consumes AGENTS.md as fallback.
        // Output filename is AGENTS.md for every non-claude target.
        const dest = join(outRoot, 'AGENTS.md');
        expect(existsSync(dest)).toBe(true);
        const body = readFileSync(dest, 'utf-8');
        // Common body identifies itself; the claude override must NOT have been picked.
        expect(body).toContain('Universal main-agent config');
        expect(body).not.toContain('Claude-tuned');
    });

    it('0081 AC3: target-specific override wins for claude (AGENTS.claude.md over AGENTS.md)', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'ac3-out');
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        // Dry-run + verbose: claude's native installer isn't invoked, but the magent
        // selection still runs and the verbose output records which source was chosen.
        await executeInstall('demo', ['claude'], {
            marketplacePath,
            global: false,
            dryRun: true,
            verbose: true,
            outputRoot: outRoot,
        });
        spy.mockRestore();

        const out = captured.join('');
        // The AGENTS.claude.md override was selected (not the common AGENTS.md) and
        // the destination is CLAUDE.md (claude's output filename policy).
        expect(out).toMatch(/claude: magent demo-my-agent → .*CLAUDE\.md \(from .*AGENTS\.claude\.md\)/);
        // Nothing written in dry-run
        expect(existsSync(join(outRoot, 'CLAUDE.md'))).toBe(false);
    });

    it('0081 AC4: claude special naming — CLAUDE.claude.md fixture also resolves', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Replace the override with the legacy CLAUDE.claude.md name to exercise
        // the claude candidate list's CLAUDE.claude.md entry.
        rmSync(join(pluginDir, 'magents', 'my-agent', 'AGENTS.claude.md'), { force: true });
        writeFileSync(join(pluginDir, 'magents', 'my-agent', 'CLAUDE.claude.md'), '# Legacy variant\n');
        const outRoot = join(tmpDir, 'ac4-out');
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        await executeInstall('demo', ['claude'], {
            marketplacePath,
            global: false,
            dryRun: true,
            verbose: true,
            outputRoot: outRoot,
        });
        spy.mockRestore();

        const out = captured.join('');
        expect(out).toMatch(/from .*CLAUDE\.claude\.md/);
    });

    it('0081 AC5: shimming rewrites plugin-scoped skill references in the installed magent', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'ac5-out');

        await executeInstall('demo', ['codex'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
        });

        // The fixture's AGENTS.md contains `demo:coder`. After shimming the
        // plugin-scoped reference must be rewritten to the local hyphen form.
        const body = readFileSync(join(outRoot, 'AGENTS.md'), 'utf-8');
        expect(body).not.toMatch(/demo:coder/);
    });

    it('0081 AC6: --magent <name> selects only the named magent (multi-magent plugin)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Add two more magents so the plugin has foo, bar, and my-agent
        mkdirSync(join(pluginDir, 'magents', 'foo'), { recursive: true });
        writeFileSync(join(pluginDir, 'magents', 'foo', 'AGENTS.md'), '# Foo magent\n');
        mkdirSync(join(pluginDir, 'magents', 'bar'), { recursive: true });
        writeFileSync(join(pluginDir, 'magents', 'bar', 'AGENTS.md'), '# Bar magent\n');
        const outRoot = join(tmpDir, 'ac6-out');

        await executeInstall('demo', ['codex'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: outRoot,
            magent: 'bar',
        });

        // Only bar's body should be present; foo and my-agent must NOT leak.
        const body = readFileSync(join(outRoot, 'AGENTS.md'), 'utf-8');
        expect(body).toContain('Bar magent');
        expect(body).not.toContain('Foo magent');
        expect(body).not.toContain('Universal main-agent config');
    });

    it('0081 AC6b: --magent <name> with an unknown name fails loudly rather than silently installing nothing', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'ac6b-out');

        await expect(
            executeInstall('demo', ['codex'], {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: outRoot,
                magent: 'nonexistent',
            }),
        ).rejects.toThrow(/Magent 'nonexistent' not found/);
    });

    it('0081 AC7: --dry-run --verbose shows selection decisions without writing files', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'ac7-out');
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        await executeInstall('demo', ['claude', 'pi'], {
            marketplacePath,
            global: false,
            dryRun: true,
            verbose: true,
            outputRoot: outRoot,
        });
        spy.mockRestore();

        const out = captured.join('');
        // Verbose output names the source file, target, and destination for each magent.
        expect(out).toMatch(/claude: magent .* → .*CLAUDE\.md/);
        expect(out).toMatch(/pi: magent .* → .*AGENTS\.md/);
        expect(out).toContain('[DRY-RUN] No files were written to install targets');
        // Nothing was actually written
        expect(existsSync(join(outRoot, 'CLAUDE.md'))).toBe(false);
        expect(existsSync(join(outRoot, 'AGENTS.md'))).toBe(false);
    });

    it('0156 AC4/0081 AC8: multiple magents without --magent selector skips and names the choices (no silent install)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Add two more magents so the plugin has foo, bar, and my-agent
        mkdirSync(join(pluginDir, 'magents', 'foo'), { recursive: true });
        writeFileSync(join(pluginDir, 'magents', 'foo', 'AGENTS.md'), '# Foo magent\n');
        mkdirSync(join(pluginDir, 'magents', 'bar'), { recursive: true });
        writeFileSync(join(pluginDir, 'magents', 'bar', 'AGENTS.md'), '# Bar magent\n');
        const outRoot = join(tmpDir, 'ac8-out');
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        await executeInstall('demo', ['codex'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: true,
            outputRoot: outRoot,
        });
        spy.mockRestore();

        // Plugin ships 3 magents; with no --magent, emission is skipped (no auto-pick on
        // ambiguity) and ONE non-verbose stdout line names the bare choices and the flag.
        const out = captured.join('');
        expect(out).toContain('  Magents: bar, foo, my-agent available — pass --magent <name> to install one');
        expect(existsSync(join(outRoot, 'AGENTS.md'))).toBe(false);
    });

    // ── Plugin-level scripts staging (task 0090) ──

    /** Minimal SkillWriterResult stub for tests that don't exercise writer output. */
    function mockEmptySkillWriterResult() {
        return {
            commandsCount: 0,
            commandsPaths: [] as string[],
            subagentsCount: 0,
            subagentsPaths: [] as string[],
            skillsCount: 0,
            skillsPaths: [] as string[],
            hooksCount: 0,
            hooksPaths: [] as string[],
        };
    }
    // ── Shared script-root stamp (task 0149 R1/R4) ──

    const STAMP_FILENAME = '.superskill-stamp.json';

    it('0149 AC1: project-scope install writes one stamp matching the target receipt and the staged bytes', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// stamped');

        const outRoot = join(tmpDir, 'out-stamp');
        mkdirSync(outRoot, { recursive: true });
        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: true, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult(), nowIso: '2026-09-27T01:02:03.000Z' },
        );
        spy.mockRestore();

        const scriptsDest = join(outRoot, '.agents', 'scripts', 'demo');
        const stamp = JSON.parse(readFileSync(join(scriptsDest, STAMP_FILENAME), 'utf-8'));
        const receipt = readInstallManifest(installManifestPath(outRoot, 'codex', 'demo'));

        expect(stamp.schemaVersion).toBe(1);
        expect(stamp.plugin).toBe('demo');
        expect(stamp.upstreamVersion).toBe(receipt.upstreamVersion);
        expect(stamp.marketplaceLocator).toBe(receipt.marketplaceLocator);
        expect(stamp.installedAt).toBe(receipt.installedAt);
        expect(stamp.installedAt).toBe('2026-09-27T01:02:03.000Z');
        expect(stamp.superskillVersion).toBe(cliVersion);
        // Hashes equal the staged bytes, not the upstream source bytes.
        expect(stamp.files).toEqual({
            'util/helper.js': computeContentHash(readFileSync(join(scriptsDest, 'util', 'helper.js'))),
        });
        // The stamp never hashes itself, and the reported script count stays the mapper's count.
        expect(Object.keys(stamp.files)).not.toContain(STAMP_FILENAME);
        expect(captured.join('')).toMatch(/Plugin scripts: staging 1 file\(s\)/);
        // The adjacent per-target receipt does include the finished stamp (intentional).
        expect(receipt.installed.files['.agents/scripts/demo/util/helper.js']).toBe(stamp.files['util/helper.js']);
        expect(receipt.installed.files['.agents/scripts/demo/.superskill-stamp.json']).toBe(
            computeContentHash(readFileSync(join(scriptsDest, STAMP_FILENAME))),
        );
    });

    it('0149 AC1: global-scope install with scripts writes the stamp under the global root', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// global stamp');

        const globalRoot = join(tmpDir, 'home-sandbox');
        mkdirSync(globalRoot, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', globalRoot);
        try {
            await executeInstall(
                'demo',
                ['codex'],
                { marketplacePath, global: true, dryRun: false, verbose: false, outputRoot: globalRoot },
                { runSkillWriter: async () => mockEmptySkillWriterResult(), nowIso: '2026-09-27T02:00:00.000Z' },
            );

            const stamp = JSON.parse(
                readFileSync(join(globalRoot, '.agents', 'scripts', 'demo', STAMP_FILENAME), 'utf-8'),
            );
            const receipt = readInstallManifest(installManifestPath(globalRoot, 'codex', 'demo'));
            expect(stamp.installedAt).toBe(receipt.installedAt);
            expect(stamp.upstreamVersion).toBe(receipt.upstreamVersion);
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
    });

    it('0149 AC1: --dry-run leaves any pre-existing stamp untouched', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// dry-run stamp');

        const outRoot = join(tmpDir, 'out-stamp-dry');
        const scriptsDest = join(outRoot, '.agents', 'scripts', 'demo');
        mkdirSync(scriptsDest, { recursive: true });
        const sentinel = '{"schemaVersion":1,"plugin":"demo","sentinel":true}';
        writeFileSync(join(scriptsDest, STAMP_FILENAME), sentinel);

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: true, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        expect(readFileSync(join(scriptsDest, STAMP_FILENAME), 'utf-8')).toBe(sentinel);
    });

    it('0149 AC1: no-scripts install writes no stamp', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'out-stamp-empty');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo', STAMP_FILENAME))).toBe(false);
    });

    it('0149 AC4: a source script at the reserved stamp path fails before the installed tree is deleted', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, STAMP_FILENAME), '{"schemaVersion":1,"source":"collision"}');
        writeFileSync(join(scriptsDir, 'keep.js'), '// keep');

        const outRoot = join(tmpDir, 'out-stamp-collision');
        const installedDest = join(outRoot, '.agents', 'scripts', 'demo');
        mkdirSync(installedDest, { recursive: true });
        writeFileSync(join(installedDest, 'installed.js'), '// previously installed');

        await expect(
            executeInstall(
                'demo',
                ['codex'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
                { runSkillWriter: async () => mockEmptySkillWriterResult() },
            ),
        ).rejects.toThrow(/reserved stamp path/);

        expect(readFileSync(join(installedDest, 'installed.js'), 'utf-8')).toBe('// previously installed');
    });

    it('stages plugin-level scripts/ to .agents/scripts/<plugin>/ on skill writer targets', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        // Add a scripts/ directory to the fixture
        const scriptsDir = join(pluginDir, 'scripts', 'anti-hallucination');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'validate.js'), '#!/usr/bin/env node\nconsole.log("validating");');
        writeFileSync(join(scriptsDir, 'check.sh'), '#!/usr/bin/env bash\necho "checking"');
        writeFileSync(join(pluginDir, 'scripts', 'hooks'), '#!/bin/sh\nexit 0');

        const outRoot = join(tmpDir, 'out');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        // Scripts staged at the shared agents root
        const scriptsDest = join(outRoot, '.agents', 'scripts', 'demo');
        expect(existsSync(join(scriptsDest, 'anti-hallucination', 'validate.js'))).toBe(true);
        expect(existsSync(join(scriptsDest, 'anti-hallucination', 'check.sh'))).toBe(true);
        expect(readFileSync(join(scriptsDest, 'hooks'), 'utf-8')).toBe('#!/bin/sh\nexit 0');
        // Content preserved
        expect(readFileSync(join(scriptsDest, 'anti-hallucination', 'check.sh'), 'utf-8')).toContain(
            '#!/usr/bin/env bash',
        );
    });

    it('preserves declared hook deadlines and receipts in a flattened Codex install', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const hooksDir = join(pluginDir, 'scripts', 'hooks');
        mkdirSync(hooksDir, { recursive: true });
        const timeouts = [5, 10, 15];
        for (const timeout of timeouts) {
            writeFileSync(join(hooksDir, `guard-${timeout}.mjs`), 'process.exit(0);');
        }
        writeFileSync(
            join(pluginDir, 'hooks.json'),
            JSON.stringify({
                hooks: {
                    PreToolUse: [
                        {
                            matcher: '*',
                            hooks: timeouts.map((timeout) => ({
                                type: 'command',
                                command: `superskill hook run demo guard-${timeout}`,
                                timeout,
                            })),
                        },
                    ],
                },
            }),
        );
        const outRoot = join(tmpDir, 'out-hook-deadlines');
        mkdirSync(outRoot, { recursive: true });
        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );
        const stagedRoot = join(outRoot, '.agents', 'scripts', 'demo');
        for (const timeout of timeouts) {
            const resolved = resolveHookScript('demo', `guard-${timeout}`, {}, { home: outRoot, cwd: outRoot });
            expect(resolved?.source).toBe('staged');
            expect(resolved?.root).toBe(stagedRoot);
            expect(hookScriptTimeoutMs(stagedRoot, 'demo', `guard-${timeout}`, {})).toBe(timeout * 1000 - 500);
        }
        const configHash = computeContentHash(readFileSync(join(stagedRoot, 'hooks', 'hooks.json')));
        const stamp = JSON.parse(readFileSync(join(stagedRoot, STAMP_FILENAME), 'utf-8'));
        expect(stamp.files['hooks/hooks.json']).toBe(configHash);
        const receipt = readInstallManifest(installManifestPath(outRoot, 'codex', 'demo'));
        expect(receipt.installed.files['.agents/scripts/demo/hooks/hooks.json']).toBe(configHash);
    });

    it('stages a plugin lib/ inside the plugin tree and leaves no shared scripts/lib', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        mkdirSync(join(pluginDir, 'scripts', 'hooks'), { recursive: true });
        writeFileSync(join(pluginDir, 'scripts', 'hooks', 'guard.ts'), "import { v } from '../../lib/policy';");
        mkdirSync(join(pluginDir, 'scripts', 'feature', 'tests'), { recursive: true });
        // Residual-proof negative: a climb that stays inside scripts/ must not move.
        writeFileSync(join(pluginDir, 'scripts', 'feature', 'tests', 'unit.test.ts'), "import { x } from '../helper';");
        mkdirSync(join(pluginDir, 'lib'), { recursive: true });
        writeFileSync(join(pluginDir, 'lib', 'policy.ts'), 'export const v = "fresh";');

        const outRoot = join(tmpDir, 'out-plugin-lib');
        // A stale shared lib from a pre-0.4 install must never be read or written again.
        const legacySharedLib = join(outRoot, '.agents', 'scripts', 'lib');
        mkdirSync(legacySharedLib, { recursive: true });
        writeFileSync(join(legacySharedLib, 'policy.ts'), 'export const v = "stale";');

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        const stagedLib = join(outRoot, '.agents', 'scripts', 'demo', 'lib', 'policy.ts');
        expect(readFileSync(stagedLib, 'utf-8')).toBe('export const v = "fresh";');
        expect(readFileSync(join(outRoot, '.agents', 'scripts', 'demo', 'hooks', 'guard.ts'), 'utf-8')).toBe(
            "import { v } from '../lib/policy';",
        );
        expect(
            readFileSync(join(outRoot, '.agents', 'scripts', 'demo', 'feature', 'tests', 'unit.test.ts'), 'utf-8'),
        ).toBe("import { x } from '../helper';");
        // Legacy directory untouched: flagged, never deleted.
        expect(readFileSync(join(legacySharedLib, 'policy.ts'), 'utf-8')).toBe('export const v = "stale";');
    });

    it('replaces the staged plugin tree wholesale so dropped lib files cannot survive', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        mkdirSync(join(pluginDir, 'scripts'), { recursive: true });
        writeFileSync(join(pluginDir, 'scripts', 'entry.mjs'), 'export const v = 1;');
        mkdirSync(join(pluginDir, 'lib'), { recursive: true });
        writeFileSync(join(pluginDir, 'lib', 'current.ts'), 'export const v = "current";');

        const outRoot = join(tmpDir, 'out-lib-replace');
        const stagedLib = join(outRoot, '.agents', 'scripts', 'demo', 'lib');
        mkdirSync(stagedLib, { recursive: true });
        writeFileSync(join(stagedLib, 'retired.generated.mjs'), '// dropped by a newer plugin version');

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        expect(existsSync(join(stagedLib, 'current.ts'))).toBe(true);
        expect(existsSync(join(stagedLib, 'retired.generated.mjs'))).toBe(false);
    });

    it('skips scripts staging when plugin has no scripts/ directory', async () => {
        const { marketplacePath } = setupPluginDir();
        const outRoot = join(tmpDir, 'out');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        // No scripts root created when plugin has no scripts/
        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo'))).toBe(false);
    });

    it('dry-run does not write scripts to disk', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// dry-run test');

        const outRoot = join(tmpDir, 'out');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: true, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        // dry-run: scripts are NOT written
        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo'))).toBe(false);
    });

    it('native-only install (claude) does not stage scripts to .agents/scripts/', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// native-only');

        const outRoot = join(tmpDir, 'out-native');
        mkdirSync(outRoot, { recursive: true });

        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        // dry-run: native installer not invoked; still proves shared-root stage is gated off
        await executeInstall('demo', ['claude'], {
            marketplacePath,
            global: false,
            dryRun: true,
            verbose: true,
            outputRoot: outRoot,
        });
        spy.mockRestore();

        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo'))).toBe(false);
        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo', STAMP_FILENAME))).toBe(false);
        expect(captured.join('')).toMatch(/native targets include scripts\/ via host plugin install/);
    });

    it('hermes target stages scripts to shared agents root', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// hermes stage');

        const outRoot = join(tmpDir, 'out-hermes');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['hermes'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );

        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo', 'util', 'helper.js'))).toBe(true);
        expect(readFileSync(join(outRoot, '.agents', 'scripts', 'demo', 'util', 'helper.js'), 'utf-8')).toBe(
            '// hermes stage',
        );
    });

    it('mixed native and skill writer install still stages scripts (shared root for writer targets)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// mixed');

        const outRoot = join(tmpDir, 'out-mixed');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['claude', 'codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            {
                runSkillWriter: async () => mockEmptySkillWriterResult(),
                runClaudeInstall: async () => {},
            },
        );

        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo', 'util', 'helper.js'))).toBe(true);
    });

    it('re-install refreshes only the plugin scripts subdir (verbose count)', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        const scriptsDir = join(pluginDir, 'scripts', 'util');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'helper.js'), '// v1');

        const outRoot = join(tmpDir, 'out-refresh');
        mkdirSync(outRoot, { recursive: true });
        // Stale sibling under another plugin must survive re-install of demo
        const otherPlugin = join(outRoot, '.agents', 'scripts', 'other');
        mkdirSync(otherPlugin, { recursive: true });
        writeFileSync(join(otherPlugin, 'keep.js'), '// keep');
        // Pre-existing demo tree with stale content
        const demoDest = join(outRoot, '.agents', 'scripts', 'demo', 'util');
        mkdirSync(demoDest, { recursive: true });
        writeFileSync(join(demoDest, 'helper.js'), '// stale');
        writeFileSync(join(demoDest, 'orphan.js'), '// should be removed on refresh');

        const captured: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            captured.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: true, outputRoot: outRoot },
            { runSkillWriter: async () => mockEmptySkillWriterResult() },
        );
        spy.mockRestore();

        expect(readFileSync(join(outRoot, '.agents', 'scripts', 'demo', 'util', 'helper.js'), 'utf-8')).toBe('// v1');
        expect(existsSync(join(outRoot, '.agents', 'scripts', 'demo', 'util', 'orphan.js'))).toBe(false);
        expect(readFileSync(join(otherPlugin, 'keep.js'), 'utf-8')).toBe('// keep');
        expect(captured.join('')).toMatch(/Plugin scripts: staging 1 file\(s\)/);
    });

    it('0174: rolls back --prune orphan deletions and shared scripts tree on late receipt failure', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        mkdirSync(join(pluginDir, 'scripts', 'util'), { recursive: true });
        writeFileSync(join(pluginDir, 'scripts', 'util', 'helper.js'), '// v2 script\n');

        const outRoot = join(tmpDir, 'out-prune-rollback');
        const orphanSkill = join(outRoot, '.agents', 'skills', 'demo-orphan', 'SKILL.md');
        mkdirSync(join(orphanSkill, '..'), { recursive: true });
        writeFileSync(orphanSkill, '# prior orphan skill\n');

        const priorScript = join(outRoot, '.agents', 'scripts', 'demo', 'util', 'helper.js');
        mkdirSync(join(priorScript, '..'), { recursive: true });
        writeFileSync(priorScript, '// v1 prior script\n');

        spyOn(process.stderr, 'write').mockImplementation(() => true);

        await expect(
            executeInstall(
                'demo',
                ['codex', 'opencode'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot, prune: true },
                {
                    writeInstallManifest: () => {
                        throw new Error('receipt boom after prune and scripts');
                    },
                },
            ),
        ).rejects.toThrow('receipt boom after prune and scripts');

        // Both the pruned orphan skill dir and prior scripts bytes must be restored verbatim.
        expect(existsSync(orphanSkill)).toBe(true);
        expect(readFileSync(orphanSkill, 'utf-8')).toBe('# prior orphan skill\n');
        expect(readFileSync(priorScript, 'utf-8')).toBe('// v1 prior script\n');
        expect(existsSync(join(outRoot, '.opencode', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        expect(existsSync(installManifestPath(outRoot, 'codex', 'demo'))).toBe(false);
    });

    it('0174: mixed local + native install reports partial outcome accurately and reconciles on retry', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        mkdirSync(join(pluginDir, 'rules'), { recursive: true });
        writeFileSync(join(pluginDir, 'rules', 'guard.md'), '# upstream guard\n');

        const outRoot = join(tmpDir, 'out-mixed-partial');
        const fakeHome = join(tmpDir, 'home-mixed-partial');
        mkdirSync(outRoot, { recursive: true });
        mkdirSync(fakeHome, { recursive: true });
        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        const realWrite = (await import('@gobing-ai/superskill-core')).writeInstallManifest;
        let claudeCalls = 0;
        const simClaude = async () => {
            claudeCalls += 1;
            const cacheFile = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
            mkdirSync(join(cacheFile, '..'), { recursive: true });
            writeFileSync(cacheFile, JSON.stringify({ call: claudeCalls }));
        };

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['codex', 'claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
                    {
                        runClaudeInstall: simClaude,
                        writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                            if (target === 'claude') throw new Error('claude manifest failed');
                            return realWrite(scopeRoot, target, plugin, manifest);
                        },
                    },
                ),
            ).rejects.toThrow(/claude manifest failed.*committed target\(s\): codex/i);

            // Codex committed cleanly; claude local rule rolled back; external claude cache stayed.
            expect(existsSync(installManifestPath(outRoot, 'codex', 'demo'))).toBe(true);
            expect(existsSync(join(outRoot, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
            expect(existsSync(join(outRoot, '.claude', 'rules', 'guard.md'))).toBe(false);
            expect(existsSync(installManifestPath(outRoot, 'claude', 'demo'))).toBe(false);
            expect(existsSync(join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json'))).toBe(
                true,
            );

            // Retry reconciles claude without calling simClaude a second time.
            await executeInstall(
                'demo',
                ['codex', 'claude'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
                { runClaudeInstall: simClaude },
            );
            expect(claudeCalls).toBe(1);
            expect(existsSync(join(outRoot, '.claude', 'rules', 'guard.md'))).toBe(true);
            expect(existsSync(installManifestPath(outRoot, 'claude', 'demo'))).toBe(true);
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
    });

    it('0174: global-mode install with distinct scopeRoot and homeRoot rolls back home-rooted rules and legacy retirement', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        mkdirSync(join(pluginDir, 'rules'), { recursive: true });
        writeFileSync(join(pluginDir, 'rules', 'guard.md'), '# global guard v2\n');

        const scopeRoot = join(tmpDir, 'scope-distinct');
        const fakeHome = join(tmpDir, 'home-distinct');
        mkdirSync(scopeRoot, { recursive: true });
        const priorHomeRule = join(fakeHome, '.gemini', 'antigravity-cli', 'rules', 'guard.md');
        mkdirSync(join(priorHomeRule, '..'), { recursive: true });
        writeFileSync(priorHomeRule, '# operator global guard\n');
        const legacyDoubled = join(fakeHome, '.gemini', 'antigravity-cli', '.agents', 'rules', 'guard.md');
        mkdirSync(join(legacyDoubled, '..'), { recursive: true });
        writeFileSync(legacyDoubled, '# global guard v2\n');

        const origHomeDir = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', fakeHome);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['antigravity-cli'],
                    { marketplacePath, global: true, dryRun: false, verbose: false, outputRoot: scopeRoot },
                    {
                        writeInstallManifest: () => {
                            throw new Error('global receipt failure');
                        },
                    },
                ),
            ).rejects.toThrow('global receipt failure');

            // Both the pre-existing home-rooted rule and retired legacy doubled rule are restored.
            expect(readFileSync(priorHomeRule, 'utf-8')).toBe('# operator global guard\n');
            expect(existsSync(legacyDoubled)).toBe(true);
            expect(readFileSync(legacyDoubled, 'utf-8')).toBe('# global guard v2\n');
        } finally {
            if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', origHomeDir);
        }
    });

    it('0174: rolls back hermes skills/hooks and pi native hooks/agents on late receipt failure', async () => {
        const { marketplacePath, pluginDir } = setupPluginDir();
        writeFileSync(
            join(pluginDir, 'hooks.json'),
            JSON.stringify({
                hooks: {
                    PreToolUse: [
                        { matcher: 'Bash', hooks: [{ type: 'command', command: 'superskill hook run demo check' }] },
                    ],
                },
            }),
        );
        const outRoot = join(tmpDir, 'out-hermes-pi');
        mkdirSync(outRoot, { recursive: true });
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        await expect(
            executeInstall(
                'demo',
                ['hermes', 'pi'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: outRoot },
                {
                    writeInstallManifest: () => {
                        throw new Error('hermes-pi receipt failed');
                    },
                },
            ),
        ).rejects.toThrow('hermes-pi receipt failed');

        expect(existsSync(join(outRoot, '.hermes', 'hooks.json'))).toBe(false);
        expect(existsSync(join(outRoot, '.hermes', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        expect(existsSync(join(outRoot, '.pi', 'agent', 'agents', 'demo-coder.md'))).toBe(false);
        expect(existsSync(join(outRoot, '.pi', 'extensions', 'superskill-demo-check.ts'))).toBe(false);
    });

    it('0178: emits pstack resource closure on codex + opencode, preserves native claude control, and reports unsupported host capabilities', async () => {
        const workDir = mkdtempSync(join(tmpdir(), 'superskill-pstack-int-'));
        try {
            const marketplacePath = join(workDir, 'pstack-mp');
            const pluginDir = join(marketplacePath, 'plugins', 'pstack');
            const potetoDir = join(pluginDir, 'skills', 'poteto-mode');
            const noProseDir = join(pluginDir, 'skills', 'no-prose');
            mkdirSync(join(potetoDir, 'playbooks'), { recursive: true });
            mkdirSync(join(potetoDir, 'scripts'), { recursive: true });
            mkdirSync(noProseDir, { recursive: true });
            mkdirSync(join(marketplacePath, '.claude-plugin'), { recursive: true });

            writeFileSync(
                join(marketplacePath, '.claude-plugin', 'marketplace.json'),
                JSON.stringify({ name: 'pstack-mp', plugins: [{ name: 'pstack', source: './plugins/pstack' }] }),
            );
            writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'pstack', version: '0.15.51' }));
            writeFileSync(
                join(potetoDir, 'SKILL.md'),
                '---\nname: poteto-mode\ndescription: Rigorous workflow\ndisable-model-invocation: true\nrequires:\n  - subagents\n  - cli:bun\n  - cli:missing-cli-probe\n---\n\n' +
                    'Read [Worker](worker.md) and [Eval](playbooks/eval.md).\n',
            );
            writeFileSync(join(potetoDir, 'worker.md'), 'Worker rules.\n');
            writeFileSync(join(potetoDir, 'playbooks', 'eval.md'), '# Eval playbook\n');
            writeFileSync(join(potetoDir, 'scripts', 'worktree-audit.sh'), '#!/usr/bin/env sh\necho ok\n');
            writeFileSync(
                join(noProseDir, 'SKILL.md'),
                '---\nname: no-prose\ndescription: Minimal prose\n---\n\n' +
                    'Follow [Eval](../poteto-mode/playbooks/eval.md) and [Worker](../poteto-mode/worker.md).\n',
            );

            const outRoot = join(workDir, 'out-pstack');
            mkdirSync(outRoot, { recursive: true });
            const stdoutChunks: string[] = [];
            const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
                stdoutChunks.push(String(chunk));
                return true;
            });

            try {
                await executeInstall('pstack', ['codex', 'opencode'], {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: outRoot,
                });
            } finally {
                stdoutSpy.mockRestore();
            }

            const output = stdoutChunks.join('');
            // Unsupported host capability diagnostics reported before writes
            expect(output).toContain('pstack-poteto-mode → codex');
            expect(output).toContain('disable-model-invocation');
            expect(output).toContain('pstack-poteto-mode → opencode');
            expect(output).toContain('subagents');
            expect(output).not.toContain('cli:bun');
            expect(output).toContain('cli:missing-cli-probe');
            expect(output).toContain('not found on PATH');

            // Two supported targets receive full resource closure + rewritten sibling links
            for (const base of [join(outRoot, '.agents', 'skills'), join(outRoot, '.opencode', 'skills')]) {
                expect(existsSync(join(base, 'pstack-poteto-mode', 'worker.md'))).toBe(true);
                expect(existsSync(join(base, 'pstack-poteto-mode', 'playbooks', 'eval.md'))).toBe(true);
                const noProseContent = readFileSync(join(base, 'pstack-no-prose', 'SKILL.md'), 'utf-8');
                expect(noProseContent).toContain('../pstack-poteto-mode/playbooks/eval.md');
                expect(noProseContent).toContain('../pstack-poteto-mode/worker.md');

                const valPoteto = await validate('skill', join(base, 'pstack-poteto-mode', 'SKILL.md'), {
                    layoutPolicy: 'portable',
                });
                expect(valPoteto.valid).toBe(true);
                expect(valPoteto.findings.filter((f) => f.field === '_links')).toHaveLength(0);

                const valNoProse = await validate('skill', join(base, 'pstack-no-prose', 'SKILL.md'), {
                    layoutPolicy: 'portable',
                });
                expect(valNoProse.valid).toBe(true);
                expect(valNoProse.findings.filter((f) => f.field === '_links')).toHaveLength(0);
            }

            // Native claude control preserves original package metadata including disable-model-invocation: true
            const claudeHome = join(workDir, 'claude-home');
            mkdirSync(claudeHome, { recursive: true });
            const origHomeDir = getEnvVar('HOME_DIR');
            setEnvVar('HOME_DIR', claudeHome);
            try {
                spyOn(process.stdout, 'write').mockImplementation(() => true);
                let capturedPlugin = '';
                let capturedMarketplace = '';
                await executeInstall(
                    'pstack',
                    ['claude'],
                    { marketplacePath, global: true, dryRun: false, verbose: false },
                    {
                        runClaudeInstall: async (_registration, marketplaceName, pluginName) => {
                            capturedPlugin = pluginName;
                            capturedMarketplace = marketplaceName;
                            const cachedPoteto = join(
                                claudeHome,
                                '.claude',
                                'plugins',
                                'cache',
                                marketplaceName,
                                pluginName,
                                '0.15.51',
                                'skills',
                                'poteto-mode',
                            );
                            mkdirSync(join(cachedPoteto, 'playbooks'), { recursive: true });
                            writeFileSync(join(cachedPoteto, 'SKILL.md'), readFileSync(join(potetoDir, 'SKILL.md')));
                            writeFileSync(join(cachedPoteto, 'worker.md'), readFileSync(join(potetoDir, 'worker.md')));
                            writeFileSync(
                                join(cachedPoteto, 'playbooks', 'eval.md'),
                                readFileSync(join(potetoDir, 'playbooks', 'eval.md')),
                            );
                        },
                    },
                );
                expect(capturedPlugin).toBe('pstack');
                expect(capturedMarketplace).toBe('pstack-mp');
                const cachedSkill = join(
                    claudeHome,
                    '.claude',
                    'plugins',
                    'cache',
                    'pstack-mp',
                    'pstack',
                    '0.15.51',
                    'skills',
                    'poteto-mode',
                    'SKILL.md',
                );
                const nativeMeta = parseFrontmatter(readFileSync(cachedSkill, 'utf-8')).data;
                expect(nativeMeta['disable-model-invocation']).toBe(true);
            } finally {
                if (origHomeDir === undefined) removeEnvVar('HOME_DIR');
                else setEnvVar('HOME_DIR', origHomeDir);
            }
        } finally {
            rmSync(workDir, { recursive: true, force: true });
        }
    });
});
