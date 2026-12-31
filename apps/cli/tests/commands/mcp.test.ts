import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgram } from '../../src/cli';
import { runMcpListAction, runMcpMutateAction, runMcpPlanAction, runMcpValidateAction } from '../../src/commands/mcp';

const dirs: string[] = [];
/** Build a `${NAME}` reference token without a template-curly string literal. */
const DOLLAR = String.fromCharCode(36);
const ref = (name: string): string => `${DOLLAR}{${name}}`;
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One sandbox with a temporary home and project root. */
function sandbox(): { dir: string; home: string; projectRoot: string } {
    const dir = mkdtempSync(join(tmpdir(), 'superskill-mcp-'));
    dirs.push(dir);
    const home = join(dir, 'home');
    const projectRoot = join(dir, 'project');
    mkdirSync(home, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    return { dir, home, projectRoot };
}

/** Spy on stdout and stderr while `fn` runs, returning captured text and recorded exit codes. */
function capture(fn: (exitFn: (code: number) => never) => void): { exits: number[]; stdout: string; stderr: string } {
    const exits: number[] = [];
    let stdout = '';
    let stderr = '';
    const outSpy = spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        stdout += String(chunk);
        return true;
    });
    const errSpy = spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        stderr += String(chunk);
        return true;
    });
    try {
        fn((code) => {
            exits.push(code);
            throw new Error(`exit ${code}`);
        });
    } catch {
        // exitFn throws — expected
    }
    outSpy.mockRestore();
    errSpy.mockRestore();
    return { exits, stdout, stderr };
}

/** The shared server table used across plugin-root, mcp/mcp.json and standalone fixtures. */
function equivalentServers(): Record<string, unknown> {
    return {
        local: {
            command: 'node',
            args: ['server.js', 'argument with spaces'],
            env: { AUTH_TOKEN: ref('AUTH_TOKEN'), REGION: 'us-west' },
        },
        remote: {
            url: 'https://example.test/mcp',
            headers: { Authorization: `Bearer ${ref('API_TOKEN')}` },
        },
    };
}

/** Write an isolated plugin root / standalone fixture with the same mcpServers object. */
function writeEquivalentSources(root: string): { pluginRoot: string; pluginSubRoot: string; standalone: string } {
    const pluginRoot = join(root, 'plugin-root');
    mkdirSync(pluginRoot, { recursive: true });
    writeFileSync(join(pluginRoot, 'mcp.json'), JSON.stringify({ mcpServers: equivalentServers() }));

    const pluginSubRoot = join(root, 'plugin-sub');
    mkdirSync(join(pluginSubRoot, 'mcp'), { recursive: true });
    writeFileSync(join(pluginSubRoot, 'mcp', 'mcp.json'), JSON.stringify({ mcpServers: equivalentServers() }));

    const standalone = join(root, 'standalone.json');
    writeFileSync(standalone, JSON.stringify({ mcpServers: equivalentServers() }));
    return { pluginRoot, pluginSubRoot, standalone };
}

