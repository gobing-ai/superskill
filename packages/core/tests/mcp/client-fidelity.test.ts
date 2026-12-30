import { afterEach, describe, expect, it } from 'bun:test';
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type McpServerDefinition, parseMcpDefinitions } from '../../src/mcp/definition';
import { installMcpSource, type McpOperationOptions, uninstallMcpSource } from '../../src/mcp/install';
import { mcpOwnershipPath, readMcpOwnership } from '../../src/mcp/ownership';
import { mcpPendingPath, readMcpPending, recoverMcpTransactions } from '../../src/mcp/recovery';
import { planMcp } from '../../src/mcp/targets';
import { renderMcpEntry, spliceMcpEntry } from '../../src/mcp/writers';
import { installTransactionsDir } from '../../src/skills-ecosystem/installer';

type Stdio = Extract<McpServerDefinition, { transport: 'stdio' }>;
type Http = Extract<McpServerDefinition, { transport: 'http' }>;

const DOLLAR = String.fromCharCode(36);
const ref = (name: string): string => `${DOLLAR}{${name}}`;
const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Temporary scope root. */
function project(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-fidelity-')));
    dirs.push(root);
    return root;
}

/** Write a file below `root`, creating parents. */
function put(root: string, path: string, text: string): string {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
}

const stdio = (overrides: Partial<Stdio> = {}): Stdio => ({
    name: 'ours',
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    env: {},
    ...overrides,
});
const http = (headers: Http['headers'], url = 'https://example.test/mcp'): Http => ({
    name: 'ours',
    transport: 'http',
    url,
    headers,
});

/** Project-scope options; `home` equals the scope root so dsh (home-scoped) works too. */
function options(
    root: string,
    definition: McpServerDefinition = stdio(),
    overrides: Partial<McpOperationOptions> = {},
): McpOperationOptions {
    return {
        definitions: [definition],
        sourceKind: 'standalone',
        sourceLabel: '/src/a',
        targets: ['pi'],
        scope: 'project',
        scopeRoot: root,
        home: root,
        projectRoot: root,
        ...overrides,
    };
}

/** Action and reason of the first outcome. */
function first(result: { outcomes: { action: string; reason?: string }[] }): string {
    const outcome = result.outcomes[0];
    return outcome?.reason === undefined ? `${outcome?.action}` : `${outcome.action}:${outcome.reason}`;
}

/** Leave exactly the on-disk state a killed process leaves at `phase`. */
function crash(root: string, phase: 'after-write' | 'after-ownership', opts: McpOperationOptions): void {
    const copy = `${root}-crash`;
    dirs.push(copy);
    expect(() =>
        installMcpSource({
            ...opts,
            onInterrupt: ((at: string) => {
                if (at !== phase) return;
                cpSync(root, copy, { recursive: true });
                throw new Error('killed');
            }) as never,
        }),
    ).toThrow('killed');
    for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true, force: true });
    cpSync(copy, root, { recursive: true });
}

