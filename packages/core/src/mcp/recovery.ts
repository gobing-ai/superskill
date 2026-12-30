/**
 * MCP interrupted-update recovery (feature G6, SS-MCP-007; task 0189).
 *
 * One `FilesystemTransaction` journal per config file (source plugin `mcp:<source>`), bound to
 * the resolved file and its original revision. This module owns the recovery pass over pending
 * MCP journals:
 *
 * - `retry` — finish the read-back and ownership when the live file already equals the journal's
 *   after-hash (or our entry still matches what we wrote); clear journals whose file still equals
 *   the before-hash.
 * - `rollback` — restore the previous bytes (or just our entry when the user edited elsewhere),
 *   drop the ownership record this operation added, and clear the journal.
 *
 * If the user also changed our entry, the target is a `conflict`: the journal and backup are kept
 * and a per-target recovery instruction is returned. No whole-file restore ever overwrites a
 * changed file.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
    installTransactionsDir,
    listTransactionJournals,
    type TransactionJournalV1,
} from '../skills-ecosystem/installer';
import type { McpReasonCode } from './definition';
import {
    findOwnershipEntry,
    type McpOwnershipOwner,
    mcpRenderedDigest,
    readMcpOwnership,
    removeOwnershipEntry,
    upsertOwnershipEntry,
    writeMcpOwnership,
} from './ownership';
import { McpSpliceError, spliceMcpEntry } from './writers';

/** Source-plugin prefix for MCP journals; plugin installs never claim them. */
export const MCP_TRANSACTION_PREFIX = 'mcp:';

/** One in-flight ownership intent, written before the config mutation and removed on commit. */
export interface McpPendingOwnership {
    path: string;
    server: string;
    target: string;
    owners: McpOwnershipOwner[];
    definitionDigest: string;
    renderedDigest: string;
    format: 'toml' | 'jsonc';
    container: string;
    runId: string;
}

/** Persisted pending-intent document (`<scopeRoot>/.superskill/mcp/pending.json`). */
export interface McpPendingDocument {
    schemaVersion: 1;
    entries: McpPendingOwnership[];
}

/** Recovery outcome for one journal entry. */
export interface McpRecoveryOutcome {
    target: string;
    path: string;
    outcome: 'converged' | 'restored' | 'conflict';
    reason?: McpReasonCode;
    /** Per-target manual recovery step, present only on a conflict. */
    instruction?: string;
}

/** Absolute path of the pending-intent document for one scope root. */
export function mcpPendingPath(scopeRoot: string): string {
    return join(scopeRoot, '.superskill', 'mcp', 'pending.json');
}

/** Read pending intents; a missing or malformed file reads as empty. */
export function readMcpPending(scopeRoot: string): McpPendingDocument {
    const file = mcpPendingPath(scopeRoot);
    if (!existsSync(file)) return { schemaVersion: 1, entries: [] };
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf-8')) as Partial<McpPendingDocument>;
        if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) return { schemaVersion: 1, entries: [] };
        return { schemaVersion: 1, entries: parsed.entries };
    } catch {
        return { schemaVersion: 1, entries: [] };
    }
}

/** Write the pending-intent document atomically. */
export function writeMcpPending(scopeRoot: string, doc: McpPendingDocument): void {
    const file = mcpPendingPath(scopeRoot);
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temp, `${JSON.stringify(doc, null, 2)}\n`);
    renameSync(temp, file);
}

/** Record one pending ownership intent for `runId`. */
export function addMcpPending(scopeRoot: string, record: McpPendingOwnership): void {
    const doc = readMcpPending(scopeRoot);
    const entries = doc.entries.filter((item) => !(item.path === record.path && item.server === record.server));
    entries.push(record);
    writeMcpPending(scopeRoot, { schemaVersion: 1, entries });
}

/** Drop one pending intent (a no-op when absent). */
export function removeMcpPending(scopeRoot: string, path: string, server: string): void {
    const doc = readMcpPending(scopeRoot);
    const entries = doc.entries.filter((item) => !(item.path === path && item.server === server));
    if (entries.length === doc.entries.length) return;
    if (entries.length === 0) {
        rmSync(mcpPendingPath(scopeRoot), { force: true });
        return;
    }
    writeMcpPending(scopeRoot, { schemaVersion: 1, entries });
}