describe('mcp plan — equivalent sources (R2)', () => {
    it('0185 AC2: root mcp.json, mcp/mcp.json and standalone file produce deep-equal decisions', () => {
        const { dir, home, projectRoot } = sandbox();
        const { pluginRoot, pluginSubRoot, standalone } = writeEquivalentSources(dir);
        const options = { targets: 'codex,pi', global: false, json: true };
        const overrides = { home, projectRoot };
        const results = [pluginRoot, pluginSubRoot, standalone].map((source) =>
            capture((exitFn) => runMcpPlanAction(source, options, exitFn, overrides)),
        );

        for (const result of results) {
            expect(result.exits).toEqual([0]);
            expect(result.stderr).toBe('');
        }
        const payloads = results.map((result) => JSON.parse(result.stdout));
        expect(payloads[0].valid).toBe(true);
        expect(payloads[1].entries).toEqual(payloads[0].entries);
        expect(payloads[2].entries).toEqual(payloads[0].entries);
        expect(payloads[1].scope).toBe(payloads[0].scope);
        expect(payloads[1].rejected).toEqual(payloads[0].rejected);
        expect(payloads[2].rejected).toEqual(payloads[0].rejected);

        const localCodex = payloads[0].entries.find(
            (entry: { server: string; target: string }) => entry.server === 'local' && entry.target === 'codex',
        );
        expect(localCodex.action).toBe('add');
        expect(localCodex.path).toBe(join(projectRoot, '.codex', 'config.toml'));
        expect(localCodex.revision).toBeNull();
        expect(localCodex.definition.args).toEqual(['server.js', 'argument with spaces']);
        expect(localCodex.definition.env).toEqual({
            AUTH_TOKEN: { ref: ref('AUTH_TOKEN') },
            REGION: { literal: '<redacted>' },
        });
        const remotePi = payloads[0].entries.find(
            (entry: { server: string; target: string }) => entry.server === 'remote' && entry.target === 'pi',
        );
        expect(remotePi.definition.headers).toEqual({ Authorization: { ref: `Bearer ${ref('API_TOKEN')}` } });
        expect(payloads[0].scope).toBe('project');
    });

    it('0185 AC2: substitutes only the documented plugin-root variable per target', () => {
        const { dir, home, projectRoot } = sandbox();
        const source = join(dir, 'plugin-root.json');
        writeFileSync(
            source,
            JSON.stringify({
                mcpServers: {
                    rooted: { command: 'node', args: [`${ref('PLUGIN_ROOT')}/scripts/server.js`, '--flag'] },
                },
            }),
        );
        const overrides = { home, projectRoot };
        const claude = capture((exitFn) =>
            runMcpPlanAction(source, { targets: 'claude', global: false, json: true }, exitFn, overrides),
        );
        const claudeEntry = JSON.parse(claude.stdout).entries[0];
        expect(claudeEntry.action).toBe('add');
        expect(claudeEntry.path).toBe(join(projectRoot, '.mcp.json'));
        expect(claudeEntry.definition.args).toEqual([`${ref('CLAUDE_PLUGIN_ROOT')}/scripts/server.js`, '--flag']);

        const codex = capture((exitFn) =>
            runMcpPlanAction(source, { targets: 'codex', global: false, json: true }, exitFn, overrides),
        );
        const codexEntry = JSON.parse(codex.stdout).entries[0];
        expect(codexEntry.action).toBe('unsupported');
        expect(codexEntry.reason).toBe('unsupported-reference');
        expect(codexEntry.definition.args[0]).toBe(`${ref('PLUGIN_ROOT')}/scripts/server.js`);
        expect(codexEntry.path).toBeNull();
    });
});

