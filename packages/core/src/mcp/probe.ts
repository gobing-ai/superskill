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

/** Fixed probe limits: time, response size, pages, receipt history and readiness lifetime. */
export const MCP_PROBE_LIMITS: McpProbeLimits = {
    totalTimeoutMs: 10_000,
    maxResponseBytes: 1024 * 1024,
    maxPages: 10,
    maxHistory: 20,
    readinessTtlMs: 24 * 60 * 60 * 1000,
};

/** Same-origin redirects followed for one message before the probe gives up. */
const MAX_REDIRECTS = 3;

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

    let sessionId: string | undefined;
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
    };
    if (options.bearerToken !== undefined && options.bearerToken !== '') {
        headers.authorization = `Bearer ${options.bearerToken}`;
    }

    /** POST one JSON-RPC message, following same-origin redirects; throws a typed failure on a bad status. */
    const post = async (signal: AbortSignal, message: Record<string, unknown>): Promise<Response> => {
        let target = endpoint;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const response = await fetchImpl(target.toString(), {
                method: 'POST',
                headers: sessionId === undefined ? headers : { ...headers, 'mcp-session-id': sessionId },
                body: JSON.stringify({ jsonrpc: '2.0', ...message }),
                redirect: 'manual',
                signal,
            });
            if (response.type !== 'opaqueredirect' && (response.status < 300 || response.status >= 400)) {
                if (response.status === 401 || response.status === 403) {
                    throw new ProbeFailure(headers.authorization === undefined ? 'auth-required' : 'auth-failed');
                }
                if (response.status >= 400) throw new ProbeFailure('protocol-error');
                return response;
            }
            // Same-origin redirects are followed manually; cross-origin or unreadable ones never are.
            const location = response.headers.get('location');
            if (location === null || !URL.canParse(location, target.href))
                throw new ProbeFailure('cross-origin-redirect');
            target = new URL(location, target);
            if (target.origin !== endpoint.origin) throw new ProbeFailure('cross-origin-redirect');
        }
        throw new ProbeFailure('protocol-error');
    };

    /** Send one request and return its `result` object. */
    const rpc = async (
        signal: AbortSignal,
        id: number,
        method: string,
        params?: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
        const response = await post(signal, { id, method, ...(params !== undefined ? { params } : {}) });
        const sid = response.headers.get('mcp-session-id');
        if (sid !== null && sid !== '') sessionId = sid;
        const body = await readBounded(response, limits.maxResponseBytes);
        const parsed = parseRpcBody(response.headers.get('content-type') ?? '', body, id);
        if (parsed === null || parsed.error !== undefined) throw new ProbeFailure('protocol-error');
        return (parsed.result ?? {}) as Record<string, unknown>;
    };

    // What the run has proven so far; a later failure keeps it.
    const tools: string[] = [];
    const calledTools: string[] = [];
    let proven: McpStage = 'installed';
    try {
        await withDeadline(limits.totalTimeoutMs, async (signal) => {
            let id = 1;
            await rpc(signal, id++, 'initialize', {
                protocolVersion: '2025-06-18',
                capabilities: {},
                clientInfo: { name: 'superskill', version: '1' },
            });
            await post(signal, { method: 'notifications/initialized' });

            let cursor: unknown;
            for (let page = 0; page < limits.maxPages; page++) {
                const result = await rpc(signal, id++, 'tools/list', cursor === undefined ? undefined : { cursor });
                for (const entry of Array.isArray(result.tools) ? result.tools : []) {
                    const name = (entry as { name?: unknown } | null)?.name;
                    if (typeof name === 'string' && name !== '') tools.push(sanitizeToolName(name));
                }
                proven = 'discovered';
                cursor = result.nextCursor || undefined;
                if (cursor === undefined) break;
            }
            if (cursor !== undefined) throw new ProbeFailure('response-too-large');
            if (options.expectTools?.some((name) => !tools.includes(name))) throw new ProbeFailure('missing-tool');

            for (const name of options.callTools ?? []) {
                const result = await rpc(signal, id++, 'tools/call', { name, arguments: {} });
                if (result.isError === true) throw new ProbeFailure('protocol-error');
                calledTools.push(sanitizeToolName(name));
            }
            if (calledTools.length > 0) proven = 'action-verified';
        });
        return { ok: true, stage: proven, tools, calledTools, at: now };
    } catch (err) {
        const reason: McpProbeReasonCode = err instanceof ProbeFailure ? err.reason : 'protocol-error';
        const stage: McpStage = reason === 'auth-required' || reason === 'auth-failed' ? 'installed' : proven;
        return { ok: false, stage, reason, tools, calledTools, at: now };
    }
}