/** SHA-256 of a file's bytes, or null when the file is absent. */
function liveHash(file: string): string | null {
    if (!existsSync(file)) return null;
    return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Parse the live entry text of one server (raw value text) or null when absent. */
function liveEntryText(file: string, format: 'toml' | 'jsonc', container: string, name: string): string | null {
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf-8');
    if (text.trim() === '') return null;
    try {
        if (format === 'toml') {
            const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
            const table = parsed[container];
            if (table === null || typeof table !== 'object') return null;
            const entry = (table as Record<string, unknown>)[name];
            if (entry === undefined) return null;
            return toTomlBlock(container, name, entry as Record<string, unknown>);
        }
        const parsed = Bun.JSONC.parse(text) as Record<string, unknown>;
        const table = parsed[container];
        if (table === null || typeof table !== 'object') return null;
        const entry = (table as Record<string, unknown>)[name];
        if (entry === undefined) return null;
        return JSON.stringify(entry);
    } catch {
        return null;
    }
}

/** Digest of the live entry object using the same canonical rendering as the pending intent. */
function liveEntryDigest(file: string, format: 'toml' | 'jsonc', container: string, name: string): string | null {
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf-8');
    if (text.trim() === '') return null;
    try {
        const parsed = (format === 'toml' ? Bun.TOML.parse(text) : Bun.JSONC.parse(text)) as Record<string, unknown>;
        const table = parsed[container];
        if (table === null || typeof table !== 'object') return null;
        const entry = (table as Record<string, unknown>)[name];
        if (entry === undefined) return null;
        return mcpRenderedDigest(entry);
    } catch {
        return null;
    }
}

/** Render a parsed TOML entry back to a `[container.name]` block (used to splice a previous entry). */
function toTomlBlock(container: string, name: string, entry: Record<string, unknown>): string {
    const lines: string[] = [`[${container}.${name}]`];
    const subtables: Array<[string, Record<string, unknown>]> = [];
    for (const [key, value] of Object.entries(entry)) {
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            subtables.push([key, value as Record<string, unknown>]);
            continue;
        }
        lines.push(`${key} = ${tomlValue(value)}`);
    }
    for (const [key, table] of subtables) {
        lines.push('', `[${container}.${name}.${key}]`);
        for (const [field, value] of Object.entries(table)) lines.push(`${field} = ${tomlValue(value)}`);
    }
    return lines.join('\n');
}

/** Serialize one TOML scalar or array value. */
function tomlValue(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`;
    if (typeof value === 'boolean' || typeof value === 'number') return String(value);
    return JSON.stringify(String(value));
}

/** Complete the ownership record from a pending intent (retry path). */
function completeOwnership(scopeRoot: string, pending: McpPendingOwnership): void {
    let state = readMcpOwnership(scopeRoot);
    const existing = findOwnershipEntry(state, pending.path, pending.server);
    const owners = existing === undefined ? pending.owners : existing.owners;
    state = upsertOwnershipEntry(state, {
        path: pending.path,
        name: pending.server,
        owners,
        definitionDigest: pending.definitionDigest,
        renderedDigest: pending.renderedDigest,
    });
    writeMcpOwnership(scopeRoot, state);
}

/** Drop the ownership record this operation added, when it still matches its rendered digest. */
function dropAddedOwnership(scopeRoot: string, pending: McpPendingOwnership): void {
    const state = readMcpOwnership(scopeRoot);
    const existing = findOwnershipEntry(state, pending.path, pending.server);
    if (existing === undefined || existing.renderedDigest !== pending.renderedDigest) return;
    writeMcpOwnership(scopeRoot, removeOwnershipEntry(state, pending.path, pending.server));
}

/** Write `text` atomically to `file`, preserving the current file mode. */
function writeAtomic(file: string, text: string): void {
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temp, text);
    renameSync(temp, file);
}

/** Build the per-target manual recovery instruction for a conflict. */
function conflictInstruction(outcome: { target: string; path: string; name: string }): string {
    return (
        `target ${outcome.target}: ${outcome.path} was edited outside Superskill and the journal for ` +
        `'${outcome.name}' was kept — inspect the difference and restore or remove the entry manually, then re-run ` +
        `\`superskill mcp install --rollback\` (backup and journal retained under .superskill/transactions)`
    );
}

/**
 * Recover pending MCP transactions for one scope root.
 *
 * @param scope Scope root that owns `.superskill/transactions` and `.superskill/mcp`.
 * @param mode `retry` finishes safe writes and ownership; `rollback` restores previous bytes.
 * @returns One outcome per journal entry, with a per-target instruction on conflicts.
 */