describe('mcp validate / mcp plan — rejections offline (R3)', () => {
    it('0185 AC3: rejected entries exit non-zero, never write, never network, never print the marker', () => {
        const { dir, home, projectRoot } = sandbox();
        const marker = 'marker-secret-0185-do-not-print';
        const source = join(dir, 'unsafe.json');
        writeFileSync(
            source,
            JSON.stringify({
                mcpServers: {
                    leaky: { command: 'node', env: { API_TOKEN: marker } },
                    mixed: { command: 'node', url: 'https://example.test/mcp' },
                    userinfo: { url: `https://operator:${marker}@example.test/mcp` },
                    badref: { command: 'node', env: { TOKEN: ref('TOKEN:-fallback') } },
                },
            }),
        );
        const before = readdirSync(home);

        const originalFetch = globalThis.fetch;
        const fetchSpy = (() => {
            throw new Error('network forbidden during mcp validate/plan');
        }) as unknown as typeof fetch;
        globalThis.fetch = fetchSpy;
        const spawnSpy = spyOn(Bun, 'spawn');
        try {
            const validate = capture((exitFn) => runMcpValidateAction(source, { json: true }, exitFn));
            expect(validate.exits).toEqual([2]);
            const validatePayload = JSON.parse(validate.stdout);
            expect(validatePayload.valid).toBe(false);
            expect(validatePayload.servers).toEqual([]);
            expect(validatePayload.rejected.map((item: { reason: string }) => item.reason)).toEqual([
                'embedded-secret',
                'ambiguous-transport',
                'embedded-secret',
                'unsupported-reference',
            ]);
            expect(validate.stdout).not.toContain(marker);
            expect(validate.stderr).not.toContain(marker);
            expect(validate.stderr).toContain('embedded-secret');

            const plan = capture((exitFn) =>
                runMcpPlanAction(source, { targets: 'claude', global: false, json: true }, exitFn, {
                    home,
                    projectRoot,
                }),
            );
            expect(plan.exits).toEqual([2]);
            const planPayload = JSON.parse(plan.stdout);
            expect(planPayload.valid).toBe(false);
            expect(planPayload.rejected).toHaveLength(4);
            expect(plan.stdout).not.toContain(marker);
            expect(plan.stderr).not.toContain(marker);
            expect(planPayload.entries).toEqual([]);
        } finally {
            globalThis.fetch = originalFetch;
            spawnSpy.mockRestore();
        }
        // No write reached the filesystem: the home tree is byte-identical (still empty).
        expect(readdirSync(home)).toEqual(before);
        expect(readdirSync(projectRoot)).toEqual([]);
    });

    it('validates a clean source with human and JSON output at exit 0', () => {
        const { dir } = sandbox();
        const source = join(dir, 'clean.json');
        writeFileSync(source, JSON.stringify({ mcpServers: { ok: { command: 'node', args: ['a b'] } } }));

        const json = capture((exitFn) => runMcpValidateAction(source, { json: true }, exitFn));
        expect(json.exits).toEqual([0]);
        expect(JSON.parse(json.stdout)).toMatchObject({ valid: true, rejected: [] });
        expect(JSON.parse(json.stdout).servers[0]).toMatchObject({ name: 'ok', transport: 'stdio' });

        const human = capture((exitFn) => runMcpValidateAction(source, {}, exitFn));
        expect(human.exits).toEqual([0]);
        expect(human.stdout).toContain('MCP definitions valid (1 server(s))');
    });

    it('reports usage errors without touching stdout JSON shape', () => {
        const { dir, home, projectRoot } = sandbox();
        const source = join(dir, 'clean.json');
        writeFileSync(source, JSON.stringify({ mcpServers: {} }));
        const overrides = { home, projectRoot };

        const missingTargets = capture((exitFn) => runMcpPlanAction(source, { json: true }, exitFn, overrides));
        expect(missingTargets.exits).toEqual([1]);
        expect(JSON.parse(missingTargets.stdout)).toMatchObject({ error: 'invalid_args' });

        const unknownTarget = capture((exitFn) =>
            runMcpPlanAction(source, { targets: 'nope', json: true }, exitFn, overrides),
        );
        expect(unknownTarget.exits).toEqual([1]);
        expect(unknownTarget.stderr).toContain("unknown plan target 'nope'");

        const missingSource = capture((exitFn) =>
            runMcpValidateAction(join(dir, 'absent.json'), { json: true }, exitFn),
        );
        expect(missingSource.exits).toEqual([1]);
        expect(JSON.parse(missingSource.stdout)).toMatchObject({ error: 'invalid_source' });
    });
});

describe('mcp command registration', () => {
    it('registers `superskill mcp` with validate and plan subcommands', () => {
        const program = createProgram();
        const group = program.commands.find((command) => command.name() === 'mcp');
        expect(group).toBeDefined();
        expect(group?.commands.map((command) => command.name()).sort()).toEqual([
            'install',
            'list',
            'plan',
            'uninstall',
            'validate',
            'verify',
        ]);
    });
});

/** Write one standalone MCP source file with the given server table. */
function writeSource(dir: string, file: string, mcpServers: Record<string, unknown>): string {
    const path = join(dir, file);
    writeFileSync(path, JSON.stringify({ mcpServers }));
    return path;
}

