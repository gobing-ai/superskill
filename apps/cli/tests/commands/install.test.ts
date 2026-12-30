import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as nodeFs from 'node:fs';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVar, removeEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import type { ProcessExecutor, ProcessOptions } from '@gobing-ai/ts-runtime';
import { Command } from 'commander';
import {
    copyDirectory,
    executeInstall,
    isRemoteMarketplaceLocator,
    marketplaceCacheRoot,
    parseRemoteMarketplaceLocator,
    parseTargets,
    registerInstall,
    requireHostCli,
    resolveHostCli,
    resolveInstalledPackageRoot,
    resolvePluginRoot,
    resolveRemoteMarketplace,
    runCheckedCommand,
} from '../../src/commands/install';
import { cliVersion } from '../../src/version';

const originalCwd = process.cwd();
const savedHomeDir = getEnvVar('HOME_DIR');
const savedBunInstall = getEnvVar('BUN_INSTALL');
let tempDir: string | undefined;
let fileLevelHome: string | undefined;
// ADR-034 amendment: the local-npm rung must never see the developer machine's real
// global packages (@gobing-ai/superskill IS globally installed here) — pin an empty
// BUN_INSTALL for every test.
let moduleBunInstall = '';

function createTempWorkspace(): string {
    tempDir = mkdtempSync(join(tmpdir(), 'superskill-install-test-'));
    process.chdir(tempDir);
    return tempDir;
}

function seedFile(root: string, ...parts: string[]): void {
    const dest = join(root, ...parts);
    mkdirSync(join(dest, '..'), { recursive: true });
    writeFileSync(dest, 'seed\n');
}

function createPlugin(root: string, pluginName = 'demo'): string {
    const pluginRoot = join(root, 'plugins', pluginName);
    mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
    mkdirSync(join(pluginRoot, 'commands'), { recursive: true });
    mkdirSync(join(pluginRoot, 'agents'), { recursive: true });
    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: pluginName }));
    writeFileSync(join(pluginRoot, 'skills', 'a.md'), '---\nname: a\ndescription: Skill a\n---\n# skill a\n');
    return pluginRoot;
}

// Task 0144: every case runs against a fresh file-level home — the non-dryRun claude dispatch
// rmSyncs <home>/.claude/plugins/cache/<marketplace> (install.ts:754), and this file's
// marketplace-metadata cases run it without their own HOME_DIR override.
beforeEach(() => {
    fileLevelHome = mkdtempSync(join(tmpdir(), 'superskill-install-test-home-'));
    setEnvVar('HOME_DIR', fileLevelHome);
    moduleBunInstall = mkdtempSync(join(tmpdir(), 'superskill-install-test-bun-'));
    setEnvVar('BUN_INSTALL', moduleBunInstall);
});

afterEach(() => {
    process.chdir(originalCwd);
    if (savedHomeDir === undefined) removeEnvVar('HOME_DIR');
    else setEnvVar('HOME_DIR', savedHomeDir);
    if (savedBunInstall === undefined) removeEnvVar('BUN_INSTALL');
    else setEnvVar('BUN_INSTALL', savedBunInstall);
    if (moduleBunInstall) {
        rmSync(moduleBunInstall, { recursive: true, force: true });
        moduleBunInstall = '';
    }
    if (tempDir) {
        rmSync(tempDir, { recursive: true, force: true });
        tempDir = undefined;
    }
    if (fileLevelHome) {
        rmSync(fileLevelHome, { recursive: true, force: true });
        fileLevelHome = undefined;
    }
});

describe('registerInstall', () => {
    it('registers an install command on a Commander program', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        expect(cmd).toBeDefined();
        expect(cmd?.description()).toContain('Install');
    });

    it('install command has <plugin> argument', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        expect(cmd?.registeredArguments.some((a) => a.name() === 'plugin')).toBe(true);
    });

    it('install command has expected options', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        const optionNames = cmd?.options.map((o) => o.long) ?? [];
        expect(optionNames).toContain('--marketplace');
        expect(optionNames).toContain('--targets');
        expect(optionNames).toContain('--no-global');
        expect(optionNames).toContain('--dry-run');
        expect(optionNames).toContain('--verbose');
        expect(optionNames).toContain('--magent');
        expect(optionNames).toContain('--marketplace-source');
    });

    it('install command option --no-global allows project-level install', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        const globalOpt = cmd?.options.find((o) => o.long === '--no-global');
        expect(globalOpt).toBeDefined();
    });

    it('parses --no-global to global=false', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);

        const program = new Command();
        program.exitOverride();
        registerInstall(program);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await program.parseAsync(['node', 'superskill', 'install', 'demo', '--no-global', '--dry-run']);

        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        // --no-global means project-level install → dry-run still works
        expect(output).toContain('[DRY-RUN] No files were written to install targets');
        stdout.mockRestore();
    });
    it('install command option --dry-run defaults to false', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        const dryRunOpt = cmd?.options.find((o) => o.long === '--dry-run');
        expect(dryRunOpt?.defaultValue).toBe(false);
    });

    it('install command option --verbose defaults to false', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        const verboseOpt = cmd?.options.find((o) => o.long === '--verbose');
        expect(verboseOpt?.defaultValue).toBe(false);
    });

    it('executes the install action with parsed targets in dry-run mode', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);

        const program = new Command();
        program.exitOverride();
        registerInstall(program);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await program.parseAsync([
            'node',
            'superskill',
            'install',
            'demo',
            '--targets',
            'hermes,omp',
            '--no-global',
            '--dry-run',
        ]);

        expect(stdout).toHaveBeenCalled();
        expect(stdout.mock.calls.map((call) => String(call[0])).join('')).toContain(
            '[DRY-RUN] No files were written to install targets',
        );
        stdout.mockRestore();
    });

    it('uses JSONC plugin path, targets, and features as install defaults', async () => {
        const workspace = createTempWorkspace();
        const configuredRoot = join(workspace, 'configured-plugin');
        mkdirSync(join(configuredRoot, 'skills'), { recursive: true });
        mkdirSync(join(configuredRoot, 'commands'), { recursive: true });
        writeFileSync(join(configuredRoot, 'skills', 'a.md'), '---\nname: a\n---\n# A\n');
        writeFileSync(join(configuredRoot, 'commands', 'run.md'), '# Run\n');
        writeFileSync(
            join(workspace, 'superskill.jsonc'),
            `{
                // Defaults consumed by install
                "version": 1,
                "plugins": [{ "name": "demo", "path": "./configured-plugin" }],
                "targets": ["codex",],
                "features": ["commands",],
            }`,
        );
        const program = new Command();
        program.exitOverride();
        registerInstall(program);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await program.parseAsync(['node', 'superskill', 'install', 'demo', '--no-global', '--dry-run', '--verbose']);
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Plugin root: ');
        expect(output).toContain('/configured-plugin');
        expect(output).toContain('Skills: 0, Commands: 1, Subagents: 0');
        expect(output).toContain('Running skill writer for codex');
        stdout.mockRestore();
    });

    it('lets explicit --targets override configured target defaults', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);
        writeFileSync(
            join(workspace, 'superskill.jsonc'),
            JSON.stringify({ version: 1, targets: ['codex'], features: ['skills'] }),
        );
        const program = new Command();
        program.exitOverride();
        registerInstall(program);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await program.parseAsync([
            'node',
            'superskill',
            'install',
            'demo',
            '--targets',
            'pi',
            '--no-global',
            '--dry-run',
            '--verbose',
        ]);
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Running skill writer for pi');
        expect(output).not.toContain('Running skill writer for codex');
        stdout.mockRestore();
    });
});

