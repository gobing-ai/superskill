import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCP_TARGET_MATRIX, planMcp } from '../../src/mcp/targets';
import { INSTALL_TARGETS, type InstallTarget, TARGETS } from '../../src/targets';

const dirs: string[] = [];
/** Build a `${NAME}` reference token without a template-curly string literal. */
const DOLLAR = String.fromCharCode(36);
const ref = (name: string): string => `${DOLLAR}{${name}}`;
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Temporary home + project root pair. */
function roots(): { home: string; projectRoot: string } {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-targets-'));
    dirs.push(dir);
    return { home: join(dir, 'home'), projectRoot: join(dir, 'project') };
}

describe('MCP target matrix (R1)', () => {
    it('0185 AC1: every install target has a row and grok / grok-bot are separate rows', () => {
        for (const target of INSTALL_TARGETS) {
            expect(MCP_TARGET_MATRIX).toHaveProperty(target);
            const row = MCP_TARGET_MATRIX[target];
            expect(row.target).toBe(target);
            expect(typeof row.evidence).toBe('string');
            expect(row.evidence.length).toBeGreaterThan(0);
            expect(Array.isArray(row.transports)).toBe(true);
            expect('global' in row).toBe(true);
            expect('project' in row).toBe(true);
            expect('format' in row).toBe(true);
            expect('mechanism' in row).toBe(true);
            expect('version' in row).toBe(true);
        }
        const grok = MCP_TARGET_MATRIX.grok;
        const grokBot = MCP_TARGET_MATRIX['grok-bot'];
        expect(grok.target).not.toBe(grokBot.target);
        expect(grok.mechanism).not.toBe(grokBot.mechanism);
        expect(grokBot.mechanism).toBe('bundle');
    });

    it('0185 AC1: TARGETS, INSTALL_TARGETS and the default target set are unchanged', () => {
        expect([...TARGETS]).toEqual([
            'claude',
            'codex',
            'pi',
            'omp',
            'opencode',
            'antigravity-cli',
            'antigravity-ide',
            'hermes',
            'grok',
        ]);
        expect([...INSTALL_TARGETS]).toEqual([...TARGETS, 'grok-bot', 'dsh']);
    });
});