export function recoverMcpTransactions(scope: { scopeRoot: string }, mode: 'retry' | 'rollback'): McpRecoveryOutcome[] {
    const scopeRoot = scope.scopeRoot;
    const outcomes: McpRecoveryOutcome[] = [];
    const journals = listTransactionJournals(scopeRoot).filter((item) =>
        item.journal.source.plugin.startsWith(MCP_TRANSACTION_PREFIX),
    );
    const pendingDoc = readMcpPending(scopeRoot);

    for (const { path: journalPath, journal } of journals) {
        let journalTouched = false;
        for (const entry of journal.plannedPaths) {
            if (entry.entryKind === 'directory' || entry.operation === 'receipt') continue;
            const file = entry.path;
            const target = entry.targets[0] ?? journal.targets[0] ?? 'unknown';
            const pending = pendingDoc.entries.find((item) => item.path === file);
            const name = pending?.server ?? '(unknown)';
            const live = liveHash(file);
            const before = entry.priorHash ?? null;
            const after = entry.intendedHash ?? null;

            if (live === before) {
                // Nothing was written (or someone restored the original): clear the journal.
                removeMcpPending(scopeRoot, file, name);
                outcomes.push({ target, path: file, outcome: 'converged' });
                journalTouched = true;
                continue;
            }

            const currentDigest =
                pending === undefined ? null : liveEntryDigest(file, pending.format, pending.container, pending.server);
            const entryMatchesPending =
                pending !== undefined && currentDigest !== null && pending.renderedDigest === currentDigest;
            const fileEqualsAfter = after !== null && live === after;

            if (mode === 'retry') {
                if (fileEqualsAfter || entryMatchesPending) {
                    if (pending !== undefined) {
                        completeOwnership(scopeRoot, pending);
                        removeMcpPending(scopeRoot, file, pending.server);
                    }
                    outcomes.push({ target, path: file, outcome: 'converged' });
                    journalTouched = true;
                } else {
                    // Our entry was also edited (or the write is not provable): keep journal + backup.
                    outcomes.push({
                        target,
                        path: file,
                        outcome: 'conflict',
                        reason: 'externally-edited',
                        instruction: conflictInstruction({ target, path: file, name }),
                    });
                }
                continue;
            }

            // rollback
            if (fileEqualsAfter) {
                // Exact state this operation wrote: restore the backup (pre-write bytes) or delete.
                if (entry.backupPath !== null && existsSync(entry.backupPath)) {
                    writeAtomic(file, readFileSync(entry.backupPath, 'utf-8'));
                } else if (entry.priorExists === false) {
                    rmSync(file, { force: true });
                }
                if (pending !== undefined) {
                    dropAddedOwnership(scopeRoot, pending);
                    removeMcpPending(scopeRoot, file, pending.server);
                }
                outcomes.push({ target, path: file, outcome: 'restored' });
                journalTouched = true;
                continue;
            }
            if (entryMatchesPending && pending !== undefined) {
                // The user edited elsewhere, but our entry is still what we wrote: splice the
                // previous entry back into the live text rather than restoring the whole file.
                const backupText =
                    entry.backupPath !== null && existsSync(entry.backupPath)
                        ? readFileSync(entry.backupPath, 'utf-8')
                        : null;
                const previous =
                    backupText === null
                        ? null
                        : liveEntryText(entry.backupPath as string, pending.format, pending.container, pending.server);
                try {
                    const liveText = readFileSync(file, 'utf-8');
                    const next = spliceMcpEntry(liveText, pending.format, pending.server, previous, pending.container);
                    writeAtomic(file, next);
                    dropAddedOwnership(scopeRoot, pending);
                    removeMcpPending(scopeRoot, file, pending.server);
                    outcomes.push({ target, path: file, outcome: 'restored' });
                    journalTouched = true;
                } catch (err) {
                    const reason = err instanceof McpSpliceError ? 'unsafe-splice' : 'externally-edited';
                    outcomes.push({
                        target,
                        path: file,
                        outcome: 'conflict',
                        reason,
                        instruction: conflictInstruction({ target, path: file, name }),
                    });
                }
                continue;
            }
            outcomes.push({
                target,
                path: file,
                outcome: 'conflict',
                reason: 'externally-edited',
                instruction: conflictInstruction({ target, path: file, name }),
            });
        }
        if (journalTouched && !journalLeavesConflict(journal, outcomes)) {
            clearJournalQuiet(journalPath, journal, scopeRoot);
        }
    }
    return outcomes;
}

/** True when any outcome for this journal's paths is a conflict. */
function journalLeavesConflict(journal: TransactionJournalV1, outcomes: readonly McpRecoveryOutcome[]): boolean {
    const paths = new Set(journal.plannedPaths.map((entry) => entry.path));
    return outcomes.some((outcome) => outcome.outcome === 'conflict' && paths.has(outcome.path));
}

/** Remove one reconciled journal and its backup directory. */
function clearJournalQuiet(journalPath: string, journal: TransactionJournalV1, scopeRoot: string): void {
    try {
        rmSync(journalPath, { force: true });
    } catch {
        // best-effort cleanup
    }
    const backupDir = join(installTransactionsDir(scopeRoot), `${journal.runId}.backups`);
    if (existsSync(backupDir)) {
        try {
            rmSync(backupDir, { recursive: true, force: true });
        } catch {
            // orphaned backups are cleanup-only
        }
    }
}