describe('executeInstall', () => {
    it('fails loudly when partial feature filtering is requested for native plugin targets', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);

        await expect(
            executeInstall('demo', ['claude'], {
                global: false,
                dryRun: true,
                verbose: false,
                features: ['skills'],
            }),
        ).rejects.toThrow(/Feature filtering is not supported by native plugin targets/);
    });

    it('maps a fallback plugins/<name> plugin and performs a dry-run install', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall('demo', ['claude', 'hermes', 'omp'], {
            global: false,
            dryRun: true,
            verbose: true,
        });

        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Mapping plugin to .rulesync/ canonical layout');
        expect(output).toContain('Claude Code: registering marketplace and installing plugin');
        expect(output).toContain('Copying to Hermes');
        // OMP no longer copies skills — reads from ~/.agents/skills/ natively
        expect(output).not.toContain('Copying to omp');
        // Dry-run: verbose message shows but actual install skipped — matches claude pattern
        expect(output).toContain('OMP: registering marketplace and installing plugin');
        expect(output).not.toContain('OMP manifest: copied plugin.json');
        stdout.mockRestore();
    });

    // F2 (task 0127 R2): canonical staging is invocation-local (ephemeral temp parent) — the
    // cwd `.rulesync` directory is no longer an install artifact, on success or failure.
    it('leaves no .rulesync staging in the working directory after a dry-run install', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall('demo', ['claude'], { global: false, dryRun: true, verbose: false });

        expect(existsSync(join(workspace, '.rulesync'))).toBe(false);
        stdout.mockRestore();
    });

    it('removes staging when the skill writer fails mid-install', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        let stagedInputRoot = '';
        await expect(
            executeInstall(
                'demo',
                ['codex'],
                { global: false, dryRun: false, verbose: false },
                {
                    runSkillWriter: async (_targets, _features, inputRoot) => {
                        stagedInputRoot = inputRoot;
                        throw new Error('skill writer exploded');
                    },
                },
            ),
        ).rejects.toThrow('skill writer exploded');

        // Staging lived outside the workspace and is gone after the failure.
        expect(stagedInputRoot.startsWith(workspace)).toBe(false);
        expect(existsSync(join(workspace, '.rulesync'))).toBe(false);
        stdout.mockRestore();
    });

    it('isolates concurrent executeInstall staging at a shared-cwd barrier (F2, task 0127 AC3)', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'alpha');
        createPlugin(workspace, 'beta');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        const waiters: Array<() => void> = [];
        const captured: Array<{ plugin: string; root: string; skills: string[] }> = [];
        const hold = (plugin: string): Promise<void> => {
            const seen = new Set(captured.map((row) => row.plugin));
            seen.add(plugin);
            if (seen.has('alpha') && seen.has('beta')) {
                for (const resume of waiters) resume();
                return Promise.resolve();
            }
            return new Promise((resolve) => {
                waiters.push(resolve);
            });
        };
        const emptySkillWriterResult = {
            rulesCount: 0,
            rulesPaths: [] as string[],
            ignoreCount: 0,
            ignorePaths: [] as string[],
            mcpCount: 0,
            mcpPaths: [] as string[],
            commandsCount: 0,
            commandsPaths: [] as string[],
            subagentsCount: 0,
            subagentsPaths: [] as string[],
            skillsCount: 0,
            skillsPaths: [] as string[],
            hooksCount: 0,
            hooksPaths: [] as string[],
            permissionsCount: 0,
            permissionsPaths: [] as string[],
            skills: [],
            hasDiff: false,
        };

        const inspect = (plugin: string) => async (_targets: unknown, _features: unknown, inputRoot: string) => {
            const skillsDir = join(inputRoot, '.rulesync', 'skills');
            const skills = existsSync(skillsDir) ? readdirSync(skillsDir) : [];
            if (!captured.some((row) => row.plugin === plugin)) {
                captured.push({ plugin, root: inputRoot, skills });
            }
            await hold(plugin);
            return emptySkillWriterResult;
        };

        await Promise.all([
            executeInstall(
                'alpha',
                ['codex'],
                { global: false, dryRun: true, verbose: false },
                { runSkillWriter: inspect('alpha') },
            ),
            executeInstall(
                'beta',
                ['codex'],
                { global: false, dryRun: true, verbose: false },
                { runSkillWriter: inspect('beta') },
            ),
        ]);

        expect(captured).toHaveLength(2);
        const alpha = captured.find((row) => row.plugin === 'alpha');
        const beta = captured.find((row) => row.plugin === 'beta');
        expect(alpha).toBeDefined();
        expect(beta).toBeDefined();
        expect(alpha?.root).not.toBe(beta?.root);
        expect(alpha?.skills).toContain('alpha-a');
        expect(alpha?.skills).not.toContain('beta-a');
        expect(beta?.skills).toContain('beta-a');
        expect(beta?.skills).not.toContain('alpha-a');
        expect(existsSync(alpha?.root ?? '')).toBe(false);
        expect(existsSync(beta?.root ?? '')).toBe(false);
        expect(existsSync(join(workspace, '.rulesync'))).toBe(false);
        stdout.mockRestore();
    });

    it('resolves a marketplace plugin and runs rulesync for supported targets', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'market');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({
                plugins: [{ name: 'market', source: './plugins/market' }],
            }),
        );
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'market',
            ['codex'],
            {
                marketplacePath: join(workspace, '.claude-plugin'),
                global: false,
                dryRun: true,
                verbose: true,
            },
            {
                runSkillWriter: async () => ({
                    rulesCount: 0,
                    rulesPaths: [],
                    ignoreCount: 0,
                    ignorePaths: [],
                    mcpCount: 0,
                    mcpPaths: [],
                    commandsCount: 1,
                    commandsPaths: ['commands/market-run.md'],
                    subagentsCount: 1,
                    subagentsPaths: ['subagents/market-coder.md'],
                    skillsCount: 1,
                    skillsPaths: ['skills/market-a/SKILL.md'],
                    hooksCount: 0,
                    hooksPaths: [],
                    permissionsCount: 0,
                    permissionsPaths: [],
                    skills: [],
                    hasDiff: false,
                }),
            },
        );

        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Plugin root:');
        expect(output).toContain('Running skill writer for codex');
        expect(output).toContain('Skills written: 1, Commands: 1, Subagents: 1, Hooks: 0');
        expect(output).toContain('[DRY-RUN] No files were written to install targets');
        stdout.mockRestore();
    });

    it('installs omp natively via marketplace add + plugin install (task 0073)', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'm2');
        seedFile(workspace, '.omp', 'plugins', 'm2', 'plugin.json');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        let skillWriterTargets: string[] = [];
        let ompInstallArgs: string[] = [];
        await executeInstall(
            'm2',
            ['omp'],
            {
                global: false,
                dryRun: false,
                verbose: true,
            },
            {
                runSkillWriter: async (targets) => {
                    skillWriterTargets = [...targets];
                    return {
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
                        skillsCount: 1,
                        skillsPaths: ['skills/m2-a/SKILL.md'],
                        hooksCount: 0,
                        hooksPaths: [],
                        permissionsCount: 0,
                        permissionsPaths: [],
                        skills: [],
                        hasDiff: false,
                    };
                },
                runOmpInstall: async (registration, marketplaceName, plugin, _global) => {
                    ompInstallArgs = [registration.source, marketplaceName, plugin, String(_global)];
                },
            },
        );

        // omp is NOT passed to rulesync — it's installed natively now
        expect(skillWriterTargets).not.toContain('omp');
        // pi is NOT auto-added as a surrogate anymore
        expect(skillWriterTargets).not.toContain('pi');
        // runOmpInstall was called with the right marketplace + plugin args
        expect(ompInstallArgs[1]).toBe('superskill');
        expect(ompInstallArgs[2]).toBe('m2');
        // verbose output shows native install message
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('OMP: registering marketplace and installing plugin');
        stdout.mockRestore();
    });

    it('runs rulesync for opencode when hermes is requested without opencode (M2 regression)', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'm2b');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        let skillWriterTargets: string[] = [];
        await executeInstall(
            'm2b',
            ['hermes'],
            {
                global: false,
                dryRun: true,
                verbose: true,
            },
            {
                runSkillWriter: async (targets) => {
                    skillWriterTargets = [...targets];
                    return {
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
                        skillsCount: 1,
                        skillsPaths: ['skills/m2b-a/SKILL.md'],
                        hooksCount: 0,
                        hooksPaths: [],
                        permissionsCount: 0,
                        permissionsPaths: [],
                        skills: [],
                        hasDiff: false,
                    };
                },
            },
        );

        // opencode should be included in rulesync targets because hermes was requested
        expect(skillWriterTargets).toContain('opencode');
        // hermes itself should NOT be passed to rulesync
        expect(skillWriterTargets).not.toContain('hermes');
        stdout.mockRestore();
    });

    it('throws a useful error when the plugin cannot be resolved', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'available');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({
                plugins: [{ name: 'available', source: './plugins/available' }],
            }),
        );

        await expect(
            executeInstall('missing', ['hermes'], {
                marketplacePath: join(workspace, '.claude-plugin'),
                global: false,
                dryRun: true,
                verbose: false,
            }),
        ).rejects.toThrow("Plugin 'missing' not found. Available: available");
    });

    it('calls runClaudeInstall with marketplace metadata for non-dry-run claude target', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'market');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({
                name: 'test-marketplace',
                plugins: [{ name: 'market', source: './plugins/market' }],
            }),
        );

        // volCapturedArgs is mutated in the runClaudeInstall callback, so
        // TypeScript can't narrow its type through control flow. Use a
        // volatile wrapper that the callback mutates, then unwrap for checks.
        const volArg: { args: { source: string; name: string; plugin: string } | null } = { args: null };
        process.chdir(workspace);
        seedFile(workspace, '.claude', 'plugins', 'cache', 'test-marketplace', 'market', 'plugin.json');

        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'market',
            ['claude'],
            { marketplacePath: join(workspace, '.claude-plugin'), global: false, dryRun: false, verbose: false },
            {
                runClaudeInstall: async (registration, name, plugin) => {
                    volArg.args = { source: registration.source, name, plugin };
                },
            },
        );

        const args = volArg.args;
        expect(args).not.toBeNull();
        // guard after .not.toBeNull() since TS can't track the assertion
        if (!args) throw new Error('expected captured args to be non-null');
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(args.plugin).toBe('market');
        expect(args.name).toBe('test-marketplace');
        expect(args.source).toBe(workspace);
        expect(output).toContain("Installed 'market' to 1 target(s).");
    });

    it('passes gobing-ai slug to runClaudeInstall when --marketplace-source github and name is known', async () => {
        // R8/AC3: github mode must register owner/repo, not the local marketplaceRoot.
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'cc');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'cc', source: './plugins/cc' }],
            }),
        );

        const volArg: { args: { source: string; mode: string; name: string; plugin: string } | null } = {
            args: null,
        };
        process.chdir(workspace);
        seedFile(workspace, '.claude', 'plugins', 'cache', 'superskill', 'cc', 'plugin.json');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        // T6/AC7: --marketplace-source is deprecated — warn on stderr, keep behavior.
        const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);

        await executeInstall(
            'cc',
            ['claude'],
            {
                marketplacePath: join(workspace, '.claude-plugin'),
                global: false,
                dryRun: false,
                verbose: false,
                marketplaceSource: 'github',
            },
            {
                runClaudeInstall: async (registration, name, plugin) => {
                    volArg.args = {
                        source: registration.source,
                        mode: registration.mode,
                        name,
                        plugin,
                    };
                },
            },
        );

        const warning = stderr.mock.calls.map((call) => String(call[0])).join('');
        expect(warning).toContain('--marketplace-source is deprecated');
        stderr.mockRestore();

        const args = volArg.args;
        expect(args).not.toBeNull();
        if (!args) throw new Error('expected captured args to be non-null');
        expect(args.plugin).toBe('cc');
        expect(args.name).toBe('superskill');
        expect(args.mode).toBe('github');
        expect(args.source).toBe('gobing-ai/superskill');
    });

    it('spawns claude marketplace add and install when using default runClaudeInstall', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'market');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({
                name: 'test-mkp',
                plugins: [{ name: 'market', source: './plugins/market' }],
            }),
        );
        const spawnCalls: { command: string; args: string[] }[] = [];
        const processExecutor: ProcessExecutor = {
            run: (options: ProcessOptions) => {
                const args = options.args ?? [];
                spawnCalls.push({ command: options.command, args });
                return Promise.resolve({
                    command: options.command,
                    args,
                    exitCode: 0,
                    stdout: '',
                    stderr: '',
                    durationMs: 0,
                });
            },
            runStreaming: () => {
                throw new Error('runStreaming is not used by install');
            },
        };

        spyOn(process.stdout, 'write').mockImplementation(() => true);

        process.chdir(workspace);
        seedFile(workspace, '.claude', 'plugins', 'cache', 'test-mkp', 'market', 'plugin.json');
        await executeInstall(
            'market',
            ['claude'],
            {
                marketplacePath: join(workspace, '.claude-plugin'),
                global: false,
                dryRun: false,
                verbose: false,
            },
            { processExecutor },
        );

        expect(spawnCalls.length).toBe(2);
        const c0 = spawnCalls[0];
        const c1 = spawnCalls[1];
        if (!c0 || !c1) throw new Error('expected 2 spawn calls');
        // Injected executor: it owns host-CLI resolution, so the bare name is spawned.
        expect(c0.command).toBe('claude');
        expect(c0.args[0]).toBe('plugin');
        expect(c0.args[1]).toBe('marketplace');
        expect(c0.args[2]).toBe('add');
        expect(c1.command).toBe(c0.command);
        expect(c1.args[0]).toBe('plugin');
        expect(c1.args[1]).toBe('install');
        expect(c1.args[2]).toBe('market@test-mkp');
        expect(c1.args.slice(3)).toEqual(['--scope', 'project']);
    });

    it('installs grok natively via marketplace add + path install (task 0078)', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'm-grok');
        seedFile(workspace, '.grok', 'm-grok', 'plugin.json');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        let skillWriterTargets: string[] = [];
        let grokInstallArgs: string[] = [];
        await executeInstall(
            'm-grok',
            ['grok'],
            {
                global: false,
                dryRun: false,
                verbose: true,
            },
            {
                runSkillWriter: async (targets) => {
                    skillWriterTargets = [...targets];
                    return {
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
                        skillsCount: 1,
                        skillsPaths: ['skills/m-grok-a/SKILL.md'],
                        hooksCount: 0,
                        hooksPaths: [],
                        permissionsCount: 0,
                        permissionsPaths: [],
                        skills: [],
                        hasDiff: false,
                    };
                },
                runGrokInstall: async (registration, marketplaceName, plugin, pluginRoot) => {
                    grokInstallArgs = [registration.source, marketplaceName, plugin, pluginRoot];
                },
            },
        );

        // grok is NOT passed to rulesync — native Claude-format plugin install only
        expect(skillWriterTargets).not.toContain('grok');
        expect(grokInstallArgs[1]).toBe('superskill');
        expect(grokInstallArgs[2]).toBe('m-grok');
        expect(grokInstallArgs[3]).toContain('plugins/m-grok');
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Grok: registering marketplace and installing plugin');
        // R4: no OMP dialect rewrite / hooks generation messaging for grok
        expect(output).not.toContain('OMP manifest');
        expect(output).not.toContain('translate');
        stdout.mockRestore();
    });

    it('dry-run grok echoes install intent without calling runGrokInstall', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'dry-grok');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        let called = false;
        await executeInstall(
            'dry-grok',
            ['grok'],
            { global: false, dryRun: true, verbose: true },
            {
                runGrokInstall: async () => {
                    called = true;
                },
            },
        );
        expect(called).toBe(false);
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Grok: registering marketplace and installing plugin');
        expect(output).toContain('[DRY-RUN] No files were written to install targets');
        stdout.mockRestore();
    });

    it('verbose dual-path warning when grok and a rulesync skill target share an install', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'dual');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        await executeInstall(
            'dual',
            ['grok', 'codex'],
            { global: false, dryRun: true, verbose: true },
            {
                runSkillWriter: async () => ({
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
                }),
                runGrokInstall: async () => {},
            },
        );
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).toContain('Warning: installing both grok');
        expect(output).toContain('/plugin:cmd');
        stdout.mockRestore();
    });
});

