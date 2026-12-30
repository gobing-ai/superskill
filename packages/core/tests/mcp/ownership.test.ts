import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    decideMcpRemove,
    decideMcpWrite,
    findOwnershipEntry,
    type McpOwnershipEntry,
    mcpDefinitionDigest,
    readMcpOwnership,
    upsertOwnershipEntry,
    writeMcpOwnership,
} from '../../src/mcp/ownership';

const dirs: string[] = [];
/** Build a `${NAME}` reference token without a template-curly string literal. */
const DOLLAR = String.fromCharCode(36);
const ref = (name: string): string => `${DOLLAR}{${name}}`;
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One ownership record fixture. */
function record(overrides: Partial<McpOwnershipEntry> = {}): McpOwnershipEntry {
    return {
        path: '/project/.codex/config.toml',
        name: 'ours',
        owners: [{ target: 'codex', source: '/src/plugin-a' }],
        definitionDigest: 'def-a',
        renderedDigest: 'rend-a',
        ...overrides,
    };
}

describe('ownership decision order (R2)', () => {
    const ownerA = { target: 'codex', source: '/src/plugin-a' };
    const ownerB = { target: 'codex', source: '/src/plugin-b' };

    it('0186 AC2: adds an absent entry and refuses an unowned live entry as conflict', () => {
        expect(
            decideMcpWrite({
                liveEntryPresent: false,
                record: undefined,
                liveEntryDigest: null,
                definitionDigest: 'def-a',
                renderedDigest: 'rend-a',
                owner: ownerA,
            }),
        ).toEqual({ action: 'add', owners: [ownerA] });

        expect(
            decideMcpWrite({
                liveEntryPresent: true,
                record: undefined,
                liveEntryDigest: 'rend-live',
                definitionDigest: 'def-a',
                renderedDigest: 'rend-a',
                owner: ownerA,
            }),
        ).toEqual({ action: 'conflict', reason: 'unowned-entry' });
    });

    it('reports externally-edited when the live entry digest differs from the recorded rendered digest', () => {
        expect(
            decideMcpWrite({
                liveEntryPresent: true,
                record: record(),
                liveEntryDigest: 'rend-edited',
                definitionDigest: 'def-a',
                renderedDigest: 'rend-a',
                owner: ownerA,
            }),
        ).toEqual({ action: 'conflict', reason: 'externally-edited' });
    });

    it('keeps an identical definition unchanged and gains a second owner', () => {
        expect(
            decideMcpWrite({
                liveEntryPresent: true,
                record: record(),
                liveEntryDigest: 'rend-a',
                definitionDigest: 'def-a',
                renderedDigest: 'rend-a',
                owner: ownerB,
            }),
        ).toEqual({ action: 'unchanged', owners: [ownerA, ownerB] });
    });

    it('updates a different definition only when the requester is the sole owner', () => {
        expect(
            decideMcpWrite({
                liveEntryPresent: true,
                record: record(),
                liveEntryDigest: 'rend-a',
                definitionDigest: 'def-b',
                renderedDigest: 'rend-b',
                owner: ownerA,
            }),
        ).toEqual({ action: 'update', owners: [ownerA] });

        expect(
            decideMcpWrite({
                liveEntryPresent: true,
                record: record({ owners: [ownerA, ownerB] }),
                liveEntryDigest: 'rend-a',
                definitionDigest: 'def-b',
                renderedDigest: 'rend-b',
                owner: ownerB,
            }),
        ).toEqual({ action: 'conflict', reason: 'different-definition' });
    });

    it('0186 AC2: removing one owner keeps the shared entry for the remaining owner', () => {
        const shared = record({ owners: [ownerA, ownerB] });
        expect(
            decideMcpRemove({
                liveEntryPresent: true,
                record: shared,
                liveEntryDigest: 'rend-a',
                owner: ownerA,
            }),
        ).toEqual({ action: 'unchanged', owners: [ownerB] });
        expect(
            decideMcpRemove({
                liveEntryPresent: true,
                record: record({ owners: [ownerB] }),
                liveEntryDigest: 'rend-a',
                owner: ownerB,
            }),
        ).toEqual({ action: 'remove', owners: [] });
    });

    it('refuses to remove an unowned, externally edited, or foreign-owned entry', () => {
        expect(
            decideMcpRemove({
                liveEntryPresent: true,
                record: undefined,
                liveEntryDigest: 'rend-a',
                owner: ownerA,
            }),
        ).toEqual({ action: 'conflict', reason: 'unowned-entry' });
        expect(
            decideMcpRemove({
                liveEntryPresent: true,
                record: record(),
                liveEntryDigest: 'rend-edited',
                owner: ownerA,
            }),
        ).toEqual({ action: 'conflict', reason: 'externally-edited' });
        expect(
            decideMcpRemove({
                liveEntryPresent: true,
                record: record(),
                liveEntryDigest: 'rend-a',
                owner: ownerB,
            }),
        ).toEqual({ action: 'conflict', reason: 'unowned-entry' });
    });
});

describe('ownership storage and digests', () => {
    it('stores records keyed by real path plus name, so shared targets do not collide', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mcp-ownership-'));
        dirs.push(dir);
        let state = readMcpOwnership(dir);
        state = upsertOwnershipEntry(state, record({ owners: [{ target: 'antigravity-cli', source: 'a' }] }));
        state = upsertOwnershipEntry(
            state,
            record({ name: 'other', owners: [{ target: 'antigravity-ide', source: 'b' }] }),
        );
        writeMcpOwnership(dir, state);
        const round = readMcpOwnership(dir);
        expect(findOwnershipEntry(round, '/project/.codex/config.toml', 'ours')?.owners).toEqual([
            { target: 'antigravity-cli', source: 'a' },
        ]);
        expect(findOwnershipEntry(round, '/project/.codex/config.toml', 'other')?.owners).toEqual([
            { target: 'antigravity-ide', source: 'b' },
        ]);
    });

    it('definition digests cover non-secret state only and never carry literal values', () => {
        const base = {
            name: 'ours',
            transport: 'stdio' as const,
            command: 'node',
            args: ['a'],
            env: { REGION: { literal: 'us-west' }, TOKEN: { ref: ref('TOKEN') } },
        };
        const other = {
            ...base,
            env: { REGION: { literal: 'eu-west' }, TOKEN: { ref: ref('TOKEN') } },
        };
        expect(mcpDefinitionDigest(base)).toBe(mcpDefinitionDigest(other));
        expect(mcpDefinitionDigest(base)).not.toBe(
            mcpDefinitionDigest({ ...base, env: { OTHER: { literal: 'us-west' }, TOKEN: { ref: ref('TOKEN') } } }),
        );
        expect(mcpDefinitionDigest(base)).not.toContain('us-west');
    });
});
