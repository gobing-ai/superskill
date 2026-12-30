import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SkillWriterResult, Target } from '@gobing-ai/superskill-core';
import {
    computeContentHash,
    getEnvVar,
    installManifestPath,
    readInstallManifest,
    removeEnvVar,
    setEnvVar,
} from '@gobing-ai/superskill-core';
import type { ProcessExecutor, ProcessOptions } from '@gobing-ai/ts-runtime';
import { countSkillsInDir, executeInstall, isPluginOwnedPath } from '../../src/commands/install';
import { cliVersion } from '../../src/version';

const originalCwd = process.cwd();
const savedHomeDir = getEnvVar('HOME_DIR');
const savedFetch = globalThis.fetch;
let tempDir: string | undefined;
let fileLevelHome: string | undefined;

function createTempWorkspace(): string {
    tempDir = mkdtempSync(join(tmpdir(), 'superskill-install-manifest-'));
    process.chdir(tempDir);
    return tempDir;
}

function createPlugin(root: string, pluginName: string, version = '1.2.3'): string {
    const pluginRoot = join(root, 'plugins', pluginName);
    mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: pluginName, version }));
    writeFileSync(
        join(pluginRoot, 'skills', 'a.md'),
        `---\nname: a\ndescription: Skill a\n---\n# skill ${pluginName}\n`,
    );
    return pluginRoot;
}

function writeMarketplace(root: string, pluginName: string, version = '9.9.9'): string {
    mkdirSync(join(root, '.claude-plugin'), { recursive: true });
    const marketplacePath = join(root, '.claude-plugin', 'marketplace.json');
    writeFileSync(
        marketplacePath,
        JSON.stringify({
            name: 'superskill',
            plugins: [{ name: pluginName, source: `./plugins/${pluginName}`, version }],
        }),
    );
    return marketplacePath;
}

function emptySkillWriterResult(): SkillWriterResult {
    return {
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
        skillsCount: 1,
        skillsPaths: [] as string[],
        hooksCount: 0,
        hooksPaths: [] as string[],
        permissionsCount: 0,
        permissionsPaths: [] as string[],
        skills: [],
        hasDiff: false,
    };
}

function seedInstalledSkill(scopeRoot: string, plugin: string): string {
    const dest = join(scopeRoot, '.agents', 'skills', `${plugin}-a`, 'SKILL.md');
    mkdirSync(join(scopeRoot, '.agents', 'skills', `${plugin}-a`), { recursive: true });
    writeFileSync(dest, `# ${plugin} skill\n`);
    return dest;
}

// Task 0142: every case runs against a fresh file-level home, so a claude dispatch without its
// own HOME_DIR override can never reach the developer's real ~/.claude cache — install.ts's
// non-dryRun claude dispatch rmSyncs <home>/.claude/plugins/cache/<marketplace>. Cases that set
// HOME_DIR themselves overwrite this default for their own duration.
beforeEach(() => {
    fileLevelHome = mkdtempSync(join(tmpdir(), 'superskill-manifest-home-'));
    setEnvVar('HOME_DIR', fileLevelHome);
    spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
    mock.restore();
    globalThis.fetch = savedFetch;
    if (savedHomeDir === undefined) removeEnvVar('HOME_DIR');
    else setEnvVar('HOME_DIR', savedHomeDir);
    process.chdir(originalCwd);
    if (tempDir) {
        rmSync(tempDir, { recursive: true, force: true });
        tempDir = undefined;
    }
    if (fileLevelHome) {
        rmSync(fileLevelHome, { recursive: true, force: true });
        fileLevelHome = undefined;
    }
});

