import { describe, expect, it } from 'bun:test';
import { McpSpliceError, renderMcpEntry, spliceMcpEntry } from '../../src/mcp/writers';

const DOLLAR = String.fromCharCode(36);
const ref = (name: string): string => `${DOLLAR}{${name}}`;
const ours = JSON.stringify({ command: 'node', args: ['ours.js'] });

describe('spliceMcpEntry — JSONC (R1)', () => {
    it('0186 AC1: preserves comments, indentation and unrelated servers through insert and remove', () => {
        const original = [
            '// user comment beside the config',
            '{',
            '  "theme": "dark",',
            '  // user servers',
            '  "mcpServers": {',
            '    "mine": { "command": "node", "args": ["mine.js"] } // trailing note',
            '  }',
            '}',
            '',
        ].join('\n');
        const inserted = spliceMcpEntry(original, 'jsonc', 'ours', ours);
        expect(inserted).toContain('// user comment beside the config');
        expect(inserted).toContain('// user servers');
        expect(inserted).toContain('// trailing note');
        expect(inserted).toContain('"mine"');
        expect(inserted).toContain('"ours"');
        const parsed = Bun.JSONC.parse(inserted) as {
            theme: string;
            mcpServers: Record<string, unknown>;
        };
        expect(parsed.theme).toBe('dark');
        expect(parsed.mcpServers.mine).toEqual({ command: 'node', args: ['mine.js'] });
        expect(parsed.mcpServers.ours).toEqual({ command: 'node', args: ['ours.js'] });

        const removed = spliceMcpEntry(inserted, 'jsonc', 'ours', null);
        expect(removed).toBe(original);
    });

    it('replaces an existing entry value in place, leaving neighbouring bytes untouched', () => {
        const original =
            '{\n  "mcpServers": {\n    "ours": {"command":"old"},\n    "mine": {"command":"node"}\n  }\n}\n';
        const next = spliceMcpEntry(original, 'jsonc', 'ours', ours);
        expect(next).toBe(
            '{\n  "mcpServers": {\n    "ours": {"command":"node","args":["ours.js"]},\n    "mine": {"command":"node"}\n  }\n}\n',
        );
    });

    it('accepts trailing commas and CRLF line endings, and round-trips to the original bytes', () => {
        const original = '{\r\n  "mcpServers": {\r\n    "mine": {"command": "node"},\r\n  },\r\n}\r\n';
        const inserted = spliceMcpEntry(original, 'jsonc', 'ours', ours);
        const parsed = Bun.JSONC.parse(inserted) as { mcpServers: Record<string, unknown> };
        expect(Object.keys(parsed.mcpServers).sort()).toEqual(['mine', 'ours']);
        const removed = spliceMcpEntry(inserted, 'jsonc', 'ours', null);
        expect(removed).toBe(original);
        expect(removed).toContain('\r\n');
    });

    it('inserts into a config that has unrelated settings but no mcpServers object', () => {
        const original = '{\n  "theme": "dark"\n}\n';
        const inserted = spliceMcpEntry(original, 'jsonc', 'ours', ours);
        const parsed = Bun.JSONC.parse(inserted) as { theme: string; mcpServers: Record<string, unknown> };
        expect(parsed.theme).toBe('dark');
        expect(parsed.mcpServers.ours).toEqual({ command: 'node', args: ['ours.js'] });
    });

    it('turns an empty Antigravity config into `{}` again after remove (blank file may become `{}`)', () => {
        const inserted = spliceMcpEntry('', 'jsonc', 'ours', ours);
        expect(Bun.JSONC.parse(inserted)).toEqual({ mcpServers: { ours: { command: 'node', args: ['ours.js'] } } });
        const removed = spliceMcpEntry(inserted, 'jsonc', 'ours', null);
        expect(removed.trim()).toBe('{}');
    });

    it('removing a server that is not present is a no-op', () => {
        const original = '{\n  "mcpServers": {\n    "mine": {"command": "node"}\n  }\n}\n';
        expect(spliceMcpEntry(original, 'jsonc', 'absent', null)).toBe(original);
    });

    it('supports the opencode `mcp` container', () => {
        const original =
            '{\n  // opencode config\n  "mcp": {\n    "mine": { "type": "local", "command": ["mine"] }\n  }\n}\n';
        const rendered = JSON.stringify({ type: 'local', command: ['node', 'ours.js'] });
        const inserted = spliceMcpEntry(original, 'jsonc', 'ours', rendered, 'mcp');
        const parsed = Bun.JSONC.parse(inserted) as { mcp: Record<string, unknown> };
        expect(parsed.mcp.ours).toEqual({ type: 'local', command: ['node', 'ours.js'] });
        expect(inserted).toContain('// opencode config');
        expect(spliceMcpEntry(inserted, 'jsonc', 'ours', null, 'mcp')).toBe(original);
    });
});