describe('parseTargets', () => {
    it('returns all targets when raw is undefined', () => {
        const result = parseTargets(undefined);
        expect(result).toHaveLength(9);
        expect(result).toContain('claude');
        expect(result).toContain('codex');
        expect(result).toContain('pi');
        expect(result).toContain('grok');
    });

    it('returns all targets when raw is "all"', () => {
        const result = parseTargets('all');
        expect(result).toHaveLength(9);
    });

    it('parses a single target', () => {
        const result = parseTargets('pi');
        expect(result).toEqual(['pi']);
    });

    it('parses a comma-separated list', () => {
        const result = parseTargets('codex,pi,opencode');
        expect(result).toEqual(['codex', 'pi', 'opencode']);
    });

    it('trims whitespace around targets', () => {
        const result = parseTargets(' codex , pi ');
        expect(result).toEqual(['codex', 'pi']);
    });

    it('filters empty comma-separated target segments', () => {
        expect(parseTargets(',codex,, pi,')).toEqual(['codex', 'pi']);
    });

    it('throws on unknown target', () => {
        expect(() => parseTargets('bogus')).toThrow('Unknown target');
    });

    it('throws when any target in a list is unknown', () => {
        expect(() => parseTargets('codex,bogus,pi')).toThrow('Unknown target');
    });

    it('works with antigravity targets', () => {
        const result = parseTargets('antigravity-cli,antigravity-ide');
        expect(result).toEqual(['antigravity-cli', 'antigravity-ide']);
    });

    it('works with hermes and omp', () => {
        const result = parseTargets('hermes,omp');
        expect(result).toEqual(['hermes', 'omp']);
    });

    it('works with grok', () => {
        expect(parseTargets('grok')).toEqual(['grok']);
        expect(parseTargets('claude,grok')).toEqual(['claude', 'grok']);
    });
});

describe('copyDirectory', () => {
    it('skips symbolic links instead of following or copying them', () => {
        const workspace = createTempWorkspace();
        const source = join(workspace, 'source');
        const destination = join(workspace, 'destination');
        mkdirSync(join(source, 'real'), { recursive: true });
        writeFileSync(join(source, 'real', 'file.txt'), 'real');
        symlinkSync(join(source, 'real'), join(source, 'linked-dir'));
        symlinkSync(join(source, 'real', 'file.txt'), join(source, 'linked-file'));

        copyDirectory(source, destination);

        expect(existsSync(join(destination, 'real', 'file.txt'))).toBe(true);
        expect(existsSync(join(destination, 'linked-dir'))).toBe(false);
        expect(existsSync(join(destination, 'linked-file'))).toBe(false);
    });
});

describe('resolvePluginRoot — marketplace name safety', () => {
    it('rejects a marketplace name that is not a single path segment', () => {
        // The name keys recursive cache deletes under $HOME; a hostile
        // `name: "../../.."` would resolve the delete target to $HOME itself.
        const root = createTempWorkspace();
        createPlugin(root, 'demo');
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(root, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: '../../..', plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );

        expect(() => resolvePluginRoot('demo')).toThrow('single path segment');
    });

    it('accepts a normal marketplace name', () => {
        const root = createTempWorkspace();
        createPlugin(root, 'demo');
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(root, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: 'my-marketplace', plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );

        const resolution = resolvePluginRoot('demo');
        expect(resolution.marketplaceName).toBe('my-marketplace');
    });

    it('gives an explicit marketplace path precedence over a configured plugin path', () => {
        const root = createTempWorkspace();
        const expected = createPlugin(root, 'demo');
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(root, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );

        const resolution = resolvePluginRoot('demo', join(root, '.claude-plugin'), join(root, 'missing-config-path'));
        expect(resolution.pluginRoot).toBe(expected);
    });
});

describe('resolvePluginRoot — plugin name safety', () => {
    it('rejects path-escaping plugin names before any FS resolution', () => {
        // join('plugins', '../decoy') normalizes to 'decoy' outside plugins/.
        // Without the segment guard, a sibling dir that looks like a plugin would
        // be returned as pluginRoot from the public resolvePluginRoot API.
        const root = createTempWorkspace();
        mkdirSync(join(root, 'decoy', 'skills'), { recursive: true });
        writeFileSync(join(root, 'decoy', 'skills', 'a.md'), '---\nname: a\n---\n');

        expect(() => resolvePluginRoot('../decoy')).toThrow('single path segment');
        expect(() => resolvePluginRoot('a/b')).toThrow('single path segment');
        expect(() => resolvePluginRoot('..')).toThrow('single path segment');
    });

    it('still resolves a normal plugins/<name> layout', () => {
        const root = createTempWorkspace();
        createPlugin(root, 'demo');
        const resolution = resolvePluginRoot('demo');
        expect(resolution.pluginRoot).toContain('plugins');
        expect(resolution.pluginRoot).toContain('demo');
    });

    it('resolves a configured direct plugin directory', () => {
        const root = createTempWorkspace();
        const pluginRoot = createPlugin(root, 'configured');
        const resolution = resolvePluginRoot('configured', undefined, pluginRoot);
        expect(resolution.pluginRoot).toBe(pluginRoot);
        expect(resolution.channel).toBe('marketplace');
        expect(resolution.marketplaceLocator).toBe(pluginRoot);
        expect(resolution.upstreamVersion).toBe(cliVersion);
    });
});

