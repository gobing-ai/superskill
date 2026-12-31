/**
 * Entry-level MCP configuration writers (feature G6, SS-MCP-003; task 0186).
 *
 * rulesync treats the MCP table as its own output and replaces the whole table, deleting servers
 * it did not generate. `spliceMcpEntry` edits one named entry in place: it parses before and
 * after (`Bun.TOML.parse` / `Bun.JSONC.parse`) and refuses (`unsafe-splice`) unless the result
 * deep-equals the original with only that entry changed. All other bytes, comments and servers
 * survive, and a second apply is a no-op.
 */
import type { InstallTarget } from '../targets';
import type { McpServerDefinition, McpValueRef } from './definition';

/** Raised when a text splice cannot be proven safe; nothing may be written. */
export class McpSpliceError extends Error {
    readonly reason = 'unsafe-splice';

    constructor(message: string) {
        super(message);
        this.name = 'McpSpliceError';
    }
}

/** Format `spliceMcpEntry` edits: TOML blocks or JSON/JSONC text. */
export type McpSpliceFormat = 'toml' | 'jsonc';

/** Rendered entry for one target: the JSON container key or TOML table, value text and client shape. */
export interface RenderedMcpEntry {
    container: string;
    format: McpSpliceFormat;
    /** Entry value text: JSON for `jsonc`, full `[mcp_servers.<name>]` block(s) for `toml`. */
    text: string;
    /** Canonical client-side entry object (used for digests). */
    clientEntry: unknown;
}

/** True for a plain JSON/TOML object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Stable JSON text with sorted keys for deep equality. */
export function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (isRecord(value)) {
        const keys = Object.keys(value).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/** Parse JSONC text (plain JSON is a subset); empty text parses as `{}`. */
function parseJson(text: string): unknown {
    if (text.trim() === '') return {};
    try {
        return Bun.JSONC.parse(text);
    } catch {
        throw new McpSpliceError('unsafe-splice: not valid JSON');
    }
}

/** Skip whitespace and JSONC comments starting at `i`. */
function skipJsonTrivia(text: string, i: number): number {
    let j = i;
    while (j < text.length) {
        const ch = text[j];
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
            j++;
            continue;
        }
        if (ch === '/' && text[j + 1] === '/') {
            while (j < text.length && text[j] !== '\n') j++;
            continue;
        }
        if (ch === '/' && text[j + 1] === '*') {
            j += 2;
            while (j < text.length && !(text[j] === '*' && text[j + 1] === '/')) j++;
            j += 2;
            continue;
        }
        break;
    }
    return j;
}

/** Index right after the closing quote of the string starting at `i`. */
function scanJsonString(text: string, i: number): number {
    let j = i + 1;
    while (j < text.length) {
        const ch = text[j];
        if (ch === '\\') {
            j += 2;
            continue;
        }
        j++;
        if (ch === '"') return j;
    }
    throw new McpSpliceError('unsafe-splice: unterminated string');
}

/** Index right after the value starting at `i` (object, array, string or primitive). */
function scanJsonValue(text: string, i: number): number {
    const ch = text[i];
    if (ch === '"') return scanJsonString(text, i);
    if (ch === '{' || ch === '[') {
        let depth = 0;
        let j = i;
        while (j < text.length) {
            const c = text[j];
            if (c === '"') {
                j = scanJsonString(text, j);
                continue;
            }
            if (c === '/') {
                j = Math.max(j + 1, skipJsonTrivia(text, j));
                continue;
            }
            if (c === '{' || c === '[') depth++;
            else if (c === '}' || c === ']') {
                depth--;
                if (depth === 0) return j + 1;
            }
            j++;
        }
        throw new McpSpliceError('unsafe-splice: unterminated composite value');
    }
    let j = i;
    while (j < text.length && !/[\s,}\]]/.test(text[j] ?? '')) j++;
    return j;
}

/** Root object span of a JSON document (first `{` through its matching `}`). */
function findRootSpan(text: string): { open: number; close: number } | null {
    const open = skipJsonTrivia(text, 0);
    if (text[open] !== '{') return null;
    return { open, close: scanJsonValue(text, open) - 1 };
}