describe('spliceMcpEntry — TOML (R1)', () => {
    const originalToml = [
        '# codex user config',
        'model = "gpt-5"',
        '',
        '[mcp_servers.mine]',
        'command = "node"',
        'args = ["mine.js"]',
        '',
    ].join('\n');
    const oursBlock = '[mcp_servers.ours]\ncommand = "node"\nargs = ["ours.js"]';

    it('0186 AC1: preserves comments and the user server through insert and remove', () => {
        const inserted = spliceMcpEntry(originalToml, 'toml', 'ours', oursBlock);
        expect(inserted).toContain('# codex user config');
        expect(inserted).toContain('[mcp_servers.mine]');
        const parsed = Bun.TOML.parse(inserted) as { model: string; mcp_servers: Record<string, unknown> };
        expect(parsed.model).toBe('gpt-5');
        expect(parsed.mcp_servers.mine).toEqual({ command: 'node', args: ['mine.js'] });
        expect(parsed.mcp_servers.ours).toEqual({ command: 'node', args: ['ours.js'] });
        expect(spliceMcpEntry(inserted, 'toml', 'ours', null)).toBe(originalToml);
    });

    it('replaces an owned entry in place and round-trips', () => {
        const original =
            'model = "gpt-5"\n\n[mcp_servers.ours]\ncommand = "old"\n\n[mcp_servers.mine]\ncommand = "node"\n';
        const inserted = spliceMcpEntry(original, 'toml', 'ours', oursBlock);
        const updated = spliceMcpEntry(inserted, 'toml', 'ours', oursBlock);
        const parsed = Bun.TOML.parse(updated) as { mcp_servers: Record<string, unknown> };
        expect(parsed.mcp_servers.ours).toEqual({ command: 'node', args: ['ours.js'] });
        expect(parsed.mcp_servers.mine).toEqual({ command: 'node' });
        const removed = spliceMcpEntry(updated, 'toml', 'ours', null);
        const after = Bun.TOML.parse(removed) as { mcp_servers: Record<string, unknown> };
        expect(Object.keys(after.mcp_servers)).toEqual(['mine']);
    });

    it('removes the only server in the file, restoring the original bytes', () => {
        const block = '[mcp_servers.ours]\nurl = "https://example.com/mcp"\n';
        for (const original of ['', '# my settings\nmodel = "gpt-5"\n', '[mcp_servers]\n']) {
            const inserted = spliceMcpEntry(original, 'toml', 'ours', block);
            expect(inserted).toContain('[mcp_servers.ours]');
            expect(spliceMcpEntry(inserted, 'toml', 'ours', null)).toBe(original);
        }
    });

    it('refuses inline tables and dotted keys as unsafe-splice', () => {
        for (const text of ['mcp_servers = { mine = { command = "node" } }\n', 'mcp_servers.mine.command = "node"\n']) {
            let caught: McpSpliceError | undefined;
            try {
                spliceMcpEntry(text, 'toml', 'ours', oursBlock);
            } catch (err) {
                caught = err as McpSpliceError;
            }
            expect(caught).toBeInstanceOf(McpSpliceError);
            expect(caught?.reason).toBe('unsafe-splice');
        }
    });
});

describe('renderMcpEntry — per target shapes (R1)', () => {
    it('renders codex TOML with env subtable and bearer_token_env_var, and opencode with {env:NAME}', () => {
        const stdio = {
            name: 'ours',
            transport: 'stdio' as const,
            command: 'node',
            args: ['server.js'],
            env: { TOKEN: { ref: ref('TOKEN') }, REGION: { literal: 'us' } },
        };
        const codex = renderMcpEntry('codex', stdio);
        expect(codex.container).toBe('mcp_servers');
        expect(codex.format).toBe('toml');
        expect(codex.text).toContain('[mcp_servers.ours]');
        expect(codex.text).toContain('[mcp_servers.ours.env]');
        expect((Bun.TOML.parse(codex.text) as { mcp_servers: Record<string, unknown> }).mcp_servers.ours).toEqual({
            command: 'node',
            args: ['server.js'],
            env_vars: ['TOKEN'],
            env: { REGION: 'us' },
        });
        const opencode = renderMcpEntry('opencode', stdio);
        expect(opencode.clientEntry).toEqual({
            type: 'local',
            command: ['node', 'server.js'],
            environment: { TOKEN: '{env:TOKEN}', REGION: 'us' },
        });

        const http = {
            name: 'remote',
            transport: 'http' as const,
            url: 'https://example.test/mcp',
            headers: { Authorization: { ref: `Bearer ${ref('API_TOKEN')}` } },
        };
        const codexHttp = renderMcpEntry('codex', http);
        expect((Bun.TOML.parse(codexHttp.text) as { mcp_servers: Record<string, unknown> }).mcp_servers.remote).toEqual(
            {
                url: 'https://example.test/mcp',
                bearer_token_env_var: 'API_TOKEN',
            },
        );
        const antigravity = renderMcpEntry('antigravity-cli', http);
        expect(antigravity.clientEntry).toEqual({
            serverUrl: 'https://example.test/mcp',
            headers: { Authorization: `Bearer ${ref('API_TOKEN')}` },
        });
    });
});