describe('resolvePluginRoot — install source metadata', () => {
    it('prefers the marketplace entry version over plugin.json', () => {
        const root = createTempWorkspace();
        const pluginRoot = createPlugin(root, 'demo');
        writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'demo', version: '0.1.0' }));
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        const marketplacePath = join(root, '.claude-plugin', 'marketplace.json');
        writeFileSync(
            marketplacePath,
            JSON.stringify({ plugins: [{ name: 'demo', source: './plugins/demo', version: '9.9.9' }] }),
        );

        const resolution = resolvePluginRoot('demo', marketplacePath);
        expect(resolution.channel).toBe('marketplace');
        expect(resolution.upstreamVersion).toBe('9.9.9');
        expect(resolution.marketplaceLocator).toBe(root);
    });

    it('falls back to plugin.json version when the marketplace entry has none', () => {
        const root = createTempWorkspace();
        const pluginRoot = createPlugin(root, 'demo');
        writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'demo', version: '3.1.4' }));
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(root, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );

        expect(resolvePluginRoot('demo').upstreamVersion).toBe('3.1.4');
    });

    it('falls back to cliVersion when plugin.json is missing or unparseable', () => {
        const root = createTempWorkspace();
        createPlugin(root, 'demo');
        writeFileSync(join(root, 'plugins', 'demo', 'plugin.json'), '{');
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(root, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );
        // Unparseable sibling is skipped; the valid .claude-plugin manifest still resolves.
        writeFileSync(join(root, 'marketplace.json'), '{not-json');

        expect(resolvePluginRoot('demo').upstreamVersion).toBe(cliVersion);
    });
});

describe('resolveInstalledPackageRoot — self-location fall-through (AC10)', () => {
    it('falls through silently for a virtual --compile root (/$bunfs) with no throw', () => {
        expect(resolveInstalledPackageRoot(['/$bunfs/root'])).toBeNull();
        expect(resolveInstalledPackageRoot(['/$bunfs/root', '/nonexistent/xyz'])).toBeNull();
    });

    it('returns an existing directory candidate', () => {
        const root = createTempWorkspace();
        expect(resolveInstalledPackageRoot([root])).toBe(root);
    });

    it('returns null when no candidate exists', () => {
        expect(resolveInstalledPackageRoot(['/nonexistent/definitely-not-here'])).toBeNull();
    });
});

describe('parseRemoteMarketplaceLocator + isRemoteMarketplaceLocator (R2 disambiguation)', () => {
    it('parses a plain GitHub URL', () => {
        expect(parseRemoteMarketplaceLocator('https://github.com/gobing-ai/superskill')).toEqual({
            owner: 'gobing-ai',
            repo: 'superskill',
            ref: 'HEAD',
        });
    });

    it('parses a /tree/<ref> URL and a /tree/<ref>/<subpath> URL', () => {
        expect(parseRemoteMarketplaceLocator('https://github.com/owner/repo/tree/main')).toEqual({
            owner: 'owner',
            repo: 'repo',
            ref: 'main',
        });
        expect(parseRemoteMarketplaceLocator('https://github.com/owner/repo/tree/main/.claude-plugin')).toEqual({
            owner: 'owner',
            repo: 'repo',
            ref: 'main',
            subdir: '.claude-plugin',
        });
    });

    it('parses owner/repo shorthand', () => {
        expect(parseRemoteMarketplaceLocator('gobing-ai/superskill')).toEqual({
            owner: 'gobing-ai',
            repo: 'superskill',
            ref: 'HEAD',
        });
    });

    it('returns null for non-GitHub input', () => {
        expect(parseRemoteMarketplaceLocator('not a locator')).toBeNull();
    });

    it('is local-first: an existing path wins, https/git@ always remote', () => {
        const root = createTempWorkspace();
        mkdirSync(join(root, 'some', 'dir'), { recursive: true });
        expect(isRemoteMarketplaceLocator('https://github.com/owner/repo')).toBe(true);
        expect(isRemoteMarketplaceLocator('git@github.com:owner/repo.git')).toBe(true);
        // Existing local dir with a slash stays local.
        expect(isRemoteMarketplaceLocator(join(root, 'some', 'dir'))).toBe(false);
        // Non-existent owner/repo shorthand → remote.
        expect(isRemoteMarketplaceLocator('nonexistent/owner-repo')).toBe(true);
        // Non-existent plain name (no slash) → not remote shorthand.
        expect(isRemoteMarketplaceLocator('no-slash-name')).toBe(false);
    });
});