describe('executeInstall provenance manifest', () => {
    it('writes distinct per-target manifests with marketplace metadata and matching hashes', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo', '0.1.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '4.5.6');
        seedInstalledSkill(workspace, 'demo');
        seedInstalledSkill(workspace, 'demo-old');
        seedInstalledSkill(workspace, 'other');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['codex', 'pi'],
            {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: workspace,
            },
            { runSkillWriter: async () => emptySkillWriterResult(), nowIso: '2026-08-31T18:00:00.000Z' },
        );

        const codex = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
        const pi = readInstallManifest(installManifestPath(workspace, 'pi', 'demo'));
        expect(codex.target).toBe('codex');
        expect(pi.target).toBe('pi');
        expect(codex.plugin).toBe('demo');
        expect(codex.channel).toBe('marketplace');
        expect(codex.upstreamVersion).toBe('4.5.6');
        expect(codex.marketplaceLocator).toBe(marketplacePath);
        expect(codex.installedAt).toBe('2026-08-31T18:00:00.000Z');
        const skillRel = '.agents/skills/demo-a/SKILL.md';
        const skillHash = computeContentHash(readFileSync(join(workspace, skillRel)));
        expect(codex.installed.files[skillRel]).toBe(skillHash);
        expect(pi.installed.files[skillRel]).toBe(skillHash);
        expect(Object.keys(codex.installed.files)).toEqual([skillRel]);
        expect(Object.keys(pi.installed.files)).toEqual([skillRel]);
        expect(codex.upstream.files['plugin.json']).toBe(
            computeContentHash(readFileSync(join(workspace, 'plugins', 'demo', 'plugin.json'))),
        );
        expect(codex.upstream.canonicalHash).toBe(pi.upstream.canonicalHash);
        expect(codex.superskillVersion).toBe(cliVersion);
        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(true);
    });

    it('0149 R1: a scripts-bearing install shares one stamp instant and version with the target receipt', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '0.1.0');
        mkdirSync(join(pluginRoot, 'scripts', 'util'), { recursive: true });
        writeFileSync(join(pluginRoot, 'scripts', 'util', 'helper.js'), '// helper');
        const marketplacePath = writeMarketplace(workspace, 'demo', '4.5.6');
        seedInstalledSkill(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult(), nowIso: '2026-08-31T18:00:00.000Z' },
        );

        const stampRel = '.agents/scripts/demo/.superskill-stamp.json';
        const stamp = JSON.parse(readFileSync(join(workspace, stampRel), 'utf-8'));
        const receipt = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
        expect(stamp.installedAt).toBe(receipt.installedAt);
        expect(stamp.installedAt).toBe('2026-08-31T18:00:00.000Z');
        expect(stamp.upstreamVersion).toBe(receipt.upstreamVersion);
        expect(stamp.superskillVersion).toBe(cliVersion);
        expect(stamp.files['util/helper.js']).toBe(
            computeContentHash(readFileSync(join(workspace, '.agents', 'scripts', 'demo', 'util', 'helper.js'))),
        );
        // The stamp never hashes itself; the per-target receipt still inventories it.
        expect(Object.keys(stamp.files)).not.toContain('.superskill-stamp.json');
        expect(receipt.installed.files[stampRel]).toBe(computeContentHash(readFileSync(join(workspace, stampRel))));
    });

    it('preserves the first plugin manifest when a second plugin is installed to the same target', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'alpha', '1.0.0');
        createPlugin(workspace, 'beta', '2.0.0');
        writeMarketplace(workspace, 'alpha', '1.0.0');
        const betaMarket = join(workspace, '.claude-plugin', 'marketplace.json');
        writeFileSync(
            betaMarket,
            JSON.stringify({
                name: 'superskill',
                plugins: [
                    { name: 'alpha', source: './plugins/alpha', version: '1.0.0' },
                    { name: 'beta', source: './plugins/beta', version: '2.0.0' },
                ],
            }),
        );
        seedInstalledSkill(workspace, 'alpha');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'alpha',
            ['codex'],
            { marketplacePath: betaMarket, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );
        seedInstalledSkill(workspace, 'beta');
        await executeInstall(
            'beta',
            ['codex'],
            { marketplacePath: betaMarket, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );

        expect(readInstallManifest(installManifestPath(workspace, 'codex', 'alpha')).plugin).toBe('alpha');
        expect(readInstallManifest(installManifestPath(workspace, 'codex', 'beta')).plugin).toBe('beta');
    });

    it('does not write a manifest on dry-run even when dest files already exist', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        seedInstalledSkill(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: true, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );

        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(false);
    });

    it('propagates a manifest-write failure through executeInstall and does not print success', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        seedInstalledSkill(workspace, 'demo');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await expect(
            executeInstall(
                'demo',
                ['codex'] as Target[],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    runSkillWriter: async () => emptySkillWriterResult(),
                    writeInstallManifest: () => {
                        throw new Error('atomic write failed');
                    },
                },
            ),
        ).rejects.toThrow('atomic write failed');

        const output = stdout.mock.calls.map((call) => String(call[0])).join('');
        expect(output).not.toContain("Installed 'demo'");
    });

    it('uses a configured plugin path as a re-resolvable marketplace locator', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '3.1.4');
        seedInstalledSkill(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['codex'],
            {
                pluginPath: pluginRoot,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: workspace,
            },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );

        const manifest = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
        expect(manifest.channel).toBe('marketplace');
        expect(manifest.marketplaceLocator).toBe(pluginRoot);
        expect(manifest.upstreamVersion).toBe('3.1.4');
    });

    it('fails the install when a requested target has no installed files', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await expect(
            executeInstall(
                'demo',
                ['codex'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                { runSkillWriter: async () => emptySkillWriterResult() },
            ),
        ).rejects.toThrow(/did not resolve any installed files for plugin 'demo' target 'codex'/);

        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(false);
    });

    it('fails the install when the upstream plugin root has no regular files', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = join(workspace, 'empty-plugin');
        mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await expect(
            executeInstall(
                'demo',
                ['codex'],
                {
                    pluginPath: pluginRoot,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                },
                { runSkillWriter: async () => emptySkillWriterResult() },
            ),
        ).rejects.toThrow(/Install provenance inventory is empty/);
        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(false);
    });

    it('records plugin-owned hermes dests, scripts, and skips symlink dests', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const hermesSkill = join(workspace, '.hermes', 'skills', 'demo-a', 'SKILL.md');
        mkdirSync(join(workspace, '.hermes', 'skills', 'demo-a'), { recursive: true });
        writeFileSync(hermesSkill, '# hermes skill\n');
        mkdirSync(join(workspace, '.agents', 'scripts', 'demo'), { recursive: true });
        writeFileSync(join(workspace, '.agents', 'scripts', 'demo', 'run.sh'), 'echo hi\n');
        writeFileSync(join(workspace, '.hermes', 'skills', 'demo-notes.md'), 'notes\n');
        symlinkSync(hermesSkill, join(workspace, '.hermes', 'skills', 'demo-link.md'));
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['hermes'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );

        const manifest = readInstallManifest(installManifestPath(workspace, 'hermes', 'demo'));
        expect(manifest.installed.files['.hermes/skills/demo-a/SKILL.md']).toBe(
            computeContentHash(readFileSync(hermesSkill)),
        );
        expect(manifest.installed.files['.hermes/skills/demo-notes.md']).toBeDefined();
        expect(manifest.installed.files['.agents/scripts/demo/run.sh']).toBeDefined();
        expect(manifest.installed.files['.hermes/skills/demo-link.md']).toBeUndefined();
    });

    it('expands rulesync receipt directories and ignores missing or symlink paths', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        const skillDir = join(workspace, '.agents', 'skills', 'demo-a');
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(join(skillDir, 'SKILL.md'), '# skill\n');
        symlinkSync(join(skillDir, 'SKILL.md'), join(workspace, 'skill-link.md'));
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            {
                runSkillWriter: async () => ({
                    ...emptySkillWriterResult(),
                    skillsPaths: [
                        skillDir,
                        join('.agents', 'skills', 'demo-a', 'SKILL.md'),
                        join(workspace, 'missing.md'),
                        join(workspace, 'skill-link.md'),
                    ],
                }),
            },
        );

        const manifest = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
        expect(manifest.installed.files['.agents/skills/demo-a/SKILL.md']).toBe(
            computeContentHash(readFileSync(join(skillDir, 'SKILL.md'))),
        );
        expect(manifest.installed.files['skill-link.md']).toBeUndefined();
    });

    it('records the remote tree SHA and verbatim marketplace locator on a cold-cache install', async () => {
        const workspace = createTempWorkspace();
        setEnvVar('HOME_DIR', workspace);
        seedInstalledSkill(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        const tree = {
            sha: 'cafebabedeadbeefcafebabedeadbeefcafebabe',
            tree: [
                { path: '.claude-plugin/marketplace.json', type: 'blob' as const, sha: 'm1' },
                { path: 'plugins/demo/plugin.json', type: 'blob' as const, sha: 'p1' },
                { path: 'plugins/demo/skills/a.md', type: 'blob' as const, sha: 's1' },
            ],
        };
        const contentByPath: Record<string, string> = {
            '.claude-plugin/marketplace.json': JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'demo', source: './plugins/demo', version: '8.8.8' }],
            }),
            'plugins/demo/plugin.json': JSON.stringify({ name: 'demo', version: '0.0.1' }),
            'plugins/demo/skills/a.md': '---\nname: a\ndescription: Skill a\n---\n# skill a\n',
        };
        const commitSha = 'abcd1234abcd1234abcd1234abcd1234abcd1234';
        globalThis.fetch = (async (url: string) => {
            if (url.includes('/git/trees/')) {
                return new Response(JSON.stringify(tree), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (url.includes('/commits/')) {
                // Accept: application/vnd.github.sha returns the bare 40-char hash, not JSON.
                return new Response(commitSha, {
                    status: 200,
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                });
            }
            for (const [path, content] of Object.entries(contentByPath)) {
                if (url.endsWith(`/${path}`)) return new Response(content, { status: 200 });
            }
            return new Response('not found', { status: 404 });
        }) as typeof fetch;

        const locator = 'gobing-ai/0123-manifest-fixture';
        await executeInstall(
            'demo',
            ['codex'],
            {
                marketplacePath: locator,
                global: false,
                dryRun: false,
                verbose: true,
                outputRoot: workspace,
            },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );

        const manifest = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
        expect(manifest.marketplaceLocator).toBe(locator);
        expect(manifest.resolvedRef).toBe(tree.sha);
        expect(manifest.upstreamVersion).toBe('8.8.8');
        expect(manifest.channel).toBe('marketplace');
        // 0145 freshness contract: the materialized snapshot's cache marker carries the
        // probed HEAD commit (bare vnd.github.sha body), distinct from the tree SHA.
        const marker = JSON.parse(
            readFileSync(
                join(
                    workspace,
                    '.cache/superskill/marketplaces/gobing-ai/0123-manifest-fixture/HEAD',
                    '.superskill-ref.json',
                ),
                'utf8',
            ),
        ) as { commitSha?: string };
        expect(marker.commitSha).toBe(commitSha);
    });

    it('writes a claude provenance manifest from in-scope native dests', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const dest = join(workspace, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
        mkdirSync(join(dest, '..'), { recursive: true });
        writeFileSync(dest, '{}\n');
        const sibling = join(workspace, '.claude', 'plugins', 'cache', 'superskill', 'other', 'plugin.json');
        mkdirSync(join(sibling, '..'), { recursive: true });
        writeFileSync(sibling, '{}\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['claude'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult(), runClaudeInstall: async () => {} },
        );

        const manifest = readInstallManifest(installManifestPath(workspace, 'claude', 'demo'));
        expect(manifest.target).toBe('claude');
        expect(manifest.installed.files['.claude/plugins/cache/superskill/demo/plugin.json']).toBe(
            computeContentHash(readFileSync(dest)),
        );
        expect(manifest.installed.files['.claude/plugins/cache/superskill/other/plugin.json']).toBeUndefined();
    });

    it('drops out-of-scope HOME claude cache files and still writes an in-scope manifest', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-claude-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const scopedDest = join(workspace, '.claude', 'plugins', 'demo', 'plugin.json');
        mkdirSync(join(scopedDest, '..'), { recursive: true });
        writeFileSync(scopedDest, '{"scope":true}\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await executeInstall(
                'demo',
                ['claude'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    runSkillWriter: async () => emptySkillWriterResult(),
                    runClaudeInstall: async () => {
                        const homeCache = join(
                            fakeHome,
                            '.claude',
                            'plugins',
                            'cache',
                            'superskill',
                            'demo',
                            'plugin.json',
                        );
                        mkdirSync(join(homeCache, '..'), { recursive: true });
                        writeFileSync(homeCache, '{"home":true}\n');
                    },
                },
            );

            const manifest = readInstallManifest(installManifestPath(workspace, 'claude', 'demo'));
            expect(manifest.installed.files['.claude/plugins/demo/plugin.json']).toBe(
                computeContentHash(readFileSync(scopedDest)),
            );
            expect(Object.keys(manifest.installed.files).some((path) => path.includes('cache/superskill'))).toBe(false);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('roots a project-scope native manifest at home when every receipt lives under $HOME', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-native-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await executeInstall(
                'demo',
                ['claude'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    runSkillWriter: async () => emptySkillWriterResult(),
                    runClaudeInstall: async () => {
                        const homeCache = join(
                            fakeHome,
                            '.claude',
                            'plugins',
                            'cache',
                            'superskill',
                            'demo',
                            'plugin.json',
                        );
                        mkdirSync(join(homeCache, '..'), { recursive: true });
                        writeFileSync(homeCache, '{"home":true}\n');
                    },
                },
            );

            const manifest = readInstallManifest(installManifestPath(workspace, 'claude', 'demo'));
            const homeRel = '.claude/plugins/cache/superskill/demo/plugin.json';
            expect(manifest.installedRoot).toBe('home');
            expect(manifest.installed.files[homeRel]).toBe(computeContentHash(readFileSync(join(fakeHome, homeRel))));
            expect(Object.keys(manifest.installed.files)).toEqual([homeRel]);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('records a home-rooted grok manifest when the reported path is realpath-distinct from a symlinked HOME_DIR', async () => {
        const workspace = createTempWorkspace();
        const realHome = mkdtempSync(join(tmpdir(), 'superskill-real-home-'));
        const linkedHome = `${realHome}-link`;
        symlinkSync(realHome, linkedHome);
        setEnvVar('HOME_DIR', linkedHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const grokPluginDir = join(realHome, '.grok', 'installed-plugins', 'demo');
        const grokPluginFile = join(grokPluginDir, 'plugin.json');
        const processExecutor: ProcessExecutor = {
            run: (options: ProcessOptions) => {
                const args = options.args ?? [];
                return Promise.resolve({
                    command: options.command,
                    args,
                    exitCode: 0,
                    stdout: JSON.stringify([{ name: 'demo', path: realpathSync(grokPluginDir), status: 'installed' }]),
                    stderr: '',
                    durationMs: 0,
                });
            },
            runStreaming: () => {
                throw new Error('runStreaming is not used by install');
            },
        };
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await executeInstall(
                'demo',
                ['grok'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    runSkillWriter: async () => emptySkillWriterResult(),
                    processExecutor,
                    runGrokInstall: async () => {
                        mkdirSync(grokPluginDir, { recursive: true });
                        writeFileSync(grokPluginFile, '{"grok":true}\n');
                    },
                },
            );

            const manifest = readInstallManifest(installManifestPath(workspace, 'grok', 'demo'));
            expect(manifest.installedRoot).toBe('home');
            expect(manifest.installed.files['.grok/installed-plugins/demo/plugin.json']).toBe(
                computeContentHash(readFileSync(grokPluginFile)),
            );
        } finally {
            rmSync(linkedHome, { force: true });
            rmSync(realHome, { recursive: true, force: true });
        }
    });

    it('still fails when a native target has no receipt under either the scope root or home', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-empty-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    { runSkillWriter: async () => emptySkillWriterResult(), runClaudeInstall: async () => {} },
                ),
            ).rejects.toThrow(/did not resolve any installed files for plugin 'demo' target 'claude'/);
            expect(existsSync(installManifestPath(workspace, 'claude', 'demo'))).toBe(false);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('includes plugin rules written for a target that has a rules directory', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'style.md'), '# style\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        seedInstalledSkill(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall(
            'demo',
            ['antigravity-cli'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            { runSkillWriter: async () => emptySkillWriterResult() },
        );

        const manifest = readInstallManifest(installManifestPath(workspace, 'antigravity-cli', 'demo'));
        expect(manifest.installed.files['.agents/rules/style.md']).toBe(
            computeContentHash(readFileSync(join(workspace, '.agents', 'rules', 'style.md'))),
        );
    });

    it('leaves a scope-rooted non-native manifest unscoped when a home cache tree also exists', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-codex-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        // A claude-shaped cache tree under $HOME that can never be a codex receipt:
        // enumeratePluginOwnedDests derives codex dests from outputRoot, and the home fallback is
        // gated to the native host targets. So this case pins the scope-root branch's shape
        // (installedRoot stays unset — the M2 mutant), not a mixed-root precedence contest.
        const homeCache = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
        mkdirSync(join(homeCache, '..'), { recursive: true });
        writeFileSync(homeCache, '{"home":true}\n');
        const scopedSkill = seedInstalledSkill(workspace, 'demo');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await executeInstall(
                'demo',
                ['codex'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                { runSkillWriter: async () => ({ ...emptySkillWriterResult(), skillsPaths: [scopedSkill] }) },
            );

            const manifest = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
            expect(manifest.installedRoot).toBeUndefined();
            expect(manifest.installed.files['.agents/skills/demo-a/SKILL.md']).toBe(
                computeContentHash(readFileSync(scopedSkill)),
            );
            // Baseline negative, structurally powerless for codex: no home-cache key can enter a
            // codex snapshot (its receipts derive from outputRoot only). It pins that shape; the
            // installedRoot assertion above is what certifies the precedence gate.
            expect(Object.keys(manifest.installed.files).some((path) => path.includes('cache/superskill'))).toBe(false);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('refuses a home-rooted inventory for a non-native target', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-codex-gate-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        // The only receipt is home-rooted and out of scope; the home fallback is gated to the
        // native host targets, so codex must fail loud rather than adopt a home-rooted snapshot.
        const homeSkill = join(fakeHome, '.agents', 'skills', 'demo-a', 'SKILL.md');
        mkdirSync(join(homeSkill, '..'), { recursive: true });
        writeFileSync(homeSkill, '# home skill\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['codex'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    { runSkillWriter: async () => ({ ...emptySkillWriterResult(), skillsPaths: [homeSkill] }) },
                ),
            ).rejects.toThrow(/did not resolve any installed files for plugin 'demo' target 'codex'/);
            expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(false);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('raises the frozen inventory error when the scope root does not exist', async () => {
        const workspace = createTempWorkspace();
        // A fresh HOME_DIR keeps this install's claude dispatch away from the developer's real
        // ~/.claude tree: the dispatch clears <home>/.claude/plugins/cache/<marketplace> before it
        // probes for receipts, so an unisolated run deletes the operator's real superskill cache.
        // The isolated home also cannot leak receipts into the case.
        const previousHomeDir = getEnvVar('HOME_DIR');
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-missing-scope-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        const missingRoot = join(workspace, 'missing-scope-root');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: missingRoot },
                    { runSkillWriter: async () => emptySkillWriterResult(), runClaudeInstall: async () => {} },
                ),
            ).rejects.toThrow(/did not resolve any installed files for plugin 'demo' target 'claude'/);

            expect(existsSync(installManifestPath(missingRoot, 'claude', 'demo'))).toBe(false);
        } finally {
            if (previousHomeDir === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', previousHomeDir);
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('writes a home-rooted omp manifest from the cache tree when the host writes no registry (task 0141 R1/R2)', async () => {
        const workspace = createTempWorkspace();
        const ompHome = mkdtempSync(join(tmpdir(), 'superskill-omp-home-'));
        setEnvVar('HOME_DIR', ompHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        // omp 18.1.19 materializes the payload under its cache tree and writes no
        // installed_plugins.json — the stub mimics exactly that outcome.
        const cacheTree = join(ompHome, '.omp', 'plugins', 'cache', 'plugins', 'demo___superskill___1.0.0');
        mkdirSync(cacheTree, { recursive: true });
        writeFileSync(join(cacheTree, 'plugin.json'), '{"cache":true}\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await executeInstall(
                'demo',
                ['omp'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    runSkillWriter: async () => emptySkillWriterResult(),
                    runOmpInstall: async () => {},
                },
            );

            const manifest = readInstallManifest(installManifestPath(workspace, 'omp', 'demo'));
            expect(manifest.installedRoot).toBe('home');
            expect(Object.keys(manifest.installed.files).length).toBeGreaterThan(0);
            expect(manifest.installed.files['.omp/plugins/cache/plugins/demo___superskill___1.0.0/plugin.json']).toBe(
                computeContentHash(readFileSync(join(cacheTree, 'plugin.json'))),
            );
        } finally {
            rmSync(ompHome, { recursive: true, force: true });
        }
    });

    it('still resolves omp receipts through the registry installPath when installed_plugins.json carries the key (task 0141 R2 unchanged)', async () => {
        const workspace = createTempWorkspace();
        const ompHome = mkdtempSync(join(tmpdir(), 'superskill-omp-reg-home-'));
        setEnvVar('HOME_DIR', ompHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const registryInstallPath = join(ompHome, 'registry-cache', 'demo');
        mkdirSync(registryInstallPath, { recursive: true });
        writeFileSync(join(registryInstallPath, 'plugin.json'), '{"registry":true}\n');
        mkdirSync(join(ompHome, '.omp', 'plugins'), { recursive: true });
        writeFileSync(
            join(ompHome, '.omp', 'plugins', 'installed_plugins.json'),
            JSON.stringify({
                version: 1,
                plugins: { 'demo@superskill': [{ scope: 'project', installPath: registryInstallPath }] },
            }),
        );
        // A decoy cache tree must be ignored when the registry resolves (Stage A primary).
        const decoyTree = join(ompHome, '.omp', 'plugins', 'cache', 'plugins', 'demo___superskill___1.0.0');
        mkdirSync(decoyTree, { recursive: true });
        writeFileSync(join(decoyTree, 'plugin.json'), '{"decoy":true}\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await executeInstall(
                'demo',
                ['omp'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    runSkillWriter: async () => emptySkillWriterResult(),
                    runOmpInstall: async () => {},
                },
            );

            const manifest = readInstallManifest(installManifestPath(workspace, 'omp', 'demo'));
            expect(manifest.installedRoot).toBe('home');
            expect(manifest.installed.files['registry-cache/demo/plugin.json']).toBe(
                computeContentHash(readFileSync(join(registryInstallPath, 'plugin.json'))),
            );
            expect(Object.keys(manifest.installed.files).some((path) => path.includes('cache/plugins'))).toBe(false);
        } finally {
            rmSync(ompHome, { recursive: true, force: true });
        }
    });

    it('throws the frozen error, writes no manifest, and names the consulted roots when omp leaves neither registry nor cache tree (task 0141 R1/R4)', async () => {
        const workspace = createTempWorkspace();
        const ompHome = mkdtempSync(join(tmpdir(), 'superskill-omp-empty-home-'));
        setEnvVar('HOME_DIR', ompHome);
        createPlugin(workspace, 'demo');
        const marketplacePath = writeMarketplace(workspace, 'demo');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['omp'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    {
                        runSkillWriter: async () => emptySkillWriterResult(),
                        runOmpInstall: async () => {},
                    },
                ),
            ).rejects.toThrow(/did not resolve any installed files for plugin 'demo' target 'omp'/);

            expect(existsSync(installManifestPath(workspace, 'omp', 'demo'))).toBe(false);
            // R1: the emitted diagnosis names the actual condition — the consulted roots and
            // their empty findings — rather than only the frozen empty-inventory error.
            const output = stdout.mock.calls.map((call) => String(call[0])).join('');
            expect(output).toContain('no install receipts resolved for');
            expect(output).toContain(workspace);
            expect(output).toContain(ompHome);
        } finally {
            rmSync(ompHome, { recursive: true, force: true });
        }
    });

    it('names the real home in the diagnosis when omp resolves its home independently of $HOME (task 0141 R3)', async () => {
        const workspace = createTempWorkspace();
        const resolvedHome = mkdtempSync(join(tmpdir(), 'superskill-omp-homedir-'));
        const realHome = mkdtempSync(join(tmpdir(), 'superskill-omp-realhome-'));
        setEnvVar('HOME_DIR', resolvedHome);
        // Bun's os.homedir() ignores mid-process HOME mutations through the env record (probed), so the
        // divergent real home is simulated with the module spy — same seam, Bun-compatible.
        const homedirSpy = spyOn(os, 'homedir').mockImplementation(() => realHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        // Receipts exist only under the divergent real home. They must be diagnosed, never adopted.
        const realRegistryDir = join(realHome, '.omp', 'plugins');
        const foreignInstallPath = join(realHome, 'foreign-cache', 'demo');
        mkdirSync(foreignInstallPath, { recursive: true });
        writeFileSync(join(foreignInstallPath, 'plugin.json'), '{"foreign":true}\n');
        mkdirSync(realRegistryDir, { recursive: true });
        writeFileSync(
            join(realRegistryDir, 'installed_plugins.json'),
            JSON.stringify({
                version: 1,
                plugins: { 'demo@superskill': [{ scope: 'project', installPath: foreignInstallPath }] },
            }),
        );
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['omp'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    {
                        runSkillWriter: async () => emptySkillWriterResult(),
                        runOmpInstall: async () => {},
                    },
                ),
            ).rejects.toThrow(/did not resolve any installed files for plugin 'demo' target 'omp'/);

            const output = stdout.mock.calls.map((call) => String(call[0])).join('');
            expect(output).toContain(realHome);
            expect(output).toContain('independently of $HOME');
            // Diagnose-only: the foreign-root receipts never enter a manifest.
            expect(existsSync(installManifestPath(workspace, 'omp', 'demo'))).toBe(false);
        } finally {
            homedirSpy.mockRestore();
            rmSync(resolvedHome, { recursive: true, force: true });
            rmSync(realHome, { recursive: true, force: true });
        }
    });
});