/** Span of a top-level object property holding the entry container object. */
function findJsonContainer(text: string, container: string): { open: number; close: number } | null {
    const root = findRootSpan(text);
    if (root === null) return null;
    let j = skipJsonTrivia(text, root.open + 1);
    while (j < root.close && text[j] !== '}') {
        if (text[j] !== '"') return null;
        const keyEnd = scanJsonString(text, j);
        const key = JSON.parse(text.slice(j, keyEnd)) as string;
        j = skipJsonTrivia(text, keyEnd);
        if (text[j] !== ':') return null;
        const valueStart = skipJsonTrivia(text, j + 1);
        const valueEnd = scanJsonValue(text, valueStart);
        if (key === container) {
            if (text[valueStart] !== '{') return null;
            return { open: valueStart, close: valueEnd - 1 };
        }
        j = skipJsonTrivia(text, valueEnd);
        if (text[j] === ',') j = skipJsonTrivia(text, j + 1);
    }
    return null;
}

/** Span of one entry value inside the container object. */
function findJsonEntry(
    text: string,
    container: { open: number; close: number },
    name: string,
): { keyStart: number; valueStart: number; valueEnd: number } | null {
    let j = skipJsonTrivia(text, container.open + 1);
    while (j < container.close && text[j] !== '}') {
        if (text[j] !== '"') return null;
        const keyStart = j;
        const keyEnd = scanJsonString(text, j);
        const key = JSON.parse(text.slice(keyStart, keyEnd)) as string;
        j = skipJsonTrivia(text, keyEnd);
        if (text[j] !== ':') return null;
        const valueStart = skipJsonTrivia(text, j + 1);
        const valueEnd = scanJsonValue(text, valueStart);
        if (key === name) return { keyStart, valueStart, valueEnd };
        j = skipJsonTrivia(text, valueEnd);
        if (text[j] === ',') j = skipJsonTrivia(text, j + 1);
    }
    return null;
}

/** Indentation for a new entry inside a container object. */
function entryIndent(text: string, container: { open: number; close: number }): string {
    const inner = text.slice(container.open + 1, container.close);
    const match = /\r?\n([ \t]+)\S/.exec(inner);
    if (match?.[1] !== undefined) return match[1];
    const lineStart = text.lastIndexOf('\n', container.open) + 1;
    const base = /^[ \t]*/.exec(text.slice(lineStart, container.open))?.[0] ?? '';
    return `${base}  `;
}

/** Deep-clone one parsed JSON value through JSON (values are plain data). */
function cloneJson(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
}

/** Edit one entry in a JSON/JSONC document, verified before/after. */
function spliceJsonEntry(text: string, name: string, renderedJson: string | null, container: string): string {
    const before = parseJson(text);
    if (!isRecord(before)) throw new McpSpliceError('unsafe-splice: root is not a JSON object');
    const renderedValue: unknown = renderedJson === null ? null : JSON.parse(renderedJson);
    const containerValue = before[container];
    if (containerValue !== undefined && !isRecord(containerValue)) {
        throw new McpSpliceError(`unsafe-splice: '${container}' is not an object`);
    }
    const span = text.trim() === '' ? null : findJsonContainer(text, container);
    let next: string;

    if (text.trim() === '') {
        if (renderedJson === null) return text;
        next = `${JSON.stringify({ [container]: { [name]: renderedValue } }, null, 2)}\n`;
    } else if (span === null) {
        if (renderedJson === null) return text;
        const root = findRootSpan(text);
        if (root === null) throw new McpSpliceError('unsafe-splice: root object not found');
        const indent = entryIndent(text, root);
        const containerBlock = `"${container}": {\n${indent}  ${JSON.stringify(name)}: ${renderedJson}\n${indent}}`;
        // Insert first: the tail may end in a trailing comma or a line comment.
        const tail = text.slice(root.open + 1);
        const separator = skipJsonTrivia(text, root.open + 1) < root.close ? ',' : '';
        next = `${text.slice(0, root.open + 1)}\n${indent}${containerBlock}${separator}${/^\s*\n/.test(tail) ? '' : '\n'}${tail}`;
    } else {
        const existing = findJsonEntry(text, span, name);
        if (renderedJson === null) {
            if (existing === null) return text;
            let start = existing.keyStart;
            let s = existing.keyStart;
            while (s > 0 && (text[s - 1] === ' ' || text[s - 1] === '\t')) s--;
            if (text[s - 1] === '\n') {
                start = text[s - 2] === '\r' ? s - 2 : s - 1;
            }
            let end = existing.valueEnd;
            const afterComma = skipJsonTrivia(text, end);
            if (text[afterComma] === ',') {
                end = afterComma + 1;
            } else {
                let p = start - 1;
                while (p >= 0 && /\s/.test(text[p] ?? '')) p--;
                if (text[p] === ',') start = p;
            }
            next = text.slice(0, start) + text.slice(end);
            const remaining = parseJson(next);
            if (
                isRecord(remaining) &&
                isRecord(remaining[container]) &&
                Object.keys(remaining[container]).length === 0
            ) {
                const keys = Object.keys(remaining);
                if (keys.length === 1) next = '{}\n';
            }
        } else if (existing !== null) {
            next = text.slice(0, existing.valueStart) + renderedJson + text.slice(existing.valueEnd);
        } else {
            const hasEntries = skipJsonTrivia(text, span.open + 1) < span.close;
            const indent = entryIndent(text, span);
            const insertion = `\n${indent}${JSON.stringify(name)}: ${renderedJson}${hasEntries ? ',' : ''}`;
            next = text.slice(0, span.open + 1) + insertion + text.slice(span.open + 1);
        }
    }

    const after = parseJson(next);
    const collapsedEmpty = renderedJson === null && next.trim() === '{}';
    const expected = collapsedEmpty ? ({} as Record<string, unknown>) : (cloneJson(before) as Record<string, unknown>);
    if (collapsedEmpty) {
        // Root was reduced to `{}` after removing the last owned entry.
    } else if (renderedJson === null) {
        if (isRecord(expected[container])) {
            delete (expected[container] as Record<string, unknown>)[name];
        }
    } else {
        if (!isRecord(expected[container])) expected[container] = {};
        (expected[container] as Record<string, unknown>)[name] = renderedValue;
    }
    if (stableJson(after) !== stableJson(expected)) {
        throw new McpSpliceError('unsafe-splice: JSON edit changed more than the named entry');
    }
    return next;
}

