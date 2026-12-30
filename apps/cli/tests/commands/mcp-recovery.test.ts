import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVars } from '@gobing-ai/superskill-core';

const CLI = join(import.meta.dir, '../..', 'src', 'index.ts');
const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Sandbox {
    root: string;
    home: string;
    project: string;
    source: string;
    plan: string;
    files: { codex: string; pi: string; opencode: string };
    originals: { codex: string; pi: string; opencode: string };
}

const ORIGINAL_CODEX =
    '# codex user config\nmodel = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"\nargs = ["mine.js"]\n';
const ORIGINAL_PI = `${JSON.stringify({ mcpServers: { mine: { command: 'node', args: ['mine.js'] } } }, null, 2)}\n`;
const ORIGINAL_OPENCODE =
    '// opencode user config\n{\n  "mcp": {\n    "mine": { "type": "local", "command": ["mine"] }\n  }\n}\n';

/** Create one project sandbox with seeded configs, source and a saved plan. */
function sandbox(): Sandbox {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-recovery-cli-')));
    dirs.push(root);
    const home = join(root, 'home');
    const project = join(root, 'project');
    mkdirSync(home, { recursive: true });
    mkdirSync(join(project, '.codex'), { recursive: true });
    mkdirSync(join(project, '.pi'), { recursive: true });
    const files = {
        codex: join(project, '.codex', 'config.toml'),
        pi: join(project, '.pi', 'mcp.json'),
        opencode: join(project, 'opencode.jsonc'),
    };
    writeFileSync(files.codex, ORIGINAL_CODEX);
    writeFileSync(files.pi, ORIGINAL_PI);
    writeFileSync(files.opencode, ORIGINAL_OPENCODE);
    const source = join(root, 'ours.json');
    writeFileSync(source, JSON.stringify({ mcpServers: { ours: { command: 'node', args: ['ours.js'] } } }));
    const plan = join(root, 'plan.json');
    const planned = runCli(['mcp', 'plan', source, '--targets', 'codex,pi,opencode', '--no-global', '--json'], {
        root,
        home,
        project,
    });
    expect(planned.exit).toBe(0);
    writeFileSync(plan, planned.stdout);
    return {
        root,
        home,
        project,
        source,
        plan,
        files,
        originals: { codex: ORIGINAL_CODEX, pi: ORIGINAL_PI, opencode: ORIGINAL_OPENCODE },
    };
}

/** Run the CLI as a child process against the sandbox. */
function runCli(
    args: string[],
    sandbox: { root?: string; home: string; project: string },
    extraEnv: Record<string, string> = {},
): { exit: number | null; signal: string | null; stdout: string; stderr: string } {
    const proc = spawnSync(process.execPath, [CLI, ...args], {
        cwd: sandbox.project,
        env: {
            ...getEnvVars(),
            HOME_DIR: sandbox.home,
            ...extraEnv,
        },
        encoding: 'utf-8',
    });
    return { exit: proc.status, signal: proc.signal, stdout: proc.stdout ?? '', stderr: proc.stderr ?? '' };
}

