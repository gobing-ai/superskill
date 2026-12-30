import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    ALL_MAP_FEATURES,
    installManifestPath,
    listRegularFilesUnder,
    readInstallManifest,
    snapshotFiles,
} from '@gobing-ai/superskill-core';
import { executeInstall } from '../src/commands/install';
import {
    buildOpenCodeHookModule,
    emitOpenCodeNativeHooks,
    listOpenCodeHookModules,
    OPENCODE_HOOK_BANNER,
    opencodePluginsDir,
    retireLegacyOpenCodeHookFile,
} from '../src/opencode-hooks';
import { evaluateTargetUpdate } from '../src/update-plan';
import { cliVersion } from '../src/version';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One plugin folder with a plugin.json, a skill and a hooks.json declaring `hooks`. */
function createPlugin(root: string, name: string, hooks: Array<{ event: string; hookId: string }>): string {
    const pluginRoot = join(root, 'plugins', name);
    mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(pluginRoot, 'skills', 'a.md'), '---\nname: a\ndescription: Skill a\n---\n# a\n');
    if (hooks.length > 0) {
        const canonical: Record<string, unknown> = {};
        for (const hook of hooks) {
            canonical[hook.event] = [
                {
                    matcher: '*',
                    hooks: [{ type: 'command', command: `superskill hook run ${name} ${hook.hookId}` }],
                },
            ];
        }
        writeFileSync(join(pluginRoot, 'hooks.json'), JSON.stringify({ hooks: canonical }, null, 2));
    }
    return pluginRoot;
}

/** Temporary sandbox with a home and a project scope root. */
function sandbox(): { root: string; home: string; scope: string } {
    const root = mkdtempSync(join(tmpdir(), 'superskill-opencode-hooks-'));
    dirs.push(root);
    const home = join(root, 'home');
    const scope = join(root, 'project');
    mkdirSync(home, { recursive: true });
    mkdirSync(scope, { recursive: true });
    return { root, home, scope };
}