describe('mcp plan — hosted platforms (0188 R2)', () => {
    it('0188 AC2: plan accepts muse and rakazo and returns guided/unsupported with rationale, direction and evidence', () => {
        const { dir, home, projectRoot } = sandbox();
        const source = writeSource(dir, 'hosted.json', {
            outbound: { url: 'https://example.test/mcp' },
            inbound: { url: 'https://app.rakazo.com/api/mcp' },
            local: { command: 'node', args: ['server.js'] },
        });
        const result = capture((exitFn) =>
            runMcpPlanAction(source, { targets: 'muse,rakazo', global: false, json: true }, exitFn, {
                home,
                projectRoot,
            }),
        );
        expect(result.exits).toEqual([0]);
        const entries = JSON.parse(result.stdout).entries as Array<{
            server: string;
            target: string;
            action: string;
            reason?: string;
            guidance?: { direction: string; rationale: string; evidence: { source: string; checkedAt: string } };
        }>;
        const byKey = Object.fromEntries(entries.map((entry) => [`${entry.server}:${entry.target}`, entry]));
        expect(byKey['outbound:muse']).toMatchObject({ action: 'guided', reason: 'account-dependent' });
        expect(byKey['outbound:muse']?.guidance?.direction).toBe('outbound');
        expect(byKey['outbound:muse']?.guidance?.rationale).not.toMatch(/automatic/i);
        expect(byKey['outbound:muse']?.guidance?.evidence.checkedAt).toBe('2026-12-29');
        expect(byKey['local:muse']).toMatchObject({ action: 'unsupported', reason: 'requires-https' });
        expect(byKey['outbound:rakazo']).toMatchObject({ action: 'guided' });
        expect(byKey['outbound:rakazo']?.guidance?.direction).toBe('outbound');
        expect(byKey['local:rakazo']).toMatchObject({ action: 'guided' });
        expect(byKey['inbound:rakazo']).toMatchObject({ action: 'unsupported', reason: 'inbound-endpoint' });
        expect(byKey['inbound:rakazo']?.guidance?.direction).toBe('inbound');
        expect(byKey['inbound:rakazo']?.guidance?.rationale).toMatch(/other clients call Rakazo/);
    });

    it('0188: mcp install refuses hosted platform targets with guided-only', () => {
        const { dir, home, projectRoot } = sandbox();
        const source = writeSource(dir, 'hosted-install.json', { outbound: { url: 'https://example.test/mcp' } });
        const result = capture((exitFn) =>
            runMcpMutateAction('install', source, { targets: 'muse', global: false, json: true }, exitFn, {
                home,
                projectRoot,
            }),
        );
        expect(result.exits).toEqual([2]);
        expect(JSON.parse(result.stdout)).toMatchObject({ error: 'guided-only' });
        expect(result.stderr).toContain('guided-only');
        expect(readdirSync(projectRoot)).toEqual([]);
    });
});

