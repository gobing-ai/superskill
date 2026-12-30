import { afterEach, describe, expect, it } from 'bun:test';
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServerDefinition } from '../../src/mcp/definition';
import { installMcpSource, listMcpOwned, type McpOperationOptions, uninstallMcpSource } from '../../src/mcp/install';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Temporary project root. */
function project(): { root: string } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-install-')));
    dirs.push(root);
    return { root };
}

/** One stdio definition fixture. */
function stdio(name: string, args: string[] = ['server.js']): McpServerDefinition {
    return { name, transport: 'stdio', command: 'node', args, env: {} };
}

/** Base options for one project-scope install run. */
function options(
    root: string,
    definitions: readonly McpServerDefinition[],
    overrides: Partial<McpOperationOptions> = {},
): McpOperationOptions {
    return {
        definitions,
        sourceKind: 'standalone',
        sourceLabel: '/src/plugin-a',
        targets: ['pi'],
        scope: 'project',
        scopeRoot: root,
        home: join(root, 'home'),
        projectRoot: root,
        ...overrides,
    };
}

describe('installMcpSource — write lifecycle (R1)', () => {
    it('adds, then reports unchanged on reapply, updates as sole owner and removes back to the original bytes', () => {
        const { root } = project();
        mkdirSync(join(root, '.pi'), { recursive: true });
        const file = join(root, '.pi', 'mcp.json');
        const original = `${JSON.stringify({ mcpServers: { mine: { command: 'node' } } }, null, 2)}\n`;
        writeFileSync(file, original);
        chmodSync(file, 0o600);

        const first = installMcpSource(options(root, [stdio('ours')]));
        expect(first.outcomes[0]?.action).toBe('add');
        expect(first.writtenFiles).toEqual([file]);
        expect(statSync(file).mode & 0o777).toBe(0o600);

        const second = installMcpSource(options(root, [stdio('ours')]));
        expect(second.outcomes[0]?.action).toBe('unchanged');
        expect(second.writtenFiles).toEqual([]);

        const updated = installMcpSource(options(root, [stdio('ours', ['v2.js'])]));
        expect(updated.outcomes[0]?.action).toBe('update');
        expect(readFileSync(file, 'utf-8')).toContain('v2.js');

        const removed = uninstallMcpSource(options(root, [stdio('ours')]));
        expect(removed.outcomes[0]?.action).toBe('update');
        expect(readFileSync(file, 'utf-8')).toBe(original);
    });

    it('dry-run plans without writing, and an unsafe (symlinked) target path conflicts', () => {
        const { root } = project();
        const dry = installMcpSource(options(root, [stdio('ours')], { dryRun: true }));
        expect(dry.outcomes[0]?.action).toBe('add');
        expect(dry.writtenFiles).toEqual([]);

        const { root: other } = project();
        const real = join(other, 'real.json');
        writeFileSync(real, '{}\n');
        mkdirSync(join(other, '.pi'), { recursive: true });
        const { symlinkSync } = require('node:fs') as typeof import('node:fs');
        symlinkSync(real, join(other, '.pi', 'mcp.json'));
        const linked = installMcpSource(options(other, [stdio('ours')]));
        expect(linked.outcomes[0]?.action).toBe('conflict');
        expect(linked.outcomes[0]?.reason).toBe('unsafe-splice');
    });

    it('routes plugin sources to guided for host-owned targets and marks omp/hermes unsupported', () => {
        const { root } = project();
        const result = installMcpSource(
            options(root, [stdio('ours')], {
                sourceKind: 'plugin',
                targets: ['claude', 'omp', 'hermes'],
            }),
        );
        expect(result.outcomes.map((outcome) => [outcome.target, outcome.action, outcome.reason])).toEqual([
            ['claude', 'guided', 'host-plugin-owned'],
            ['omp', 'guided', 'host-plugin-owned'],
            ['hermes', 'unsupported', 'no-verified-adapter'],
        ]);
    });
});