// Client behavior observed live on 2026-12-30: codex 0.180.0 (app-server), pi 1.12.0 (mcp list),
// grok 1.0.106 (mcp doctor), opencode 2.0.32 (mcp list), each against a server dumping what it got.
describe('client entries carry references the client really expands', () => {
    it('codex forwards environment references by name and never writes a literal reference', () => {
        const root = project();
        const definition = stdio({ env: { TOKEN: { ref: ref('TOKEN') }, REGION: { literal: 'us' } } });
        expect(first(installMcpSource(options(root, definition, { targets: ['codex'] })))).toBe('add');
        const text = readFileSync(join(root, '.codex/config.toml'), 'utf-8');
        expect(text).not.toContain(DOLLAR);
        expect(Bun.TOML.parse(text)).toEqual({
            mcp_servers: {
                ours: { command: 'node', args: ['server.js'], env_vars: ['TOKEN'], env: { REGION: 'us' } },
            },
        });
        expect(first(installMcpSource(options(root, definition, { targets: ['codex'] })))).toBe('unchanged');
    });

    it('codex maps header references to env_http_headers and keeps literals in http_headers', () => {
        const rendered = renderMcpEntry(
            'codex',
            http({ 'X-Api-Id': { ref: ref('API_ID') }, Accept: { literal: 'text/plain' } }),
        );
        expect(Bun.TOML.parse(rendered.text)).toEqual({
            mcp_servers: {
                ours: {
                    url: 'https://example.test/mcp',
                    http_headers: { Accept: 'text/plain' },
                    env_http_headers: { 'X-Api-Id': 'API_ID' },
                },
            },
        });
    });

    it('grok writes the headers table it reads', () => {
        const rendered = renderMcpEntry('grok', http({ Authorization: { ref: `Bearer ${ref('API')}` } }));
        expect(Bun.TOML.parse(rendered.text)).toEqual({
            mcp_servers: {
                ours: { url: 'https://example.test/mcp', headers: { Authorization: `Bearer ${ref('API')}` } },
            },
        });
    });

    it('opencode converts references in every field and keeps cwd', () => {
        expect(
            renderMcpEntry('opencode', stdio({ command: ref('BIN'), args: [ref('ARG')], cwd: ref('DIR') })).clientEntry,
        ).toEqual({ type: 'local', command: ['{env:BIN}', '{env:ARG}'], cwd: '{env:DIR}' });
        expect(renderMcpEntry('opencode', http({}, ref('URL'))).clientEntry).toEqual({
            type: 'remote',
            url: '{env:URL}',
        });
    });

    it('reports a field the client cannot express as unsupported in plan and install, writing nothing', () => {
        const cases: Array<['codex' | 'pi' | 'grok' | 'dsh', McpServerDefinition]> = [
            ['codex', stdio({ env: { TOKEN: { ref: ref('OTHER') } } })],
            ['codex', stdio({ args: [ref('ARG')] })],
            ['codex', http({}, ref('URL'))],
            ['pi', stdio({ args: [ref('ARG')] })],
            ['pi', stdio({ env: { MODE: { literal: '!id' } } })],
            ['grok', stdio({ cwd: '/work' })],
            ['dsh', stdio({ cwd: '/work' })],
            ['dsh', stdio({ env: { REGION: { literal: 'us' } } })],
        ];
        for (const [target, definition] of cases) {
            const root = project();
            const label = `${target} ${JSON.stringify(definition)}`;
            const planned = planMcp([definition], [target], 'global', { home: root, projectRoot: root })[0];
            expect(`${label} ${planned?.action}:${planned?.reason}`).toBe(`${label} unsupported:unsupported-reference`);
            const result = installMcpSource(options(root, definition, { targets: [target], scope: 'global' }));
            expect(`${label} ${first(result)}`).toBe(`${label} unsupported:unsupported-reference`);
            expect(readdirSync(root)).toEqual([]);
        }
    });
});

describe('definition fields are rejected, never dropped', () => {
    it('rejects malformed args, env, headers and cwd, and a secret passed as the next argument', () => {
        const entries: Array<[unknown, string]> = [
            [{ command: 'node', args: ['a', 1] }, 'unsupported-reference'],
            [{ command: 'node', args: 'a' }, 'unsupported-reference'],
            [{ command: 'node', env: ['A=1'] }, 'unsupported-reference'],
            [{ command: 'node', cwd: 7 }, 'unsupported-reference'],
            [{ url: 'https://example.test', headers: 'X: 1' }, 'unsupported-reference'],
            [{ command: 'node', args: ['--token', 'abc123'] }, 'embedded-secret'],
        ];
        for (const [entry, reason] of entries) {
            const file = put(project(), 'mcp.json', JSON.stringify({ mcpServers: { ours: entry } }));
            expect(parseMcpDefinitions(file).rejected).toEqual([{ entry: 0, name: 'ours', reason: reason as never }]);
        }
        // Baseline negatives: a reference value and a following flag are not embedded secrets.
        const file = put(
            project(),
            'mcp.json',
            JSON.stringify({ mcpServers: { ours: { command: 'node', args: ['--token', ref('T'), '--key', '--x'] } } }),
        );
        expect(parseMcpDefinitions(file).ok).toBe(true);
    });
});