describe('mcp install / uninstall — lifecycle preservation (R1)', () => {
    it('0186 AC1: install → reapply → update → uninstall preserves unrelated bytes, comments and mode 0600', () => {
        const { dir, home, projectRoot } = sandbox();
        const files = {
            codex: join(projectRoot, '.codex', 'config.toml'),
            opencode: join(projectRoot, 'opencode.jsonc'),
            pi: join(projectRoot, '.pi', 'mcp.json'),
            antigravity: join(projectRoot, '.agents', 'mcp_config.json'),
        };
        mkdirSync(join(projectRoot, '.codex'), { recursive: true });
        mkdirSync(join(projectRoot, '.pi'), { recursive: true });
        mkdirSync(join(projectRoot, '.agents'), { recursive: true });
        const originals = {
            codex: '# codex user config\nmodel = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"\nargs = ["mine.js"]\n',
            opencode:
                '// opencode user config\n{\n  "theme": "dark",\n  "mcp": {\n    "mine": { "type": "local", "command": ["mine"] }\n  }\n}\n',
            pi: `${JSON.stringify({ mcpServers: { mine: { command: 'node', args: ['mine.js'] } } }, null, 2)}\n`,
            antigravity: '',
        };
        for (const key of Object.keys(files) as Array<keyof typeof files>) {
            writeFileSync(files[key], originals[key]);
            chmodSync(files[key], 0o600);
        }
        const source = writeSource(dir, 'ours.json', {
            ours: {
                command: 'node',
                args: ['ours.js'],
                env: { TOKEN: ref('TOKEN'), REGION: 'us-west' },
            },
        });
        const overrides = { home, projectRoot };
        const baseOptions = {
            targets: 'codex,opencode,pi,antigravity-cli',
            global: false,
            json: true,
        };

        const first = capture((exitFn) => runMcpMutateAction('install', source, baseOptions, exitFn, overrides));
        expect(first.exits).toEqual([0]);
        const firstPayload = JSON.parse(first.stdout);
        expect(firstPayload.outcomes.map((o: { action: string }) => o.action)).toEqual(['add', 'add', 'add', 'add']);
        expect(readFileSync(files.codex, 'utf-8')).toContain('# codex user config');
        expect(readFileSync(files.codex, 'utf-8')).toContain('[mcp_servers.mine]');
        expect(readFileSync(files.codex, 'utf-8')).toContain('[mcp_servers.ours]');
        expect(readFileSync(files.opencode, 'utf-8')).toContain('// opencode user config');
        expect(readFileSync(files.opencode, 'utf-8')).toContain('"ours"');
        expect(readFileSync(files.pi, 'utf-8')).toContain('"ours"');
        expect(Bun.JSONC.parse(readFileSync(files.antigravity, 'utf-8'))).toMatchObject({
            mcpServers: { ours: { command: 'node', args: ['ours.js'] } },
        });
        for (const key of Object.keys(files) as Array<keyof typeof files>) {
            expect(statSync(files[key]).mode & 0o777).toBe(0o600);
        }

        // Second apply writes nothing.
        const bytesAfterFirst = Object.fromEntries(
            (Object.keys(files) as Array<keyof typeof files>).map((key) => [key, readFileSync(files[key], 'utf-8')]),
        ) as Record<keyof typeof files, string>;
        const second = capture((exitFn) => runMcpMutateAction('install', source, baseOptions, exitFn, overrides));
        expect(second.exits).toEqual([0]);
        const secondPayload = JSON.parse(second.stdout);
        expect(secondPayload.outcomes.map((o: { action: string }) => o.action)).toEqual([
            'unchanged',
            'unchanged',
            'unchanged',
            'unchanged',
        ]);
        expect(secondPayload.writtenFiles).toEqual([]);
        for (const key of Object.keys(files) as Array<keyof typeof files>) {
            expect(readFileSync(files[key], 'utf-8')).toBe(bytesAfterFirst[key]);
        }

        // Update: the sole owner changes the definition.
        writeSource(dir, 'ours.json', {
            ours: { command: 'node', args: ['ours-v2.js'], env: { TOKEN: ref('TOKEN') } },
        });
        const updated = capture((exitFn) => runMcpMutateAction('install', source, baseOptions, exitFn, overrides));
        expect(updated.exits).toEqual([0]);
        expect(JSON.parse(updated.stdout).outcomes.map((o: { action: string }) => o.action)).toEqual([
            'update',
            'update',
            'update',
            'update',
        ]);
        expect(readFileSync(files.codex, 'utf-8')).toContain('ours-v2.js');
        expect(readFileSync(files.codex, 'utf-8')).toContain('[mcp_servers.mine]');

        // Uninstall: final bytes equal the originals (blank Antigravity may be `{}`), mode survives.
        const removed = capture((exitFn) => runMcpMutateAction('uninstall', source, baseOptions, exitFn, overrides));
        expect(removed.exits).toEqual([0]);
        for (const key of ['codex', 'opencode', 'pi'] as const) {
            expect(readFileSync(files[key], 'utf-8')).toBe(originals[key]);
            expect(statSync(files[key]).mode & 0o777).toBe(0o600);
        }
        expect(readFileSync(files.antigravity, 'utf-8').trim()).toBe('{}');
        expect(statSync(files.antigravity).mode & 0o777).toBe(0o600);
    });

    it('0186 AC1: dsh patch keeps foreign inserts and comments, and removal drops only the owned loader', () => {
        const { dir, home } = sandbox();
        const patchPath = join(home, '.dsh', 'profiles', 'headless', 'cordis.patch.yml');
        mkdirSync(join(home, '.dsh', 'profiles', 'headless'), { recursive: true });
        const original = [
            '# operator comment',
            '- insert:',
            '    - name: foreign-loader',
            '      config:',
            '        serverName: foreign',
            '',
        ].join('\n');
        writeFileSync(patchPath, original);
        const source = writeSource(dir, 'dsh.json', { ours: { command: 'node', args: ['ours.js'] } });
        const options = { targets: 'dsh', json: true };
        const overrides = { home, projectRoot: join(home, 'project') };

        const install = capture((exitFn) => runMcpMutateAction('install', source, options, exitFn, overrides));
        expect(install.exits).toEqual([0]);
        expect(JSON.parse(install.stdout).outcomes[0].action).toBe('add');
        const afterInstall = readFileSync(patchPath, 'utf-8');
        expect(afterInstall).toContain('# operator comment');
        expect(afterInstall).toContain('serverName: foreign');
        expect(afterInstall).toContain('serverName: "ours"');

        const reapply = capture((exitFn) => runMcpMutateAction('install', source, options, exitFn, overrides));
        expect(JSON.parse(reapply.stdout).outcomes[0].action).toBe('unchanged');
        expect(readFileSync(patchPath, 'utf-8')).toBe(afterInstall);

        const remove = capture((exitFn) => runMcpMutateAction('uninstall', source, options, exitFn, overrides));
        expect(remove.exits).toEqual([0]);
        const afterRemove = readFileSync(patchPath, 'utf-8');
        expect(afterRemove).not.toContain('ours');
        expect(afterRemove).toContain('serverName: foreign');
        expect(afterRemove).toContain('# operator comment');
    });
});