describe('resolveRemoteMarketplace — freshness probe + cache contract (task 0145, R1-R4/R9/AC6)', () => {
    const savedHomeDir = getEnvVar('HOME_DIR');
    const savedGithubToken = getEnvVar('GITHUB_TOKEN');
    // Hermetic token acquisition: pin a token so the lazy `gh auth token` fallback in
    // resolveRemoteMarketplace never spawns a real subprocess during tests.
    setEnvVar('GITHUB_TOKEN', 'test-token-superskill');

    afterEach(() => {
        if (savedHomeDir === undefined) removeEnvVar('HOME_DIR');
        else setEnvVar('HOME_DIR', savedHomeDir);
        if (savedGithubToken === undefined) removeEnvVar('GITHUB_TOKEN');
        else setEnvVar('GITHUB_TOKEN', savedGithubToken);
    });

    // Deterministic fixture hashes: commit and tree SHAs differ and are valid 40-hex
    // (marker validation rejects the legacy "abc" tree fixtures).
    const COMMIT_A = '0123456789abcdef0123456789abcdef01234567';
    const TREE_A = 'fedcba9876543210fedcba9876543210fedcba98';
    const COMMIT_B = '1111222233334444555566667777888899990000';
    const TREE_B = 'aaaabbbbccccddddeeeeffff0000111122223333';

    /** Seed a manifest-bearing warm cache (optionally with body content) at `cacheRoot`. */
    function seedWarmCache(cacheRoot: string, skillBody = '# skill a\n'): void {
        mkdirSync(join(cacheRoot, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(cacheRoot, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: 'superskill', plugins: [{ name: 'cc', source: './plugins/cc' }] }),
        );
        mkdirSync(join(cacheRoot, 'plugins', 'cc', 'skills'), { recursive: true });
        writeFileSync(join(cacheRoot, 'plugins', 'cc', 'plugin.json'), JSON.stringify({ name: 'cc' }));
        writeFileSync(join(cacheRoot, 'plugins', 'cc', 'skills', 'a.md'), skillBody);
    }

    /** Write a cache-freshness marker; defaults describe the gobing-ai/superskill@HEAD identity at COMMIT_A. */
    function writeMarker(
        cacheRoot: string,
        overrides: {
            owner?: string;
            repo?: string;
            ref?: string;
            subdir?: string;
            commitSha?: string;
            treeSha?: string;
            materializedAt?: string;
        } = {},
    ): void {
        writeFileSync(
            join(cacheRoot, '.superskill-ref.json'),
            JSON.stringify({
                owner: 'gobing-ai',
                repo: 'superskill',
                ref: 'HEAD',
                subdir: '',
                commitSha: COMMIT_A,
                treeSha: TREE_A,
                materializedAt: '2026-09-19T00:00:00.000Z',
                ...overrides,
            }),
        );
    }

    function markerText(cacheRoot: string): string {
        return readFileSync(join(cacheRoot, '.superskill-ref.json'), 'utf-8');
    }

    /** Full repo fixture: commit probe + tree + raw downloads for the `cc` plugin. */
    function ccRepoFetch(
        opts: { commit: string; tree: string; skillBody: string } = {
            commit: COMMIT_A,
            tree: TREE_A,
            skillBody: '---\nname: a\ndescription: Skill a\n---\n# skill a\n',
        },
    ): typeof fetch {
        const tree = {
            sha: opts.tree,
            branch: opts.commit,
            tree: [
                { path: '.claude-plugin/marketplace.json', type: 'blob' as const, sha: 'm1' },
                { path: 'plugins/cc/plugin.json', type: 'blob' as const, sha: 'p1' },
                { path: 'plugins/cc/skills/a.md', type: 'blob' as const, sha: 's1' },
            ],
        };
        const contentByPath: Record<string, string> = {
            '.claude-plugin/marketplace.json': JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'cc', source: './plugins/cc' }],
            }),
            'plugins/cc/plugin.json': JSON.stringify({ name: 'cc' }),
            'plugins/cc/skills/a.md': opts.skillBody,
        };
        return (async (url: string) => {
            if (url.includes('/commits/')) return new Response(opts.commit, { status: 200 });
            if (url.includes('/git/trees/')) {
                return new Response(JSON.stringify(tree), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            for (const [path, content] of Object.entries(contentByPath)) {
                if (url.endsWith(`/${path}`)) return new Response(content, { status: 200 });
            }
            return new Response('not found', { status: 404 });
        }) as unknown as typeof fetch;
    }

    // AC1: a warm cache whose marker records the probed commit is reused byte-for-byte —
    // exactly one commit probe, zero tree/blob requests, and no writes of any kind.
    it('reuses warm bytes on a matching commit with exactly one probe, no tree/blob requests, and no writes (AC1)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot);
        writeMarker(cacheRoot);
        const manifestBefore = readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8');
        const markerBefore = markerText(cacheRoot);

        const urls: string[] = [];
        const result = await resolveRemoteMarketplace('gobing-ai/superskill', {
            fetchFn: (async (url: string) => {
                urls.push(url);
                return new Response(COMMIT_A, { status: 200 });
            }) as unknown as typeof fetch,
        });

        expect(result.root).toBe(cacheRoot);
        expect(result.resolvedRef).toBe(TREE_A);
        expect(urls).toEqual(['https://api.github.com/repos/gobing-ai/superskill/commits/HEAD']);
        // Bytes and the marker timestamp stay unchanged: a warm hit claims freshness
        // without touching the cache (R1).
        expect(readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8')).toBe(manifestBefore);
        expect(markerText(cacheRoot)).toBe(markerBefore);
    });

    // AC3 (tolerance): unknown marker fields never invalidate an otherwise-valid marker.
    it('tolerates unknown marker keys on an otherwise matching marker (AC3)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot);
        writeMarker(cacheRoot);
        writeFileSync(
            join(cacheRoot, '.superskill-ref.json'),
            JSON.stringify({
                ...JSON.parse(markerText(cacheRoot)),
                someFutureField: { nested: true },
            }),
        );

        const urls: string[] = [];
        const result = await resolveRemoteMarketplace('gobing-ai/superskill', {
            fetchFn: (async (url: string) => {
                urls.push(url);
                return new Response(COMMIT_A, { status: 200 });
            }) as unknown as typeof fetch,
        });

        expect(result.resolvedRef).toBe(TREE_A);
        expect(urls).toEqual(['https://api.github.com/repos/gobing-ai/superskill/commits/HEAD']);
    });

    it('fails a cold cache with an actionable error naming the fetch target and cache path', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');

        await expect(
            resolveRemoteMarketplace('gobing-ai/superskill', {
                fetchFn: (async () => {
                    throw new Error('offline');
                }) as unknown as typeof fetch,
            }),
        ).rejects.toThrow(/gobing-ai\/superskill/);
        await expect(
            resolveRemoteMarketplace('gobing-ai/superskill', {
                fetchFn: (async () => {
                    throw new Error('offline');
                }) as unknown as typeof fetch,
            }),
        ).rejects.toThrow(cacheRoot);
    });

    it('asserts every locator-derived cache path segment before any mkdir (AC6)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        await expect(resolveRemoteMarketplace('gobing-ai/..')).rejects.toThrow('single path segment');
        // `..` is URL-normalized away by the URL parser and never reaches a cache path segment.
        await expect(resolveRemoteMarketplace('https://github.com/../repo')).rejects.toThrow(
            'Unrecognized --marketplace locator',
        );
    });

    // AC2 end-to-end: both locator forms must resolve the `cc` plugin with its root materialized
    // inside the cache. The parsing/disambiguation tests above cover the halves; this covers the
    // composition (locator → probe → cold-cache materialize → resolvePluginRoot) that AC2 claims.
    it.each([
        ['GitHub URL', 'https://github.com/gobing-ai/superskill'],
        ['owner/repo shorthand', 'gobing-ai/superskill'],
    ])('resolves the cc plugin into the cache from a %s (AC2)', async (_label, locator) => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);

        const resolved = await resolveRemoteMarketplace(locator, {
            fetchFn: ccRepoFetch({
                commit: COMMIT_A,
                tree: TREE_A,
                skillBody: '---\nname: a\ndescription: Skill a\n---\n# skill a\n',
            }),
        });
        const cacheRoot = resolved.root;

        expect(cacheRoot).toBe(join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD'));
        expect(existsSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'))).toBe(true);
        expect(resolved.resolvedRef).toBe(TREE_A);

        // The materialized cache root feeds the unchanged local resolve flow.
        const resolution = resolvePluginRoot('cc', cacheRoot);
        expect(resolution.pluginRoot).toBe(join(cacheRoot, 'plugins', 'cc'));
        expect(existsSync(join(resolution.pluginRoot, 'skills', 'a.md'))).toBe(true);
    });

    // AC2: acquisition pins to the probed commit — a symbolic ref that advances right
    // after the probe cannot leak a second snapshot into the same acquisition.
    it('pins a cold acquisition to the probed commit even when the ref advances mid-flight (AC2)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        let probes = 0;
        const urls: string[] = [];
        const fetchFn = (async (url: string) => {
            urls.push(url);
            if (url.includes('/commits/')) {
                probes += 1;
                return new Response(probes === 1 ? COMMIT_A : COMMIT_B, { status: 200 });
            }
            if (url.includes('/git/trees/')) {
                // Only the pinned commit's tree answers; any other ref is gone.
                if (!url.endsWith(`/git/trees/${COMMIT_A}?recursive=1`)) return new Response('moved', { status: 404 });
                return new Response(
                    JSON.stringify({
                        sha: TREE_A,
                        tree: [
                            { path: '.claude-plugin/marketplace.json', type: 'blob', sha: 'm1' },
                            { path: 'plugins/cc/plugin.json', type: 'blob', sha: 'p1' },
                            { path: 'plugins/cc/skills/a.md', type: 'blob', sha: 's1' },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                );
            }
            if (url.includes('raw.githubusercontent.com')) {
                if (!url.includes(`/${COMMIT_A}/`)) return new Response('wrong ref', { status: 404 });
                if (url.endsWith('/.claude-plugin/marketplace.json')) {
                    return new Response(
                        JSON.stringify({ name: 'superskill', plugins: [{ name: 'cc', source: './plugins/cc' }] }),
                        { status: 200 },
                    );
                }
                if (url.endsWith('/plugins/cc/plugin.json')) return new Response('"cc"', { status: 200 });
                if (url.endsWith('/plugins/cc/skills/a.md')) return new Response('pinned-bytes', { status: 200 });
            }
            return new Response('not found', { status: 404 });
        }) as unknown as typeof fetch;

        const resolved = await resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn });

        expect(resolved.resolvedRef).toBe(TREE_A);
        // The tree request used the probed commit, not the (advanced) symbolic ref.
        expect(urls.filter((url) => url.includes('/git/trees/'))).toEqual([
            `https://api.github.com/repos/gobing-ai/superskill/git/trees/${COMMIT_A}?recursive=1`,
        ]);
        for (const url of urls.filter((url) => url.includes('raw.githubusercontent.com'))) {
            expect(url).toContain(`/${COMMIT_A}/`);
        }
        // The marker records both immutable SHAs of the completed snapshot.
        const marker = JSON.parse(markerText(resolved.root)) as Record<string, string>;
        expect(marker.owner).toBe('gobing-ai');
        expect(marker.repo).toBe('superskill');
        expect(marker.ref).toBe('HEAD');
        expect(marker.subdir).toBe('');
        expect(marker.commitSha).toBe(COMMIT_A);
        expect(marker.treeSha).toBe(TREE_A);
        expect(marker.materializedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(readFileSync(join(resolved.root, 'plugins', 'cc', 'skills', 'a.md'), 'utf-8')).toBe('pinned-bytes');
    });

    // AC2/R2: a warm cache whose marker records an older commit refreshes online and the
    // marker is rewritten with the new commit/tree SHAs and a new timestamp.
    it('refreshes a stale warm cache when the probed commit advanced and rewrites the marker (AC2/R2)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot, '# old bytes\n');
        writeMarker(cacheRoot);

        const resolved = await resolveRemoteMarketplace('gobing-ai/superskill', {
            fetchFn: ccRepoFetch({ commit: COMMIT_B, tree: TREE_B, skillBody: '# refreshed\n' }),
        });

        expect(resolved.root).toBe(cacheRoot);
        expect(resolved.resolvedRef).toBe(TREE_B);
        expect(readFileSync(join(cacheRoot, 'plugins', 'cc', 'skills', 'a.md'), 'utf-8')).toBe('# refreshed\n');
        const marker = JSON.parse(markerText(cacheRoot)) as Record<string, string>;
        expect(marker.commitSha).toBe(COMMIT_B);
        expect(marker.treeSha).toBe(TREE_B);
        expect(marker.materializedAt).not.toBe('2026-09-19T00:00:00.000Z');
    });

    // AC3: absent, malformed, invalid-field, and identity-mismatched markers all refresh
    // online and republish a valid identity marker.
    it.each([
        ['absent (legacy cache)', undefined],
        ['corrupt (invalid JSON)', '{ not json'],
        [
            'schema-invalid (bad treeSha)',
            JSON.stringify({
                owner: 'gobing-ai',
                repo: 'superskill',
                ref: 'HEAD',
                subdir: '',
                commitSha: COMMIT_A,
                treeSha: 'abc',
            }),
        ],
        ['identity-mismatched (other owner)', null],
    ])(
        'refreshes online when the marker is %s and writes a valid identity marker (AC3)',
        async (_label, markerBody) => {
            const home = createTempWorkspace();
            setEnvVar('HOME_DIR', home);
            const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
            seedWarmCache(cacheRoot, '# stale\n');
            if (typeof markerBody === 'string') {
                writeFileSync(join(cacheRoot, '.superskill-ref.json'), markerBody);
            } else if (markerBody === null) {
                // The explicit identity-mismatch case: a well-formed marker for another owner.
                writeMarker(cacheRoot, { owner: 'other-org' });
            }

            const resolved = await resolveRemoteMarketplace('gobing-ai/superskill', {
                fetchFn: ccRepoFetch({ commit: COMMIT_A, tree: TREE_A, skillBody: '# fresh\n' }),
            });

            expect(readFileSync(join(resolved.root, 'plugins', 'cc', 'skills', 'a.md'), 'utf-8')).toBe('# fresh\n');
            const marker = JSON.parse(markerText(resolved.root)) as Record<string, string>;
            expect(marker.owner).toBe('gobing-ai');
            expect(marker.repo).toBe('superskill');
            expect(marker.ref).toBe('HEAD');
            expect(marker.subdir).toBe('');
            expect(marker.commitSha).toBe(COMMIT_A);
            expect(marker.treeSha).toBe(TREE_A);
            expect(resolved.resolvedRef).toBe(TREE_A);
        },
    );

    // AC4/R3: probe failures reuse a manifest-bearing cache with one stderr warning —
    // old bytes and marker stay byte-identical, freshness stays unclaimed.
    it.each([
        ['a thrown network error', 'throw'],
        ['a simulated timeout abort', 'abort'],
        ['HTTP 403', '403'],
        ['HTTP 429', '429'],
        ['HTTP 404', '404'],
        ['HTTP 500', '500'],
        ['a malformed SHA body', 'sha'],
    ])('falls back to warm bytes with one warning when the probe fails from %s (AC4/R3)', async (_label, mode) => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot, '# cached\n');
        writeMarker(cacheRoot);
        const manifestBefore = readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8');
        const markerBefore = markerText(cacheRoot);
        const failFn = (async (url: string) => {
            if (!url.includes('/commits/')) throw new Error('tree/blob must not be requested on a failed probe');
            if (mode === 'throw') throw new Error('offline');
            if (mode === 'abort') throw new Error('The operation was aborted due to timeout');
            if (mode === 'sha') return new Response('garbage-sha', { status: 200 });
            return new Response('nope', { status: Number(mode) });
        }) as unknown as typeof fetch;

        const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
        const result = await resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: failFn });
        const errOutput = stderr.mock.calls.map((call) => String(call[0])).join('');
        stderr.mockRestore();

        expect(result.root).toBe(cacheRoot);
        expect(result.resolvedRef).toBe(TREE_A);
        expect(readFileSync(join(cacheRoot, 'plugins', 'cc', 'skills', 'a.md'), 'utf-8')).toBe('# cached\n');
        expect(readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8')).toBe(manifestBefore);
        // Freshness stays unverified: the marker is never rewritten on fallback (R3).
        expect(markerText(cacheRoot)).toBe(markerBefore);
        expect(errOutput).toContain('could not verify freshness');
        expect(errOutput).toContain('gobing-ai/superskill');
        expect(errOutput).toContain(cacheRoot);
    });

    // AC4: a warm fallback without a usable marker must not invent a resolvedRef.
    it.each([
        ['absent', undefined],
        ['corrupt', '{ not json'],
    ])('returns no resolvedRef when falling back with an %s marker (AC4)', async (_label, markerBody) => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot, '# cached\n');
        if (markerBody !== undefined) {
            writeFileSync(join(cacheRoot, '.superskill-ref.json'), markerBody);
        }

        const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
        const result = await resolveRemoteMarketplace('gobing-ai/superskill', {
            fetchFn: (async () => {
                throw new Error('offline');
            }) as unknown as typeof fetch,
        });
        stderr.mockRestore();

        expect(result.root).toBe(cacheRoot);
        expect(result.resolvedRef).toBeUndefined();
    });

    // AC4/R3: a parseable marker for a different identity is never an offline fallback —
    // the resolution fails with locator/cache context instead.
    it('fails a known identity-mismatched cache on probe failure instead of falling back (AC4/R3)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot);
        writeMarker(cacheRoot, { owner: 'other-org' });
        const markerBefore = markerText(cacheRoot);

        await expect(
            resolveRemoteMarketplace('gobing-ai/superskill', {
                fetchFn: (async () => {
                    throw new Error('offline');
                }) as unknown as typeof fetch,
            }),
        ).rejects.toThrow(
            new RegExp(`Failed to resolve marketplace 'gobing-ai/superskill'.*${cacheRoot.replace(/\//g, '\\/')}`),
        );
        expect(markerText(cacheRoot)).toBe(markerBefore);
    });

    // AC5/R4: a mid-download refresh failure keeps the previous snapshot byte-identical
    // (marker included) and leaves no staging leftovers.
    it('keeps the previous snapshot when the refreshed materialization fails mid-download (AC5/R4)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot, '# previous\n');
        writeMarker(cacheRoot);
        const manifestBefore = readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8');
        const markerBefore = markerText(cacheRoot);

        const full = ccRepoFetch({ commit: COMMIT_B, tree: TREE_B, skillBody: '# refreshed\n' });
        const failing = (async (url: string) => {
            if (url.endsWith('/plugins/cc/skills/a.md')) return new Response('boom', { status: 500 });
            return full(url);
        }) as unknown as typeof fetch;

        await expect(resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: failing })).rejects.toThrow(
            /gobing-ai\/superskill/,
        );
        expect(readFileSync(join(cacheRoot, 'plugins', 'cc', 'skills', 'a.md'), 'utf-8')).toBe('# previous\n');
        expect(readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8')).toBe(manifestBefore);
        expect(markerText(cacheRoot)).toBe(markerBefore);
        const cacheParent = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill');
        const leftovers = existsSync(cacheParent)
            ? readdirSync(cacheParent).filter((entry) => entry.startsWith('HEAD.tmp-'))
            : [];
        expect(leftovers).toEqual([]);
    });

    // AC5/R4: a promotion failure after transaction reservation rolls back — the previous
    // cache and marker survive, and the error names the failure (the marker-write case
    // shares the same pre-promotion path: staging-only, old root untouched).
    it('rolls back a failed promotion after reservation and preserves the previous cache (AC5/R4)', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot, '# previous\n');
        writeMarker(cacheRoot);
        const manifestBefore = readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8');
        const markerBefore = markerText(cacheRoot);

        // Fail only the promotion rename (populate): reserve runs for real, so rollback
        // restores a real backup; other renameSync calls (staging moves) pass through.
        const realRenameSync = renameSync;
        const renameSpy = spyOn(nodeFs, 'renameSync').mockImplementation((src, dest) => {
            if (String(dest) === cacheRoot) throw new Error('simulated promotion failure');
            realRenameSync(src, dest);
        });
        try {
            await expect(
                resolveRemoteMarketplace('gobing-ai/superskill', {
                    fetchFn: ccRepoFetch({ commit: COMMIT_B, tree: TREE_B, skillBody: '# refreshed\n' }),
                }),
            ).rejects.toThrow(/Failed to promote the refreshed marketplace cache.*previous cache was restored/s);
        } finally {
            renameSpy.mockRestore();
        }
        expect(readFileSync(join(cacheRoot, 'plugins', 'cc', 'skills', 'a.md'), 'utf-8')).toBe('# previous\n');
        expect(readFileSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'), 'utf-8')).toBe(manifestBefore);
        expect(markerText(cacheRoot)).toBe(markerBefore);
        // Rollback restored the backup, so no backup directories remain.
        const cacheParent = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill');
        const backups = existsSync(cacheParent)
            ? readdirSync(cacheParent).filter((entry) => entry.startsWith('.superskill-backup-'))
            : [];
        expect(backups).toEqual([]);
    });

    // Regression (partial-tree poisoning): a cold-cache failure must not leave a cache root
    // or staging dir behind — otherwise the warm-cache check accepts the partial tree forever.
    it('leaves no cache root or staging leftovers when a cold-cache fetch fails', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheParent = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill');

        await expect(
            resolveRemoteMarketplace('gobing-ai/superskill', {
                fetchFn: (async () => {
                    throw new Error('offline');
                }) as unknown as typeof fetch,
            }),
        ).rejects.toThrow(/gobing-ai\/superskill/);

        expect(existsSync(join(cacheParent, 'HEAD'))).toBe(false);
        const leftovers = existsSync(cacheParent)
            ? readdirSync(cacheParent).filter((entry) => entry.startsWith('HEAD.tmp-'))
            : [];
        expect(leftovers).toEqual([]);
    });

    // Regression: the historical failure mode — the manifest blob lands, a plugin blob fails,
    // and the partial tree used to poison the warm-cache check. A retry must see a cold cache.
    it('a mid-materialization failure leaves no manifest behind for the warm-cache check', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');

        const full = ccRepoFetch();
        let failedOnce = false;
        const flaky = (async (url: string) => {
            if (!failedOnce && url.endsWith('/plugins/cc/plugin.json')) {
                failedOnce = true;
                return new Response('boom', { status: 500 });
            }
            return full(url);
        }) as unknown as typeof fetch;

        await expect(resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: flaky })).rejects.toThrow(
            /gobing-ai\/superskill/,
        );
        // No manifest → the warm-cache check cannot accept the partial tree.
        expect(existsSync(join(cacheRoot, '.claude-plugin', 'marketplace.json'))).toBe(false);
        expect(existsSync(cacheRoot)).toBe(false);

        // Retry materializes the full tree.
        const retried = await resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: flaky });
        expect(existsSync(join(retried.root, 'plugins', 'cc', 'skills', 'a.md'))).toBe(true);
    });

    // ADR-034 amendment (2026-09-24): a plain owner/repo locator first resolves from a
    // globally installed bun/npm package carrying a marketplace manifest — zero probes,
    // zero cache writes, zero network. The module-level beforeEach pins an empty
    // BUN_INSTALL, so each test seeds its own package roots.

    /** Seed a manifest-bearing global npm package under the pinned BUN_INSTALL root. */
    function seedNpmPackage(pkgPath: string, pluginName = 'cc', materializePlugin = true): string {
        const root = join(moduleBunInstall, 'install', 'global', 'node_modules', ...pkgPath.split('/'));
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(root, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: 'superskill', plugins: [{ name: pluginName, source: `./plugins/${pluginName}` }] }),
        );
        if (materializePlugin) {
            mkdirSync(join(root, 'plugins', pluginName, 'skills'), { recursive: true });
            writeFileSync(join(root, 'plugins', pluginName, 'plugin.json'), JSON.stringify({ name: pluginName }));
        }
        return root;
    }

    const neverFetch = (async () => {
        throw new Error('network must not be reached');
    }) as unknown as typeof fetch;

    it('resolves owner/repo from the globally installed @owner/repo package with zero fetches', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const pkgRoot = seedNpmPackage('@gobing-ai/superskill');

        const resolved = await resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: neverFetch });

        expect(resolved.root).toBe(pkgRoot);
        expect(resolved.resolvedRef).toBeUndefined();
    });

    it('prefers the globally installed package over a manifest-bearing warm cache', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        seedWarmCache(cacheRoot);
        writeMarker(cacheRoot);
        const pkgRoot = seedNpmPackage('@gobing-ai/superskill');

        const resolved = await resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: neverFetch });

        expect(resolved.root).toBe(pkgRoot);
    });

    it('falls back to the unscoped <repo> global package when no @owner/repo package exists', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const pkgRoot = seedNpmPackage('superskill');

        const resolved = await resolveRemoteMarketplace('gobing-ai/superskill', { fetchFn: neverFetch });

        expect(resolved.root).toBe(pkgRoot);
    });

    it('skips the local-npm rung for an explicit GitHub URL even when the package is installed', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        seedNpmPackage('@gobing-ai/superskill');

        await expect(
            resolveRemoteMarketplace('https://github.com/gobing-ai/superskill/tree/main', { fetchFn: neverFetch }),
        ).rejects.toThrow('network must not be reached');
    });

    it('executeInstall never wipes a globally installed package whose manifest lacks the plugin', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        // Manifest declares 'cc' but plugins/cc is not materialized — the same
        // 'Plugin root not found' shape the poisoned-cache self-heal reacts to.
        const pkgRoot = seedNpmPackage('@gobing-ai/superskill', 'cc', false);

        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        await expect(
            executeInstall(
                'cc',
                ['hermes'],
                { global: false, dryRun: true, verbose: false, marketplacePath: 'gobing-ai/superskill' },
                { fetchFn: neverFetch },
            ),
        ).rejects.toThrow('Plugin root not found');
        stdout.mockRestore();
        expect(existsSync(pkgRoot)).toBe(true);
    });

    // Regression (self-heal): caches poisoned before the staging fix still exist in the wild —
    // manifest present, plugin dir missing. executeInstall must drop the partial cache,
    // re-materialize once, and resolve the plugin instead of dying on 'Plugin root not found'.
    it('executeInstall re-materializes a poisoned warm cache whose plugin dir is missing', async () => {
        const home = createTempWorkspace();
        setEnvVar('HOME_DIR', home);
        const cacheRoot = join(marketplaceCacheRoot(), 'gobing-ai', 'superskill', 'HEAD');
        mkdirSync(join(cacheRoot, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(cacheRoot, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: 'superskill', plugins: [{ name: 'cc', source: './plugins/cc' }] }),
        );
        // A valid matching marker makes the first resolve a true warm hit against the
        // poisoned cache, so self-heal is what recovers it (R6).
        writeMarker(cacheRoot);

        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        await executeInstall(
            'cc',
            ['hermes'],
            { global: false, dryRun: true, verbose: false, marketplacePath: 'gobing-ai/superskill' },
            {
                fetchFn: ccRepoFetch({
                    commit: COMMIT_A,
                    tree: TREE_A,
                    skillBody: '---\nname: a\ndescription: Skill a\n---\n# skill a\n',
                }),
            },
        );
        stdout.mockRestore();

        expect(existsSync(join(cacheRoot, 'plugins', 'cc', 'skills', 'a.md'))).toBe(true);
    });
});

