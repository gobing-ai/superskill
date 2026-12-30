/**
 * Bounded, redacted MCP probe (feature G6, SS-MCP-004; task 0187).
 *
 * `probeMcpServer` performs the three requests Superskill needs — `initialize`,
 * `notifications/initialized`, `tools/list` and, only when the operator named them, `tools/call` —
 * over `fetch`, with `redirect: 'manual'` so a cross-origin redirect is refused before any
 * credential is sent. Limits are fixed: 10 s total, 1 MiB per response, 10 pages. The probe never
 * retries, never follows a server-suggested tool, and stores tool NAMES only.
 */
import type { McpReasonCode } from './definition';

/** Highest proven connectivity stage for one server and target. */
export type McpStage = 'generated' | 'installed' | 'authenticated' | 'discovered' | 'action-verified';

/** Where a receipt entry's evidence came from. */
export type McpProbeOrigin = 'config-readback' | 'superskill-probe' | 'operator-observed';

/** Fixed probe limits. Tests may override them through options; production never does. */
export interface McpProbeLimits {
    totalTimeoutMs: number;
    maxResponseBytes: number;
    maxPages: number;
    maxHistory: number;
    readinessTtlMs: number;
}

export const MCP_PROBE_LIMITS: McpProbeLimits = {
    totalTimeoutMs: 10_000,
    maxResponseBytes: 1024 * 1024,
    maxPages: 10,
    maxHistory: 20,
    readinessTtlMs: 24 * 60 * 60 * 1000,
};

/** Reason codes a probe can report. */
export type McpProbeReasonCode = Extract<
    McpReasonCode,
    | 'auth-required'
    | 'auth-failed'
    | 'cross-origin-redirect'
    | 'timeout'
    | 'response-too-large'
    | 'missing-tool'
    | 'protocol-error'
    | 'stdio-probe-unsupported'
    | 'not-installed'
    | 'unsupported-transport'
>;

/** Options for one probe. `fetchImpl` and the limits exist for tests. */
export interface McpProbeOptions {
    /** Streamable HTTP endpoint declared by the definition. */
    url: string;
    /** Bearer credential value; sent only to `url`'s origin, never stored. */
    bearerToken?: string;
    /** Tools the operator expects to exist. */
    expectTools?: readonly string[];
    /** Tools the operator explicitly authorized to call with `{}`. */
    callTools?: readonly string[];
    /** Now (ISO) — injected clock for tests. */
    now?: () => Date;
    fetchImpl?: typeof fetch;
    limits?: Partial<McpProbeLimits>;
}

/** Outcome of one probe: the highest stage it proved, its reason when it failed, and tool names. */
export interface McpProbeResult {
    ok: boolean;
    stage: McpStage;
    reason?: McpProbeReasonCode;
    /** Tool names discovered (names only — no descriptions or payloads). */
    tools: string[];
    /** Tool names the operator authorized and that answered without a JSON-RPC error. */
    calledTools: string[];
    at: string;
}

/** True when `url` targets loopback (HTTPS optional there). */
function isLoopbackHost(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

/** Remove control characters from a tool name before it is printed or stored. */
export function sanitizeToolName(name: string): string {
    let out = '';
    for (const ch of name) {
        const code = ch.codePointAt(0) ?? 0;
        if (code > 0x1f && code !== 0x7f) out += ch;
    }
    return out;
}

/** Read one response body with a byte cap; throws a typed error when it exceeds it. */
async function readBounded(response: Response, maxBytes: number): Promise<string> {
    if (response.body === null) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            throw new ProbeFailure('response-too-large');
        }
        chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
}

/** Typed probe failure carrying a stable reason code. */
class ProbeFailure extends Error {
    readonly reason: McpProbeReasonCode;

    constructor(reason: McpProbeReasonCode) {
        super(reason);
        this.reason = reason;
    }
}

/** Parse one JSON-RPC response from a JSON or `text/event-stream` body. */
function parseRpcBody(contentType: string, body: string, id: number): Record<string, unknown> | null {
    if (contentType.includes('text/event-stream')) {
        const events = body.split(/\r?\n\r?\n/);
        for (const event of events) {
            const data = event
                .split(/\r?\n/)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice('data:'.length).trim())
                .join('\n');
            if (data === '') continue;
            try {
                const parsed = JSON.parse(data) as Record<string, unknown>;
                if (parsed.id === id) return parsed;
            } catch {
                // ignore non-JSON events
            }
        }
        return null;
    }
    try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        if (Array.isArray(parsed)) {
            return (parsed as Array<Record<string, unknown>>).find((item) => item.id === id) ?? null;
        }
        return parsed;
    } catch {
        return null;
    }
}