describe('mcp install / uninstall — ownership (R2)', () => {
    it('0186 AC2: shared entry stays until the second owner removes it, and an unowned user server conflicts', () => {
        const { dir, home, projectRoot } = sandbox();
        mkdirSync(join(projectRoot, '.codex'), { recursive: true });
        const config = join(projectRoot, '.codex', 'config.toml');
        writeFileSync(config, 'model = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"\n');
        const sourceA = writeSource(dir, 'a-shared.json', {
            shared: { command: 'node', args: ['shared.js'] },
        });
        const sourceB = writeSource(dir, 'b-shared.json', {
            shared: { command: 'node', args: ['shared.js'] },
        });
        const options = { targets: 'codex', global: false, json: true };
        const overrides = { home, projectRoot };

        // First plugin adds the entry; the second shares ownership (unchanged, gains owner).
        const first = capture((exitFn) => runMcpMutateAction('install', sourceA, options, exitFn, overrides));
        expect(JSON.parse(first.stdout).outcomes[0].action).toBe('add');
        const second = capture((exitFn) => runMcpMutateAction('install', sourceB, options, exitFn, overrides));
        expect(JSON.parse(second.stdout).outcomes[0].action).toBe('unchanged');
        expect(readFileSync(config, 'utf-8')).toContain('[mcp_servers.shared]');

        const listed = capture((exitFn) => runMcpListAction({ global: false, json: true }, exitFn, overrides));
        const listPayload = JSON.parse(listed.stdout);
        expect(listPayload.scope).toBe('project');
        expect(listPayload.servers).toHaveLength(1);
        expect(listPayload.servers[0].owners).toHaveLength(2);

        // Removing the first owner leaves the shared entry for the second owner.
        const removeA = capture((exitFn) => runMcpMutateAction('uninstall', sourceA, options, exitFn, overrides));
        expect(JSON.parse(removeA.stdout).outcomes[0].action).toBe('unchanged');
        expect(readFileSync(config, 'utf-8')).toContain('[mcp_servers.shared]');
        const afterA = JSON.parse(readFileSync(join(projectRoot, '.superskill', 'mcp', 'ownership.json'), 'utf-8'));
        expect(afterA.entries).toHaveLength(1);
        expect(afterA.entries[0].owners).toHaveLength(1);

        // Removing the last owner drops the entry.
        const removeB = capture((exitFn) => runMcpMutateAction('uninstall', sourceB, options, exitFn, overrides));
        expect(removeB.exits).toEqual([0]);
        expect(readFileSync(config, 'utf-8')).not.toContain('[mcp_servers.shared]');
        expect(readFileSync(config, 'utf-8')).toContain('[mcp_servers.mine]');

        // A different definition requesting the user's server name conflicts and leaves bytes identical.
        const takeoverSource = writeSource(dir, 'takeover.json', {
            mine: { command: 'node', args: ['takeover.js'] },
        });
        const beforeBytes = readFileSync(config, 'utf-8');
        const takeover = capture((exitFn) => runMcpMutateAction('install', takeoverSource, options, exitFn, overrides));
        // Task 0189: an unresolved conflict exits non-zero.
        expect(takeover.exits).toEqual([2]);
        const takeoverOutcome = JSON.parse(takeover.stdout).outcomes[0];
        expect(takeoverOutcome.action).toBe('conflict');
        expect(takeoverOutcome.reason).toBe('unowned-entry');
        expect(readFileSync(config, 'utf-8')).toBe(beforeBytes);
        expect(JSON.parse(takeover.stdout).writtenFiles).toEqual([]);
    });
});

