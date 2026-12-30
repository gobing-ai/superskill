import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMcpDefinitions } from '../../src/mcp/definition';

const dirs: string[] = [];
/** Build a `${NAME}` reference token without a template-curly string literal. */
const DOLLAR = String.fromCharCode(36);
const ref = (name: string): string => `${DOLLAR}{${name}}`;
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Write one plugin root fixture with the given mcp.json files. */
function pluginRoot(files: { root?: unknown; sub?: unknown }): string {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-definition-'));
    dirs.push(dir);
    if (files.root !== undefined) writeFileSync(join(dir, 'mcp.json'), JSON.stringify(files.root));
    if (files.sub !== undefined) {
        mkdirSync(join(dir, 'mcp'), { recursive: true });
        writeFileSync(join(dir, 'mcp', 'mcp.json'), JSON.stringify(files.sub));
    }
    return dir;
}

/** Reasons keyed by server name for one parse result. */
function reasonsByEntry(result: ReturnType<typeof parseMcpDefinitions>): Record<string, string> {
    return Object.fromEntries(result.rejected.map((item) => [String(item.entry), item.reason]));
}

describe('parseMcpDefinitions — normalization (R2)', () => {
    it('0185 AC2: normalizes stdio and HTTP entries and preserves argument boundaries', () => {
        const root = pluginRoot({
            root: {
                mcpServers: {
                    local: {
                        command: 'node',
                        args: ['server.js', 'argument with spaces'],
                        env: { AUTH_TOKEN: ref('AUTH_TOKEN'), REGION: 'us-west' },
                    },
                    remote: {
                        url: 'https://example.test/mcp',
                        headers: { Authorization: `Bearer ${ref('API_TOKEN')}`, Accept: 'application/json' },
                    },
                },
            },
        });
        const result = parseMcpDefinitions(root);
        expect(result.ok).toBe(true);
        expect(result.source.kind).toBe('plugin');
        expect(result.servers).toHaveLength(2);
        expect(result.servers[0]).toEqual({
            name: 'local',
            transport: 'stdio',
            command: 'node',
            args: ['server.js', 'argument with spaces'],
            env: {
                AUTH_TOKEN: { ref: ref('AUTH_TOKEN') },
                REGION: { literal: 'us-west' },
            },
        });
        expect(result.servers[1]).toEqual({
            name: 'remote',
            transport: 'http',
            url: 'https://example.test/mcp',
            headers: {
                Authorization: { ref: `Bearer ${ref('API_TOKEN')}` },
                Accept: { literal: 'application/json' },
            },
        });
    });

    it('reads a standalone file with the same shape as a plugin mcp.json', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mcp-definition-standalone-'));
        dirs.push(dir);
        const file = join(dir, 'servers.json');
        writeFileSync(file, JSON.stringify({ mcpServers: { local: { command: 'node', args: ['a b'] } } }));
        const result = parseMcpDefinitions(file);
        expect(result.ok).toBe(true);
        expect(result.source.kind).toBe('standalone');
        expect(result.servers).toEqual([
            { name: 'local', transport: 'stdio', command: 'node', args: ['a b'], env: {} },
        ]);
    });

    it('keeps a null-prototype env map so a `__proto__` key is an ordinary entry (buglog 875)', () => {
        const root = pluginRoot({
            root: {
                mcpServers: {
                    odd: {
                        command: 'node',
                        args: [],
                        env: JSON.parse('{"__proto__":"literal-value"}'),
                    },
                },
            },
        });
        const result = parseMcpDefinitions(root);
        expect(result.ok).toBe(true);
        const env = result.servers[0]?.transport === 'stdio' ? result.servers[0].env : {};
        expect(Object.getOwnPropertyNames(env)).toEqual(['__proto__']);
        expect(Object.getPrototypeOf(env)).toBeNull();
        expect(({} as Record<string, unknown>).literal).toBeUndefined();
    });
});

describe('parseMcpDefinitions — rejections (R3)', () => {
    it('0185 AC3: rejects unsafe or ambiguous entries with stable reason codes and no rejected values', () => {
        const marker = 'marker-secret-0185-do-not-print';
        const root = pluginRoot({
            root: {
                mcpServers: {
                    mixed: { command: 'node', url: 'https://example.test/mcp' },
                    empty: {},
                    sse: { type: 'sse', url: 'https://example.test/sse' },
                    leaky: { command: 'node', env: { API_TOKEN: marker } },
                    userinfo: { url: `https://operator:${marker}@example.test/mcp` },
                    query: { url: `https://example.test/mcp?access_token=${marker}` },
                    argsecret: { command: 'node', args: [`--token=${marker}`] },
                    badref: { command: 'node', env: { TOKEN: ref('TOKEN:-fallback') } },
                    nested: { command: 'node', env: { TOKEN: ref('A$' + '{B}') } },
                    subst: { command: 'node', args: ['$(curl evil)'] },
                    'bad name!': { command: 'node' },
                },
            },
        });

        const result = parseMcpDefinitions(root);
        expect(result.ok).toBe(false);
        expect(result.servers).toEqual([]);
        expect(reasonsByEntry(result)).toEqual({
            '0': 'ambiguous-transport',
            '1': 'missing-transport',
            '2': 'unsupported-transport',
            '3': 'embedded-secret',
            '4': 'embedded-secret',
            '5': 'embedded-secret',
            '6': 'embedded-secret',
            '7': 'unsupported-reference',
            '8': 'unsupported-reference',
            '9': 'unsupported-reference',
            '10': 'invalid-name',
        });
        // A rejected value never appears in the parse result, including for `invalid-name`.
        expect(JSON.stringify(result)).not.toContain(marker);
        const invalidName = result.rejected.find((item) => item.reason === 'invalid-name');
        expect(invalidName?.name).toBeNull();
    });

    it('reports ambiguous-source when root and mcp/mcp.json define the same server differently', () => {
        const root = pluginRoot({
            root: { mcpServers: { shared: { command: 'node', args: ['root.js'] }, rootOnly: { command: 'node' } } },
            sub: { mcpServers: { shared: { command: 'node', args: ['sub.js'] }, subOnly: { command: 'node' } } },
        });
        const result = parseMcpDefinitions(root);
        expect(result.ok).toBe(false);
        expect(result.servers.map((server) => server.name)).toEqual(['rootOnly']);
        expect(result.rejected).toEqual([{ entry: 0, name: 'shared', reason: 'ambiguous-source' }]);
    });

    it('keeps legacy precedence: identical definitions across both locations are accepted once', () => {
        const entry = { command: 'node', args: ['same.js'] };
        const root = pluginRoot({
            root: { mcpServers: { shared: entry } },
            sub: { mcpServers: { shared: entry, subOnly: { command: 'node' } } },
        });
        const result = parseMcpDefinitions(root);
        expect(result.ok).toBe(true);
        expect(result.servers.map((server) => server.name)).toEqual(['shared']);
    });

    it('reads mcp/mcp.json when the root file is absent', () => {
        const root = pluginRoot({ sub: { mcpServers: { onlySub: { command: 'node' } } } });
        const result = parseMcpDefinitions(root);
        expect(result.ok).toBe(true);
        expect(result.servers.map((server) => server.name)).toEqual(['onlySub']);
    });

    it('fails loudly when a plugin root ships neither mcp.json file', () => {
        const root = pluginRoot({});
        expect(() => parseMcpDefinitions(root)).toThrow(/no mcp\.json or mcp\/mcp\.json/);
    });
});