describe('executeInstall - codex native agent dispatch (task 0111)', () => {
    beforeEach(() => {
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    function mockSkillWriterResult() {
        return async () => ({
            rulesCount: 0,
            rulesPaths: [],
            ignoreCount: 0,
            ignorePaths: [],
            mcpCount: 0,
            mcpPaths: [],
            commandsCount: 0,
            commandsPaths: [],
            subagentsCount: 1,
            subagentsPaths: ['subagents/demo-coder.md'],
            skillsCount: 1,
            skillsPaths: ['skills/demo-a/SKILL.md'],
            hooksCount: 0,
            hooksPaths: [],
            permissionsCount: 0,
            permissionsPaths: [],
            skills: [],
            hasDiff: false,
        });
    }

    it('dispatches subagents to ~/.codex/agents/<plugin>-<agent>.toml', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        // Add a subagent .md file to the agents/ directory
        writeFileSync(
            join(pluginRoot, 'agents', 'coder.md'),
            '---\nname: coder\ndescription: Code generation agent\n---\n\nYou are a coding assistant.',
        );
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['codex'],
            { global: false, dryRun: false, verbose: true, outputRoot: outRoot },
            { runSkillWriter: mockSkillWriterResult() },
        );

        const tomlPath = join(outRoot, '.codex', 'agents', 'demo-coder.toml');
        expect(existsSync(tomlPath)).toBe(true);
        const content = require('node:fs').readFileSync(tomlPath, 'utf-8');
        expect(content).toContain('name = "demo-coder"');
        expect(content).toContain('description = "Code generation agent"');
        expect(content).toContain('model = "');
        expect(content).toContain('model_reasoning_effort = "');
        expect(content).toContain("developer_instructions = '''");
        expect(content).toContain('You are a coding assistant.');
    });

    it('does not dispatch codex agents in dry-run mode', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        writeFileSync(join(pluginRoot, 'agents', 'coder.md'), '---\nname: coder\ndescription: Test\n---\n\nBody.');
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });

        await executeInstall(
            'demo',
            ['codex'],
            { global: false, dryRun: true, verbose: true, outputRoot: outRoot },
            { runSkillWriter: mockSkillWriterResult() },
        );

        expect(existsSync(join(outRoot, '.codex', 'agents', 'demo-coder.toml'))).toBe(false);
    });

    it('does not dispatch codex agents when subagents feature is disabled', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        writeFileSync(join(pluginRoot, 'agents', 'coder.md'), '---\nname: coder\ndescription: Test\n---\n\nBody.');
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });
        seedFile(outRoot, '.agents', 'skills', 'demo-a', 'SKILL.md');

        await executeInstall(
            'demo',
            ['codex'],
            { global: false, dryRun: false, verbose: true, outputRoot: outRoot, features: ['skills'] },
            { runSkillWriter: mockSkillWriterResult() },
        );

        expect(existsSync(join(outRoot, '.codex', 'agents', 'demo-coder.toml'))).toBe(false);
    });

    it('skips codex agent dispatch when plugin has no agents/ directory', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        // Remove the agents/ directory created by createPlugin
        rmSync(join(pluginRoot, 'agents'), { recursive: true, force: true });
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });
        seedFile(outRoot, '.agents', 'skills', 'demo-a', 'SKILL.md');

        await executeInstall(
            'demo',
            ['codex'],
            { global: false, dryRun: false, verbose: true, outputRoot: outRoot },
            { runSkillWriter: mockSkillWriterResult() },
        );

        expect(existsSync(join(outRoot, '.codex', 'agents'))).toBe(false);
    });

    it('overwrites stale TOML on reinstall (idempotent)', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        const agentPath = join(pluginRoot, 'agents', 'coder.md');
        writeFileSync(agentPath, '---\nname: coder\ndescription: v1\n---\n\nFirst body.');
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });

        const install = () =>
            executeInstall(
                'demo',
                ['codex'],
                { global: false, dryRun: false, verbose: false, outputRoot: outRoot },
                { runSkillWriter: mockSkillWriterResult() },
            );
        await install();
        writeFileSync(agentPath, '---\nname: coder\ndescription: v2\n---\n\nSecond body.');
        await install();

        const content = readFileSync(join(outRoot, '.codex', 'agents', 'demo-coder.toml'), 'utf-8');
        expect(content).toContain('description = "v2"');
        expect(content).toContain('Second body.');
        expect(content).not.toContain('First body.');
    });

    it('echoes the dispatch destination in verbose mode', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        writeFileSync(join(pluginRoot, 'agents', 'coder.md'), '---\nname: coder\ndescription: Test\n---\n\nBody.');
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });

        const written: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
            written.push(String(chunk));
            return true;
        });
        try {
            await executeInstall(
                'demo',
                ['codex'],
                { global: false, dryRun: false, verbose: true, outputRoot: outRoot },
                { runSkillWriter: mockSkillWriterResult() },
            );
        } finally {
            spy.mockRestore();
        }

        expect(written.join('')).toContain(`Codex agents: dispatched to ${join(outRoot, '.codex', 'agents')}`);
    });

    it('keeps the skills floor running for codex (dual-emit)', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        writeFileSync(join(pluginRoot, 'agents', 'coder.md'), '---\nname: coder\ndescription: Test\n---\n\nBody.');
        const outRoot = join(workspace, 'out');
        mkdirSync(outRoot, { recursive: true });

        const skillWriterTargetsSeen: string[][] = [];
        const recordingSkillWriter = async (targets: string[]) => {
            skillWriterTargetsSeen.push(targets);
            return mockSkillWriterResult()();
        };
        await executeInstall(
            'demo',
            ['codex'],
            { global: false, dryRun: false, verbose: false, outputRoot: outRoot },
            { runSkillWriter: recordingSkillWriter as never },
        );

        // Native TOML written AND the rulesync skill pipeline still invoked for codex.
        expect(existsSync(join(outRoot, '.codex', 'agents', 'demo-coder.toml'))).toBe(true);
        expect(skillWriterTargetsSeen.flat()).toContain('codex');
    });

    it('project mode without outputRoot resolves codex agents under cwd', async () => {
        // createTempWorkspace chdirs into the temp dir, so this exercises the
        // --no-global fallback to process.cwd() without touching the real repo
        // tree or home (pitfall 0106).
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo');
        writeFileSync(join(pluginRoot, 'agents', 'coder.md'), '---\nname: coder\ndescription: Test\n---\n\nBody.');

        await executeInstall(
            'demo',
            ['codex'],
            { global: false, dryRun: false, verbose: false },
            { runSkillWriter: mockSkillWriterResult() },
        );

        expect(existsSync(join(workspace, '.codex', 'agents', 'demo-coder.toml'))).toBe(true);
    });
});

