import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type McpReceiptV1, mcpExpiresAt, mcpOwnershipPath, writeMcpReceipt } from '@gobing-ai/superskill-core';
import { Command } from 'commander';
import {
    registerMcp,
    runMcpListAction,
    runMcpMutateAction,
    runMcpPlanAction,
    runMcpRollbackAction,
    runMcpValidateAction,
    runMcpVerifyAction,
} from '../../src/commands/mcp';

// Failure modes covered here, listed before the fixes:
// 1. plan disagrees with install (owned entry, Claude user scope, standalone Grok Bot, unowned reason)
// 2. a damaged ownership file, plan file or source surfaces as a stack trace or malformed --json output
// 3. a flag that cannot apply (`uninstall --plan`) is silently ignored
// 4. read-back reports `installed` for a different server whose name only starts the same (dsh YAML)
// 5. human output hides the recovery instruction or the verification age

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type ExitFn = (code: number) => never;

async function capture(run: (exitFn: ExitFn) => unknown): Promise<{ exit: number; stdout: string; stderr: string }> {
    let exit = Number.NaN;
    let stdout = '';
    let stderr = '';
    const out = spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        stdout += String(chunk);
        return true;
    });
    const err = spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        stderr += String(chunk);
        return true;
    });
    const exited = new Error('exit');
    try {
        await run((code) => {
            exit = code;
            throw exited;
        });
    } catch (error) {
        if (error !== exited) throw error;
    } finally {
        out.mockRestore();
        err.mockRestore();
    }
    return { exit, stdout, stderr };
}

function sandbox(servers: Record<string, unknown> = { ours: { command: 'node', args: ['a.js'] } }) {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-failures-'));
    dirs.push(dir);
    const home = join(dir, 'home');
    const projectRoot = join(dir, 'project');
    mkdirSync(home);
    mkdirSync(projectRoot);
    const source = join(dir, 'source.json');
    const write = (next: Record<string, unknown>) => writeFileSync(source, JSON.stringify({ mcpServers: next }));
    write(servers);
    return { dir, source, write, roots: { home, projectRoot }, home, projectRoot };
}

const project = { global: false, json: true } as const;

describe('mcp plan reports what mcp install will decide', () => {
    it('an owned entry plans as unchanged, then as update once the definition changes', async () => {
        const box = sandbox();
        const plan = async () => {
            const result = await capture((exit) =>
                runMcpPlanAction(box.source, { ...project, targets: 'pi' }, exit, box.roots),
            );
            return JSON.parse(result.stdout).entries[0];
        };
        expect(await plan()).toMatchObject({ action: 'add', revision: null });
        await capture((exit) =>
            runMcpMutateAction('install', box.source, { ...project, targets: 'pi' }, exit, box.roots),
        );
        expect(await plan()).toMatchObject({ action: 'unchanged' });
        box.write({ ours: { command: 'node', args: ['b.js'] } });
        expect(await plan()).toMatchObject({ action: 'update' });
    });

    it('names the reason for an unowned entry and guides the client-managed Claude user scope', async () => {
        const box = sandbox();
        mkdirSync(join(box.home, '.pi', 'agent'), { recursive: true });
        writeFileSync(join(box.projectRoot, 'opencode.json'), '{"mcp":{"ours":{"type":"local","command":["x"]}}}');
        const unowned = await capture((exit) =>
            runMcpPlanAction(box.source, { ...project, targets: 'opencode' }, exit, box.roots),
        );
        expect(JSON.parse(unowned.stdout).entries[0]).toMatchObject({ action: 'conflict', reason: 'unowned-entry' });
        const claude = await capture((exit) =>
            runMcpPlanAction(box.source, { json: true, targets: 'claude' }, exit, box.roots),
        );
        expect(JSON.parse(claude.stdout).entries[0]).toMatchObject({ action: 'guided' });
    });

    it('installing a standalone definition to Grok Bot reports the planned action, never a bundle', async () => {
        const box = sandbox({ ours: { url: 'https://example.test/mcp' }, local: { command: 'node' } });
        const result = await capture((exit) =>
            runMcpMutateAction('install', box.source, { ...project, targets: 'grok-bot' }, exit, box.roots),
        );
        expect(JSON.parse(result.stdout).outcomes.map((row: { action: string }) => row.action)).toEqual([
            'guided',
            'unsupported',
        ]);
        expect(readdirSync(box.projectRoot)).toEqual([]);
    });
});

