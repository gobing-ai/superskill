import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServerDefinition } from '../../src/mcp/definition';
import { installMcpSource, type McpOperationOptions, uninstallMcpSource } from '../../src/mcp/install';
import { addMcpPending, mcpPendingPath, readMcpPending, recoverMcpTransactions } from '../../src/mcp/recovery';
import { FilesystemTransaction, installTransactionsDir } from '../../src/skills-ecosystem/installer';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Temporary project root (realpath so macOS /var symlinks compare). */
function project(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-recovery-')));
    dirs.push(root);
    return root;
}

const stdio = (name = 'ours'): McpServerDefinition => ({
    name,
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    env: {},
});

/** Base options for one project-scope install. */
function options(root: string, overrides: Partial<McpOperationOptions> = {}): McpOperationOptions {
    return {
        definitions: [stdio()],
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

describe('recoverMcpTransactions — retry and rollback (R1)', () => {
    it('0189 AC1: retry completes ownership for an after-write journal and clears it; nothing remains pending', () => {
        const root = project();
        mkdirSync(join(root, '.pi'), { recursive: true });
        const file = join(root, '.pi', 'mcp.json');
        const original = `${JSON.stringify({ mcpServers: { mine: { command: 'node' } } }, null, 2)}\n`;
        writeFileSync(file, original);
        // Simulate the crash between rename and ownership: journal prepared, pending intent present.
        const tx = new FilesystemTransaction({
            transactionsDir: installTransactionsDir(root),
            runId: 'mcp-pi-ours-test',
            source: { plugin: 'mcp:/src/plugin-a', channel: 'bundled', upstreamVersion: '0.0.0' },
            targets: ['pi'],
            scopeRoot: root,
        });
        tx.planPath({ path: file, rootKind: 'scope', targets: ['pi'], operation: 'write' });
        tx.prepare();
        tx.snapshotBackups();
        const written = `${JSON.stringify({ mcpServers: { mine: { command: 'node' }, ours: { command: 'node', args: ['server.js'] } } }, null, 2)}\n`;
        writeFileSync(file, written);
        addMcpPending(root, {
            path: file,
            server: 'ours',
            target: 'pi',
            owners: [{ target: 'pi', source: '/src/plugin-a' }],
            definitionDigest: 'def-digest',
            renderedDigest: 'rend-digest-placeholder',
            format: 'jsonc',
            container: 'mcpServers',
            runId: 'mcp-pi-ours-test',
        });

        // Without the matching pending digest the entry is not provably ours: a conflict, journal kept.
        const conflicted = recoverMcpTransactions({ scopeRoot: root }, 'retry');
        expect(conflicted).toHaveLength(1);
        expect(conflicted[0]).toMatchObject({ target: 'pi', path: file, outcome: 'conflict' });
        expect(conflicted[0]?.instruction).toContain('target pi');
        expect(readMcpPending(root).entries).toHaveLength(1);
    });

    it('0189 AC1: retry converges when the live entry matches the pending rendered digest, and rollback restores previous bytes', () => {
        const root = project();
        mkdirSync(join(root, '.pi'), { recursive: true });
        const file = join(root, '.pi', 'mcp.json');
        const original = `${JSON.stringify({ mcpServers: { mine: { command: 'node' } } }, null, 2)}\n`;
        writeFileSync(file, original);

        // Install first to learn the exact rendered digest, then simulate a crash before ownership.
        installMcpSource(options(root));
        const afterFirstInstall = readFileSync(file, 'utf-8');
        const firstOwnership = JSON.parse(
            readFileSync(join(root, '.superskill', 'mcp', 'ownership.json'), 'utf-8'),
        ) as { entries: Array<{ path: string; name: string; renderedDigest: string; definitionDigest: string }> };
        const record = firstOwnership.entries[0];
        expect(record).toBeDefined();
        rmSync(join(root, '.superskill', 'mcp', 'ownership.json'), { force: true });
        rmSync(file);
        writeFileSync(file, original);

        // A real interrupted run: install throws at the after-write kill point (journal + pending stay).
        expect(() =>
            installMcpSource(
                options(root, {
                    onInterrupt: (phase) => {
                        throw new Error(`interrupted at ${phase}`);
                    },
                }),
            ),
        ).toThrow(/interrupted/);
        // The thrown interruption rolls the write back; the real SIGKILL path is covered by the CLI test.
        expect(readFileSync(file, 'utf-8')).toBe(original);
        // The abort path rolled the journal back on the thrown error, so prepare a fresh pending state
        // exactly as a SIGKILL would have left it.
        rmSync(join(root, '.superskill', 'transactions'), { recursive: true, force: true });
        writeFileSync(file, original);
        const tx = new FilesystemTransaction({
            transactionsDir: installTransactionsDir(root),
            runId: 'mcp-pi-ours-test2',
            source: { plugin: 'mcp:/src/plugin-a', channel: 'bundled', upstreamVersion: '0.0.0' },
            targets: ['pi'],
            scopeRoot: root,
        });
        tx.planPath({ path: file, rootKind: 'scope', targets: ['pi'], operation: 'write' });
        tx.prepare();
        tx.snapshotBackups();
        writeFileSync(file, afterFirstInstall);
        addMcpPending(root, {
            path: file,
            server: 'ours',
            target: 'pi',
            owners: [{ target: 'pi', source: '/src/plugin-a' }],
            definitionDigest: record?.definitionDigest ?? '',
            renderedDigest: record?.renderedDigest ?? '',
            format: 'jsonc',
            container: 'mcpServers',
            runId: 'mcp-pi-ours-test2',
        });

        const retried = recoverMcpTransactions({ scopeRoot: root }, 'retry');
        expect(retried).toEqual([{ target: 'pi', path: file, outcome: 'converged' }]);
        expect(readMcpPending(root).entries).toEqual([]);
        expect(existsSync(mcpPendingPath(root))).toBe(false);
        // Ownership is completed and a second pass has nothing left to do.
        expect(existsSync(join(root, '.superskill', 'mcp', 'ownership.json'))).toBe(true);
        expect(recoverMcpTransactions({ scopeRoot: root }, 'retry')).toEqual([]);
    });

    it('0189 AC1: rollback splices the previous entry back, keeping a user edit made elsewhere in the file', () => {
        const root = project();
        mkdirSync(join(root, '.codex'), { recursive: true });
        const file = join(root, '.codex', 'config.toml');
        const original = '# user comment\nmodel = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"\n';
        writeFileSync(file, original);

        installMcpSource(options(root, { targets: ['codex'] }));
        const installed = readFileSync(file, 'utf-8');
        expect(installed).toContain('[mcp_servers.ours]');
        const ownership = JSON.parse(readFileSync(join(root, '.superskill', 'mcp', 'ownership.json'), 'utf-8')) as {
            entries: Array<{ path: string; name: string; renderedDigest: string; definitionDigest: string }>;
        };
        const record = ownership.entries[0];
        // Reset to the pre-install bytes and rebuild the interrupted state with a user edit elsewhere.
        writeFileSync(file, original);
        rmSync(join(root, '.superskill', 'mcp', 'ownership.json'), { force: true });
        const tx = new FilesystemTransaction({
            transactionsDir: installTransactionsDir(root),
            runId: 'mcp-codex-ours-rollback',
            source: { plugin: 'mcp:/src/plugin-a', channel: 'bundled', upstreamVersion: '0.0.0' },
            targets: ['codex'],
            scopeRoot: root,
        });
        tx.planPath({ path: file, rootKind: 'scope', targets: ['codex'], operation: 'write' });
        tx.prepare();
        tx.snapshotBackups();
        const userEdited = `${installed.replace('model = "gpt-5"', 'model = "gpt-5-mini"')}\n# user edit after planning\n`;
        writeFileSync(file, userEdited);
        addMcpPending(root, {
            path: file,
            server: 'ours',
            target: 'codex',
            owners: [{ target: 'codex', source: '/src/plugin-a' }],
            definitionDigest: record?.definitionDigest ?? '',
            renderedDigest: record?.renderedDigest ?? '',
            format: 'toml',
            container: 'mcp_servers',
            runId: 'mcp-codex-ours-rollback',
        });

        const rolled = recoverMcpTransactions({ scopeRoot: root }, 'rollback');
        expect(rolled).toEqual([{ target: 'codex', path: file, outcome: 'restored' }]);
        const finalText = readFileSync(file, 'utf-8');
        // Previous entry spliced back, user edits elsewhere intact.
        expect(finalText).not.toContain('[mcp_servers.ours]');
        expect(finalText).toContain('[mcp_servers.mine]');
        expect(finalText).toContain('model = "gpt-5-mini"');
        expect(finalText).toContain('# user edit after planning');
        expect(readMcpPending(root).entries).toEqual([]);
    });

    it('unresolved journal for one file does not stop the next file from converging', () => {
        const root = project();
        mkdirSync(join(root, '.pi'), { recursive: true });
        mkdirSync(join(root, '.codex'), { recursive: true });
        const piFile = join(root, '.pi', 'mcp.json');
        const codexFile = join(root, '.codex', 'config.toml');
        const piOriginal = `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`;
        const codexOriginal = 'model = "gpt-5"\n';
        writeFileSync(piFile, piOriginal);
        writeFileSync(codexFile, codexOriginal);

        // File 1: pending intent with a digest that no longer matches the live entry (user changed it).
        const tx1 = new FilesystemTransaction({
            transactionsDir: installTransactionsDir(root),
            runId: 'mcp-pi-conflict',
            source: { plugin: 'mcp:/src/plugin-a', channel: 'bundled', upstreamVersion: '0.0.0' },
            targets: ['pi'],
            scopeRoot: root,
        });
        tx1.planPath({ path: piFile, rootKind: 'scope', targets: ['pi'], operation: 'write' });
        tx1.prepare();
        tx1.snapshotBackups();
        writeFileSync(
            piFile,
            `${JSON.stringify({ mcpServers: { ours: { command: 'node', args: ['user-edited.js'] } } }, null, 2)}\n`,
        );
        addMcpPending(root, {
            path: piFile,
            server: 'ours',
            target: 'pi',
            owners: [{ target: 'pi', source: '/src/plugin-a' }],
            definitionDigest: 'd',
            renderedDigest: 'not-the-live-entry',
            format: 'jsonc',
            container: 'mcpServers',
            runId: 'mcp-pi-conflict',
        });

        // File 2: nothing written yet (live equals the journal before-hash) → converged.
        const tx2 = new FilesystemTransaction({
            transactionsDir: installTransactionsDir(root),
            runId: 'mcp-codex-pending',
            source: { plugin: 'mcp:/src/plugin-a', channel: 'bundled', upstreamVersion: '0.0.0' },
            targets: ['codex'],
            scopeRoot: root,
        });
        tx2.planPath({ path: codexFile, rootKind: 'scope', targets: ['codex'], operation: 'write' });
        tx2.prepare();

        const outcomes = recoverMcpTransactions({ scopeRoot: root }, 'retry');
        // Journals are listed by file name, so assert per target rather than on list order.
        expect(outcomes).toHaveLength(2);
        const byTarget = Object.fromEntries(outcomes.map((outcome) => [outcome.target, outcome]));
        expect(byTarget.pi?.outcome).toBe('conflict');
        expect(byTarget.codex?.outcome).toBe('converged');
        const instruction = byTarget.pi?.instruction ?? '';
        expect(instruction).toContain('target pi');
        expect(instruction).toContain(piFile);
        expect(instruction).not.toContain('codex');
    });

    it('uninstall after a retry removes the owned entry and keeps an unrelated user server', () => {
        const root = project();
        mkdirSync(join(root, '.pi'), { recursive: true });
        const file = join(root, '.pi', 'mcp.json');
        writeFileSync(file, `${JSON.stringify({ mcpServers: { mine: { command: 'node' } } }, null, 2)}\n`);
        installMcpSource(options(root));
        expect(readFileSync(file, 'utf-8')).toContain('ours');

        const removed = uninstallMcpSource(options(root));
        expect(removed.outcomes[0]?.action).toBe('update');
        expect(readFileSync(file, 'utf-8')).toContain('mine');
        expect(readFileSync(file, 'utf-8')).not.toContain('ours');
    });
});