describe('ownership follows the live entry', () => {
    it('updates the client file when only a literal value changed', () => {
        const root = project();
        installMcpSource(options(root, stdio({ env: { REGION: { literal: 'us' } } })));
        expect(first(installMcpSource(options(root, stdio({ env: { REGION: { literal: 'eu' } } }))))).toBe('update');
        expect(readFileSync(join(root, '.pi/mcp.json'), 'utf-8')).toContain('"eu"');
    });

    it('clears the record on uninstall when the user already deleted the entry', () => {
        for (const target of ['pi', 'dsh'] as const) {
            const root = project();
            const opts = options(root, stdio(), { targets: [target], scope: target === 'dsh' ? 'global' : 'project' });
            const file = installMcpSource(opts).writtenFiles[0] as string;
            writeFileSync(file, target === 'dsh' ? '[]\n' : '{}\n');
            expect(first(uninstallMcpSource(opts))).toBe('unchanged');
            expect(readMcpOwnership(root).entries).toEqual([]);
        }
    });

    it('keeps the other owner when a deleted shared entry is added again', () => {
        const root = project();
        installMcpSource(options(root));
        installMcpSource(options(root, stdio(), { sourceLabel: '/src/b' }));
        writeFileSync(join(root, '.pi/mcp.json'), '{}\n');
        expect(first(installMcpSource(options(root)))).toBe('add');
        expect(readMcpOwnership(root).entries[0]?.owners.map((owner) => owner.source)).toEqual(['/src/a', '/src/b']);
    });

    it('refuses to replace a malformed ownership file', () => {
        const root = project();
        const file = put(root, '.superskill/mcp/ownership.json', '{ broken');
        expect(() => installMcpSource(options(root))).toThrow(mcpOwnershipPath(root));
        expect(readFileSync(file, 'utf-8')).toBe('{ broken');
        expect(existsSync(join(root, '.pi/mcp.json'))).toBe(false);
    });

    it('reports a malformed config as a per-target conflict and still writes the next target', () => {
        const root = project();
        put(root, '.pi/mcp.json', '{ broken');
        put(root, '.codex/config.toml', 'model = \n');
        put(root, '.dsh/plugins.patch.yaml', '');
        const opts = options(root, stdio(), { targets: ['pi', 'codex', 'opencode'] });
        const result = installMcpSource(opts);
        expect(result.outcomes.map((o) => `${o.target} ${o.action} ${o.reason ?? ''}`.trim())).toEqual([
            'pi conflict unsafe-splice',
            'codex conflict unsafe-splice',
            'opencode add',
        ]);
        expect(first(uninstallMcpSource(options(root)))).toBe('conflict:unsafe-splice');
        expect(readFileSync(join(root, '.pi/mcp.json'), 'utf-8')).toBe('{ broken');
    });

    it('refuses a stale plan for dsh as for file targets', () => {
        const root = project();
        const opts = options(root, stdio(), { targets: ['dsh'], scope: 'global' });
        const plan = {
            entries: planMcp([stdio()], ['dsh'], 'global', { home: root, projectRoot: root }),
        };
        const file = plan.entries[0]?.path as string;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, '# edited after planning\n[]\n');
        expect(first(installMcpSource({ ...opts, plan }))).toBe('conflict:stale-revision');
        expect(readFileSync(file, 'utf-8')).toBe('# edited after planning\n[]\n');
    });

    it('previews a dsh removal as update', () => {
        const root = project();
        const opts = options(root, stdio(), { targets: ['dsh'], scope: 'global' });
        installMcpSource(opts);
        expect(first(uninstallMcpSource({ ...opts, dryRun: true }))).toBe('update');
    });
});

describe('planning sees the live OpenCode and TOML entries', () => {
    it('reports a same-named server in the mcp container and in inline or subtable TOML as conflict', () => {
        const cases: Array<['opencode' | 'codex', string, string]> = [
            ['opencode', 'opencode.jsonc', '{ /* c */ "mcp": { "ours": { "type": "local" } } }'],
            ['codex', '.codex/config.toml', 'mcp_servers = { ours = { command = "x" } }\n'],
            ['codex', '.codex/config.toml', '[mcp_servers.ours.env]\nA = "1"\n'],
        ];
        for (const [target, path, text] of cases) {
            const root = project();
            put(root, path, text);
            expect(planMcp([stdio()], [target], 'project', { home: root, projectRoot: root })[0]?.action).toBe(
                'conflict',
            );
        }
    });
});