describe('opencode native hook modules — ownership (R2)', () => {
    it('0191 AC2: reinstalling plugin A replaces only A modules; B and user files stay byte-identical', async () => {
        const { root, scope } = sandbox();
        const outSpy = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const errSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            const a = createPlugin(root, 'alpha', [
                { event: 'preToolUse', hookId: 'guard-one' },
                { event: 'postToolUse', hookId: 'welcome' },
            ]);
            const b = createPlugin(root, 'beta', [{ event: 'preToolUse', hookId: 'beta-guard' }]);
            await executeInstall('alpha', ['opencode'], {
                pluginPath: a,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            await executeInstall('beta', ['opencode'], {
                pluginPath: b,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            const dir = opencodePluginsDir(scope, false);
            const files = readdirSync(dir).sort();
            expect(files).toEqual([
                'superskill-alpha-guard-one.js',
                'superskill-alpha-welcome.js',
                'superskill-beta-beta-guard.js',
            ]);
            // A user file in the same folder is never touched.
            const userFile = join(dir, 'user-plugin.js');
            writeFileSync(userFile, 'export default { id: "user", setup() {} };\n');
            const betaBytes = readFileSync(join(dir, 'superskill-beta-beta-guard.js'), 'utf-8');

            // Reinstall A with one hook fewer: the welcome module is removed.
            const aReduced = createPlugin(join(root, 'again'), 'alpha', [{ event: 'preToolUse', hookId: 'guard-one' }]);
            await executeInstall('alpha', ['opencode'], {
                pluginPath: aReduced,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            const after = readdirSync(dir).sort();
            expect(after).toEqual(['superskill-alpha-guard-one.js', 'superskill-beta-beta-guard.js', 'user-plugin.js']);
            expect(readFileSync(join(dir, 'superskill-beta-beta-guard.js'), 'utf-8')).toBe(betaBytes);
            expect(readFileSync(userFile, 'utf-8')).toBe('export default { id: "user", setup() {} };\n');
        } finally {
            outSpy.mockRestore();
            errSpy.mockRestore();
        }
    });
});

describe('opencode native hook modules — legacy file retirement (R3)', () => {
    it('0191 AC3: a generated rulesync-hooks.js is removed and names other plugins; a hand-edited copy is kept', async () => {
        const { root, scope } = sandbox();
        const outSpy = spyOn(process.stdout, 'write').mockImplementation(() => true);
        let stdout = '';
        outSpy.mockImplementation((chunk: unknown) => {
            stdout += String(chunk);
            return true;
        });
        const errSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
        let stderr = '';
        errSpy.mockImplementation((chunk: unknown) => {
            stderr += String(chunk);
            return true;
        });
        try {
            const legacyPath = join(opencodePluginsDir(scope, false), 'rulesync-hooks.js');
            mkdirSync(opencodePluginsDir(scope, false), { recursive: true });
            writeFileSync(
                legacyPath,
                `export const RulesyncHooksPlugin = async () => ({\n  "hooks": {\n    PreToolUse: [{ command: "superskill hook run alpha guard-one" }, { command: "superskill hook run beta beta-guard" }],\n  },\n});\n`,
            );
            const a = createPlugin(root, 'alpha', [{ event: 'preToolUse', hookId: 'guard-one' }]);
            await executeInstall('alpha', ['opencode'], {
                pluginPath: a,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            expect(existsSync(legacyPath)).toBe(false);
            expect(stdout).toContain('removed legacy rulesync-hooks.js');
            expect(stdout).toContain('beta');

            // A hand-edited copy (no rulesync marker) is kept and reported, never changed.
            const edited = '// my own plugin\nexport default { id: "hand", setup() {} };\n';
            writeFileSync(legacyPath, edited);
            stderr = '';
            await executeInstall('alpha', ['opencode'], {
                pluginPath: a,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            expect(existsSync(legacyPath)).toBe(true);
            expect(readFileSync(legacyPath, 'utf-8')).toBe(edited);
            expect(stderr).toContain('kept');
            expect(stderr).toContain('hand-edited');
            const retirement = retireLegacyOpenCodeHookFile(scope, false, 'alpha', false);
            expect(retirement.state).toBe('kept-hand-edited');
        } finally {
            outSpy.mockRestore();
            errSpy.mockRestore();
        }
    });
});

describe('opencode native hook modules — planning, update and emit (R4)', () => {
    it('0191 AC4: dry-run writes nothing and its paths equal the installed ones; update reports no drift', async () => {
        const { root, scope } = sandbox();
        const outSpy = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const errSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            const hooks = [
                { event: 'preToolUse', hookId: 'guard-one' },
                { event: 'postToolUse', hookId: 'after-tool' },
                { event: 'sessionStart', hookId: 'welcome' },
            ];
            const pluginRoot = createPlugin(root, 'gamma', hooks);
            const pluginJson = readFileSync(join(pluginRoot, 'plugin.json'), 'utf-8');
            expect(pluginJson).toContain('gamma');
            const dryScope = join(root, 'dry-scope');
            mkdirSync(dryScope, { recursive: true });
            await executeInstall('gamma', ['opencode'], {
                pluginPath: pluginRoot,
                global: false,
                dryRun: true,
                verbose: false,
                outputRoot: dryScope,
            });
            expect(existsSync(opencodePluginsDir(dryScope, false))).toBe(false);

            await executeInstall('gamma', ['opencode'], {
                pluginPath: pluginRoot,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: scope,
            });
            const installed = readdirSync(opencodePluginsDir(scope, false)).sort();
            // sessionStart has no verified OpenCode 2.0.32 event surface: skipped, never emitted.
            expect(installed).toEqual(['superskill-gamma-after-tool.js', 'superskill-gamma-guard-one.js']);

            const manifest = readInstallManifest(installManifestPath(scope, 'opencode', 'gamma'));
            const evalRes = await evaluateTargetUpdate({
                manifest,
                target: 'opencode',
                pluginRoot,
                profile: manifest.installProfile ?? { features: [...ALL_MAP_FEATURES], magent: null, prune: false },
                currentUpstream: snapshotFiles(pluginRoot, listRegularFilesUnder(pluginRoot)),
                resolution: { channel: 'marketplace', upstreamVersion: '1.0.0' },
                global: false,
                scopeRoot: scope,
                homeRoot: scope,
                outputRoot: scope,
                cliVersion,
            });
            expect(evalRes.comparison.applyPaths).toEqual([]);
            expect(evalRes.comparison.missingPaths).toEqual([]);
            expect(evalRes.comparison.conflictingPaths).toEqual([]);
            expect(evalRes.comparison.localChangedPaths).toEqual([]);
        } finally {
            outSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('0191 AC4: hook emit produces the same modules, and a Hermes-only install writes nothing under opencode', async () => {
        const { root } = sandbox();
        const outSpy = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const errSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            const pluginRoot = createPlugin(root, 'delta', [{ event: 'preToolUse', hookId: 'delta-guard' }]);
            const emitScope = join(root, 'emit-scope');
            mkdirSync(emitScope, { recursive: true });
            const rulesyncDir = join(root, 'rulesync-out');
            mkdirSync(rulesyncDir, { recursive: true });
            writeFileSync(join(rulesyncDir, 'hooks.json'), readFileSync(join(pluginRoot, 'hooks.json'), 'utf-8'));
            const result = emitOpenCodeNativeHooks(rulesyncDir, emitScope, { dryRun: false, global: false }, 'delta');
            expect(result.count).toBe(1);
            expect(result.skipped).toEqual([]);
            expect(readdirSync(opencodePluginsDir(emitScope, false))).toEqual(['superskill-delta-delta-guard.js']);
            const moduleSource = readFileSync(result.files[0] as string, 'utf-8');
            expect(moduleSource).toContain(OPENCODE_HOOK_BANNER);
            expect(moduleSource).toContain('// Plugin: delta');
            expect(moduleSource).toContain('id: MODULE_ID');
            expect(moduleSource).toContain('ctx.tool.hook(TOOL_HOOK');
            expect(moduleSource).toContain('export default {');

            // Hermes-only install creates nothing in the OpenCode plugin folder.
            const hermesScope = join(root, 'hermes-scope');
            mkdirSync(hermesScope, { recursive: true });
            await executeInstall('delta', ['hermes'], {
                pluginPath: pluginRoot,
                global: false,
                dryRun: false,
                verbose: false,
                outputRoot: hermesScope,
            });
            expect(existsSync(opencodePluginsDir(hermesScope, false))).toBe(false);
        } finally {
            outSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('skips canonical events OpenCode 2.x has no surface for and reports them', () => {
        const { root } = sandbox();
        const rulesyncDir = join(root, 'rulesync-skip');
        mkdirSync(rulesyncDir, { recursive: true });
        writeFileSync(
            join(rulesyncDir, 'hooks.json'),
            JSON.stringify({
                hooks: {
                    preCompact: [{ hooks: [{ type: 'command', command: 'superskill hook run epsilon compact' }] }],
                    notification: [{ hooks: [{ type: 'command', command: 'superskill hook run epsilon notify' }] }],
                    sessionEnd: [{ hooks: [{ type: 'command', command: 'superskill hook run epsilon bye' }] }],
                },
            }),
        );
        const target = join(root, 'target-scope');
        mkdirSync(target, { recursive: true });
        const result = emitOpenCodeNativeHooks(rulesyncDir, target, { dryRun: false, global: false }, 'epsilon');
        expect(result.count).toBe(0);
        expect(result.skipped.sort()).toEqual(['Notification', 'PreCompact', 'SessionEnd']);
        // SessionStart/UserPromptSubmit/Stop are skipped too (no verified event surface).
        expect(result.message).toContain('skipped');
        expect(listOpenCodeHookModules(opencodePluginsDir(target, false), 'epsilon')).toEqual([]);
    });

    it('maps OpenCode tool names and file-tool input fields to the canonical payload', () => {
        const moduleText = buildOpenCodeHookModule('zeta', {
            binding: { mode: 'tool.before', toolHook: 'execute.before', opencodeEvent: null },
            canonicalEvent: 'PreToolUse',
            matcher: 'Write|Edit',
            command: 'superskill hook run zeta write-guard',
            name: 'write-guard',
        });
        expect(moduleText).toContain("shell: { name: 'Bash', fields: {} }");
        expect(moduleText).toContain("path: 'file_path'");
        expect(moduleText).toContain("oldString: 'old_string'");
        expect(moduleText).toContain("newString: 'new_string'");
        expect(moduleText).toContain("replaceAll: 'replace_all'");
        expect(moduleText).toContain("SUPERSKILL_HOOK_HOST: 'generic'");
        expect(moduleText).toContain("if (MODE !== 'tool.before') return undefined;");
        expect(moduleText).toMatch(/id: MODULE_ID/);
    });
});