describe('legacy MCP migration', () => {
    it('binds compatible external entries only by request, preserving host policy through reapply and removal', () => {
        const roots = sandbox();
        const source = join(roots.dir, 'sp');
        mkdirSync(source);
        const server = { command: 'spur', args: ['mcp', '--gateway'], envVars: ['SPUR_MCP_TOKEN'] };
        writeFileSync(join(source, 'mcp.json'), JSON.stringify({ mcpServers: { spur: server } }));
        const run = (adopt = false, dryRun = false, mode: 'install' | 'uninstall' = 'install') =>
            capture((exit) =>
                runMcpMutateAction(mode, source, { targets: 'codex,opencode', json: true, adopt, dryRun }, exit, roots),
            );
        const codex = join(roots.home, '.codex/config.toml');
        const open = join(roots.home, '.config/opencode/opencode.jsonc');
        mkdirSync(join(roots.home, '.codex'));
        mkdirSync(join(roots.home, '.config/opencode'), { recursive: true });
        const toml =
            '[mcp_servers.spur]\ncommand="spur"\nargs=["mcp","--gateway"]\nenv_vars=["SPUR_MCP_TOKEN"]\n[mcp_servers.spur.tools.create]\napproval_mode="approve"\n';
        const json = '{"mcp":{"spur":{"type":"local","command":["spur","mcp","--gateway"],"enabled":true}}}';
        writeFileSync(codex, toml);
        writeFileSync(open, json);
        expect(run().exits).toContain(2);
        expect(run(true, true).stdout).not.toContain('unowned-entry');
        expect(run().exits).toContain(2);
        expect(JSON.parse(run(true).stdout).outcomes.map((o: { action: string }) => o.action)).toEqual([
            'unchanged',
            'unchanged',
        ]);
        expect(run().exits).not.toContain(2);
        writeFileSync(codex, toml.replace('approve', 'prompt'));
        expect(run().exits).not.toContain(2);
        writeFileSync(open, json.replace('true', 'false'));
        expect(run(true).stdout).toContain('externally-edited');
        writeFileSync(open, json);
        expect(run(false, false, 'uninstall').exits).not.toContain(2);
        expect(readFileSync(codex, 'utf8')).toBe(toml.replace('approve', 'prompt'));
        expect(readFileSync(open, 'utf8')).toBe(json);
        writeFileSync(codex, toml.replace('--gateway', '--other'));
        writeFileSync(open, json.replace('true', 'false'));
        expect(JSON.parse(run(true).stdout).outcomes.map((o: { reason: string }) => o.reason)).toEqual([
            'unowned-entry',
            'unowned-entry',
        ]);
    });

    it('detaches an edited external entry without deleting the user configuration', () => {
        const roots = sandbox();
        const source = join(roots.dir, 'source.json');
        writeFileSync(source, JSON.stringify({ mcpServers: { spur: { command: 'spur' } } }));
        const file = join(roots.home, '.codex/config.toml');
        mkdirSync(join(roots.home, '.codex'));
        const original = '[mcp_servers.spur]\ncommand="spur"\n';
        writeFileSync(file, original);
        const run = (mode: 'install' | 'uninstall') =>
            JSON.parse(
                capture((exit) =>
                    runMcpMutateAction(
                        mode,
                        source,
                        { targets: 'codex', adopt: mode === 'install', json: true },
                        exit,
                        roots,
                    ),
                ).stdout,
            );
        expect(run('install').unresolved).toBe(false);
        const edited = original.replace('="spur"', '="my-command"');
        writeFileSync(file, edited);
        expect(run('uninstall').unresolved).toBe(false);
        expect(readFileSync(file, 'utf8')).toBe(edited);
        expect(run('install').outcomes[0].reason).toBe('unowned-entry');
    });

    it('rejects stale plans and symlinks in adoption previews and on apply', () => {
        const roots = sandbox();
        const source = join(roots.dir, 'source.json');
        writeFileSync(source, JSON.stringify({ mcpServers: { spur: { command: 'spur' } } }));
        mkdirSync(join(roots.home, '.codex'));
        const real = join(roots.home, 'real.toml');
        writeFileSync(real, '[mcp_servers.spur]\ncommand="spur"\n');
        const file = join(roots.home, '.codex/config.toml');
        const plan = join(roots.dir, 'plan.json');
        writeFileSync(plan, JSON.stringify([{ server: 'spur', target: 'codex', path: file, revision: 'old' }]));
        writeFileSync(file, readFileSync(real));
        for (const dryRun of [true, false]) {
            const options = { targets: 'codex', adopt: true, dryRun, json: true, plan };
            const result = capture((exit) => runMcpMutateAction('install', source, options, exit, roots));
            expect(JSON.parse(result.stdout).outcomes[0].reason).toBe('stale-revision');
        }
        rmSync(file);
        symlinkSync(real, file);
        for (const dryRun of [true, false]) {
            const result = capture((exit) =>
                runMcpMutateAction(
                    'install',
                    source,
                    { targets: 'codex', adopt: true, dryRun, json: true },
                    exit,
                    roots,
                ),
            );
            expect(JSON.parse(result.stdout).outcomes[0].reason).toBe('unsafe-splice');
        }
    });

    it('forwards legacy names on clean Codex installs and rejects invalid names', () => {
        const roots = sandbox();
        const source = join(roots.dir, 'source.json');
        const install = (name: string) => {
            writeFileSync(source, JSON.stringify({ mcpServers: { spur: { command: 'spur', envVars: [name] } } }));
            return capture((exit) =>
                runMcpMutateAction('install', source, { targets: 'codex', json: true }, exit, roots),
            );
        };
        expect(install('SPUR_MCP_TOKEN').exits).not.toContain(2);
        expect(readFileSync(join(roots.home, '.codex/config.toml'), 'utf8')).toContain('env_vars = ["SPUR_MCP_TOKEN"]');
        const config = join(roots.home, '.codex/config.toml');
        const customized = `${readFileSync(config, 'utf8')}\n[mcp_servers.spur.tools.create]\napproval_mode="approve"\n`;
        writeFileSync(config, customized);
        expect(JSON.parse(install('SPUR_MCP_TOKEN').stdout).outcomes[0].action).toBe('unchanged');
        expect(JSON.parse(install('OTHER_TOKEN').stdout).outcomes[0].reason).toBe('externally-edited');
        expect(readFileSync(config, 'utf8')).toBe(customized);
        expect(install('bad-name').exits).toContain(2);
    });
});