describe('splicing a JSONC container into an existing root', () => {
    it('handles a trailing comma, a trailing line comment and a comment-only root', () => {
        for (const text of ['{\n  "a": 1,\n}\n', '{\n  "a": 1 // last\n}\n', '{\n  // empty\n}\n']) {
            const next = spliceMcpEntry(text, 'jsonc', 'ours', '{"command":"node"}');
            expect((Bun.JSONC.parse(next) as { mcpServers: unknown }).mcpServers).toEqual({
                ours: { command: 'node' },
            });
        }
    });

    it('ignores braces and quotes inside comments', () => {
        const text = '{\n  "mcpServers": {\n    "mine": { "command": "x" /* } " */ }\n  }\n}\n';
        const next = spliceMcpEntry(text, 'jsonc', 'ours', '{"command":"node"}');
        expect(next).toContain('/* } " */');
        expect(spliceMcpEntry(next, 'jsonc', 'ours', null)).toBe(text);
    });
});

describe('recovery of real interrupted installs', () => {
    const original = '{"mcpServers":{"mine":{"command":"x"}}}\n';

    for (const phase of ['after-write', 'after-ownership'] as const) {
        it(`rollback after ${phase} restores the exact bytes and the private file mode`, () => {
            const root = project();
            const file = put(root, '.pi/mcp.json', original);
            chmodSync(file, 0o600);
            crash(root, phase, options(root));
            chmodSync(file, 0o600);
            expect(recoverMcpTransactions({ scopeRoot: root }, 'rollback').map((o) => o.outcome)).toEqual(['restored']);
            expect(readFileSync(file, 'utf-8')).toBe(original);
            expect(statSync(file).mode & 0o777).toBe(0o600);
            expect(readMcpOwnership(root).entries).toEqual([]);
            expect(existsSync(mcpPendingPath(root))).toBe(false);
            expect(readdirSync(installTransactionsDir(root))).toEqual([]);
        });
    }

    it('rollback of an interrupted update restores the previous entry and its ownership', () => {
        for (const phase of ['after-write', 'after-ownership'] as const) {
            const root = project();
            installMcpSource(options(root));
            const owned = readMcpOwnership(root);
            const before = readFileSync(join(root, '.pi/mcp.json'), 'utf-8');
            crash(root, phase, options(root, stdio({ args: ['v2.js'] })));
            recoverMcpTransactions({ scopeRoot: root }, 'rollback');
            expect(readFileSync(join(root, '.pi/mcp.json'), 'utf-8')).toBe(before);
            expect(readMcpOwnership(root)).toEqual(owned);
        }
    });

    it('rollback deletes a file the interrupted install created', () => {
        const root = project();
        crash(root, 'after-write', options(root));
        recoverMcpTransactions({ scopeRoot: root }, 'rollback');
        expect(existsSync(join(root, '.pi/mcp.json'))).toBe(false);
    });

    it('rollback splices the previous TOML entry back around a later user edit', () => {
        const root = project();
        const v1 = stdio({ env: { REGION: { literal: 'us' }, 'odd.key': { literal: 'x' } } });
        // `odd.key` needs quoting on both the write and the restore path.
        installMcpSource(options(root, v1, { targets: ['codex'] }));
        const file = join(root, '.codex/config.toml');
        const before = Bun.TOML.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
        crash(root, 'after-write', options(root, stdio({ args: ['v2.js'] }), { targets: ['codex'] }));
        writeFileSync(file, `model = "user-edit"\n${readFileSync(file, 'utf-8')}`);
        expect(recoverMcpTransactions({ scopeRoot: root }, 'rollback')[0]?.outcome).toBe('restored');
        expect(Bun.TOML.parse(readFileSync(file, 'utf-8'))).toEqual({ model: 'user-edit', ...before });
    });

    it('dsh recovery converges on retry and restores on rollback', () => {
        for (const [mode, outcome] of [
            ['retry', 'converged'],
            ['rollback', 'restored'],
        ] as const) {
            const root = project();
            crash(root, 'after-write', options(root, stdio(), { targets: ['dsh'], scope: 'global' }));
            expect(recoverMcpTransactions({ scopeRoot: root }, mode).map((o) => o.outcome)).toEqual([outcome]);
            expect(readMcpOwnership(root).entries.length).toBe(mode === 'retry' ? 1 : 0);
        }
    });

    it('keeps the journal and names the manual step when our entry was edited or the file broke', () => {
        for (const text of ['{"mcpServers":{"ours":{"command":"edited"}}}', '{ broken']) {
            for (const mode of ['retry', 'rollback'] as const) {
                const root = project();
                const file = put(root, '.pi/mcp.json', original);
                crash(root, 'after-write', options(root));
                writeFileSync(file, text);
                const [outcome] = recoverMcpTransactions({ scopeRoot: root }, mode);
                expect(outcome).toMatchObject({ outcome: 'conflict', reason: 'externally-edited' });
                expect(outcome?.instruction).toContain(file);
                expect(readFileSync(file, 'utf-8')).toBe(text);
                expect(readdirSync(installTransactionsDir(root)).length).toBeGreaterThan(0);
                expect(readMcpPending(root).entries.length).toBe(1);
                // A blocked file refuses further installs until the operator resolves it.
                expect(first(installMcpSource(options(root)))).toBe('conflict:externally-edited');
                expect(first(uninstallMcpSource(options(root)))).toBe('conflict:externally-edited');
            }
        }
    });
});