describe('planMcp — offline decisions (R1/R2)', () => {
    const definition = {
        name: 'echo',
        transport: 'stdio' as const,
        command: 'node',
        args: ['server.js', 'hello world'],
        env: {},
    };

    it('marks omp and hermes unsupported with no-verified-adapter', () => {
        const entries = planMcp([definition], ['omp', 'hermes'], 'global', roots());
        expect(entries).toEqual([
            {
                server: 'echo',
                target: 'omp',
                scope: 'global',
                path: null,
                action: 'unsupported',
                reason: 'no-verified-adapter',
                revision: null,
                definition,
            },
            {
                server: 'echo',
                target: 'hermes',
                scope: 'global',
                path: null,
                action: 'unsupported',
                reason: 'no-verified-adapter',
                revision: null,
                definition,
            },
        ]);
    });

    it('routes a plugin source to host-plugin-owned guided for claude, omp and grok', () => {
        const entries = planMcp([definition], ['claude', 'omp', 'grok'], 'global', {
            ...roots(),
            sourceKind: 'plugin',
        });
        for (const entry of entries) {
            expect(entry.action).toBe('guided');
            expect(entry.reason).toBe('host-plugin-owned');
            expect(entry.path).toBeNull();
        }
    });

    it('plans a bundle for a plugin-source grok-bot definition and substitutes only documented root variables', () => {
        const withRoot = { ...definition, args: [ref('PLUGIN_ROOT') + '/server.js', '--flag', 'a b'] };
        const entries = planMcp([withRoot], ['grok-bot', 'claude', 'codex'], 'global', {
            ...roots(),
            sourceKind: 'plugin',
        });
        expect(entries[0]?.action).toBe('bundle');
        expect(entries[0]?.definition.transport === 'stdio' && entries[0]?.definition.args[0]).toBe(
            ref('CURSOR_PLUGIN_ROOT') + '/server.js',
        );
        expect(entries[1]?.definition.transport === 'stdio' && entries[1]?.definition.args[0]).toBe(
            ref('CLAUDE_PLUGIN_ROOT') + '/server.js',
        );
        // codex has no documented plugin-root variable: the entry is unsupported, never rewritten.
        expect(entries[2]?.action).toBe('unsupported');
        expect(entries[2]?.reason).toBe('unsupported-reference');
        expect(entries[2]?.definition.transport === 'stdio' && entries[2]?.definition.args[0]).toBe(
            ref('PLUGIN_ROOT') + '/server.js',
        );
    });

    it('0188 AC2: classifies hosted Muse and Rakazo setups by direction and evidence, never claiming unattended setup', () => {
        const https = {
            name: 'echo',
            transport: 'http' as const,
            url: 'https://example.test/mcp',
            headers: {},
        };
        const local = { ...definition, name: 'local' };
        const entries = planMcp([https, local], ['muse', 'rakazo'], 'global', roots());
        const byKey = Object.fromEntries(entries.map((entry) => [`${entry.server}:${entry.target}`, entry]));

        const museHttps = byKey['echo:muse'];
        expect(museHttps?.action).toBe('guided');
        expect(museHttps?.reason).toBe('account-dependent');
        expect(museHttps?.guidance).toMatchObject({
            direction: 'outbound',
            evidence: {
                source: 'https://www.meta.com/en-gb/help/superintelligence/1687253048996149/',
                checkedAt: '2026-12-29',
            },
        });
        expect(museHttps?.guidance?.rationale).toMatch(/account-dependent/);
        expect(museHttps?.guidance?.rationale).toMatch(/never unattended/);
        expect(museHttps?.guidance?.steps.join(' ')).not.toMatch(/automatic/i);

        expect(byKey['local:muse']).toMatchObject({ action: 'unsupported', reason: 'requires-https' });

        const rakazoHttps = entries.find((entry) => entry.target === 'rakazo' && entry.definition.transport === 'http');
        expect(rakazoHttps?.action).toBe('guided');
        expect(rakazoHttps?.guidance).toMatchObject({ direction: 'outbound' });
        expect(rakazoHttps?.guidance?.rationale).toMatch(/Integrations/);

        const rakazoStdio = entries.find(
            (entry) => entry.target === 'rakazo' && entry.definition.transport === 'stdio',
        );
        expect(rakazoStdio?.action).toBe('guided');
        expect(rakazoStdio?.guidance?.steps.join(' ')).toMatch(/MCP_STDIO_ENABLED=true/);
        expect(rakazoStdio?.guidance?.steps.join(' ')).toMatch(/MCP_STDIO_ALLOWED_COMMANDS/);
    });

    it('0188 AC2: the Rakazo inbound endpoint is unsupported as inbound-endpoint, never an outbound installation', () => {
        const inbound = {
            name: 'rakazo-bots',
            transport: 'http' as const,
            url: 'https://app.rakazo.com/api/mcp',
            headers: {},
        };
        const entries = planMcp([inbound], ['rakazo', 'muse'], 'global', roots());
        expect(entries[0]).toMatchObject({ target: 'rakazo', action: 'unsupported', reason: 'inbound-endpoint' });
        expect(entries[0]?.guidance).toMatchObject({ direction: 'inbound' });
        expect(entries[0]?.guidance?.rationale).toMatch(/inbound MCP server/);
        expect(entries[0]?.guidance?.rationale).toMatch(/other clients call Rakazo/);
        // Muse still plans as guided for the same definition.
        expect(entries[1]).toMatchObject({ target: 'muse', action: 'guided', reason: 'account-dependent' });
    });

    it('0188 R1: a standalone grok-bot definition is guided for HTTPS and unsupported for stdio', () => {
        const https = { name: 'echo', transport: 'http' as const, url: 'https://example.test/mcp', headers: {} };
        const entries = planMcp([https, definition], ['grok-bot'], 'global', {
            ...roots(),
            sourceKind: 'standalone',
        });
        expect(entries[0]).toMatchObject({ target: 'grok-bot', action: 'guided' });
        expect(entries[0]?.guidance).toMatchObject({
            direction: 'outbound',
            evidence: { source: 'https://docs.grok.com/grok-bot/computer-and-apps', checkedAt: '2026-12-29' },
        });
        expect(entries[1]).toMatchObject({ target: 'grok-bot', action: 'unsupported', reason: 'no-verified-adapter' });
        expect(entries[1]?.guidance).toBeDefined();
    });

    it('reports add with null revision for an absent file', () => {
        const { home, projectRoot } = roots();
        const target: InstallTarget = 'pi';
        const missing = planMcp([definition], [target], 'project', { home, projectRoot });
        expect(missing).toHaveLength(1);
        expect(missing[0]?.action).toBe('add');
        expect(missing[0]?.path).toBe(join(projectRoot, '.pi', 'mcp.json'));
        expect(missing[0]?.revision).toBeNull();
    });

    it('detects a same-named live entry as conflict and hashes the live file', () => {
        const { home, projectRoot } = roots();
        const file = join(projectRoot, '.pi', 'mcp.json');
        mkdirSync(join(projectRoot, '.pi'), { recursive: true });
        const live = JSON.stringify({ mcpServers: { echo: { command: 'different' } } });
        writeFileSync(file, live);
        const entries = planMcp([definition], ['pi'], 'project', { home, projectRoot });
        expect(entries[0]?.action).toBe('conflict');
        expect(entries[0]?.path).toBe(file);
        expect(entries[0]?.revision).toBe(new Bun.CryptoHasher('sha256').update(live).digest('hex'));
    });

    it('plans add when the live file exists but does not declare that server', () => {
        const { home, projectRoot } = roots();
        const file = join(projectRoot, '.pi', 'mcp.json');
        mkdirSync(join(projectRoot, '.pi'), { recursive: true });
        writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'other' } } }));
        const entries = planMcp([definition], ['pi'], 'project', { home, projectRoot });
        expect(entries[0]?.action).toBe('add');
        expect(entries[0]?.revision).not.toBeNull();
    });
});