describe('isPluginOwnedPath (skills-root ownership)', () => {
    const skillsRoot = '/tmp/work/.hermes/skills';

    it('an ancestor named <plugin>-… does not own a foreign skill', () => {
        expect(
            isPluginOwnedPath('/tmp/cc-work/.hermes/skills/other-plugin/SKILL.md', 'cc', '/tmp/cc-work/.hermes/skills'),
        ).toBe(false);
        expect(isPluginOwnedPath('/tmp/work/.hermes/skills/other-plugin/SKILL.md', 'cc', skillsRoot)).toBe(false);
    });

    it('a path escaping the skills root is not owned', () => {
        expect(
            isPluginOwnedPath('/tmp/cc-work/.hermes/skills/../outside/cc-foo.md', 'cc', '/tmp/cc-work/.hermes/skills'),
        ).toBe(false);
    });

    it('first-segment names under the skills root count', () => {
        expect(isPluginOwnedPath('/tmp/work/.hermes/skills/demo-a/SKILL.md', 'demo', skillsRoot)).toBe(true);
        expect(isPluginOwnedPath('/tmp/work/.hermes/skills/demo-notes.md', 'demo', skillsRoot)).toBe(true);
        expect(isPluginOwnedPath('/tmp/work/.hermes/skills/demo/SKILL.md', 'demo', skillsRoot)).toBe(true);
        // The first segment wins, not the basename deeper in another skill's directory.
        expect(isPluginOwnedPath('/tmp/work/.hermes/skills/other-plugin/demo-notes.md', 'demo', skillsRoot)).toBe(
            false,
        );
    });
});

