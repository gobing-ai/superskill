import { describe, expect, it } from 'bun:test';
import { probeMcpServer, sanitizeToolName } from '../../src/mcp/probe';

/** Headers + JSON RPC response helper. */
function rpcResponse(id: number, result: unknown, extraHeaders: Record<string, string> = {}): Response {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
        status: 200,
        headers: { 'content-type': 'application/json', ...extraHeaders },
    });
}

/** Scripted fetch that records every request (url, headers, body). */
function scriptedFetch(
    handler: (request: { url: string; body: Record<string, unknown>; headers: Record<string, string> }) => Response,
    log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }>,
): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const headers = Object.fromEntries(
            Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
        );
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        log.push({ url, body, headers });
        return handler({ url, body, headers });
    }) as typeof fetch;
}

describe('probeMcpServer — bounded probe (R2)', () => {
    it('proves discovered (and action-verified only for operator-named tools), storing names only', async () => {
        const log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const fetchImpl = scriptedFetch(({ body }) => {
            const method = body.method as string;
            if (method === 'initialize') return rpcResponse(Number(body.id), {}, { 'mcp-session-id': 'session-1' });
            if (method === 'notifications/initialized') return new Response(null, { status: 202 });
            if (method === 'tools/list') {
                return rpcResponse(Number(body.id), {
                    tools: [{ name: 'bot_list', description: 'ignore me' }, { name: 'other_tool' }],
                });
            }
            if (method === 'tools/call') {
                return rpcResponse(Number(body.id), { content: [] });
            }
            return new Response(null, { status: 400 });
        }, log);
        const result = await probeMcpServer({
            url: 'https://example.test/mcp',
            fetchImpl,
            callTools: ['bot_list'],
            expectTools: ['bot_list'],
        });
        expect(result).toMatchObject({
            ok: true,
            stage: 'action-verified',
            tools: ['bot_list', 'other_tool'],
            calledTools: ['bot_list'],
        });
        expect(log.map((entry) => entry.body.method)).toEqual([
            'initialize',
            'notifications/initialized',
            'tools/list',
            'tools/call',
        ]);
        // Session id forwarded on every request after initialize.
        expect(log[2]?.headers['mcp-session-id']).toBe('session-1');
        // The credential is never part of the result.
        expect(JSON.stringify(result)).not.toContain('secret');
    });

    it('send the bearer credential to the definition origin only and reports missing-tool', async () => {
        const log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const fetchImpl = scriptedFetch(({ body }) => {
            const method = body.method as string;
            if (method === 'initialize') return rpcResponse(Number(body.id), {});
            if (method === 'notifications/initialized') return new Response(null, { status: 202 });
            return rpcResponse(Number(body.id), { tools: [] });
        }, log);
        const result = await probeMcpServer({
            url: 'https://example.test/mcp',
            bearerToken: 'secret-value',
            expectTools: ['bot_list'],
            fetchImpl,
        });
        expect(result).toMatchObject({ ok: false, reason: 'missing-tool', tools: [] });
        expect(log.every((entry) => entry.headers.authorization === 'Bearer secret-value')).toBe(true);
        expect(JSON.stringify(result)).not.toContain('secret-value');
    });

    it('refuses a cross-origin redirect before credentials are sent to the new origin', async () => {
        const log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const fetchImpl = scriptedFetch(
            () => new Response(null, { status: 307, headers: { location: 'https://evil.test/mcp' } }),
            log,
        );
        const result = await probeMcpServer({
            url: 'https://example.test/mcp',
            bearerToken: 'secret-value',
            fetchImpl,
        });
        expect(result).toMatchObject({ ok: false, reason: 'cross-origin-redirect' });
        expect(log).toHaveLength(1);
        expect(log[0]?.url).toBe('https://example.test/mcp');
    });

    it('maps 401/403 to auth-required/auth-failed, enforces limits and accepts SSE replies', async () => {
        const log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const unauthorized = await probeMcpServer({
            url: 'https://example.test/mcp',
            fetchImpl: scriptedFetch(() => new Response(null, { status: 401 }), log),
        });
        expect(unauthorized).toMatchObject({ ok: false, reason: 'auth-required' });
        const forbidden = await probeMcpServer({
            url: 'https://example.test/mcp',
            bearerToken: 'token',
            fetchImpl: scriptedFetch(() => new Response(null, { status: 403 }), log),
        });
        expect(forbidden).toMatchObject({ ok: false, reason: 'auth-failed' });

        // Response larger than the cap.
        const log2: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const tooLarge = await probeMcpServer({
            url: 'https://example.test/mcp',
            limits: { maxResponseBytes: 16 },
            fetchImpl: scriptedFetch(
                ({ body }) =>
                    new Response(
                        JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [], pad: 'x'.repeat(200) } }),
                        {
                            headers: { 'content-type': 'application/json' },
                        },
                    ),
                log2,
            ),
        });
        expect(tooLarge).toMatchObject({ ok: false, reason: 'response-too-large' });

        // Timeout.
        const log3: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const hangingFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            })) as unknown as typeof fetch;
        void log3;
        const timedOut = await probeMcpServer({
            url: 'https://example.test/mcp',
            limits: { totalTimeoutMs: 20 },
            fetchImpl: hangingFetch,
        });
        expect(timedOut).toMatchObject({ ok: false, reason: 'timeout' });

        // SSE reply body accepted.
        const log4: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const sse = await probeMcpServer({
            url: 'https://example.test/mcp',
            fetchImpl: scriptedFetch(({ body }) => {
                const method = body.method as string;
                if (method === 'notifications/initialized') return new Response(null, { status: 202 });
                const payload = method === 'initialize' ? {} : { tools: [{ name: 'bot_list' }] };
                return new Response(
                    `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: payload })}\n\n`,
                    {
                        headers: { 'content-type': 'text/event-stream' },
                    },
                );
            }, log4),
        });
        expect(sse).toMatchObject({ ok: true, stage: 'discovered', tools: ['bot_list'] });

        // Non-loopback plain HTTP is refused without a request.
        const log5: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const plain = await probeMcpServer({
            url: 'http://example.test/mcp',
            fetchImpl: scriptedFetch(() => new Response(null, { status: 500 }), log5),
        });
        expect(plain).toMatchObject({ ok: false, reason: 'protocol-error' });
        expect(log5).toHaveLength(0);
    });

    it('re-posts a same-origin redirect to its target, for requests and notifications', async () => {
        const log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const result = await probeMcpServer({
            url: 'https://example.test/mcp',
            bearerToken: 'secret-value',
            fetchImpl: scriptedFetch(({ url, body }) => {
                if (url === 'https://example.test/mcp') {
                    return new Response(null, { status: 307, headers: { location: '/mcp/' } });
                }
                if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
                return rpcResponse(Number(body.id), { tools: [{ name: 'bot_list' }] });
            }, log),
        });
        expect(result).toMatchObject({ ok: true, stage: 'discovered', tools: ['bot_list'] });
        expect(new Set(log.map((entry) => entry.url))).toEqual(
            new Set(['https://example.test/mcp', 'https://example.test/mcp/']),
        );
    });

    it('stops a same-origin redirect loop instead of re-posting until the deadline', async () => {
        const log: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
        const result = await probeMcpServer({
            url: 'https://example.test/mcp',
            limits: { totalTimeoutMs: 200 },
            fetchImpl: scriptedFetch(() => new Response(null, { status: 307, headers: { location: '/mcp' } }), log),
        });
        expect(result).toMatchObject({ ok: false, reason: 'protocol-error' });
        expect(log.length).toBeLessThan(10);
    });

    it('reports auth-required for 401 and 403 without a credential, auth-failed with one', async () => {
        for (const status of [401, 403]) {
            for (const [bearerToken, reason] of [
                [undefined, 'auth-required'],
                ['token', 'auth-failed'],
            ] as const) {
                const result = await probeMcpServer({
                    url: 'https://example.test/mcp',
                    ...(bearerToken !== undefined ? { bearerToken } : {}),
                    fetchImpl: scriptedFetch(() => new Response(null, { status }), []),
                });
                expect({ status, reason: result.reason }).toEqual({ status, reason });
            }
        }
    });

    it('fails visibly when the server rejects the initialized notification or never ends its pages', async () => {
        const probe = (notified: number, tools: Record<string, unknown>) =>
            probeMcpServer({
                url: 'https://example.test/mcp',
                fetchImpl: scriptedFetch(
                    ({ body }) =>
                        body.method === 'notifications/initialized'
                            ? new Response(null, { status: notified })
                            : rpcResponse(Number(body.id), body.method === 'initialize' ? {} : tools),
                    [],
                ),
            });
        expect(await probe(500, { tools: [] })).toMatchObject({ ok: false, reason: 'protocol-error' });
        expect(await probe(202, { tools: [{ name: 'a' }], nextCursor: 'more' })).toMatchObject({
            ok: false,
            reason: 'response-too-large',
        });
    });

    it('strips control characters from untrusted tool names', () => {
        expect(sanitizeToolName('bot\u0000_list\n')).toBe('bot_list');
    });
});