describe('mcp list on a config file two targets share', () => {
    it('reports ready only when every owning target is, whichever target was added first', async () => {
        const box = sandbox();
        const both = 'antigravity-cli,antigravity-ide';
        await capture((exit) =>
            runMcpMutateAction('install', box.source, { ...project, targets: both }, exit, box.roots),
        );
        const state = async () => {
            const result = await capture((exit) => runMcpListAction(project, exit, box.roots));
            const { servers } = JSON.parse(result.stdout);
            expect(servers).toHaveLength(1);
            expect(servers[0].owners).toHaveLength(2);
            return servers[0].verification.state;
        };
        const observe = (target: string, reason?: 'timeout') =>
            writeMcpReceipt(box.projectRoot, {
                schemaVersion: 1,
                server: 'ours',
                source: box.source,
                target,
                scope: 'project',
                mode: 'stdio',
                current: {
                    stage: 'installed',
                    at: new Date().toISOString(),
                    expiresAt: mcpExpiresAt(new Date()),
                    ...(reason ? { reason } : {}),
                } as McpReceiptV1['current'],
                history: [],
            });
        observe('antigravity-cli');
        observe('antigravity-ide', 'timeout');
        expect(await state()).toBe('failed');
        observe('antigravity-cli', 'timeout');
        observe('antigravity-ide');
        expect(await state()).toBe('failed');
        observe('antigravity-cli');
        expect(await state()).toBe('ready');
    });
});

describe('mcp failures keep stdout parseable, exit non-zero and change nothing', () => {
    it('a damaged ownership file stops every command that needs it', async () => {
        const box = sandbox();
        const file = mcpOwnershipPath(box.projectRoot);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, '{broken');
        const targets = { ...project, targets: 'pi' };
        const runs: Array<(exit: ExitFn) => unknown> = [
            (exit) => runMcpPlanAction(box.source, targets, exit, box.roots),
            (exit) => runMcpMutateAction('install', box.source, targets, exit, box.roots),
            (exit) => runMcpMutateAction('uninstall', box.source, targets, exit, box.roots),
            (exit) => runMcpListAction(project, exit, box.roots),
        ];
        for (const run of runs) {
            const result = await capture(run);
            expect(result.exit).toBe(1);
            expect(JSON.parse(result.stdout)).toMatchObject({ error: 'invalid_state' });
            expect(result.stderr).toContain(file);
        }
        expect(readFileSync(file, 'utf-8')).toBe('{broken');
        expect(existsSync(join(box.projectRoot, '.pi'))).toBe(false);
    });

    it('a missing source is invalid_source for every verb', async () => {
        const box = sandbox();
        const missing = join(box.dir, 'absent.json');
        const targets = { ...project, targets: 'pi' };
        for (const run of [
            (exit: ExitFn) => runMcpValidateAction(missing, { json: true }, exit),
            (exit: ExitFn) => runMcpPlanAction(missing, targets, exit, box.roots),
            (exit: ExitFn) => runMcpMutateAction('install', missing, targets, exit, box.roots),
            (exit: ExitFn) => runMcpVerifyAction(missing, targets, exit, box.roots),
        ]) {
            const result = await capture(run);
            expect(result.exit).toBe(1);
            expect(JSON.parse(result.stdout)).toMatchObject({ error: 'invalid_source' });
        }
    });

    it('unreadable plan files, unknown targets and unknown stages are usage errors', async () => {
        const box = sandbox();
        const plan = join(box.dir, 'plan.json');
        for (const text of ['{broken', '{"entries":"nope"}']) {
            writeFileSync(plan, text);
            const result = await capture((exit) =>
                runMcpMutateAction('install', box.source, { ...project, targets: 'pi', plan }, exit, box.roots),
            );
            expect(result.exit).toBe(1);
            expect(JSON.parse(result.stdout)).toMatchObject({ error: 'invalid_plan' });
        }
        for (const targets of [undefined, 'nope']) {
            const result = await capture((exit) =>
                runMcpMutateAction('install', box.source, { ...project, targets }, exit, box.roots),
            );
            expect(result.exit).toBe(1);
            expect(JSON.parse(result.stdout)).toMatchObject({ error: 'invalid_args' });
        }
        const stage = await capture((exit) =>
            runMcpVerifyAction(box.source, { ...project, targets: 'pi', observed: 'perfect' }, exit, box.roots),
        );
        expect(stage.exit).toBe(1);
        expect(readdirSync(box.projectRoot)).toEqual([]);
    });

    it('a saved plan is honoured by install and refused by uninstall', async () => {
        const box = sandbox();
        const targets = { ...project, targets: 'pi' };
        const plan = join(box.dir, 'plan.json');
        const saved = await capture((exit) => runMcpPlanAction(box.source, targets, exit, box.roots));
        // A bare entries array is accepted too; damaged rows in it are skipped.
        writeFileSync(plan, JSON.stringify([null, { server: 1 }, ...JSON.parse(saved.stdout).entries]));
        const config = join(box.projectRoot, '.pi', 'mcp.json');
        mkdirSync(join(box.projectRoot, '.pi'));
        writeFileSync(config, '{"mcpServers":{}}');
        const stale = await capture((exit) =>
            runMcpMutateAction('install', box.source, { ...targets, json: false, plan }, exit, box.roots),
        );
        expect(stale.exit).toBe(2);
        expect(stale.stdout).toContain('recovery: target pi: plan is stale');
        expect(readFileSync(config, 'utf-8')).toBe('{"mcpServers":{}}');
        const refused = await capture((exit) =>
            runMcpMutateAction('uninstall', box.source, { ...targets, plan }, exit, box.roots),
        );
        expect(refused.exit).toBe(1);
        expect(JSON.parse(refused.stdout)).toMatchObject({ error: 'invalid_args' });
    });

    it('a rejected entry beside a valid one installs the valid one and still exits 2', async () => {
        const box = sandbox({ ours: { command: 'node' }, bad: { command: 'node', args: ['--token=abc123'] } });
        const targets = { global: false, targets: 'pi' };
        const install = await capture((exit) => runMcpMutateAction('install', box.source, targets, exit, box.roots));
        expect(install.exit).toBe(2);
        expect(install.stderr).toContain('embedded-secret');
        const verify = await capture((exit) => runMcpVerifyAction(box.source, targets, exit, box.roots));
        expect(verify.exit).toBe(2);
        expect(verify.stdout).toContain('mcp verify: ours pi installed config-readback');
        expect(install.stdout + install.stderr + verify.stdout + verify.stderr).not.toContain('abc123');
    });
});