describe('installMcpSource — dsh patch and shared ownership (R2)', () => {
    it('publishes a loader entry, keeps it unchanged on reapply, and removes only the owned entry', () => {
        const { root } = project();
        const home = join(root, 'home');
        const patchDir = join(home, '.dsh', 'profiles', 'headless');
        mkdirSync(patchDir, { recursive: true });
        const patch = join(patchDir, 'cordis.patch.yml');
        writeFileSync(
            patch,
            '# keep me\n- insert:\n    - name: foreign-loader\n      config:\n        serverName: foreign\n',
        );

        const added = installMcpSource(
            options(root, [stdio('ours')], { targets: ['dsh'], scope: 'global', scopeRoot: home, home }),
        );
        expect(added.outcomes[0]?.action).toBe('add');
        expect(readFileSync(patch, 'utf-8')).toContain('# keep me');

        const again = installMcpSource(
            options(root, [stdio('ours')], { targets: ['dsh'], scope: 'global', scopeRoot: home, home }),
        );
        expect(again.outcomes[0]?.action).toBe('unchanged');

        const removed = uninstallMcpSource(
            options(root, [stdio('ours')], { targets: ['dsh'], scope: 'global', scopeRoot: home, home }),
        );
        expect(removed.outcomes[0]?.action).toBe('update');
        const text = readFileSync(patch, 'utf-8');
        expect(text).toContain('serverName: foreign');
        expect(text).not.toContain('ours');
    });

    it('keeps a shared entry for the second owner and lists owners without secrets', () => {
        const { root } = project();
        const a = installMcpSource(options(root, [stdio('shared')], { sourceLabel: '/src/a' }));
        expect(a.outcomes[0]?.action).toBe('add');
        const b = installMcpSource(options(root, [stdio('shared')], { sourceLabel: '/src/b' }));
        expect(b.outcomes[0]?.action).toBe('unchanged');
        const listed = listMcpOwned(root);
        expect(listed).toHaveLength(1);
        expect(listed[0]?.owners).toHaveLength(2);

        const removeA = uninstallMcpSource(options(root, [stdio('shared')], { sourceLabel: '/src/a' }));
        expect(removeA.outcomes[0]?.action).toBe('unchanged');
        expect(readFileSync(join(root, '.pi', 'mcp.json'), 'utf-8')).toContain('shared');
        const removeB = uninstallMcpSource(options(root, [stdio('shared')], { sourceLabel: '/src/b' }));
        expect(removeB.outcomes[0]?.action).toBe('update');
        expect(listMcpOwned(root)).toEqual([]);
    });

    it('reports unowned-entry, externally-edited and different-definition conflicts without writing', () => {
        const { root } = project();
        mkdirSync(join(root, '.pi'), { recursive: true });
        const file = join(root, '.pi', 'mcp.json');
        writeFileSync(file, `${JSON.stringify({ mcpServers: { mine: { command: 'node' } } }, null, 2)}\n`);
        const unowned = installMcpSource(options(root, [stdio('mine')]));
        expect(unowned.outcomes[0]).toMatchObject({ action: 'conflict', reason: 'unowned-entry' });

        installMcpSource(options(root, [stdio('ours')], { sourceLabel: '/src/a' }));
        installMcpSource(options(root, [stdio('ours')], { sourceLabel: '/src/b' }));
        // External edit invalidates the recorded rendered digest.
        writeFileSync(file, readFileSync(file, 'utf-8').replace('server.js', 'hand-edited.js'));
        const edited = installMcpSource(options(root, [stdio('ours')], { sourceLabel: '/src/a' }));
        expect(edited.outcomes[0]).toMatchObject({ action: 'conflict', reason: 'externally-edited' });

        const { root: fresh } = project();
        installMcpSource(options(fresh, [stdio('ours')], { sourceLabel: '/src/a' }));
        installMcpSource(options(fresh, [stdio('ours')], { sourceLabel: '/src/b' }));
        const differ = installMcpSource(options(fresh, [stdio('ours', ['other.js'])], { sourceLabel: '/src/b' }));
        expect(differ.outcomes[0]).toMatchObject({ action: 'conflict', reason: 'different-definition' });
    });
});