/** Parse TOML text; empty text parses as `{}`. */
function parseToml(text: string): Record<string, unknown> {
    if (text.trim() === '') return {};
    try {
        return Bun.TOML.parse(text) as Record<string, unknown>;
    } catch {
        throw new McpSpliceError('unsafe-splice: not valid TOML');
    }
}

/** Parse one client config into its root table; malformed text throws {@link McpSpliceError}. */
export function parseMcpConfig(text: string, format: McpSpliceFormat): Record<string, unknown> {
    const root = format === 'toml' ? parseToml(text) : parseJson(text);
    if (!isRecord(root)) throw new McpSpliceError('unsafe-splice: root is not an object');
    return root;
}

/** Split TOML text into lines while preserving offsets. */
function lineOffsets(text: string): Array<{ start: number; end: number; line: string }> {
    const out: Array<{ start: number; end: number; line: string }> = [];
    let start = 0;
    while (start < text.length) {
        const nl = text.indexOf('\n', start);
        const end = nl === -1 ? text.length : nl + 1;
        out.push({ start, end, line: text.slice(start, nl === -1 ? text.length : nl).replace(/\r$/, '') });
        start = end;
    }
    return out;
}

/** True when a table header line names `container.<name>` or one of its subtables. */
function isEntryTableHeader(line: string, container: string, name: string): boolean {
    const match = /^\s*\[(?!\[)(.*)\]\s*(?:#.*)?$/.exec(line);
    if (match === null) return false;
    let inner = (match[1] ?? '').trim();
    const segments: string[] = [];
    while (inner.length > 0) {
        inner = inner.trimStart();
        if (inner.startsWith('"')) {
            const close = inner.indexOf('"', 1);
            if (close === -1) return false;
            segments.push(inner.slice(1, close));
            inner = inner.slice(close + 1);
        } else {
            const dot = inner.indexOf('.');
            segments.push((dot === -1 ? inner : inner.slice(0, dot)).trim());
            inner = dot === -1 ? '' : inner.slice(dot);
        }
        if (inner.startsWith('.')) inner = inner.slice(1);
    }
    return segments[0] === container && segments[1] === name;
}

/** Spans of merged TOML blocks belonging to one entry (header through its last subtable). */
function findTomlEntryBlocks(text: string, container: string, name: string): Array<{ start: number; end: number }> {
    const lines = lineOffsets(text);
    const blocks: Array<{ start: number; end: number }> = [];
    let active: { start: number; end: number } | null = null;
    for (const { start, end, line } of lines) {
        const header = /^\s*\[(?!\[)/.test(line);
        if (header) {
            if (isEntryTableHeader(line, container, name)) {
                if (active === null) active = { start, end };
                else active.end = end;
                continue;
            }
            if (active !== null) {
                blocks.push(active);
                active = null;
            }
        } else if (active !== null) {
            const trimmed = line.trim();
            // A blank line or a comment after the entry's last key is not part of the entry: a
            // trailing user comment stays in the file when the entry is removed.
            if (trimmed !== '' && !trimmed.startsWith('#')) active.end = end;
        }
    }
    if (active !== null) blocks.push(active);
    return blocks;
}

/** True when the document uses inline tables or dotted keys for the entry container. */
function tomlUsesInlineOrDotted(text: string, container: string): boolean {
    for (const { line } of lineOffsets(text)) {
        if (/^\s*\[/.test(line)) continue;
        const trimmed = line.trim();
        if (trimmed.startsWith('#')) continue;
        if (new RegExp(`^${container}\\s*=`).test(trimmed)) return true;
        if (new RegExp(`^${container}\\s*\\.`).test(trimmed)) return true;
    }
    return false;
}

/** Remove one span, also dropping a separator blank line we added before an appended EOF block. */
function removeTomlBlock(text: string, start: number, end: number): string {
    let from = start;
    const to = end;
    if (to === text.length) {
        if (from >= 2 && text[from - 1] === '\n' && text[from - 2] === '\n') from -= 1;
        else if (from >= 1 && text[from - 1] === '\n' && text.slice(0, from - 1).trim() === '') from = 0;
    }
    return text.slice(0, from) + text.slice(to);
}

/** Append one rendered TOML block with round-trip-safe separators. */
function appendTomlBlock(text: string, block: string): string {
    const trimmedBlock = block.replace(/\r?\n$/, '');
    if (text === '') return `${trimmedBlock}\n`;
    const separator = text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return `${text}${separator}${trimmedBlock}\n`;
}

/** Edit one entry in a TOML document, verified before/after. */
function spliceTomlEntry(text: string, name: string, renderedBlock: string | null, container: string): string {
    const before = parseToml(text);
    const containerValue = before[container];
    if (containerValue !== undefined && !isRecord(containerValue)) {
        throw new McpSpliceError(`unsafe-splice: '${container}' is not a table`);
    }
    if (tomlUsesInlineOrDotted(text, container) || /^\s*\[\[\s*mcp_servers/m.test(text)) {
        throw new McpSpliceError(`unsafe-splice: inline '${container}' tables cannot be edited safely`);
    }
    const blocks = findTomlEntryBlocks(text, container, name);
    let next = text;
    if (renderedBlock === null) {
        for (let i = blocks.length - 1; i >= 0; i--) {
            const block = blocks[i];
            if (block !== undefined) next = removeTomlBlock(next, block.start, block.end);
        }
    } else {
        for (let i = blocks.length - 1; i >= 0; i--) {
            const block = blocks[i];
            if (block !== undefined) next = removeTomlBlock(next, block.start, block.end);
        }
        next = appendTomlBlock(next, renderedBlock);
    }

    const after = parseToml(next);
    const expected = cloneJson(before) as Record<string, unknown>;
    if (renderedBlock === null) {
        const servers = expected[container];
        if (isRecord(servers)) {
            delete servers[name];
            // Without its own `[container]` header the table exists only through its entries, so
            // removing the last one removes the table too.
            if (Object.keys(servers).length === 0 && after[container] === undefined) delete expected[container];
        }
    } else {
        const renderedValue = (parseToml(renderedBlock)[container] as Record<string, unknown> | undefined)?.[name];
        if (!isRecord(expected[container])) expected[container] = {};
        (expected[container] as Record<string, unknown>)[name] = renderedValue;
    }
    if (stableJson(after) !== stableJson(expected)) {
        throw new McpSpliceError('unsafe-splice: TOML edit changed more than the named entry');
    }
    return next;
}

/**
 * Splice one named server entry into a client config text.
 *
 * @param text Existing config text (empty string for an absent file).
 * @param format `toml` (table blocks) or `jsonc` (JSON/JSONC object entries).
 * @param name Server name (entry key / table segment).
 * @param rendered Rendered entry text, or `null` to remove the entry.
 * @param container Container key (`mcp_servers` for TOML, `mcpServers` or `mcp` for JSON).
 * @returns New text; throws {@link McpSpliceError} (`unsafe-splice`) when the edit cannot be proven.
 */
export function spliceMcpEntry(
    text: string,
    format: McpSpliceFormat,
    name: string,
    rendered: string | null,
    container?: string,
): string {
    if (format === 'toml') return spliceTomlEntry(text, name, rendered, container ?? 'mcp_servers');
    return spliceJsonEntry(text, name, rendered, container ?? 'mcpServers');
}

/** OpenCode reads `{env:NAME}`; every other client that expands references reads `${NAME}`. */
function opencodeText(text: string): string {
    return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '{env:$1}');
}

/** Convert a value map into its client shape. */
function clientValueMap(
    map: Record<string, McpValueRef>,
    convert: (text: string) => string = (text) => text,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(map)) out[key] = 'literal' in value ? value.literal : convert(value.ref);
    return out;
}

/** Variable name when `value` is exactly `${NAME}`. */
function plainRef(value: McpValueRef): string | null {
    return 'ref' in value ? (/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value.ref)?.[1] ?? null) : null;
}

/**
 * True when the target's config format can carry every field of the definition with its meaning.
 * Codex, Pi, Grok and OpenCode rules were observed live on 2026-12-30 (task 0186): Codex passes
 * `${NAME}` through literally, Pi expands it only in env/header values, and Grok ignores `cwd`.
 * Pi 1.12.0 runs env/header values starting with `!` as commands (read from its
 * `core/resolve-config-value.js`). A dsh loader only forwards variables by name.
 */
export function mcpClientExpresses(target: InstallTarget, definition: McpServerDefinition): boolean {
    const stdio = definition.transport === 'stdio';
    const fields = stdio ? [definition.command, ...definition.args, definition.cwd ?? ''] : [definition.url];
    const values = Object.entries(stdio ? definition.env : definition.headers);
    const plainFields = !fields.some((field) => field.includes('${'));
    const forwardedByName = values.every(([key, value]) => plainRef(value) === key);
    switch (target) {
        case 'codex':
            return (
                plainFields && (!stdio || values.every(([key, value]) => 'literal' in value || plainRef(value) === key))
            );
        case 'pi':
            return plainFields && !values.some(([, value]) => 'literal' in value && value.literal.startsWith('!'));
        case 'grok':
            return !stdio || definition.cwd === undefined;
        case 'dsh':
            return plainFields && (stdio ? definition.cwd === undefined && forwardedByName : values.length === 0);
        default:
            return true;
    }
}

/** JSON client entry for pi / antigravity / claude. */
function jsonEntry(definition: McpServerDefinition, urlKey: 'url' | 'serverUrl' = 'url'): RenderedMcpEntry {
    if (definition.transport === 'stdio') {
        const clientEntry: Record<string, unknown> = { command: definition.command };
        if (definition.args.length > 0) clientEntry.args = definition.args;
        if (definition.cwd !== undefined) clientEntry.cwd = definition.cwd;
        const env = clientValueMap(definition.env);
        if (Object.keys(env).length > 0) clientEntry.env = env;
        return { container: 'mcpServers', format: 'jsonc', text: JSON.stringify(clientEntry), clientEntry };
    }
    const clientEntry: Record<string, unknown> = { [urlKey]: definition.url };
    const headers = clientValueMap(definition.headers);
    if (Object.keys(headers).length > 0) clientEntry.headers = headers;
    return { container: 'mcpServers', format: 'jsonc', text: JSON.stringify(clientEntry), clientEntry };
}

/** OpenCode JSONC client entry (`type: local | remote`). */
function opencodeEntry(definition: McpServerDefinition): RenderedMcpEntry {
    if (definition.transport === 'stdio') {
        const clientEntry: Record<string, unknown> = {
            type: 'local',
            command: [definition.command, ...definition.args].map(opencodeText),
        };
        if (definition.cwd !== undefined) clientEntry.cwd = opencodeText(definition.cwd);
        const environment = clientValueMap(definition.env, opencodeText);
        if (Object.keys(environment).length > 0) clientEntry.environment = environment;
        return { container: 'mcp', format: 'jsonc', text: JSON.stringify(clientEntry), clientEntry };
    }
    const clientEntry: Record<string, unknown> = { type: 'remote', url: opencodeText(definition.url) };
    const headers = clientValueMap(definition.headers, opencodeText);
    if (Object.keys(headers).length > 0) clientEntry.headers = headers;
    return { container: 'mcp', format: 'jsonc', text: JSON.stringify(clientEntry), clientEntry };
}

/** TOML key: bare when allowed, quoted otherwise. */
function tomlKey(key: string): string {
    return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/** Serialize one TOML scalar, array or inline table. */
function tomlValue(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`;
    if (value instanceof Date) return value.toISOString();
    if (isRecord(value)) {
        return `{ ${Object.entries(value)
            .map(([key, item]) => `${tomlKey(key)} = ${tomlValue(item)}`)
            .join(', ')} }`;
    }
    return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/** Render one client entry as a `[container.name]` block with one subtable per nested table. */
export function tomlEntryBlock(container: string, name: string, entry: Record<string, unknown>): string {
    const lines: string[] = [`[${container}.${name}]`];
    const fields = Object.entries(entry);
    for (const [key, value] of fields) if (!isRecord(value)) lines.push(`${tomlKey(key)} = ${tomlValue(value)}`);
    for (const [key, table] of fields) {
        if (!isRecord(table)) continue;
        lines.push('', `[${container}.${name}.${tomlKey(key)}]`);
        for (const [field, value] of Object.entries(table)) lines.push(`${tomlKey(field)} = ${tomlValue(value)}`);
    }
    return lines.join('\n');
}

/** Codex HTTP headers: a bearer variable, header variables by name, then literal headers. */
function codexHeaders(headers: Record<string, McpValueRef>): Record<string, unknown> {
    const literals: Record<string, string> = {};
    const references: Record<string, string> = {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(headers)) {
        const variable = plainRef(value);
        if ('literal' in value) literals[key] = value.literal;
        else if (variable !== null) references[key] = variable;
        else out.bearer_token_env_var = value.ref.slice('Bearer ${'.length, -1);
    }
    if (Object.keys(literals).length > 0) out.http_headers = literals;
    if (Object.keys(references).length > 0) out.env_http_headers = references;
    return out;
}

/** TOML entry for codex / grok (`[mcp_servers.<name>]` and subtables). */
function tomlEntry(target: InstallTarget, definition: McpServerDefinition): RenderedMcpEntry {
    const clientEntry: Record<string, unknown> = {};
    if (definition.transport === 'stdio') {
        clientEntry.command = definition.command;
        if (definition.args.length > 0) clientEntry.args = definition.args;
        if (definition.cwd !== undefined) clientEntry.cwd = definition.cwd;
        const entries = Object.entries(definition.env);
        const forwarded = target === 'codex' ? entries.filter(([, value]) => 'ref' in value) : [];
        const env = clientValueMap(Object.fromEntries(entries.filter((entry) => !forwarded.includes(entry))));
        const names = forwarded.map(([key]) => key);
        if (target === 'codex' && definition.envVars) names.push(...definition.envVars);
        if (names.length > 0) clientEntry.env_vars = names;
        if (Object.keys(env).length > 0) clientEntry.env = env;
    } else {
        clientEntry.url = definition.url;
        if (target === 'codex') Object.assign(clientEntry, codexHeaders(definition.headers));
        else if (Object.keys(definition.headers).length > 0) clientEntry.headers = clientValueMap(definition.headers);
    }
    const text = tomlEntryBlock('mcp_servers', definition.name, clientEntry);
    return { container: 'mcp_servers', format: 'toml', text, clientEntry };
}

/**
 * Render one normalized definition into its target's client entry shape.
 *
 * @param target Install target with a writable matrix row.
 * @param definition Normalized server definition (root variable already substituted).
 * @returns The container, format, entry text and canonical client entry.
 */
export function renderMcpEntry(target: InstallTarget, definition: McpServerDefinition): RenderedMcpEntry {
    switch (target) {
        case 'codex':
        case 'grok':
            return tomlEntry(target, definition);
        case 'opencode':
            return opencodeEntry(definition);
        case 'antigravity-cli':
        case 'antigravity-ide':
            return jsonEntry(definition, 'serverUrl');
        default:
            return jsonEntry(definition);
    }
}
