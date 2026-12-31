/**
 * Portable MCP definitions (feature G6, SS-MCP-001/002; task 0185).
 *
 * One pure normalizer shared by plugin `mcp.json` files and standalone definitions. A plugin root
 * is read with the mapper's legacy precedence (`mcp.json` wins over `mcp/mcp.json`); when both
 * define the same server differently the entry is rejected as `ambiguous-source` instead of
 * silently preferring one. Every rejection carries a stable reason code and never echoes the
 * rejected value, so a secret embedded in a definition never reaches stdout or stderr.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** A named value: either an unresolved `${NAME}` reference or a plain literal. */
export type McpValueRef = { ref: string } | { literal: string };

/** One normalized stdio MCP server definition. */
export interface McpStdioServerDefinition {
    name: string;
    transport: 'stdio';
    command: string;
    args: string[];
    cwd?: string;
    envVars?: string[];
    env: Record<string, McpValueRef>;
}

/** One normalized Streamable HTTP MCP server definition. */
export interface McpHttpServerDefinition {
    name: string;
    transport: 'http';
    url: string;
    headers: Record<string, McpValueRef>;
}

/** A normalized MCP server definition: stdio or Streamable HTTP. */
export type McpServerDefinition = McpStdioServerDefinition | McpHttpServerDefinition;

/** Stable reason code for a rejected definition or plan entry. */
export type McpReasonCode =
    | 'ambiguous-transport'
    | 'missing-transport'
    | 'unsupported-transport'
    | 'embedded-secret'
    | 'unsupported-reference'
    | 'ambiguous-source'
    | 'invalid-name'
    | 'no-verified-adapter'
    | 'host-plugin-owned'
    | 'unowned-entry'
    | 'externally-edited'
    | 'different-definition'
    | 'stale-revision'
    | 'unsafe-splice'
    | 'auth-required'
    | 'auth-failed'
    | 'cross-origin-redirect'
    | 'timeout'
    | 'response-too-large'
    | 'missing-tool'
    | 'protocol-error'
    | 'stdio-probe-unsupported'
    | 'not-installed'
    | 'inbound-endpoint'
    | 'guided-only'
    | 'account-dependent'
    | 'requires-https';

/** One rejected server: its 0-based source position and stable reason code (never its value). */
export interface McpDefinitionRejection {
    entry: number;
    name: string | null;
    reason: McpReasonCode;
}

/** One line naming a rejected server and its stable reason code, never the rejected value. */
export function describeMcpRejection(item: McpDefinitionRejection): string {
    const label = item.name === null ? `entry ${item.entry}` : `entry ${item.entry} '${item.name}'`;
    return `MCP definition rejected (${label}): ${item.reason}`;
}

/** Source kind: a standalone JSON file or a plugin root directory. */
export type McpSourceKind = 'standalone' | 'plugin';

/** Parsed definitions plus rejections; `ok` is false when any entry was rejected. */
export interface McpDefinitionParseResult {
    source: { kind: McpSourceKind; path: string };
    servers: McpServerDefinition[];
    rejected: McpDefinitionRejection[];
    ok: boolean;
}

/** Documented plugin-root variable that superskill plugin definitions may carry. */
export const MCP_PLUGIN_ROOT_TOKEN = '$' + '{PLUGIN_ROOT}';

const NAME_RE = /^[A-Za-z0-9_-]+$/;
const REF_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const BEARER_REF_RE = /^Bearer \$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const SECRET_NAME_RE = /(token|secret|key|password|credential|authorization|cookie)/i;
const SECRET_VALUE_RE =
    /^(sk-[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})$/;