// Failure modes of an uninstall: an entry edited since install, a config that no longer parses, a
// target without a file adapter, a client that owns its own removal, and a path leaving the scope root.
describe('uninstall refuses what it cannot remove safely', () => {
    it('leaves an entry edited since install in place for file and dsh targets', () => {
        for (const target of ['pi', 'dsh'] as const) {
            const root = project();
            const opts = options(root, stdio(), { targets: [target], scope: target === 'dsh' ? 'global' : 'project' });
            const file = installMcpSource(opts).writtenFiles[0] as string;
            const edited = readFileSync(file, 'utf-8').replace('server.js', 'mine.js');
            writeFileSync(file, edited);
            const result = uninstallMcpSource(opts);
            expect(result.outcomes[0]?.action).toBe('conflict');
            expect(result.writtenFiles).toEqual([]);
            expect(readFileSync(file, 'utf-8')).toBe(edited);
            expect(readMcpOwnership(root).entries.length).toBe(1);
        }
    });

    it('leaves a config that no longer parses byte-identical', () => {
        for (const target of ['pi', 'dsh'] as const) {
            const root = project();
            const opts = options(root, stdio(), { targets: [target], scope: target === 'dsh' ? 'global' : 'project' });
            const file = installMcpSource(opts).writtenFiles[0] as string;
            writeFileSync(file, '{ broken: [');
            expect(first(uninstallMcpSource(opts))).toBe('conflict:unsafe-splice');
            expect(readFileSync(file, 'utf-8')).toBe('{ broken: [');
        }
    });

    it('reports targets without an adapter and leaves the global Claude entry to its own client', () => {
        const root = project();
        const result = uninstallMcpSource(options(root, stdio(), { targets: ['omp', 'claude'], scope: 'global' }));
        expect(result.outcomes.map((o) => o.action)).toEqual(['unsupported', 'guided']);
        expect(readdirSync(root)).toEqual([]);
    });

    it('does not write through a config file that was replaced by a link', () => {
        const root = project();
        const elsewhere = join(project(), 'mcp.json');
        const file = installMcpSource(options(root)).writtenFiles[0] as string;
        cpSync(file, elsewhere);
        rmSync(file);
        symlinkSync(elsewhere, file);
        const before = readFileSync(elsewhere, 'utf-8');
        expect(first(uninstallMcpSource(options(root)))).toBe('conflict:unsafe-splice');
        expect(readFileSync(elsewhere, 'utf-8')).toBe(before);
    });
});

describe('dsh installs stop at an unresolved recovery', () => {
    it('refuses install and uninstall until the edited patch is resolved', () => {
        const root = project();
        const opts = options(root, stdio(), { targets: ['dsh'], scope: 'global' });
        crash(root, 'after-write', opts);
        const file = readMcpPending(root).entries[0]?.path as string;
        writeFileSync(file, readFileSync(file, 'utf-8').replace('server.js', 'mine.js'));
        for (const run of [installMcpSource, uninstallMcpSource]) {
            const [outcome] = run(opts).outcomes;
            expect(outcome).toMatchObject({ action: 'conflict', reason: 'externally-edited' });
            expect(outcome?.instruction).toContain(file);
        }
        expect(readFileSync(file, 'utf-8')).toContain('mine.js');
    });
});
