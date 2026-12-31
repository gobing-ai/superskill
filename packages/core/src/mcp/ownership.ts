/**
 * MCP server ownership records and the ownership decision order (feature G6, SS-MCP-003; task 0186).
 *
 * Ownership lives in its own file (`<scopeRoot>/.superskill/mcp/ownership.json`), not in the
 * install manifest, and is keyed by real config path plus server name because
 * `antigravity-cli` and `antigravity-ide` share a global file. A live entry without a record is
 * external unless explicitly bound. Bound entries remain user-managed. Digests cover non-secret desired state only — no
 * literal value is ever stored.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { McpReasonCode, McpServerDefinition } from './definition';
import { stableJson } from './writers';

/** One owner of a managed entry: the target plus the source label (plugin name or source path). */
export interface McpOwnershipOwner {
    target: string;
    source: string;
}

/** One managed entry record. `path` is the real config path; `name` the server name. */
export interface McpOwnershipEntry {
    path: string;
    name: string;
    external?: true;
    owners: McpOwnershipOwner[];
    definitionDigest: string;
    renderedDigest: string;
}

/** Persisted ownership document (schema version 1). */
export interface McpOwnershipV1 {
    schemaVersion: 1;
    entries: McpOwnershipEntry[];
}

/** Absolute path of the ownership file for one scope root (home for global, project root for project). */
export function mcpOwnershipPath(scopeRoot: string): string {
    return join(scopeRoot, '.superskill', 'mcp', 'ownership.json');
}

/** Read the ownership document; a missing file reads as empty, a malformed one throws rather than being replaced. */
export function readMcpOwnership(scopeRoot: string): McpOwnershipV1 {
    const file = mcpOwnershipPath(scopeRoot);
    if (!existsSync(file)) return { schemaVersion: 1, entries: [] };
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf-8')) as Partial<McpOwnershipV1>;
        if (parsed.schemaVersion === 1 && Array.isArray(parsed.entries)) {
            return { schemaVersion: 1, entries: parsed.entries };
        }
    } catch {
        // fall through to the shared error
    }
    throw new Error(`malformed MCP ownership file ${file}: fix or remove it, then retry`);
}

/** Write the ownership document atomically (temp file in the same directory, then rename). */
export function writeMcpOwnership(scopeRoot: string, state: McpOwnershipV1): void {
    const file = mcpOwnershipPath(scopeRoot);
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(temp, file);
}

/** SHA-256 hex digest of one text. */
export function mcpDigest(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

/** Definition digest over non-secret desired state: literal values are replaced before hashing. */
export function mcpDefinitionDigest(definition: McpServerDefinition): string {
    const redactMap = (map: Record<string, { ref: string } | { literal: string }>): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(map)) {
            out[key] = 'literal' in value ? { literal: '<redacted>' } : value;
        }
        return out;
    };
    const canonical =
        definition.transport === 'stdio'
            ? {
                  name: definition.name,
                  transport: definition.transport,
                  command: definition.command,
                  args: definition.args,
                  ...(definition.cwd !== undefined ? { cwd: definition.cwd } : {}),
                  ...(definition.envVars ? { envVars: definition.envVars } : {}),
                  env: redactMap(definition.env),
              }
            : {
                  name: definition.name,
                  transport: definition.transport,
                  url: definition.url,
                  headers: redactMap(definition.headers),
              };
    return mcpDigest(stableJson(canonical));
}

/** Rendered digest of the client entry shape actually written to the file. */
export function mcpRenderedDigest(clientEntry: unknown): string {
    return mcpDigest(stableJson(clientEntry));
}

/** Find the ownership record for one real path and server name. */
export function findOwnershipEntry(state: McpOwnershipV1, path: string, name: string): McpOwnershipEntry | undefined {
    return state.entries.find((entry) => entry.path === path && entry.name === name);
}

/** Replace or insert one ownership record. */
export function upsertOwnershipEntry(state: McpOwnershipV1, entry: McpOwnershipEntry): McpOwnershipV1 {
    const entries = state.entries.filter((item) => !(item.path === entry.path && item.name === entry.name));
    entries.push(entry);
    return { schemaVersion: 1, entries };
}

/** Drop one ownership record. */
export function removeOwnershipEntry(state: McpOwnershipV1, path: string, name: string): McpOwnershipV1 {
    return {
        schemaVersion: 1,
        entries: state.entries.filter((item) => !(item.path === path && item.name === name)),
    };
}