describe('mcp read-back and recovery output', () => {
    it('does not take a longer server name in the dsh patch for the requested one', async () => {
        const box = sandbox({ 'ours-extra': { command: 'node' } });
        const install = await capture((exit) =>
            runMcpMutateAction('install', box.source, { json: true, targets: 'dsh' }, exit, box.roots),
        );
        expect(install.exit).toBe(0);
        const stage = async () => {
            const result = await capture((exit) =>
                runMcpVerifyAction(box.source, { json: true, targets: 'dsh' }, exit, box.roots),
            );
            return JSON.parse(result.stdout).outcomes[0].stage;
        };
        expect(await stage()).toBe('installed');
        box.write({ ours: { command: 'node' } });
        expect(await stage()).toBe('generated');
    });

    it('rollback restores an interrupted write and prints instructions for an edited one', async () => {
        const { installMcpSource, parseMcpDefinitions } = await import('@gobing-ai/superskill-core');
        for (const edit of [false, true]) {
            const box = sandbox();
            const idle = await capture((exit) => runMcpRollbackAction({ global: false }, exit, box.roots));
            expect(idle).toMatchObject({ exit: 0, stdout: 'mcp rollback: nothing to recover (project)\n' });
            // Keep the on-disk state of a process that died right after the config write.
            const crashed = join(box.dir, 'crashed');
            installMcpSource({
                definitions: parseMcpDefinitions(box.source).servers,
                sourceKind: 'standalone',
                sourceLabel: box.source,
                targets: ['pi'],
                scope: 'project',
                scopeRoot: box.projectRoot,
                ...box.roots,
                onInterrupt: ((phase: string) => {
                    if (phase === 'after-write') Bun.spawnSync(['cp', '-Rp', box.projectRoot, crashed]);
                }) as never,
            });
            rmSync(box.projectRoot, { recursive: true });
            Bun.spawnSync(['mv', crashed, box.projectRoot]);
            const config = join(box.projectRoot, '.pi', 'mcp.json');
            if (edit) writeFileSync(config, '{"mcpServers":{"ours":{"command":"mine"}}}');
            const result = await capture((exit) => runMcpRollbackAction({ global: false }, exit, box.roots));
            expect(result.exit).toBe(edit ? 2 : 0);
            expect(result.stdout).toContain(edit ? 'conflict (externally-edited)' : 'restored');
            expect(result.stdout.includes('  recovery: ')).toBe(edit);
            expect(existsSync(config)).toBe(edit);
        }
    });
});

describe('superskill mcp command line', () => {
    it('install → verify → list → uninstall works through the registered commands with human output', async () => {
        const box = sandbox();
        const cwd = spyOn(process, 'cwd').mockReturnValue(box.projectRoot);
        const cli = (...args: string[]) =>
            capture(async (exit) => {
                const program = new Command();
                registerMcp(program, { exit });
                await program.parseAsync(['mcp', ...args], { from: 'user' });
            });
        try {
            const target = [box.source, '--targets', 'pi', '--no-global'];
            expect((await cli('plan', ...target)).stdout).toContain('mcp plan: ours pi project add');
            expect((await cli('install', ...target)).exit).toBe(0);
            expect((await cli('list', '--no-global')).stdout).toContain('never verified');
            const verify = await cli('verify', ...target, '--probe', '--expect-tool', 'a', '--call-tool', 'b');
            expect(verify.stdout).toContain('ours pi installed config-readback (stdio-probe-unsupported)');
            expect(verify.stdout).toContain('does not show that the target client is connected');
            expect((await cli('list', '--no-global')).stdout).toMatch(/failed installed \d+s ago/);
            expect((await cli('uninstall', ...target)).exit).toBe(0);
            expect((await cli('list', '--no-global')).stdout).toContain('no owned servers (project)');
            expect((await cli('validate', box.source)).exit).toBe(0);
        } finally {
            cwd.mockRestore();
        }
    });
});