/** True when `value` is a plain JSON object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Stable JSON text with sorted object keys, so equal definitions compare equal. */
function stableStringify(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    if (isRecord(value)) {
        const keys = Object.keys(value).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/** Classify one env/header value: reference, literal, or a rejection reason. */
function classifyValue(
    key: string,
    value: string,
    header: boolean,
): { ok: true; value: McpValueRef } | { ok: false; reason: McpReasonCode } {
    if (REF_RE.test(value)) return { ok: true, value: { ref: value } };
    if (header && key.toLowerCase() === 'authorization' && BEARER_REF_RE.test(value)) {
        return { ok: true, value: { ref: value } };
    }
    if (/\$\{[^}]*\}|\$\(|`/.test(value)) return { ok: false, reason: 'unsupported-reference' };
    if (SECRET_NAME_RE.test(key) || SECRET_VALUE_RE.test(value)) return { ok: false, reason: 'embedded-secret' };
    return { ok: true, value: { literal: value } };
}

/** Collect an env/header map; rejects the first bad value with its stable reason code. */
function parseValueMap(
    raw: unknown,
    header: boolean,
): { ok: true; map: Record<string, McpValueRef> } | { ok: false; reason: McpReasonCode } {
    const map: Record<string, McpValueRef> = Object.create(null);
    if (raw === undefined) return { ok: true, map };
    if (!isRecord(raw)) return { ok: false, reason: 'unsupported-reference' };
    for (const [key, value] of Object.entries(raw)) {
        if (typeof value !== 'string') return { ok: false, reason: 'unsupported-reference' };
        const classified = classifyValue(key, value, header);
        if (!classified.ok) return { ok: false, reason: classified.reason };
        map[key] = classified.value;
    }
    return { ok: true, map };
}

/** Check one stdio argument (and the value following a secret flag) for a bad reference or embedded secret. */
function classifyArgument(arg: string, following: string | undefined): McpReasonCode | null {
    const rest = arg.replaceAll(MCP_PLUGIN_ROOT_TOKEN, '');
    if (/\$\{|\$\(|`/.test(rest) && !REF_RE.test(arg)) return 'unsupported-reference';
    if (/\$\(|`/.test(rest)) return 'unsupported-reference';
    const flag =
        /^-{1,2}[A-Za-z0-9_-]*(?:token|secret|key|password|credential|authorization|cookie)[A-Za-z0-9_-]*(?:=(.*))?$/i.exec(
            arg,
        );
    if (flag) {
        const literal = flag[1] ?? (following?.startsWith('-') ? '' : following);
        if (literal !== undefined && literal !== '' && !REF_RE.test(literal)) return 'embedded-secret';
    }
    if (SECRET_VALUE_RE.test(arg)) return 'embedded-secret';
    return null;
}

/** Reject command substitution in a command or working directory string. */
function hasUnsupportedReference(value: string): boolean {
    const rest = value.replaceAll(MCP_PLUGIN_ROOT_TOKEN, '');
    return /\$\(|`/.test(rest) || (/\$\{/.test(rest) && !REF_RE.test(rest));
}

/** Parse one raw `mcpServers` entry into a normalized definition or a rejection reason. */
function parseEntry(
    name: string,
    raw: unknown,
): { ok: true; server: McpServerDefinition } | { ok: false; reason: McpReasonCode } {
    if (!NAME_RE.test(name)) return { ok: false, reason: 'invalid-name' };
    if (!isRecord(raw)) return { ok: false, reason: 'unsupported-transport' };
    const declaredType = raw.type;
    if (declaredType !== undefined) {
        const supported = declaredType === 'stdio' || declaredType === 'http' || declaredType === 'streamable-http';
        if (!supported) return { ok: false, reason: 'unsupported-transport' };
    }
    const hasCommand = raw.command !== undefined;
    const hasUrl = raw.url !== undefined;
    if (hasCommand && hasUrl) return { ok: false, reason: 'ambiguous-transport' };
    if (!hasCommand && !hasUrl) return { ok: false, reason: 'missing-transport' };
    if (
        (declaredType === 'stdio' && hasUrl) ||
        ((declaredType === 'http' || declaredType === 'streamable-http') && hasCommand)
    ) {
        return { ok: false, reason: 'ambiguous-transport' };
    }

    if (hasCommand) {
        if (typeof raw.command !== 'string' || raw.command.trim() === '')
            return { ok: false, reason: 'missing-transport' };
        if (hasUnsupportedReference(raw.command)) return { ok: false, reason: 'unsupported-reference' };
        const args: unknown = raw.args ?? [];
        if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) {
            return { ok: false, reason: 'unsupported-reference' };
        }
        if (raw.cwd !== undefined && typeof raw.cwd !== 'string') return { ok: false, reason: 'unsupported-reference' };
        for (const [index, arg] of args.entries()) {
            const reason = classifyArgument(arg, args[index + 1]);
            if (reason !== null) return { ok: false, reason };
        }
        const env = parseValueMap(raw.env, false);
        if (!env.ok) return env;
        const names = raw.envVars;
        if (
            names !== undefined &&
            (!Array.isArray(names) ||
                !names.every(
                    (key): key is string =>
                        typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !Object.hasOwn(env.map, key),
                ))
        ) {
            return { ok: false, reason: 'unsupported-reference' };
        }
        const cwd = raw.cwd === '' ? undefined : raw.cwd;
        if (cwd !== undefined && hasUnsupportedReference(cwd)) return { ok: false, reason: 'unsupported-reference' };
        return {
            ok: true,
            server: {
                name,
                transport: 'stdio',
                command: raw.command,
                args,
                ...(cwd !== undefined ? { cwd } : {}),
                ...(names?.length ? { envVars: [...new Set(names)] } : {}),
                env: env.map,
            },
        };
    }

    if (typeof raw.url !== 'string' || raw.url.trim() === '') return { ok: false, reason: 'missing-transport' };
    const url = raw.url;
    if (hasUnsupportedReference(url)) return { ok: false, reason: 'unsupported-reference' };
    if (!REF_RE.test(url)) {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return { ok: false, reason: 'unsupported-transport' };
        }
        if (parsed.username !== '' || parsed.password !== '') return { ok: false, reason: 'embedded-secret' };
        for (const key of parsed.searchParams.keys()) {
            if (SECRET_NAME_RE.test(key)) return { ok: false, reason: 'embedded-secret' };
        }
    }
    const headers = parseValueMap(raw.headers, true);
    if (!headers.ok) return headers;
    return { ok: true, server: { name, transport: 'http', url, headers: headers.map } };
}

/** Read one JSON file, turning a parse failure into a stable, value-free error. */
function readJson(file: string): unknown {
    const text = readFileSync(file, 'utf-8');
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(`invalid JSON in ${file}`);
    }
}

/** Extract the `mcpServers` object from a parsed definition document. */
function serversFromDocument(value: unknown, file: string): Record<string, unknown> {
    if (!isRecord(value)) throw new Error(`${file} must be a JSON object`);
    const declared = value.mcpServers;
    if (declared === undefined) return {};
    if (!isRecord(declared)) throw new Error(`${file} mcpServers must be an object`);
    return declared;
}

/**
 * Parse and validate an MCP definition source.
 *
 * @param source A standalone JSON file path or a plugin root directory. A plugin root is read
 *   with legacy precedence: `mcp.json` wins; `mcp/mcp.json` is consulted only when the root file
 *   is absent, except that a same-named server differing between the two is `ambiguous-source`.
 * @returns Normalized definitions, per-entry rejections and `ok` (true when nothing was rejected).
 */
export function parseMcpDefinitions(source: string): McpDefinitionParseResult {
    const abs = resolve(source);
    if (!existsSync(abs)) throw new Error(`MCP source not found: ${abs}`);
    const isDir = statSync(abs).isDirectory();
    const kind: McpSourceKind = isDir ? 'plugin' : 'standalone';

    let primary: Record<string, unknown>;
    let secondary: Record<string, unknown> | null = null;
    if (isDir) {
        const rootFile = join(abs, 'mcp.json');
        const subFile = join(abs, 'mcp', 'mcp.json');
        const root = existsSync(rootFile) ? serversFromDocument(readJson(rootFile), rootFile) : null;
        const sub = existsSync(subFile) ? serversFromDocument(readJson(subFile), subFile) : null;
        if (root === null && sub === null) throw new Error(`no mcp.json or mcp/mcp.json under plugin root ${abs}`);
        primary = root ?? (sub as Record<string, unknown>);
        secondary = root !== null ? sub : null;
    } else {
        primary = serversFromDocument(readJson(abs), abs);
    }

    const servers: McpServerDefinition[] = [];
    const rejected: McpDefinitionRejection[] = [];
    Object.entries(primary).forEach(([name, raw], index) => {
        const validName = NAME_RE.test(name);
        if (validName && secondary !== null && Object.hasOwn(secondary, name)) {
            if (stableStringify(secondary[name]) !== stableStringify(raw)) {
                rejected.push({ entry: index, name, reason: 'ambiguous-source' });
                return;
            }
        }
        const parsed = parseEntry(name, raw);
        if (parsed.ok) servers.push(parsed.server);
        else rejected.push({ entry: index, name: validName ? name : null, reason: parsed.reason });
    });

    return { source: { kind, path: abs }, servers, rejected, ok: rejected.length === 0 };
}
