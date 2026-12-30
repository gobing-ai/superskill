import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { getEnvVar, getEnvVars, removeEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import { executeInstall } from '../src/commands/install';

/**
 * Live OpenCode 2.x acceptance (task 0191 AC1).
 *
 * Runs on the first `opencode` on PATH whose `--version` reports `opencode v2…`. Later PATH entries
 * count too: `bun run` prepends every ancestor `node_modules/.bin`, which may hold a 1.x CLI. A stub
 * named `opencode` is passed over the same way. With no 2.x CLI on PATH bun
 * reports the test as skipped, never passed. The model is a local OpenAI-compatible stream
 * (`/v1/chat/completions`), so no credentials or network are needed. Each scenario's opencode log is
 * saved under `.spur/run/0191-opencode-live-*`.
 */

const opencode = (getEnvVar('PATH') ?? '')
    .split(delimiter)
    .map((dir) => join(dir, 'opencode'))
    .find(
        (file) =>
            existsSync(file) &&
            /^opencode v?2\./.test(spawnSync(file, ['--version'], { encoding: 'utf-8' }).stdout?.trim() ?? ''),
    );
const LIFECYCLE_EVENTS = ['SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'];
const dirs: string[] = [];
const ARTIFACT_DIR = join(import.meta.dir, '../../../.spur/run');

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One OpenAI-compatible chunk stream: requests `toolName` once, then answers `done`. */
function startFakeModel(toolName: string, args: string): { port: number; stop: () => void } {
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
            if (!req.url.endsWith('/chat/completions')) return new Response('not found', { status: 404 });
            const body = (await req.json()) as { messages?: unknown[] };
            const serialized = JSON.stringify(body.messages ?? []);
            const hadToolResult = serialized.includes('"role":"tool"') || serialized.includes('tool_call_id');
            const send = (controller: ReadableStreamDefaultController, obj: unknown) =>
                controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(obj)}\n\n`));
            const stream = new ReadableStream({
                start(controller) {
                    const base = { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'fake' };
                    if (!hadToolResult) {
                        send(controller, {
                            ...base,
                            choices: [
                                {
                                    index: 0,
                                    delta: {
                                        role: 'assistant',
                                        tool_calls: [
                                            {
                                                index: 0,
                                                id: 'call_1',
                                                type: 'function',
                                                function: { name: toolName, arguments: args },
                                            },
                                        ],
                                    },
                                    finish_reason: null,
                                },
                            ],
                        });
                        send(controller, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
                    } else {
                        send(controller, {
                            ...base,
                            choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }],
                        });
                        send(controller, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
                    }
                    controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
                    controller.close();
                },
            });
            return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
        },
    });
    return { port: server.port ?? 0, stop: () => server.stop(true) };
}

/** Write a guard script that logs every stdin payload and optionally denies. */
function writeGuard(
    file: string,
    payloadLog: string,
    deny: { kind: 'tool'; value: string } | { kind: 'file'; value: string } | null,
): void {
    const denyLine =
        deny === null
            ? 'const hit = false;'
            : deny.kind === 'tool'
              ? `const hit = payload.tool_name === ${JSON.stringify(deny.value)};`
              : `const hit = Boolean(payload.tool_input) && payload.tool_input.file_path === ${JSON.stringify(deny.value)};`;
    writeFileSync(
        file,
        `import { appendFileSync, readFileSync } from 'node:fs';
const raw = readFileSync(0, 'utf-8');
appendFileSync(${JSON.stringify(payloadLog)}, raw + '\\n');
const payload = JSON.parse(raw);
${denyLine}
if (hit) {
  const where = (payload.tool_input && (payload.tool_input.file_path || payload.tool_input.command)) || '';
  process.stderr.write('GUARD-DENIED ' + payload.tool_name + ' ' + where);
  process.exit(2);
}
process.exit(0);
`,
    );
}

describe.skipIf(!opencode)('opencode hook live (task 0191 AC1)', () => {
    it('runs plugin hooks on OpenCode 2.x: denial blocks with the reason, allowing guard executes, write guard reads file_path', async () => {
        const root = mkdtempSync(join(tmpdir(), 'superskill-opencode-live-'));
        dirs.push(root);
        const home = join(root, 'home');
        const project = join(root, 'project');
        mkdirSync(home, { recursive: true });
        mkdirSync(project, { recursive: true });
        mkdirSync(ARTIFACT_DIR, { recursive: true });
        const payloadLog = join(root, 'payloads.jsonl');
        const denyGuard = join(root, 'guard-deny.ts');
        const allowGuard = join(root, 'guard-allow.ts');
        const writeGuardFile = join(root, 'guard-write.ts');
        writeGuard(denyGuard, payloadLog, { kind: 'tool', value: 'Bash' });
        writeGuard(allowGuard, payloadLog, null);
        const blockedPath = join(project, 'blocked.txt');
        writeGuard(writeGuardFile, payloadLog, { kind: 'file', value: blockedPath });

        const emit = async (pluginName: string, guardFile: string) => {
            // Only one scenario plugin at a time: clear previously generated modules.
            rmSync(join(home, '.config', 'opencode', 'plugins'), { recursive: true, force: true });
            const pluginRoot = join(root, 'plugins', pluginName);
            mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
            writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: pluginName, version: '1.0.0' }));
            writeFileSync(join(pluginRoot, 'skills', 'a.md'), '---\nname: a\ndescription: Skill a\n---\n# a\n');
            const hooks: Record<string, unknown> = {
                PreToolUse: [
                    {
                        matcher: 'Bash|Write|Edit',
                        hooks: [{ type: 'command', command: `${process.execPath} ${guardFile}`, timeout: 15 }],
                    },
                ],
            };
            for (const event of LIFECYCLE_EVENTS) {
                hooks[event] = [{ hooks: [{ type: 'command', command: `${process.execPath} ${guardFile}` }] }];
            }
            writeFileSync(join(pluginRoot, 'hooks.json'), JSON.stringify({ hooks }, null, 2));
            const prev = getEnvVar('HOME_DIR');
            setEnvVar('HOME_DIR', home);
            const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
            const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
            try {
                await executeInstall(pluginName, ['opencode'], {
                    pluginPath: pluginRoot,
                    global: true,
                    dryRun: false,
                    verbose: false,
                    outputRoot: home,
                });
            } finally {
                stdout.mockRestore();
                stderr.mockRestore();
                if (prev === undefined) removeEnvVar('HOME_DIR');
                else setEnvVar('HOME_DIR', prev);
            }
        };

        const runOpenCode = async (
            toolName: string,
            args: string,
            name: string,
        ): Promise<{ out: string; err: string }> => {
            const model = startFakeModel(toolName, args);
            try {
                writeFileSync(
                    join(home, '.config', 'opencode', 'opencode.json'),
                    JSON.stringify({
                        provider: {
                            local: {
                                npm: '@ai-sdk/openai-compatible',
                                name: 'Local',
                                options: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: 'test' },
                                models: { fake: { name: 'fake' } },
                            },
                        },
                        model: 'local/fake',
                    }),
                );
                // Async spawn keeps this event loop free to serve the fake model; OPENCODE_*/PWD
                // inherited from a host harness are stripped so the run uses its own home.
                const cleanEnv = Object.fromEntries(
                    Object.entries(getEnvVars()).filter(([key]) => !key.startsWith('OPENCODE_') && key !== 'PWD'),
                );
                const proc = Bun.spawn(
                    [
                        opencode as string,
                        'run',
                        '--standalone',
                        '--auto',
                        '--print-logs',
                        '--model',
                        'local/fake',
                        'run the tool',
                    ],
                    {
                        cwd: project,
                        env: {
                            ...cleanEnv,
                            HOME: home,
                            XDG_CONFIG_HOME: join(home, '.config'),
                            XDG_DATA_HOME: join(home, '.local', 'share'),
                            XDG_STATE_HOME: join(home, '.local', 'state'),
                            XDG_CACHE_HOME: join(home, '.cache'),
                        },
                        stdin: 'ignore',
                        stdout: 'pipe',
                        stderr: 'pipe',
                    },
                );
                const timer = setTimeout(() => proc.kill('SIGKILL'), 60_000);
                const out = await new Response(proc.stdout).text();
                const err = await new Response(proc.stderr).text();
                await proc.exited;
                clearTimeout(timer);
                writeFileSync(join(ARTIFACT_DIR, `0191-opencode-live-${name}.log`), `${out}\n${err}`);
                return { out, err };
            } finally {
                model.stop();
            }
        };

        // 1. Denying Bash guard: the shell call has no effect and the guard's reason is surfaced.
        await emit('oc-deny', denyGuard);
        const marker = join(project, 'MARKER');
        const denied = await runOpenCode('shell', JSON.stringify({ command: `touch ${marker}` }), 'deny');
        const deniedLog = readFileSync(join(ARTIFACT_DIR, '0191-opencode-live-deny.log'), 'utf-8');
        expect(deniedLog).not.toContain('failed to load plugin');
        expect(existsSync(marker)).toBe(false);
        expect(`${denied.out}\n${denied.err}`).toContain('GUARD-DENIED Bash');
        const payloads = readFileSync(payloadLog, 'utf-8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(payloads.some((payload) => payload.hook_event_name === 'PreToolUse')).toBe(true);
        expect(payloads.find((payload) => payload.hook_event_name === 'PreToolUse')?.tool_input).toMatchObject({
            command: `touch ${marker}`,
        });

        // Each lifecycle hook ran once, for this project. SessionEnd may finish just after opencode exits.
        const lifecycle = () =>
            readFileSync(payloadLog, 'utf-8')
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line) as Record<string, unknown>)
                .filter((payload) => LIFECYCLE_EVENTS.includes(String(payload.hook_event_name)));
        for (let i = 0; i < 100 && lifecycle().length < LIFECYCLE_EVENTS.length; i++) await Bun.sleep(50);
        expect(
            lifecycle()
                .map((payload) => payload.hook_event_name)
                .sort(),
        ).toEqual(LIFECYCLE_EVENTS);
        for (const payload of lifecycle()) expect(realpathSync(String(payload.cwd))).toBe(realpathSync(project));
        expect(lifecycle().find((payload) => payload.hook_event_name === 'UserPromptSubmit')?.prompt).toContain(
            'run the tool',
        );

        // 2. Allowing guard: the same call executes.
        await emit('oc-allow', allowGuard);
        await runOpenCode('shell', JSON.stringify({ command: `touch ${marker}` }), 'allow');
        expect(existsSync(marker)).toBe(true);

        // 3. write guard reads the canonical file_path from OpenCode's `path` field.
        await emit('oc-write', writeGuardFile);
        await runOpenCode('write', JSON.stringify({ path: blockedPath, content: 'x' }), 'write');
        expect(existsSync(blockedPath)).toBe(false);
        const writePayloads = readFileSync(payloadLog, 'utf-8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { tool_name?: string; tool_input?: Record<string, unknown> });
        expect(
            writePayloads.some(
                (payload) => payload.tool_name === 'Write' && payload.tool_input?.file_path === blockedPath,
            ),
        ).toBe(true);

        // 4. The same guard blocks an edit of that path and sees the canonical edit fields.
        writeFileSync(blockedPath, 'before');
        await runOpenCode(
            'edit',
            JSON.stringify({ path: blockedPath, oldString: 'before', newString: 'after' }),
            'edit',
        );
        expect(readFileSync(blockedPath, 'utf-8')).toBe('before');
        const editPayload = readFileSync(payloadLog, 'utf-8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { tool_name?: string; tool_input?: Record<string, unknown> })
            .find((payload) => payload.tool_name === 'Edit');
        expect(editPayload?.tool_input).toMatchObject({
            file_path: blockedPath,
            old_string: 'before',
            new_string: 'after',
        });
    }, 120_000);
});