describe('runCheckedCommand', () => {
    it('resolves when the command exits 0', async () => {
        await runCheckedCommand(['true'], 'noop step');
    });

    it('throws with the label and exit code when the command fails', async () => {
        // A swallowed non-zero exit here is how a failed `claude plugin install`
        // still reported "Installed 'plugin' to N target(s)."
        await expect(runCheckedCommand(['false'], 'failing step')).rejects.toThrow(
            'failing step failed with exit code 1',
        );
    });
});

describe('host CLI resolution', () => {
    const savedPath = getEnvVar('PATH');

    afterEach(() => {
        if (savedPath === undefined) removeEnvVar('PATH');
        else setEnvVar('PATH', savedPath);
    });

    it('resolves a CLI from the native installer dir when PATH omits it', () => {
        // Claude Code's native installer writes ~/.local/bin/claude and never edits PATH —
        // a bare `claude` spawn ENOENTs on a correctly installed host.
        const claudeDir = join(fileLevelHome as string, '.local', 'bin');
        mkdirSync(claudeDir, { recursive: true });
        writeFileSync(join(claudeDir, 'claude'), '#!/bin/sh\n');
        chmodSync(join(claudeDir, 'claude'), 0o755);
        setEnvVar('PATH', join(fileLevelHome as string, 'empty-path'));

        expect(resolveHostCli('claude')).toBe(join(claudeDir, 'claude'));
    });

    it('prefers the PATH hit when the CLI is on PATH', () => {
        const pathDir = join(fileLevelHome as string, 'on-path');
        mkdirSync(pathDir, { recursive: true });
        writeFileSync(join(pathDir, 'claude'), '#!/bin/sh\n');
        chmodSync(join(pathDir, 'claude'), 0o755);
        setEnvVar('PATH', pathDir);

        expect(resolveHostCli('claude')).toBe(join(pathDir, 'claude'));
    });

    it('returns undefined when the CLI is nowhere', () => {
        setEnvVar('PATH', join(fileLevelHome as string, 'empty-path'));

        expect(resolveHostCli('claude')).toBeUndefined();
    });

    it('requireHostCli names the searched dirs, the PATH fix and the target opt-out', () => {
        setEnvVar('PATH', join(fileLevelHome as string, 'empty-path'));

        expect(() => requireHostCli('claude', 'claude')).toThrow(/CLI not found/);
        expect(() => requireHostCli('claude', 'claude')).toThrow(/add its directory to PATH/);
        expect(() => requireHostCli('claude', 'claude')).toThrow(/--targets <list> \(drop 'claude'\)/);
        expect(() => requireHostCli('claude', 'claude')).toThrow(/\.local[/\\]bin/);
    });

    it('skips the probe on a dry-run, so a box without the CLI still prints the plan', async () => {
        // Dry-run spawns nothing, so a missing host CLI cannot fail it; skipping here would
        // silently drop targets from the plan the operator is approving.
        const workspace = createTempWorkspace();
        createPlugin(workspace);
        setEnvVar('PATH', join(fileLevelHome as string, 'empty-path'));
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall('demo', ['claude', 'omp'], {
            global: false,
            dryRun: true,
            verbose: true,
        });
        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        stdout.mockRestore();

        expect(output).toContain('Claude Code: registering marketplace and installing plugin');
        expect(output).toContain('OMP: registering marketplace and installing plugin');
    });

    it('lets an injected executor own host-CLI resolution instead of probing this FS', async () => {
        // An injected executor spawns somewhere this process cannot see (recorder, container,
        // remote runner), so the preflight must not skip a target on a local FS miss.
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'market');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: 'test-mkp', plugins: [{ name: 'market', source: './plugins/market' }] }),
        );
        setEnvVar('PATH', join(fileLevelHome as string, 'empty-path'));
        process.chdir(workspace);
        seedFile(workspace, '.claude', 'plugins', 'cache', 'test-mkp', 'market', 'plugin.json');
        const commands: string[] = [];
        const processExecutor: ProcessExecutor = {
            run: (options: ProcessOptions) => {
                commands.push(options.command);
                return Promise.resolve({
                    command: options.command,
                    args: options.args ?? [],
                    exitCode: 0,
                    stdout: '',
                    stderr: '',
                    durationMs: 0,
                });
            },
            runStreaming: () => {
                throw new Error('runStreaming is not used by install');
            },
        };
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'market',
            ['claude'],
            { marketplacePath: join(workspace, '.claude-plugin'), global: false, dryRun: false, verbose: false },
            { processExecutor },
        );
        stdout.mockRestore();

        expect(commands).toEqual(['claude', 'claude']);
    });

    it('throws naming every missing CLI when no requested target is installable', async () => {
        // Nothing written: a run with zero installable targets is a usage error, not a no-op.
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace);
        setEnvVar('PATH', join(fileLevelHome as string, 'empty-path'));

        await expect(
            executeInstall('demo', ['claude', 'omp'], {
                marketplacePath: pluginRoot,
                global: true,
                dryRun: false,
                verbose: false,
            }),
        ).rejects.toThrow(/No installable targets: .*'claude' CLI not found \(target 'claude'\).*'omp' CLI not found/);
        expect(existsSync(join(fileLevelHome as string, '.agents'))).toBe(false);
        expect(existsSync(join(fileLevelHome as string, '.superskill'))).toBe(false);
    });

    it('skips a native target whose CLI is absent and still installs the rest', async () => {
        // `claude`/`omp`/`grok` are all in the default TARGETS expansion, so a box without omp
        // must not lose the whole install — and the skipped target must be named, never dropped
        // silently (design section 6 exit #2).
        const workspace = createTempWorkspace();
        createPlugin(workspace);
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        writeFileSync(
            join(workspace, '.claude-plugin', 'marketplace.json'),
            JSON.stringify({ name: 'superskill', plugins: [{ name: 'demo', source: './plugins/demo' }] }),
        );
        const home = fileLevelHome as string;
        setEnvVar('PATH', join(home, 'empty-path'));
        const claudeDir = join(home, '.local', 'bin');
        mkdirSync(claudeDir, { recursive: true });
        writeFileSync(join(claudeDir, 'claude'), '#!/bin/sh\n');
        chmodSync(join(claudeDir, 'claude'), 0o755);

        const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const installed: string[] = [];

        await executeInstall(
            'demo',
            ['claude', 'omp'],
            { marketplacePath: workspace, global: true, dryRun: false, verbose: false },
            {
                runClaudeInstall: async (_r, m, p) => {
                    installed.push(`${p}@${m}`);
                    // The real host writes the plugin into its own cache; provenance inventories it.
                    const cache = join(home, '.claude', 'plugins', 'cache', m, p);
                    mkdirSync(cache, { recursive: true });
                    writeFileSync(join(cache, 'plugin.json'), JSON.stringify({ name: p }));
                },
            },
        );
        const errText = stderr.mock.calls.map((c) => String(c[0])).join('');
        const outText = stdout.mock.calls.map((c) => String(c[0])).join('');
        stderr.mockRestore();
        stdout.mockRestore();

        expect(installed).toEqual(['demo@superskill']);
        expect(errText).toContain("skipping target 'omp'");
        expect(errText).toContain("'omp' CLI not found");
        expect(outText).toContain("Installed 'demo' to 1 target(s) (skipped: omp).");
        // The skipped target must not own a manifest: `update` cannot reconcile what never ran.
        expect(existsSync(join(home, '.superskill', 'manifests', 'omp'))).toBe(false);
    });
});

describe('runCheckedCommand spawn-failure message', () => {
    it('names a never-started process instead of "spawn failure"', async () => {
        // ts-runtime reports an ENOENT spawn as a signal-less null exit code and drops the
        // execa cause, so the message must say what actually happened.
        const executor = {
            run: async () => ({
                command: 'claude',
                args: ['plugin', 'marketplace', 'add', '/tmp'],
                exitCode: null,
                stdout: '',
                stderr: '',
                durationMs: 1,
            }),
        } as unknown as ProcessExecutor;

        await expect(
            runCheckedCommand(
                ['claude', 'plugin', 'marketplace', 'add', '/tmp'],
                'claude plugin marketplace add',
                executor,
            ),
        ).rejects.toThrow(/command not found or not executable .* check PATH/);
    });
});