/** True when two owner records name the same target and source. */
export function sameOwner(left: McpOwnershipOwner, right: McpOwnershipOwner): boolean {
    return left.target === right.target && left.source === right.source;
}

/** Union of owners (deduplicated, existing order kept). */
export function mergeOwners(existing: readonly McpOwnershipOwner[], added: McpOwnershipOwner): McpOwnershipOwner[] {
    return existing.some((owner) => sameOwner(owner, added)) ? [...existing] : [...existing, added];
}

/** Inputs for the install decision order (Design "Decision order" 1–5). */
export interface McpWriteDecisionInput {
    liveEntryPresent: boolean;
    record: McpOwnershipEntry | undefined;
    liveEntryDigest: string | null;
    definitionDigest: string;
    renderedDigest: string;
    owner: McpOwnershipOwner;
}

/** Install-side ownership decision. */
export interface McpWriteDecision {
    action: 'add' | 'update' | 'unchanged' | 'conflict';
    reason?: McpReasonCode;
    owners?: McpOwnershipOwner[];
}

/**
 * Ownership decision order for an install or reapply:
 * absent entry → add (other owners of the same definition stay); unowned live entry → conflict;
 * externally edited → conflict; same definition and rendering → unchanged (adds the owner);
 * different definition or rendering with sole ownership → update;
 * otherwise conflict `different-definition`.
 */
export function decideMcpWrite(input: McpWriteDecisionInput): McpWriteDecision {
    if (!input.liveEntryPresent) {
        if (input.record?.external) return { action: 'conflict', reason: 'externally-edited' };
        const kept = input.record?.definitionDigest === input.definitionDigest ? input.record.owners : [];
        return { action: 'add', owners: mergeOwners(kept, input.owner) };
    }
    if (input.record === undefined) {
        return { action: 'conflict', reason: 'unowned-entry' };
    }
    if (input.liveEntryDigest === null || input.liveEntryDigest !== input.record.renderedDigest) {
        return { action: 'conflict', reason: 'externally-edited' };
    }
    // The definition digest hides literal values, so a changed literal shows only in the rendered digest.
    if (
        input.record.definitionDigest === input.definitionDigest &&
        input.record.renderedDigest === input.renderedDigest
    ) {
        return { action: 'unchanged', owners: mergeOwners(input.record.owners, input.owner) };
    }
    const soleOwner = input.record.owners.every((owner) => sameOwner(owner, input.owner));
    if (soleOwner && !input.record.external) {
        return { action: 'update', owners: [input.owner] };
    }
    return { action: 'conflict', reason: 'different-definition' };
}

/** Inputs for the uninstall decision. */
export interface McpRemoveDecisionInput {
    liveEntryPresent: boolean;
    record: McpOwnershipEntry | undefined;
    liveEntryDigest: string | null;
    owner: McpOwnershipOwner;
}

/** Uninstall-side ownership decision. */
export interface McpRemoveDecision {
    action: 'remove' | 'unchanged' | 'conflict';
    reason?: McpReasonCode;
    owners?: McpOwnershipOwner[];
}

/**
 * Uninstall removes the requester's ownership, then the entry only when no owner remains.
 * An entry the user already deleted only drops the requester. A live entry without a record, an externally edited entry, or a requester who is not an
 * owner is a conflict.
 */
export function decideMcpRemove(input: McpRemoveDecisionInput): McpRemoveDecision {
    if (!input.liveEntryPresent) {
        const owners = input.record?.owners.filter((owner) => !sameOwner(owner, input.owner)) ?? [];
        return { action: 'unchanged', owners };
    }
    if (input.record === undefined) return { action: 'conflict', reason: 'unowned-entry' };
    // Detaching an external registration never mutates the live entry.
    if (
        !input.record.external &&
        (input.liveEntryDigest === null || input.liveEntryDigest !== input.record.renderedDigest)
    ) {
        return { action: 'conflict', reason: 'externally-edited' };
    }
    if (!input.record.owners.some((owner) => sameOwner(owner, input.owner))) {
        return { action: 'conflict', reason: 'unowned-entry' };
    }
    const remaining = input.record.owners.filter((owner) => !sameOwner(owner, input.owner));
    if (!input.record.external && remaining.length === 0) return { action: 'remove', owners: [] };
    return { action: 'unchanged', owners: remaining };
}