describe('mcp recovery — interrupted update, retry, rollback and uninstall (R1)', () => {
    it('0189 AC1: retry after a killed child converges safe writes, reports the edited target stale-revision and leaves user edits intact', () => {
        const box = sandbox();
        // User edits pi after planning.
        const editedPi = `${ORIGINAL_PI.trimEnd()}\n// user edit after planning\n`;
        writeFileSync(box.files.pi, editedPi);

        // Child is killed after the first write (codex) before ownership completes.
        const killed = runCli(
            [
                'mcp',
                'install',
                box.source,
                '--targets',
                'codex,pi,opencode',
                '--no-global',
                '--plan',
                box.plan,
                '--json',
            ],
            box,
            { SUPERSKILL_MCP_TEST_INTERRUPT: 'after-write' },
        );
        expect(killed.signal).toBe('SIGKILL');
        expect(readFileSync(box.files.codex, 'utf-8')).toContain('[mcp_servers.ours]');
        expect(existsSync(join(box.project, '.superskill', 'mcp', 'pending.json'))).toBe(true);
        expect(readdirSync(join(box.project, '.superskill', 'transactions'))).not.toEqual([]);

        // Retry: recovery converges codex, opencode is applied, pi reports stale-revision.
        const retry = runCli(
            [
                'mcp',
                'install',
                box.source,
                '--targets',
                'codex,pi,opencode',
                '--no-global',
                '--plan',
                box.plan,
                '--json',
            ],
            box,
        );
        expect(retry.exit).toBe(2);
        const payload = JSON.parse(retry.stdout) as {
            outcomes: Array<{ server: string; target: string; action: string; reason?: string; instruction?: string }>;
            recovery: Array<{ target: string; path: string; outcome: string }>;
            writtenFiles: string[];
            unresolved: boolean;
        };
        expect(payload.recovery).toEqual([{ target: 'codex', path: box.files.codex, outcome: 'converged' }]);
        const byTarget = Object.fromEntries(payload.outcomes.map((o) => [o.target, o]));
        expect(byTarget.codex?.action).toBe('unchanged');
        expect(byTarget.pi?.action).toBe('conflict');
        expect(byTarget.pi?.reason).toBe('stale-revision');
        expect(byTarget.pi?.instruction).toContain('target pi');
        expect(byTarget.pi?.instruction).not.toContain('codex');
        expect(byTarget.opencode?.action).toBe('add');
        expect(payload.writtenFiles).toEqual([box.files.opencode]);
        expect(payload.unresolved).toBe(true);

        // A second retry writes nothing new and keeps reporting the same unresolved target.
        const second = runCli(
            [
                'mcp',
                'install',
                box.source,
                '--targets',
                'codex,pi,opencode',
                '--no-global',
                '--plan',
                box.plan,
                '--json',
            ],
            box,
        );
        expect(second.exit).toBe(2);
        const secondPayload = JSON.parse(second.stdout) as {
            outcomes: Array<{ target: string; action: string; reason?: string }>;
            writtenFiles: string[];
        };
        expect(secondPayload.writtenFiles).toEqual([]);
        expect(secondPayload.outcomes.map((o) => [o.target, o.action, o.reason])).toEqual([
            ['codex', 'unchanged', undefined],
            ['pi', 'conflict', 'stale-revision'],
            ['opencode', 'unchanged', undefined],
        ]);

        // User edit intact everywhere; codex/opencode have ownership records, pi does not.
        expect(readFileSync(box.files.pi, 'utf-8')).toBe(editedPi);
        expect(readFileSync(box.files.codex, 'utf-8')).toContain('# codex user config');
        expect(readFileSync(box.files.codex, 'utf-8')).toContain('[mcp_servers.mine]');
        expect(readFileSync(box.files.opencode, 'utf-8')).toContain('// opencode user config');
        const ownership = JSON.parse(
            readFileSync(join(box.project, '.superskill', 'mcp', 'ownership.json'), 'utf-8'),
        ) as { entries: Array<{ path: string; name: string }> };
        const ownedPaths = ownership.entries.map((entry) => entry.path);
        expect(ownedPaths).toContain(box.files.codex);
        expect(ownedPaths).toContain(box.files.opencode);
        expect(ownedPaths).not.toContain(box.files.pi);
        // Pending intents are gone after recovery.
        expect(existsSync(join(box.project, '.superskill', 'mcp', 'pending.json'))).toBe(false);
    });

    it('0189 AC1: rollback after a killed child restores the previous bytes and keeps an edit made elsewhere', () => {
        const box = sandbox();
        const killed = runCli(
            ['mcp', 'install', box.source, '--targets', 'codex', '--no-global', '--plan', box.plan, '--json'],
            box,
            { SUPERSKILL_MCP_TEST_INTERRUPT: 'after-write' },
        );
        expect(killed.signal).toBe('SIGKILL');
        expect(readFileSync(box.files.codex, 'utf-8')).toContain('[mcp_servers.ours]');
        // Unrelated user edit on another target stays untouched through rollback.
        const editedPi = `${ORIGINAL_PI.trimEnd()}\n// unrelated edit\n`;
        writeFileSync(box.files.pi, editedPi);

        const rolled = runCli(['mcp', 'install', box.source, '--no-global', '--rollback', '--json'], box);
        expect(rolled.exit).toBe(0);
        const payload = JSON.parse(rolled.stdout) as {
            outcomes: Array<{ target: string; path: string; outcome: string; instruction?: string }>;
            unresolved: number;
        };
        expect(payload.unresolved).toBe(0);
        expect(payload.outcomes).toEqual([{ target: 'codex', path: box.files.codex, outcome: 'restored' }]);
        expect(readFileSync(box.files.codex, 'utf-8')).toBe(ORIGINAL_CODEX);
        expect(readFileSync(box.files.pi, 'utf-8')).toBe(editedPi);
        expect(readdirSync(join(box.project, '.superskill', 'transactions'))).toEqual([]);
        expect(existsSync(join(box.project, '.superskill', 'mcp', 'ownership.json'))).toBe(false);
    });

    it('0189 AC1: rollback reports a conflict with its own recovery instruction when the user also edited our entry', () => {
        const box = sandbox();
        const killed = runCli(
            ['mcp', 'install', box.source, '--targets', 'codex', '--no-global', '--plan', box.plan, '--json'],
            box,
            { SUPERSKILL_MCP_TEST_INTERRUPT: 'after-write' },
        );
        expect(killed.signal).toBe('SIGKILL');
        const oursEdited = readFileSync(box.files.codex, 'utf-8').replace('"ours.js"', '"user-edited.js"');
        writeFileSync(box.files.codex, oursEdited);

        const rolled = runCli(['mcp', 'install', box.source, '--no-global', '--rollback', '--json'], box);
        expect(rolled.exit).toBe(2);
        const payload = JSON.parse(rolled.stdout) as {
            outcomes: Array<{ target: string; path: string; outcome: string; reason?: string; instruction?: string }>;
            unresolved: number;
        };
        expect(payload.unresolved).toBe(1);
        expect(payload.outcomes[0]).toMatchObject({ target: 'codex', path: box.files.codex, outcome: 'conflict' });
        expect(payload.outcomes[0]?.instruction).toContain('target codex');
        expect(payload.outcomes[0]?.instruction).toContain(box.files.codex);
        // User's edited entry and the journal/backup stay for manual recovery.
        expect(readFileSync(box.files.codex, 'utf-8')).toBe(oursEdited);
        expect(readdirSync(join(box.project, '.superskill', 'transactions')).length).toBeGreaterThan(0);
    });

    it('0189 AC1: uninstall after a killed child converges the owned write, removes it, and keeps user edits', () => {
        const box = sandbox();
        const editedPi = `${ORIGINAL_PI.trimEnd()}\n// user edit before uninstall\n`;
        writeFileSync(box.files.pi, editedPi);
        const killed = runCli(
            ['mcp', 'install', box.source, '--targets', 'codex', '--no-global', '--plan', box.plan, '--json'],
            box,
            { SUPERSKILL_MCP_TEST_INTERRUPT: 'after-write' },
        );
        expect(killed.signal).toBe('SIGKILL');

        const removed = runCli(['mcp', 'uninstall', box.source, '--targets', 'codex', '--no-global', '--json'], box);
        expect(removed.exit).toBe(0);
        const payload = JSON.parse(removed.stdout) as {
            recovery?: Array<{ target: string; path: string; outcome: string }>;
            outcomes: Array<{ target: string; action: string }>;
            writtenFiles: string[];
        };
        expect(payload.recovery?.[0]).toMatchObject({ target: 'codex', outcome: 'converged' });
        expect(payload.outcomes[0]).toMatchObject({ target: 'codex', action: 'update' });
        const finalCodex = readFileSync(box.files.codex, 'utf-8');
        expect(finalCodex).not.toContain('[mcp_servers.ours]');
        expect(finalCodex).toContain('[mcp_servers.mine]');
        expect(finalCodex).toBe(ORIGINAL_CODEX);
        expect(readFileSync(box.files.pi, 'utf-8')).toBe(editedPi);
        expect(readFileSync(box.files.opencode, 'utf-8')).toBe(ORIGINAL_OPENCODE);
    });

    it('rejects --plan together with --rollback and refuses --rollback on uninstall', () => {
        const box = sandbox();
        const both = runCli(
            ['mcp', 'install', box.source, '--no-global', '--plan', box.plan, '--rollback', '--json'],
            box,
        );
        expect(both.exit).toBe(1);
        expect(JSON.parse(both.stdout)).toMatchObject({ error: 'invalid_args' });
        const wrongVerb = runCli(['mcp', 'uninstall', box.source, '--no-global', '--rollback', '--json'], box);
        expect(wrongVerb.exit).toBe(1);
    });
});