/** Run the probe under a fixed total deadline. */
async function withDeadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        return await run(controller.signal);
    } catch (err) {
        if (controller.signal.aborted) throw new ProbeFailure('timeout');
        if (err instanceof ProbeFailure) throw err;
        throw new ProbeFailure('protocol-error');
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Probe one Streamable HTTP MCP endpoint: initialize → initialized → tools/list → named tools.
 *
 * @param options Endpoint, optional bearer credential, operator-named expectations and limits.
 * @returns The highest proven stage, tool names only, and a stable reason code on failure.
 */
export async function probeMcpServer(options: McpProbeOptions): Promise<McpProbeResult> {
    const limits = { ...MCP_PROBE_LIMITS, ...options.limits };
    const now = (options.now ?? (() => new Date()))().toISOString();
    const fetchImpl = options.fetchImpl ?? fetch;
    const base: Pick<McpProbeResult, 'tools' | 'calledTools' | 'at'> = { tools: [], calledTools: [], at: now };

    let endpoint: URL;
    try {
        endpoint = new URL(options.url);
    } catch {
        return { ok: false, stage: 'installed', reason: 'protocol-error', ...base };
    }
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && isLoopbackHost(endpoint.hostname))) {
        return { ok: false, stage: 'installed', reason: 'protocol-error', ...base };
    }

    const origin = endpoint.origin;
    let sessionId: string | undefined;
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
    };
    if (options.bearerToken !== undefined && options.bearerToken !== '') {
        headers.authorization = `Bearer ${options.bearerToken}`;
    }

    /** POST one JSON-RPC message; returns the parsed response or throws a typed failure. */
    const rpc = async (
        signal: AbortSignal,
        id: number,
        method: string,
        params: Record<string, unknown> | undefined,
    ): Promise<Record<string, unknown>> => {
        const requestHeaders: Record<string, string> = { ...headers };
        if (sessionId !== undefined) requestHeaders['mcp-session-id'] = sessionId;
        const response = await fetchImpl(endpoint.toString(), {
            method: 'POST',
            headers: requestHeaders,
            body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }),
            redirect: 'manual',
            signal,
        });
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
            const location = response.headers.get('location');
            if (location === null) throw new ProbeFailure('cross-origin-redirect');
            let target: URL;
            try {
                target = new URL(location, endpoint);
            } catch {
                throw new ProbeFailure('cross-origin-redirect');
            }
            // Same-origin redirects are followed manually; cross-origin ones never are.
            if (target.origin !== origin) throw new ProbeFailure('cross-origin-redirect');
            return rpc(signal, id, method, params);
        }
        if (response.status === 401) throw new ProbeFailure('auth-required');
        if (response.status === 403) throw new ProbeFailure('auth-failed');
        if (response.status >= 400) throw new ProbeFailure('protocol-error');
        const sid = response.headers.get('mcp-session-id');
        if (sid !== null && sid !== '') sessionId = sid;
        if (response.status === 202) return {};
        const body = await readBounded(response, limits.maxResponseBytes);
        const parsed = parseRpcBody(response.headers.get('content-type') ?? '', body, id);
        if (parsed === null) throw new ProbeFailure('protocol-error');
        if (parsed.error !== undefined) throw new ProbeFailure('protocol-error');
        return parsed;
    };

    /** POST one notification (no id, no response body expected). */
    const notify = async (signal: AbortSignal, method: string): Promise<void> => {
        const requestHeaders: Record<string, string> = { ...headers };
        if (sessionId !== undefined) requestHeaders['mcp-session-id'] = sessionId;
        const response = await fetchImpl(endpoint.toString(), {
            method: 'POST',
            headers: requestHeaders,
            body: JSON.stringify({ jsonrpc: '2.0', method }),
            redirect: 'manual',
            signal,
        });
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
            throw new ProbeFailure('cross-origin-redirect');
        }
        if (response.status === 401) throw new ProbeFailure('auth-required');
        if (response.status === 403) throw new ProbeFailure('auth-failed');
    };

    try {
        return await withDeadline(limits.totalTimeoutMs, async (signal) => {
            let id = 1;
            await rpc(signal, id++, 'initialize', {
                protocolVersion: '2025-06-18',
                capabilities: {},
                clientInfo: { name: 'superskill', version: '1' },
            });
            await notify(signal, 'notifications/initialized');

            const tools: string[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < limits.maxPages; page++) {
                const response = await rpc(signal, id++, 'tools/list', cursor === undefined ? undefined : { cursor });
                const result = (response.result ?? {}) as { tools?: unknown; nextCursor?: unknown };
                if (Array.isArray(result.tools)) {
                    for (const entry of result.tools) {
                        if (entry !== null && typeof entry === 'object') {
                            const name = (entry as { name?: unknown }).name;
                            if (typeof name === 'string' && name !== '') tools.push(sanitizeToolName(name));
                        }
                    }
                }
                cursor =
                    typeof result.nextCursor === 'string' && result.nextCursor !== '' ? result.nextCursor : undefined;
                if (cursor === undefined) break;
            }

            const expected = options.expectTools ?? [];
            const missing = expected.some((name) => !tools.includes(name));
            if (missing) {
                return { ok: false, stage: 'discovered', reason: 'missing-tool', ...base, tools, calledTools: [] };
            }

            const calledTools: string[] = [];
            for (const name of options.callTools ?? []) {
                const response = await rpc(signal, id++, 'tools/call', { name, arguments: {} });
                const result = (response.result ?? {}) as { isError?: unknown };
                if (result.isError === true) {
                    return {
                        ok: false,
                        stage: 'discovered',
                        reason: 'protocol-error',
                        ...base,
                        tools,
                        calledTools,
                    };
                }
                calledTools.push(sanitizeToolName(name));
            }

            const stage: McpStage = calledTools.length > 0 ? 'action-verified' : 'discovered';
            return { ok: true, stage, ...base, tools, calledTools };
        });
    } catch (err) {
        const reason: McpProbeReasonCode = err instanceof ProbeFailure ? err.reason : 'protocol-error';
        const stage: McpStage = reason === 'auth-required' || reason === 'auth-failed' ? 'installed' : 'installed';
        return { ok: false, stage, reason, ...base };
    }
}