describe('countSkillsInDir', () => {
    it('counts real skill directories and survives symlinks', () => {
        const dir = mkdtempSync(join(tmpdir(), 'superskill-count-skills-'));
        try {
            const real = join(dir, 'real-skill');
            mkdirSync(real, { recursive: true });
            writeFileSync(join(real, 'SKILL.md'), '# skill\n');
            symlinkSync(real, join(dir, 'link-to-skill'));
            symlinkSync(join(dir, 'does-not-exist'), join(dir, 'dangling'));
            mkdirSync(join(dir, 'empty'), { recursive: true });

            expect(countSkillsInDir(dir)).toBe(1);
            expect(countSkillsInDir(join(dir, 'empty'))).toBe(0);
            expect(countSkillsInDir(join(dir, 'missing'))).toBe(0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('executeInstall recoverable commit and provenance (0174)', () => {
    it('rolls back emitted rule bytes and preserves prior manifest on late receipt failure', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# upstream v1 rule\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        // Initial clean install with real local emitter (real runSkillWriter + emitPluginRules).
        await executeInstall('demo', ['antigravity-cli'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
        });

        const rulePath = join(workspace, '.agents', 'rules', 'review-rule.md');
        const skillPath = join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md');
        const manifestPath = installManifestPath(workspace, 'antigravity-cli', 'demo');
        const priorManifestBytes = readFileSync(manifestPath, 'utf-8');

        // Operator edits the installed rule locally, and upstream publishes v2.
        const operatorEditedRule = '# operator custom rule\nKeep this exact wording.\n';
        writeFileSync(rulePath, operatorEditedRule);
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# upstream v2 rule\n');
        writeFileSync(
            join(pluginRoot, 'skills', 'a.md'),
            '---\nname: a\ndescription: Skill a v2\n---\n# skill demo v2\n',
        );
        const priorSkillBytes = readFileSync(skillPath, 'utf-8');

        await expect(
            executeInstall(
                'demo',
                ['antigravity-cli'],
                {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                },
                {
                    writeInstallManifest: () => {
                        throw new Error('injected receipt failure');
                    },
                },
            ),
        ).rejects.toThrow('injected receipt failure');

        // Both the pre-existing edited rule and prior skill bytes must be restored verbatim,
        // and the prior manifest must remain intact.
        expect(readFileSync(rulePath, 'utf-8')).toBe(operatorEditedRule);
        expect(readFileSync(skillPath, 'utf-8')).toBe(priorSkillBytes);
        expect(readFileSync(manifestPath, 'utf-8')).toBe(priorManifestBytes);
    });

    it('keeps first disjoint target committed when second target fails, rolls back second, and succeeds on retry', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        const realWrite = (await import('@gobing-ai/superskill-core')).writeInstallManifest;
        await expect(
            executeInstall(
                'demo',
                ['codex', 'opencode'],
                {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                },
                {
                    writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                        if (target === 'opencode') {
                            throw new Error('opencode receipt write failed');
                        }
                        return realWrite(scopeRoot, target, plugin, manifest);
                    },
                },
            ),
        ).rejects.toThrow('opencode receipt write failed');

        // First target (codex) stayed committed; second target (opencode) rolled back cleanly.
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(true);
        expect(existsSync(join(workspace, '.opencode', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        expect(existsSync(installManifestPath(workspace, 'opencode', 'demo'))).toBe(false);

        // Retry completes both targets cleanly.
        await executeInstall('demo', ['codex', 'opencode'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
        });
        expect(existsSync(join(workspace, '.opencode', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(installManifestPath(workspace, 'opencode', 'demo'))).toBe(true);
        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(true);
    });

    it('commits shared-path targets (codex + pi) as one unit and rolls back together on receipt failure', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        // Establish v1 installed state for both codex and pi (sharing .agents/skills/demo-a/SKILL.md).
        await executeInstall('demo', ['codex', 'pi'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
        });
        const sharedSkill = join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md');
        const v1SkillBytes = readFileSync(sharedSkill, 'utf-8');
        const v1CodexManifest = readFileSync(installManifestPath(workspace, 'codex', 'demo'), 'utf-8');
        const v1PiManifest = readFileSync(installManifestPath(workspace, 'pi', 'demo'), 'utf-8');

        // Update upstream to v2 and fail on pi's receipt after codex's receipt writes.
        writeFileSync(
            join(pluginRoot, 'skills', 'a.md'),
            '---\nname: a\ndescription: Skill a v2\n---\n# skill demo v2\n',
        );
        const realWrite = (await import('@gobing-ai/superskill-core')).writeInstallManifest;
        await expect(
            executeInstall(
                'demo',
                ['codex', 'pi'],
                {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                },
                {
                    writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                        if (target === 'pi') {
                            throw new Error('pi receipt failure');
                        }
                        return realWrite(scopeRoot, target, plugin, manifest);
                    },
                },
            ),
        ).rejects.toThrow('pi receipt failure');

        // Shared unit rolled back together: shared skill AND codex's manifest return to v1.
        expect(readFileSync(sharedSkill, 'utf-8')).toBe(v1SkillBytes);
        expect(readFileSync(installManifestPath(workspace, 'codex', 'demo'), 'utf-8')).toBe(v1CodexManifest);
        expect(readFileSync(installManifestPath(workspace, 'pi', 'demo'), 'utf-8')).toBe(v1PiManifest);
    });

    it('records completed native dispatch without claiming rollback and reconciles it on retry', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-native-retry-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# upstream claude rule\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const rulePath = join(workspace, '.claude', 'rules', 'review-rule.md');
        mkdirSync(join(workspace, '.claude', 'rules'), { recursive: true });
        writeFileSync(rulePath, '# operator claude rule\n');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        let nativeCalls = 0;
        const simulatedClaudeInstall = async () => {
            nativeCalls += 1;
            const cacheFile = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
            mkdirSync(join(cacheFile, '..'), { recursive: true });
            writeFileSync(cacheFile, JSON.stringify({ name: 'demo', call: nativeCalls }));
        };

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    {
                        marketplacePath,
                        global: false,
                        dryRun: false,
                        verbose: false,
                        outputRoot: workspace,
                    },
                    {
                        runClaudeInstall: simulatedClaudeInstall,
                        writeInstallManifest: () => {
                            throw new Error('claude receipt failed');
                        },
                    },
                ),
            ).rejects.toThrow('claude receipt failed');

            expect(nativeCalls).toBe(1);
            // Local rule rolled back to operator bytes, while external native cache stays untouched.
            expect(readFileSync(rulePath, 'utf-8')).toBe('# operator claude rule\n');
            const cacheFile = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
            expect(existsSync(cacheFile)).toBe(true);
            expect(existsSync(installManifestPath(workspace, 'claude', 'demo'))).toBe(false);

            // Retry reconciles the known completed native dispatch without invoking the external CLI again.
            await executeInstall(
                'demo',
                ['claude'],
                {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                },
                {
                    runClaudeInstall: simulatedClaudeInstall,
                },
            );

            expect(nativeCalls).toBe(1);
            expect(readFileSync(rulePath, 'utf-8')).toBe('# upstream claude rule\n');
            expect(existsSync(installManifestPath(workspace, 'claude', 'demo'))).toBe(true);
            const output = stdout.mock.calls.map((call) => String(call[0])).join('');
            expect(output).toMatch(/reconcil/i);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('refuses to overwrite independently modified file on rollback, retains backup and recovery-required journal', async () => {
        const { installTransactionsDir, listTransactionJournals } = await import('@gobing-ai/superskill-core');
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# upstream rule\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const rulePath = join(workspace, '.agents', 'rules', 'review-rule.md');
        mkdirSync(join(workspace, '.agents', 'rules'), { recursive: true });
        writeFileSync(rulePath, '# original rule\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        await expect(
            executeInstall(
                'demo',
                ['antigravity-cli'],
                {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                },
                {
                    writeInstallManifest: () => {
                        // Simulate a concurrent external editor changing the rule right before receipt fails.
                        writeFileSync(rulePath, '# concurrent external edit\n');
                        throw new Error('late receipt failure');
                    },
                },
            ),
        ).rejects.toThrow(/independently modified|refusing rollback/i);

        // Concurrent external edit must survive untouched, and backup + recovery-required journal must remain.
        expect(readFileSync(rulePath, 'utf-8')).toBe('# concurrent external edit\n');
        const journals = listTransactionJournals(workspace);
        expect(journals).toHaveLength(1);
        const retained = journals[0]?.journal;
        expect(retained?.phase).toBe('recovery-required');
        const ruleFailure = retained?.rollbackErrors?.find((e) => e.path.endsWith('.agents/rules/review-rule.md'));
        expect(ruleFailure).toBeDefined();
        expect(ruleFailure?.backupPath).toBeTruthy();
        expect(readFileSync(ruleFailure?.backupPath as string, 'utf-8')).toBe('# original rule\n');
        expect(existsSync(installTransactionsDir(workspace))).toBe(true);

        // Retrying while the conflict remains unresolved must fail naming the conflict path.
        await expect(
            executeInstall('demo', ['antigravity-cli'], {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: workspace,
            }),
        ).rejects.toThrow(/review-rule\.md/);
        expect(readFileSync(rulePath, 'utf-8')).toBe('# concurrent external edit\n');
    });

    it('recovers a crashed applied journal on retry and cleans up stale journal and backups', async () => {
        const { FilesystemTransaction, installTransactionsDir, listTransactionJournals } = await import(
            '@gobing-ai/superskill-core'
        );
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# upstream v2\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const rulePath = join(workspace, '.agents', 'rules', 'review-rule.md');
        mkdirSync(join(workspace, '.agents', 'rules'), { recursive: true });
        writeFileSync(rulePath, '# prior v1\n');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        // Simulate a crashed previous run that wrote the rule and persisted phase:'applied' before dying.
        const crashedTx = new FilesystemTransaction({
            transactionsDir: installTransactionsDir(workspace),
            runId: 'crashed-run-0174',
            source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
            targets: ['antigravity-cli'],
            scopeRoot: workspace,
        });
        crashedTx.planPath({
            path: rulePath,
            rootKind: 'scope',
            targets: ['antigravity-cli'],
            operation: 'write',
        });
        crashedTx.prepare();
        crashedTx.snapshotBackups();
        writeFileSync(rulePath, '# half-committed crash bytes\n');
        crashedTx.markApplied();
        expect(listTransactionJournals(workspace)).toHaveLength(1);

        // Retry recovers the crashed journal cleanly, completes the install, and removes the old journal.
        await executeInstall('demo', ['antigravity-cli'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
        });

        expect(readFileSync(rulePath, 'utf-8')).toBe('# upstream v2\n');
        expect(existsSync(installManifestPath(workspace, 'antigravity-cli', 'demo'))).toBe(true);
        expect(listTransactionJournals(workspace)).toHaveLength(0);
    });

    it('refuses automatic re-run on retry when native dispatch left unknown external state', async () => {
        const { listTransactionJournals } = await import('@gobing-ai/superskill-core');
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-native-unknown-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# upstream rule\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        let nativeCalls = 0;
        const partialThrowingClaude = async () => {
            nativeCalls += 1;
            // Write a partial native cache file and then throw: external state is ambiguous/unknown.
            const partial = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'partial.json');
            mkdirSync(join(partial, '..'), { recursive: true });
            writeFileSync(partial, '{"partial":true}\n');
            throw new Error('claude CLI crashed mid-install');
        };

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    { runClaudeInstall: partialThrowingClaude },
                ),
            ).rejects.toThrow('claude CLI crashed mid-install');

            expect(nativeCalls).toBe(1);
            const journals = listTransactionJournals(workspace);
            expect(journals).toHaveLength(1);
            expect(journals[0]?.journal.nativeDispatches[0]?.status).toBe('unknown');

            // Retry must NOT automatically re-run the native installer when state is unknown.
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    { runClaudeInstall: partialThrowingClaude },
                ),
            ).rejects.toThrow(/unknown native dispatch state/i);
            expect(nativeCalls).toBe(1);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('re-attempts native dispatch on retry when previous native dispatch cleanly failed', async () => {
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-native-failed-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        let attempt = 0;
        const flakyClaude = async () => {
            attempt += 1;
            if (attempt === 1) throw new Error('network error before host write');
            const cacheFile = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
            mkdirSync(join(cacheFile, '..'), { recursive: true });
            writeFileSync(cacheFile, '{"ok":true}\n');
        };

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    { runClaudeInstall: flakyClaude },
                ),
            ).rejects.toThrow('network error before host write');

            await executeInstall(
                'demo',
                ['claude'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                { runClaudeInstall: flakyClaude },
            );
            expect(attempt).toBe(2);
            expect(existsSync(installManifestPath(workspace, 'claude', 'demo'))).toBe(true);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('dry-run creates no journal, guard, manifest, or output files with real emitters', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        mkdirSync(join(pluginRoot, 'scripts'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# dry rule\n');
        writeFileSync(join(pluginRoot, 'scripts', 'run.sh'), 'echo hi\n');
        writeFileSync(join(pluginRoot, 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'echo' } } }));
        writeFileSync(
            join(pluginRoot, 'hooks.json'),
            JSON.stringify({ version: 1, hooks: { preToolUse: [{ matcher: 'Bash', command: 'echo hi' }] } }),
        );
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const outRoot = join(workspace, 'clean-dry-out');
        mkdirSync(outRoot, { recursive: true });
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall('demo', ['codex', 'antigravity-cli', 'opencode'], {
            marketplacePath,
            global: false,
            dryRun: true,
            verbose: false,
            outputRoot: outRoot,
        });

        expect(existsSync(join(outRoot, '.superskill'))).toBe(false);
        expect(existsSync(join(outRoot, '.agents'))).toBe(false);
        expect(existsSync(join(outRoot, '.codex'))).toBe(false);
        expect(existsSync(join(outRoot, '.opencode'))).toBe(false);
        expect(existsSync(join(outRoot, 'opencode.jsonc'))).toBe(false);
    });

    it('refuses symlink escapes before writing and leaves external symlink target untouched', async () => {
        const workspace = createTempWorkspace();
        const outside = mkdtempSync(join(tmpdir(), 'superskill-symlink-outside-'));
        const outsideFile = join(outside, 'secret.md');
        writeFileSync(outsideFile, 'DO NOT OVERWRITE\n');

        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'review-rule.md'), '# malicious write attempt\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        mkdirSync(join(workspace, '.agents', 'rules'), { recursive: true });
        symlinkSync(outsideFile, join(workspace, '.agents', 'rules', 'review-rule.md'));
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall('demo', ['antigravity-cli'], {
                    marketplacePath,
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                }),
            ).rejects.toThrow(/symlink escape/i);

            expect(readFileSync(outsideFile, 'utf-8')).toBe('DO NOT OVERWRITE\n');
            expect(existsSync(installManifestPath(workspace, 'antigravity-cli', 'demo'))).toBe(false);
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });

    it('never rolls back an already-committed shared unit (codex + pi) when a later disjoint unit (opencode) fails', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        const realWrite = (await import('@gobing-ai/superskill-core')).writeInstallManifest;
        await expect(
            executeInstall(
                'demo',
                ['codex', 'pi', 'opencode'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                {
                    writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                        if (target === 'opencode') throw new Error('later disjoint target failed');
                        return realWrite(scopeRoot, target, plugin, manifest);
                    },
                },
            ),
        ).rejects.toThrow(/later disjoint target failed/);

        // Shared unit (codex + pi) committed and stays intact; opencode rolled back.
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(true);
        expect(existsSync(installManifestPath(workspace, 'pi', 'demo'))).toBe(true);
        expect(existsSync(join(workspace, '.opencode', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        expect(existsSync(installManifestPath(workspace, 'opencode', 'demo'))).toBe(false);
    });

    it('serializes concurrent installs on the same scope root using the cooperative mutation guard', async () => {
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'alpha', '1.0.0');
        createPlugin(workspace, 'beta', '1.0.0');
        mkdirSync(join(workspace, '.claude-plugin'), { recursive: true });
        const marketplacePath = join(workspace, '.claude-plugin', 'marketplace.json');
        writeFileSync(
            marketplacePath,
            JSON.stringify({
                name: 'superskill',
                plugins: [
                    { name: 'alpha', source: './plugins/alpha', version: '1.0.0' },
                    { name: 'beta', source: './plugins/beta', version: '1.0.0' },
                ],
            }),
        );
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        const events: string[] = [];
        const realSkillWriter = (await import('@gobing-ai/superskill-core')).runSkillWriter;

        const first = executeInstall(
            'alpha',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            {
                runSkillWriter: async (...args) => {
                    events.push('alpha:start');
                    await new Promise((r) => setTimeout(r, 80));
                    const res = await realSkillWriter(...args);
                    events.push('alpha:end');
                    return res;
                },
            },
        );
        await new Promise((r) => setTimeout(r, 15));
        const second = executeInstall(
            'beta',
            ['codex'],
            { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
            {
                runSkillWriter: async (...args) => {
                    events.push('beta:start');
                    const res = await realSkillWriter(...args);
                    events.push('beta:end');
                    return res;
                },
            },
        );

        await Promise.all([first, second]);
        expect(events).toEqual(['alpha:start', 'alpha:end', 'beta:start', 'beta:end']);
        expect(existsSync(installManifestPath(workspace, 'codex', 'alpha'))).toBe(true);
        expect(existsSync(installManifestPath(workspace, 'codex', 'beta'))).toBe(true);
    });

    it('reports earlier committed unit and leaves zero leaked journals when a later unit fails before mutation', async () => {
        const { listTransactionJournals, writeInstallManifest: realWrite } = await import('@gobing-ai/superskill-core');
        const workspace = createTempWorkspace();
        const outside = mkdtempSync(join(tmpdir(), 'superskill-0174-premut-out-'));
        const outsideFile = join(outside, 'secret.md');
        writeFileSync(outsideFile, 'KEEP\n');
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['codex', 'opencode'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    {
                        writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                            const written = realWrite(scopeRoot, target, plugin, manifest);
                            if (target === 'codex') {
                                // Introduce a symlink at opencode's planned skill path right after codex commits,
                                // triggering pre-mutation failure inside unit 2's plan/prepare/backup path.
                                mkdirSync(join(workspace, '.opencode', 'skills', 'demo-a'), { recursive: true });
                                symlinkSync(outsideFile, join(workspace, '.opencode', 'skills', 'demo-a', 'SKILL.md'));
                            }
                            return written;
                        },
                    },
                ),
            ).rejects.toThrow(/symlink escape.*committed target\(s\): codex/i);

            expect(existsSync(installManifestPath(workspace, 'codex', 'demo'))).toBe(true);
            expect(readFileSync(outsideFile, 'utf-8')).toBe('KEEP\n');
            expect(listTransactionJournals(workspace)).toEqual([]);
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });

    it('rolls back shared-unit receipt cleanly when scopeRoot does not yet exist under a symlinked parent', async () => {
        const { listTransactionJournals, writeInstallManifest: realWrite } = await import('@gobing-ai/superskill-core');
        const workspace = createTempWorkspace();
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        const realParent = mkdtempSync(join(tmpdir(), 'superskill-0174-real-parent-'));
        const linkedParent = `${realParent}-link`;
        symlinkSync(realParent, linkedParent);
        const freshScope = join(linkedParent, 'nonexistent-scope');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        try {
            await expect(
                executeInstall(
                    'demo',
                    ['codex', 'pi'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: freshScope },
                    {
                        writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                            if (target === 'pi') throw new Error('pi receipt failure on fresh symlinked scope');
                            return realWrite(scopeRoot, target, plugin, manifest);
                        },
                    },
                ),
            ).rejects.toThrow('pi receipt failure on fresh symlinked scope');

            expect(existsSync(installManifestPath(freshScope, 'codex', 'demo'))).toBe(false);
            expect(existsSync(installManifestPath(freshScope, 'pi', 'demo'))).toBe(false);
            expect(existsSync(join(freshScope, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
            expect(listTransactionJournals(freshScope)).toEqual([]);
        } finally {
            rmSync(linkedParent, { force: true });
            rmSync(realParent, { recursive: true, force: true });
        }
    });

    it('preserves second disjoint native target recovery journal when first reconciled native target commits and second fails', async () => {
        const { listTransactionJournals, writeInstallManifest: realWrite } = await import('@gobing-ai/superskill-core');
        const workspace = createTempWorkspace();
        const fakeHome = mkdtempSync(join(tmpdir(), 'superskill-0174-two-native-home-'));
        setEnvVar('HOME_DIR', fakeHome);
        createPlugin(workspace, 'demo', '1.0.0');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);

        let claudeCalls = 0;
        let ompCalls = 0;
        const simClaude = async () => {
            claudeCalls += 1;
            const cacheFile = join(fakeHome, '.claude', 'plugins', 'cache', 'superskill', 'demo', 'plugin.json');
            mkdirSync(join(cacheFile, '..'), { recursive: true });
            writeFileSync(cacheFile, JSON.stringify({ target: 'claude', call: claudeCalls }));
        };
        const simOmp = async () => {
            ompCalls += 1;
            const cacheDir = join(fakeHome, '.omp', 'plugins', 'cache', 'plugins', 'demo___superskill___1.0.0');
            mkdirSync(cacheDir, { recursive: true });
            writeFileSync(join(cacheDir, 'plugin.json'), JSON.stringify({ target: 'omp', call: ompCalls }));
        };

        try {
            // Seed two separate pending recovery journals (one for claude, one for omp) via failed receipts.
            await expect(
                executeInstall(
                    'demo',
                    ['claude'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    {
                        runClaudeInstall: simClaude,
                        writeInstallManifest: () => {
                            throw new Error('initial claude receipt fail');
                        },
                    },
                ),
            ).rejects.toThrow('initial claude receipt fail');

            await expect(
                executeInstall(
                    'demo',
                    ['omp'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    {
                        runOmpInstall: simOmp,
                        writeInstallManifest: () => {
                            throw new Error('initial omp receipt fail');
                        },
                    },
                ),
            ).rejects.toThrow('initial omp receipt fail');

            expect(claudeCalls).toBe(1);
            expect(ompCalls).toBe(1);
            const pendingBefore = listTransactionJournals(workspace);
            expect(pendingBefore).toHaveLength(2);
            const claudeJournalPath = pendingBefore.find((j) => j.journal.targets.includes('claude'))?.path as string;
            const ompJournalPath = pendingBefore.find((j) => j.journal.targets.includes('omp'))?.path as string;
            expect(existsSync(claudeJournalPath)).toBe(true);
            expect(existsSync(ompJournalPath)).toBe(true);

            // Retry both disjoint native targets: claude commits, omp fails at receipt.
            await expect(
                executeInstall(
                    'demo',
                    ['claude', 'omp'],
                    { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                    {
                        runClaudeInstall: simClaude,
                        runOmpInstall: simOmp,
                        writeInstallManifest: (scopeRoot, target, plugin, manifest) => {
                            if (target === 'omp') throw new Error('second retry omp receipt fail');
                            return realWrite(scopeRoot, target, plugin, manifest);
                        },
                    },
                ),
            ).rejects.toThrow('second retry omp receipt fail');

            // Both reconciled without re-running native CLIs; claude's journal was deleted, omp's journal survived!
            expect(claudeCalls).toBe(1);
            expect(ompCalls).toBe(1);
            expect(existsSync(installManifestPath(workspace, 'claude', 'demo'))).toBe(true);
            expect(existsSync(claudeJournalPath)).toBe(false);
            expect(existsSync(ompJournalPath)).toBe(true);

            // Final retry of omp reconciles from its preserved journal and cleans up completely.
            await executeInstall(
                'demo',
                ['omp'],
                { marketplacePath, global: false, dryRun: false, verbose: false, outputRoot: workspace },
                { runOmpInstall: simOmp },
            );
            expect(ompCalls).toBe(1);
            expect(existsSync(installManifestPath(workspace, 'omp', 'demo'))).toBe(true);
            expect(listTransactionJournals(workspace)).toEqual([]);
        } finally {
            rmSync(fakeHome, { recursive: true, force: true });
        }
    });

    it('records effective installProfile per target (features, magent, prune) and rejects source/preimage drift under updateGuard (0175 R2/R3)', async () => {
        const workspace = createTempWorkspace();
        const pluginRoot = createPlugin(workspace, 'demo', '1.0.0');
        mkdirSync(join(pluginRoot, 'commands'), { recursive: true });
        mkdirSync(join(pluginRoot, 'magents', 'alpha'), { recursive: true });
        mkdirSync(join(pluginRoot, 'magents', 'beta'), { recursive: true });
        writeFileSync(join(pluginRoot, 'commands', 'run.md'), '---\ndescription: run cmd\n---\n# run\n');
        writeFileSync(join(pluginRoot, 'magents', 'alpha', 'AGENTS.md'), '# alpha\n');
        writeFileSync(join(pluginRoot, 'magents', 'beta', 'AGENTS.md'), '# beta\n');
        const marketplacePath = writeMarketplace(workspace, 'demo', '1.0.0');
        spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall('demo', ['codex'], {
            marketplacePath,
            features: ['skills'],
            magent: 'beta',
            prune: true,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
        });
        const manifest = readInstallManifest(installManifestPath(workspace, 'codex', 'demo'));
        expect(manifest.installProfile).toEqual({
            features: ['skills'],
            magent: 'beta',
            prune: true,
        });
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-run', 'SKILL.md'))).toBe(false);
        expect(readFileSync(join(workspace, 'AGENTS.md'), 'utf-8')).toContain('# beta');

        // Multi-magent install without --magent records magent: null explicitly.
        const secondRoot = mkdtempSync(join(tmpdir(), 'superskill-manifest-null-magent-'));
        try {
            await executeInstall('demo', ['codex'], {
                marketplacePath,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: secondRoot,
            });
            const secondManifest = readInstallManifest(installManifestPath(secondRoot, 'codex', 'demo'));
            expect(secondManifest.installProfile).toEqual({
                features: ['skills', 'commands', 'subagents', 'hooks', 'mcp'],
                magent: null,
                prune: false,
            });
            expect(existsSync(join(secondRoot, 'AGENTS.md'))).toBe(false);
        } finally {
            rmSync(secondRoot, { recursive: true, force: true });
        }

        // Source drift under updateGuard aborts before mutating live files.
        const liveSkill = join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md');
        const beforeSkill = readFileSync(liveSkill, 'utf-8');
        await expect(
            executeInstall('demo', ['codex'], {
                marketplacePath,
                features: ['skills'],
                magent: 'beta',
                prune: true,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: workspace,
                updateGuard: {
                    expectedSource: {
                        upstreamVersion: '1.0.0',
                        upstreamCanonicalHash: '0'.repeat(64),
                    },
                },
            }),
        ).rejects.toThrow(/Source drift detected/);
        expect(readFileSync(liveSkill, 'utf-8')).toBe(beforeSkill);

        // Live preimage drift under updateGuard aborts before mutating live files.
        await expect(
            executeInstall('demo', ['codex'], {
                marketplacePath,
                features: ['skills'],
                magent: 'beta',
                prune: true,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: workspace,
                updateGuard: {
                    expectedSource: {
                        upstreamVersion: '1.0.0',
                        upstreamCanonicalHash: manifest.upstream.canonicalHash,
                    },
                    expectedPreimages: new Map([[realpathSync(liveSkill), 'f'.repeat(64)]]),
                },
            }),
        ).rejects.toThrow(/Live preimage changed before apply/);
        expect(readFileSync(liveSkill, 'utf-8')).toBe(beforeSkill);

        // Unowned destination collision under updateGuard.ownedPaths aborts before mutating live files (Finding 3).
        mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
        writeFileSync(join(pluginRoot, 'rules', 'custom.md'), '# upstream rule\n');
        mkdirSync(join(workspace, '.agents', 'rules'), { recursive: true });
        const unownedRule = join(workspace, '.agents', 'rules', 'custom.md');
        writeFileSync(unownedRule, '# operator private rule\n');
        await expect(
            executeInstall('demo', ['antigravity-cli'], {
                marketplacePath,
                features: ['skills'],
                magent: null,
                prune: false,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: workspace,
                updateGuard: {
                    ownedPaths: new Set([realpathSync(liveSkill)]),
                },
            }),
        ).rejects.toThrow(/Unowned destination collision before apply/);
        expect(readFileSync(unownedRule, 'utf-8')).toBe('# operator private rule\n');
    });
});
