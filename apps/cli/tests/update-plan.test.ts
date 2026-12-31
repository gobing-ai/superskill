import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    ALL_MAP_FEATURES,
    getEnvVar,
    installManifestPath,
    listRegularFilesUnder,
    readInstallManifest,
    removeEnvVar,
    setEnvVar,
    snapshotFiles,
} from '@gobing-ai/superskill-core';
import { executeInstall } from '../src/commands/install';
import { executeUpdate, formatUpdateRow } from '../src/commands/update';
import {
    evaluateTargetUpdate,
    inspectLiveOwnedDrift,
    planTargetEmittedFiles,
    resolveEffectiveManifestProfile,
} from '../src/update-plan';
import { cliVersion } from '../src/version';

const savedHomeDir = getEnvVar('HOME_DIR');
const tempDirs: string[] = [];

function makeTemp(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    if (savedHomeDir === undefined) removeEnvVar('HOME_DIR');
    else setEnvVar('HOME_DIR', savedHomeDir);
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

function createRichPlugin(root: string, name = 'rich', version = '1.0.0'): { pluginRoot: string; market: string } {
    const pluginRoot = join(root, 'plugins', name);
    mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
    mkdirSync(join(pluginRoot, 'commands'), { recursive: true });
    mkdirSync(join(pluginRoot, 'agents'), { recursive: true });
    mkdirSync(join(pluginRoot, 'rules'), { recursive: true });
    mkdirSync(join(pluginRoot, 'scripts', 'hooks'), { recursive: true });
    mkdirSync(join(pluginRoot, 'magents', 'main'), { recursive: true });
    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name, version }));
    writeFileSync(join(pluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: skill 1\n---\n# skill 1\n');
    writeFileSync(join(pluginRoot, 'commands', 'c1.md'), '---\ndescription: cmd 1\n---\n# cmd 1\n');
    writeFileSync(
        join(pluginRoot, 'agents', 'a1.md'),
        '---\nname: a1\ndescription: agent 1\nmodel-tier: execution\n---\n# agent 1\n',
    );
    writeFileSync(join(pluginRoot, 'rules', 'r1.md'), '# rule 1\n');
    writeFileSync(join(pluginRoot, 'scripts', 'hooks', 'guard.ts'), 'export const ok = true;\n');
    writeFileSync(join(pluginRoot, 'magents', 'main', 'AGENTS.md'), '# main persona\n');
    writeFileSync(
        join(pluginRoot, 'hooks.json'),
        JSON.stringify({
            hooks: {
                PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo check' }] }],
            },
        }),
    );
    writeFileSync(
        join(pluginRoot, 'mcp.json'),
        JSON.stringify({ mcpServers: { demo: { command: 'echo', args: ['mcp'] } } }),
    );
    mkdirSync(join(root, '.claude-plugin'), { recursive: true });
    const market = join(root, '.claude-plugin', 'marketplace.json');
    writeFileSync(
        market,
        JSON.stringify({ name: 'superskill', plugins: [{ name, source: `./plugins/${name}`, version }] }),
    );
    return { pluginRoot, market };
}

describe('update-plan (task 0175)', () => {
    it('plans byte-identical emitted files for codex, pi (hooks + extensions), hermes, opencode, antigravity-cli, and antigravity-ide across project and global layouts', async () => {
        const root = makeTemp('update-plan-targets-');
        const { pluginRoot, market } = createRichPlugin(root);
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        // Project-mode installs and evaluations for codex, pi (hooks), hermes, opencode, antigravity-cli, antigravity-ide
        for (const target of ['codex', 'pi', 'hermes', 'opencode', 'antigravity-cli', 'antigravity-ide'] as const) {
            const scope = makeTemp(`update-plan-proj-${target}-`);
            await executeInstall('rich', [target], {
                marketplacePath: market,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            const manifest = readInstallManifest(installManifestPath(scope, target, 'rich'));
            const currentUpstream = snapshotFiles(pluginRoot, listRegularFilesUnder(pluginRoot));
            const evalRes = await evaluateTargetUpdate({
                manifest,
                target,
                pluginRoot,
                profile: manifest.installProfile ?? { features: [...ALL_MAP_FEATURES], magent: 'main', prune: false },
                currentUpstream,
                resolution: { channel: 'marketplace', upstreamVersion: '1.0.0', marketplaceLocator: market },
                global: false,
                scopeRoot: scope,
                homeRoot: scope,
                outputRoot: scope,
                cliVersion,
            });
            expect(evalRes.comparison.conflictingPaths).toEqual([]);
            expect(evalRes.comparison.localChangedPaths).toEqual([]);
            expect(evalRes.comparison.missingPaths).toEqual([]);
            expect(evalRes.comparison.applyPaths).toEqual([]);
        }

        // Global-mode plans for opencode, antigravity-cli, and antigravity-ide (covers global path remapping & config seeding)
        for (const target of ['opencode', 'antigravity-cli', 'antigravity-ide'] as const) {
            const fakeHome = makeTemp(`update-plan-global-${target}-`);
            setEnvVar('HOME_DIR', fakeHome);
            // Seed empty antigravity mcp_config.json and opencode.json to exercise shared config seeding branches.
            if (target === 'opencode') {
                mkdirSync(join(fakeHome, '.config', 'opencode'), { recursive: true });
                writeFileSync(join(fakeHome, '.config', 'opencode', 'opencode.json'), '{}\n');
            } else {
                mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
                writeFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), '');
            }
            const plan = await planTargetEmittedFiles({
                plugin: 'rich',
                pluginRoot,
                target,
                profile: { features: [...ALL_MAP_FEATURES], magent: 'main', prune: false },
                global: true,
                scopeRoot: fakeHome,
                homeRoot: fakeHome,
                resolution: { channel: 'marketplace', upstreamVersion: '1.0.0', marketplaceLocator: market },
                manifestInstalledAt: '2026-08-31T18:00:00.000Z',
                manifestSuperskillVersion: cliVersion,
                cliVersion,
            });
            const rels = [...plan.files.values()].map((f) => f.relativePath);
            if (target === 'opencode') {
                expect(rels).toContain('.config/opencode/skills/rich-s1/SKILL.md');
                expect(rels).toContain('.config/opencode/commands/rich-c1.md');
                // Task 0191: OpenCode 2.x gets one generated module per hook, never rulesync's shared file.
                expect(rels).toContain('.config/opencode/plugins/superskill-rich-check.js');
                expect(rels).not.toContain('.config/opencode/plugins/rulesync-hooks.js');
                // Task 0186: MCP entries are writer-owned, so update planning no longer replays
                // the whole opencode config through rulesync.
                expect(rels).not.toContain('.config/opencode/opencode.json');
            } else if (target === 'antigravity-cli') {
                expect(rels).toContain('.gemini/antigravity-cli/skills/rich-s1/SKILL.md');
                expect(rels).toContain('.gemini/config/hooks.json');
                expect(rels).toContain(['.gemini/config', 'rules/r1.md'].join('/'));
                expect(rels).not.toContain('.gemini/config/mcp_config.json');
            } else {
                expect(rels).toContain('.gemini/config/skills/rich-s1/SKILL.md');
                expect(rels).toContain('.gemini/config/hooks.json');
                expect(rels).not.toContain('.gemini/config/mcp_config.json');
            }
        }

        // Pi extension bundle planning + evaluation
        const piExtRoot = makeTemp('update-plan-pi-ext-');
        const extPluginRoot = join(piExtRoot, 'plugins', 'piext');
        mkdirSync(join(extPluginRoot, 'skills'), { recursive: true });
        mkdirSync(join(extPluginRoot, 'extensions'), { recursive: true });
        writeFileSync(
            join(extPluginRoot, 'plugin.json'),
            JSON.stringify({ name: 'piext', version: '1.0.0', extensions: { pi: ['extensions/hello.ts'] } }),
        );
        writeFileSync(join(extPluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: s1\n---\n# s1\n');
        writeFileSync(join(extPluginRoot, 'extensions', 'hello.ts'), 'export default function hello() { return 1; }\n');
        mkdirSync(join(piExtRoot, '.claude-plugin'), { recursive: true });
        const extMarket = join(piExtRoot, '.claude-plugin', 'marketplace.json');
        writeFileSync(
            extMarket,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'piext', source: './plugins/piext', version: '1.0.0' }],
            }),
        );
        const piScope = makeTemp('update-plan-pi-scope-');
        await executeInstall('piext', ['pi'], {
            marketplacePath: extMarket,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: piScope,
        });
        const piManifest = readInstallManifest(installManifestPath(piScope, 'pi', 'piext'));
        const piEval = await evaluateTargetUpdate({
            manifest: piManifest,
            target: 'pi',
            pluginRoot: extPluginRoot,
            profile: piManifest.installProfile ?? { features: [...ALL_MAP_FEATURES], magent: null, prune: false },
            currentUpstream: snapshotFiles(extPluginRoot, listRegularFilesUnder(extPluginRoot)),
            resolution: { channel: 'marketplace', upstreamVersion: '1.0.0', marketplaceLocator: extMarket },
            global: false,
            scopeRoot: piScope,
            homeRoot: piScope,
            outputRoot: piScope,
            cliVersion,
        });
        expect(piEval.comparison.conflictingPaths).toEqual([]);
        expect(piEval.comparison.localChangedPaths).toEqual([]);
        expect(piEval.comparison.missingPaths).toEqual([]);
        expect(
            [...piEval.plannedFiles.values()].some((f) => f.relativePath === '.pi/agent/plugins/piext/hello.ts'),
        ).toBe(true);

        stdout.mockRestore();
        // WHY: Runs the native writers + Bun.build across 6 targets and global/project layouts (~3.1-5.1s under load).
    }, 30_000);

    it('detects unsafe symlinked live files in inspectLiveOwnedDrift and evaluateTargetUpdate', async () => {
        const root = makeTemp('update-plan-symlink-');
        const { pluginRoot, market } = createRichPlugin(root, 'sym', '1.0.0');
        const scope = makeTemp('update-plan-sym-scope-');
        const outside = makeTemp('update-plan-sym-out-');
        writeFileSync(join(outside, 'secret.md'), 'secret');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        await executeInstall('sym', ['antigravity-cli'], {
            marketplacePath: market,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: scope,
        });
        stdout.mockRestore();

        const liveRule = join(scope, '.agents', 'rules', 'r1.md');
        rmSync(liveRule);
        symlinkSync(join(outside, 'secret.md'), liveRule);

        const manifest = readInstallManifest(installManifestPath(scope, 'antigravity-cli', 'sym'));
        const drift = inspectLiveOwnedDrift(manifest, scope, scope);
        expect(drift.unsafePaths.has('.agents/rules/r1.md')).toBe(true);

        const evalRes = await evaluateTargetUpdate({
            manifest,
            target: 'antigravity-cli',
            pluginRoot,
            profile: manifest.installProfile ?? { features: [...ALL_MAP_FEATURES], magent: 'main', prune: false },
            currentUpstream: snapshotFiles(pluginRoot, listRegularFilesUnder(pluginRoot)),
            resolution: { channel: 'marketplace', upstreamVersion: '1.0.0', marketplaceLocator: market },
            global: false,
            scopeRoot: scope,
            homeRoot: scope,
            outputRoot: scope,
            cliVersion,
        });
        expect(evalRes.comparison.conflictingPaths).toContain('.agents/rules/r1.md');
    });

    it('covers all legacy resolveEffectiveManifestProfile ambiguity and unambiguity branches', () => {
        const root = makeTemp('update-plan-legacy-');
        const { pluginRoot } = createRichPlugin(root, 'leg', '1.0.0');
        const scope = makeTemp('update-plan-leg-scope-');
        const fullUpstream = snapshotFiles(pluginRoot, listRegularFilesUnder(pluginRoot));

        const makeLegacyManifest = (installedPaths: string[], upstreamSnap = fullUpstream) => {
            for (const rel of installedPaths) {
                const abs = join(scope, ...rel.split('/'));
                mkdirSync(join(abs, '..'), { recursive: true });
                writeFileSync(abs, '# content\n');
            }
            const installed = snapshotFiles(
                scope,
                installedPaths.map((rel) => join(scope, ...rel.split('/'))),
            );
            return {
                schemaVersion: 1 as const,
                plugin: 'leg',
                target: 'codex',
                channel: 'marketplace' as const,
                upstreamVersion: '1.0.0',
                installedAt: '2026-08-31T18:00:00.000Z',
                superskillVersion: '0.3.19',
                installed,
                upstream: upstreamSnap,
            };
        };

        // 1. All 5 classes present + single magent installed → unambiguous!
        const allManifest = makeLegacyManifest([
            '.agents/skills/leg-s1/SKILL.md',
            '.agents/skills/leg-c1/SKILL.md',
            '.agents/skills/leg-a1/SKILL.md',
            '.codex/hooks.json',
            '.codex/config.toml',
            'AGENTS.md',
        ]);
        const unambiguous = resolveEffectiveManifestProfile({
            manifest: allManifest,
            manifestPath: installManifestPath(scope, 'codex', 'leg'),
            pluginRoot,
            target: 'codex',
            global: false,
            scopeRoot: scope,
            homeRoot: scope,
            outputRoot: scope,
        });
        expect(unambiguous).toEqual({
            ok: true,
            profile: { features: [...ALL_MAP_FEATURES], magent: 'main', prune: false },
        });

        // 2. Single magent shipped both then and now, but AGENTS.md absent from legacy installed → ambiguous!
        const missingMagentManifest = makeLegacyManifest([
            '.agents/skills/leg-s1/SKILL.md',
            '.agents/skills/leg-c1/SKILL.md',
            '.agents/skills/leg-a1/SKILL.md',
            '.codex/hooks.json',
            '.codex/config.toml',
        ]);
        const missingMagentRes = resolveEffectiveManifestProfile({
            manifest: missingMagentManifest,
            manifestPath: installManifestPath(scope, 'codex', 'leg'),
            pluginRoot,
            target: 'codex',
            global: false,
            scopeRoot: scope,
            homeRoot: scope,
            outputRoot: scope,
        });
        expect(missingMagentRes.ok).toBe(false);
        if (!missingMagentRes.ok) expect(missingMagentRes.reason).toContain('omits AGENTS.md');

        // 3. Legacy manifest has AGENTS.md but upstream removed magents/ → ambiguous!
        const noMagentPlugin = makeTemp('update-plan-nomagent-');
        mkdirSync(join(noMagentPlugin, 'skills'), { recursive: true });
        writeFileSync(join(noMagentPlugin, 'skills', 's1.md'), '---\nname: s1\ndescription: s1\n---\n# s1\n');
        const orphanMagentRes = resolveEffectiveManifestProfile({
            manifest: allManifest,
            manifestPath: installManifestPath(scope, 'codex', 'leg'),
            pluginRoot: noMagentPlugin,
            target: 'codex',
            global: false,
            scopeRoot: scope,
            homeRoot: scope,
            outputRoot: scope,
        });
        expect(orphanMagentRes.ok).toBe(false);
        if (!orphanMagentRes.ok) expect(orphanMagentRes.reason).toContain('no longer ships a magent');

        // 4. Legacy manifest when configFeatures excludes an upstream artifact class → ambiguous!
        const configConflictRes = resolveEffectiveManifestProfile({
            manifest: allManifest,
            manifestPath: installManifestPath(scope, 'codex', 'leg'),
            pluginRoot,
            target: 'codex',
            global: false,
            scopeRoot: scope,
            homeRoot: scope,
            outputRoot: scope,
            configFeatures: ['skills'],
        });
        expect(configConflictRes.ok).toBe(false);
        if (!configConflictRes.ok) expect(configConflictRes.reason).toContain('superskill.jsonc excludes');

        // 5. Legacy manifest where v1 had only skills and v2 introduced hooks → ambiguous!
        const v1OnlyPlugin = makeTemp('update-plan-v1only-');
        mkdirSync(join(v1OnlyPlugin, 'skills'), { recursive: true });
        writeFileSync(join(v1OnlyPlugin, 'skills', 's1.md'), '---\nname: s1\ndescription: s1\n---\n# s1\n');
        const v1Snap = snapshotFiles(v1OnlyPlugin, listRegularFilesUnder(v1OnlyPlugin));
        const v1Legacy = makeLegacyManifest(['.agents/skills/leg-s1/SKILL.md'], v1Snap);
        const addedClassRes = resolveEffectiveManifestProfile({
            manifest: v1Legacy,
            manifestPath: installManifestPath(scope, 'codex', 'leg'),
            pluginRoot,
            target: 'codex',
            global: false,
            scopeRoot: scope,
            homeRoot: scope,
            outputRoot: scope,
        });
        expect(addedClassRes.ok).toBe(false);
        if (!addedClassRes.ok) expect(addedClassRes.reason).toContain('introduced new artifact');
    });

    it('blocks cross-target shared-path writes when sibling targets have incompatible plans or conflicts', async () => {
        const root = makeTemp('update-plan-cross-');
        const { pluginRoot, market } = createRichPlugin(root, 'shared', '1.0.0');
        const projectRoot = makeTemp('update-plan-cross-proj-');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        // Install codex with prune:true and pi with prune:false on the same shared .agents/skills root.
        await executeInstall('shared', ['codex'], {
            marketplacePath: market,
            features: ['skills'],
            magent: null,
            prune: true,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projectRoot,
        });
        await executeInstall('shared', ['pi'], {
            marketplacePath: market,
            features: ['skills', 'commands'],
            magent: null,
            prune: false,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projectRoot,
        });

        // Edit shared skill locally AND modify it upstream → codex conflicts, which must block pi on the shared path too!
        const sharedSkill = join(projectRoot, '.agents', 'skills', 'shared-s1', 'SKILL.md');
        writeFileSync(sharedSkill, '# local edit on shared skill\n');
        writeFileSync(join(pluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: skill 1\n---\n# upstream v2\n');
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'shared', source: './plugins/shared', version: '2.0.0' }],
            }),
        );

        stdout.mockClear();
        const code = await executeUpdate(
            'shared',
            ['codex', 'pi'],
            { check: true, json: true, global: false, outputRoot: projectRoot },
            { listBundledPlugins: () => [] },
        );
        const out = stdout.mock.calls.map((c) => String(c[0])).join('');
        stdout.mockRestore();
        expect(code).toBe(2);
        const envelope = JSON.parse(out) as { rows: Array<{ status: string; conflictingPaths?: string[] }> };
        expect(envelope.rows[0]?.status).toBe('unavailable');
        expect(envelope.rows[0]?.conflictingPaths).toContain('.agents/skills/shared-s1/SKILL.md');
        expect(readFileSync(sharedSkill, 'utf-8')).toBe('# local edit on shared skill\n');
    });

    it('formats plugin unchecked, unavailable conflicts, and >5 diagnostic path lists cleanly', () => {
        expect(
            formatUpdateRow({
                kind: 'plugin',
                name: 'demo',
                status: 'unchecked',
                reason: "native target 'claude' has no planned emitted output",
                localChangedPaths: ['.claude/rules/r1.md'],
            }),
        ).toBe(
            "demo: unchecked: native target 'claude' has no planned emitted output\n    local change: .claude/rules/r1.md",
        );

        const seven = Array.from({ length: 7 }, (_v, i) => `r${i + 1}.md`);
        const conflictLine = formatUpdateRow({
            kind: 'plugin',
            name: 'demo',
            status: 'unavailable',
            reason: 'refusing conflicting update on 7 path(s)',
            conflictingPaths: seven,
            missingPaths: ['gone.md'],
        });
        expect(conflictLine).toContain('demo: unavailable: refusing conflicting update on 7 path(s)');
        expect(conflictLine).toContain('    conflict: r1.md');
        expect(conflictLine).toContain('    conflict: +2 more');
        expect(conflictLine).toContain('    missing: gone.md');
    });

    it('Finding 1a: updates distinct compatible profiles sharing .agents/skills sequentially without false preimage drift', async () => {
        const root = makeTemp('update-plan-seq-');
        const { pluginRoot, market } = createRichPlugin(root, 'seq', '1.0.0');
        const projectRoot = makeTemp('update-plan-seq-proj-');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        await executeInstall('seq', ['codex'], {
            marketplacePath: market,
            features: ['skills'],
            magent: null,
            prune: false,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projectRoot,
        });
        await executeInstall('seq', ['pi'], {
            marketplacePath: market,
            features: ['skills', 'subagents'],
            magent: null,
            prune: false,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projectRoot,
        });

        // Upstream bumps both the shared skill and the subagent.
        writeFileSync(join(pluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: skill 1\n---\n# skill v2\n');
        writeFileSync(
            join(pluginRoot, 'agents', 'a1.md'),
            '---\nname: a1\ndescription: agent 1\nmodel-tier: execution\n---\n# agent v2\n',
        );
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'seq', source: './plugins/seq', version: '2.0.0' }],
            }),
        );

        stdout.mockClear();
        const applyCode = await executeUpdate(
            'seq',
            ['codex', 'pi'],
            { check: false, global: false, outputRoot: projectRoot },
            { listBundledPlugins: () => [] },
        );
        expect(applyCode).toBe(0);
        expect(readFileSync(join(projectRoot, '.agents', 'skills', 'seq-s1', 'SKILL.md'), 'utf-8')).toContain(
            '# skill v2',
        );
        expect(readFileSync(join(projectRoot, '.pi', 'agent', 'agents', 'seq-a1.md'), 'utf-8')).toContain('# agent v2');
        expect(existsSync(join(projectRoot, '.codex', 'agents', 'seq-a1.toml'))).toBe(false);

        // Both targets are now current at v2 with their distinct installProfiles intact.
        stdout.mockClear();
        const checkCode = await executeUpdate(
            'seq',
            ['codex', 'pi'],
            { check: true, json: true, global: false, outputRoot: projectRoot },
            { listBundledPlugins: () => [] },
        );
        const out = stdout.mock.calls.map((c) => String(c[0])).join('');
        stdout.mockRestore();
        expect(checkCode).toBe(0);
        const env = JSON.parse(out) as { rows: Array<{ status: string }> };
        expect(env.rows[0]?.status).toBe('current');
        expect(readInstallManifest(installManifestPath(projectRoot, 'codex', 'seq')).installProfile?.features).toEqual([
            'skills',
        ]);
        expect(readInstallManifest(installManifestPath(projectRoot, 'pi', 'seq')).installProfile?.features).toEqual([
            'skills',
            'subagents',
        ]);
    });

    it('Finding 1b: detects cross-target --prune conflict in shared .agents/skills at --check and refuses apply without deleting sibling files', async () => {
        const root = makeTemp('update-plan-prune-x-');
        const { pluginRoot, market } = createRichPlugin(root, 'prunex', '1.0.0');
        const projectRoot = makeTemp('update-plan-prune-x-proj-');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        // codex has prune:true + features:['skills'], while pi owns .agents/skills/prunex-c1 via features:['skills','commands'].
        await executeInstall('prunex', ['codex'], {
            marketplacePath: market,
            features: ['skills'],
            magent: null,
            prune: true,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projectRoot,
        });
        await executeInstall('prunex', ['pi'], {
            marketplacePath: market,
            features: ['skills', 'commands'],
            magent: null,
            prune: false,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projectRoot,
        });

        const piCmdSkill = join(projectRoot, '.agents', 'skills', 'prunex-c1', 'SKILL.md');
        const piCmdBefore = readFileSync(piCmdSkill, 'utf-8');

        // Upstream updates skill v2 (no local edits at all — pure cross-target prune conflict!).
        writeFileSync(join(pluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: skill 1\n---\n# skill v2\n');
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'prunex', source: './plugins/prunex', version: '2.0.0' }],
            }),
        );

        stdout.mockClear();
        const checkCode = await executeUpdate(
            'prunex',
            ['codex', 'pi'],
            { check: true, json: true, global: false, outputRoot: projectRoot },
            { listBundledPlugins: () => [] },
        );
        const checkOut = stdout.mock.calls.map((c) => String(c[0])).join('');
        expect(checkCode).toBe(2);
        const env = JSON.parse(checkOut) as { rows: Array<{ status: string; conflictingPaths?: string[] }> };
        expect(env.rows[0]?.status).toBe('unavailable');
        expect(env.rows[0]?.conflictingPaths).toContain('.agents/skills/prunex-c1/SKILL.md');

        // Mutating apply also exits 2, refuses apply, and leaves pi's command skill completely intact.
        stdout.mockClear();
        const applyCode = await executeUpdate(
            'prunex',
            ['codex', 'pi'],
            { check: false, global: false, outputRoot: projectRoot },
            { listBundledPlugins: () => [] },
        );
        const applyOut = stdout.mock.calls.map((c) => String(c[0])).join('');
        stdout.mockRestore();
        expect(applyCode).toBe(2);
        expect(applyOut).not.toContain('Updating prunex…');
        expect(readFileSync(piCmdSkill, 'utf-8')).toBe(piCmdBefore);
    });

    it('R2 remediation: applies clean v1->v2 update for Pi extension-bundle plugin with settings.json and foreign .pi/hooks.json present', async () => {
        const root = makeTemp('update-plan-piext-apply-');
        const extPluginRoot = join(root, 'plugins', 'piext');
        mkdirSync(join(extPluginRoot, 'skills'), { recursive: true });
        mkdirSync(join(extPluginRoot, 'extensions'), { recursive: true });
        writeFileSync(
            join(extPluginRoot, 'plugin.json'),
            JSON.stringify({ name: 'piext', version: '1.0.0', extensions: { pi: ['extensions/hello.ts'] } }),
        );
        writeFileSync(join(extPluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: s1\n---\n# s1 v1\n');
        writeFileSync(
            join(extPluginRoot, 'extensions', 'hello.ts'),
            'export default function hello() { return "v1"; }\n',
        );
        mkdirSync(join(root, '.claude-plugin'), { recursive: true });
        const market = join(root, '.claude-plugin', 'marketplace.json');
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'piext', source: './plugins/piext', version: '1.0.0' }],
            }),
        );

        const scope = makeTemp('update-plan-piext-scope-');
        // Pre-existing foreign .pi/hooks.json must not cause false unowned collision when untouched by prunePiShimHooks.
        mkdirSync(join(scope, '.pi'), { recursive: true });
        const foreignShim = join(scope, '.pi', 'hooks.json');
        writeFileSync(foreignShim, `${JSON.stringify({ hooks: { custom: [{ command: 'echo user' }] } }, null, 2)}\n`);

        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        await executeInstall('piext', ['pi'], {
            marketplacePath: market,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: scope,
        });
        expect(
            readInstallManifest(installManifestPath(scope, 'pi', 'piext')).installed.files['.pi/agent/settings.json'],
        ).toBeDefined();

        // Upstream updates skill and extension bundle to v2.
        writeFileSync(
            join(extPluginRoot, 'plugin.json'),
            JSON.stringify({ name: 'piext', version: '2.0.0', extensions: { pi: ['extensions/hello.ts'] } }),
        );
        writeFileSync(join(extPluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: s1\n---\n# s1 v2\n');
        writeFileSync(
            join(extPluginRoot, 'extensions', 'hello.ts'),
            'export default function hello() { return "v2"; }\n',
        );
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'piext', source: './plugins/piext', version: '2.0.0' }],
            }),
        );

        stdout.mockClear();
        const applyCode = await executeUpdate(
            'piext',
            ['pi'],
            { check: false, global: false, outputRoot: scope },
            { listBundledPlugins: () => [] },
        );
        expect(applyCode).toBe(0);
        expect(readFileSync(join(scope, '.pi', 'agent', 'plugins', 'piext', 'hello.ts'), 'utf-8')).toContain('"v2"');
        expect(readFileSync(join(scope, '.pi', 'agent', 'settings.json'), 'utf-8')).toContain('plugins/piext');
        expect(readFileSync(foreignShim, 'utf-8')).toContain('echo user');

        stdout.mockClear();
        const checkCode = await executeUpdate(
            'piext',
            ['pi'],
            { check: true, json: true, global: false, outputRoot: scope },
            { listBundledPlugins: () => [] },
        );
        const checkOut = stdout.mock.calls.map((c) => String(c[0])).join('');
        stdout.mockRestore();
        expect(checkCode).toBe(0);
        const env = JSON.parse(checkOut) as { rows: Array<{ status: string }> };
        expect(env.rows[0]?.status).toBe('current');

        // Upstream v3 drops Pi extension → reconciles settings.json and removes obsolete bundle cleanly.
        writeFileSync(join(extPluginRoot, 'plugin.json'), JSON.stringify({ name: 'piext', version: '3.0.0' }));
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'piext', source: './plugins/piext', version: '3.0.0' }],
            }),
        );
        const v3Out = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const v3Code = await executeUpdate(
            'piext',
            ['pi'],
            { check: false, global: false, outputRoot: scope },
            { listBundledPlugins: () => [] },
        );
        v3Out.mockRestore();
        expect(v3Code).toBe(0);
        expect(existsSync(join(scope, '.pi', 'agent', 'plugins', 'piext', 'hello.ts'))).toBe(false);
        expect(readFileSync(join(scope, '.pi', 'agent', 'settings.json'), 'utf-8')).not.toContain('plugins/piext');
    });

    it('keeps a locally edited Pi hook module when upstream drops that hook', async () => {
        const root = makeTemp('update-plan-pi-hook-drop-');
        const { pluginRoot, market } = createRichPlugin(root);
        const hook = (command: string) => [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }];
        const writeHooks = (hooks: Record<string, unknown>) =>
            writeFileSync(join(pluginRoot, 'hooks.json'), JSON.stringify({ hooks }));
        writeHooks({ PreToolUse: hook('echo pre'), PostToolUse: hook('echo post') });
        const scope = makeTemp('update-plan-pi-hook-drop-scope-');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        await executeInstall('rich', ['pi'], {
            marketplacePath: market,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: scope,
        });
        const hookModules = () =>
            Object.keys(readInstallManifest(installManifestPath(scope, 'pi', 'rich')).installed.files).filter((f) =>
                f.includes('extensions/superskill-rich-'),
            );
        const before = hookModules();
        expect(before).toHaveLength(2);

        writeHooks({ PostToolUse: hook('echo post') });
        const dropped = join(scope, before.find((f) => f.endsWith('superskill-rich-pre.ts')) ?? 'missing');
        const edited = `${readFileSync(dropped, 'utf-8')}// local edit\n`;
        writeFileSync(dropped, edited);
        const code = await executeUpdate(
            'rich',
            ['pi'],
            { check: false, global: false, outputRoot: scope },
            { listBundledPlugins: () => [] },
        );
        stdout.mockRestore();

        expect(code).not.toBe(0);
        expect(existsSync(dropped) ? readFileSync(dropped, 'utf-8') : 'deleted').toBe(edited);
    });

    it('R2 remediation: applies clean v1->v2 update for standalone hermes in both project and global scopes', async () => {
        const root = makeTemp('update-plan-hermes-apply-');
        const { pluginRoot, market } = createRichPlugin(root, 'herm', '1.0.0');
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

        // 1. Project scope
        const projScope = makeTemp('update-plan-hermes-proj-');
        await executeInstall('herm', ['hermes'], {
            marketplacePath: market,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: projScope,
        });
        expect(existsSync(join(projScope, '.opencode', 'commands', 'herm-c1.md'))).toBe(true);
        expect(
            readInstallManifest(installManifestPath(projScope, 'hermes', 'herm')).installed.files[
                '.opencode/commands/herm-c1.md'
            ],
        ).toBeDefined();

        // 2. Global scope (HOME_DIR)
        const globalHome = makeTemp('update-plan-hermes-global-');
        setEnvVar('HOME_DIR', globalHome);
        await executeInstall('herm', ['hermes'], {
            marketplacePath: market,
            global: true,
            dryRun: false,
            verbose: false,
        });
        expect(existsSync(join(globalHome, '.config', 'opencode', 'commands', 'herm-c1.md'))).toBe(true);
        expect(
            readInstallManifest(installManifestPath(globalHome, 'hermes', 'herm')).installed.files[
                '.config/opencode/commands/herm-c1.md'
            ],
        ).toBeDefined();

        // Upstream v2 updates skill + command.
        writeFileSync(join(pluginRoot, 'skills', 's1.md'), '---\nname: s1\ndescription: skill 1\n---\n# skill v2\n');
        writeFileSync(join(pluginRoot, 'commands', 'c1.md'), '---\ndescription: cmd 1\n---\n# cmd v2\n');
        writeFileSync(
            market,
            JSON.stringify({
                name: 'superskill',
                plugins: [{ name: 'herm', source: './plugins/herm', version: '2.0.0' }],
            }),
        );

        // Apply project scope update
        stdout.mockClear();
        const projCode = await executeUpdate(
            'herm',
            ['hermes'],
            { check: false, global: false, outputRoot: projScope },
            { listBundledPlugins: () => [] },
        );
        expect(projCode).toBe(0);
        expect(readFileSync(join(projScope, '.hermes', 'skills', 'herm-s1', 'SKILL.md'), 'utf-8')).toContain(
            '# skill v2',
        );
        expect(readFileSync(join(projScope, '.opencode', 'commands', 'herm-c1.md'), 'utf-8')).toContain('# cmd v2');

        stdout.mockClear();
        const projCheck = await executeUpdate(
            'herm',
            ['hermes'],
            { check: true, json: true, global: false, outputRoot: projScope },
            { listBundledPlugins: () => [] },
        );
        expect(projCheck).toBe(0);
        expect(
            (JSON.parse(stdout.mock.calls.map((c) => String(c[0])).join('')) as { rows: Array<{ status: string }> })
                .rows[0]?.status,
        ).toBe('current');

        // Apply global scope update
        stdout.mockClear();
        const globalCode = await executeUpdate(
            'herm',
            ['hermes'],
            { check: false, global: true },
            { listBundledPlugins: () => [] },
        );
        expect(globalCode).toBe(0);
        expect(readFileSync(join(globalHome, '.hermes', 'skills', 'herm-s1', 'SKILL.md'), 'utf-8')).toContain(
            '# skill v2',
        );
        expect(readFileSync(join(globalHome, '.config', 'opencode', 'commands', 'herm-c1.md'), 'utf-8')).toContain(
            '# cmd v2',
        );

        stdout.mockClear();
        const globalCheck = await executeUpdate(
            'herm',
            ['hermes'],
            { check: true, json: true, global: true },
            { listBundledPlugins: () => [] },
        );
        const globalOut = stdout.mock.calls.map((c) => String(c[0])).join('');
        stdout.mockRestore();
        expect(globalCheck).toBe(0);
        expect((JSON.parse(globalOut) as { rows: Array<{ status: string }> }).rows[0]?.status).toBe('current');
    });
});
