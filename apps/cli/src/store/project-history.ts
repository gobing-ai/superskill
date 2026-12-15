import { constants, Database } from 'bun:sqlite';
import { chmodSync, lstatSync, mkdtempSync, realpathSync, renameSync, rmSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ContentType, pathIsOrUnder } from '@gobing-ai/superskill-core';
import type { DbAdapter } from '@gobing-ai/ts-db';
import type { Evaluation } from './evaluations';

/** Snapshot filename published under `<projectRoot>/.superskill/`. */
export const PROJECT_HISTORY_SNAPSHOT = 'evaluations.snapshot.db';

/** SQLite sidecar suffixes that must not accompany the immutable snapshot. */
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'];

/** Newest attributable score summary. */
export interface ProjectHistoryBaseline {
    /** Aggregate score of the newest matching evaluation. */
    score: number;
    /** ISO timestamp of the newest matching evaluation. */
    evaluatedAt: string;
}

/** Attributable evaluation history read from a published project snapshot. */
export interface ProjectHistory {
    /** Matching evaluations ordered by `createdAt`, then row id. */
    evaluations: Evaluation[];
    /** Newest matching evaluation summary. */
    baseline: ProjectHistoryBaseline;
}

/** Build an error that `runOperation` maps to exit 1. */
function historyError(message: string): Error {
    return Object.assign(new Error(message), { code: 1 });
}

/** lstat without throwing for a missing path; other failures propagate. */
function lstatOrNull(path: string): Stats | null {
    try {
        return lstatSync(path);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
    }
}

/** Resolve the snapshot's parent within the project, including when the directory is a symlink. */
function projectDataDirectory(root: string): string | null {
    const path = join(root, '.superskill');
    if (lstatOrNull(path) === null) return null;
    const directory = realpathSync(path);
    if (!pathIsOrUnder(root, directory)) {
        throw historyError('Project history data directory escapes project root');
    }
    return directory;
}

/**
 * Validate project storage before opening the live writer for a snapshot publication.
 * @param root  Canonical project root that owns `.superskill/`.
 */
export function validateProjectHistoryStorage(root: string): void {
    const directory = projectDataDirectory(root);
    if (directory === null) {
        throw historyError('Project history data directory is missing');
    }
    if (lstatOrNull(join(directory, 'evaluations.db'))?.isSymbolicLink()) {
        throw historyError('Project evaluation database must not be a symbolic link');
    }
}

/**
 * Publish a point-in-time copy of the project store through the writer adapter.
 *
 * Runs `VACUUM INTO` into a private staging directory under the canonical project data
 * directory, restricts the file to the current user and atomically replaces the published
 * snapshot. A failed export leaves the previous snapshot untouched.
 *
 * @param adapter  Open writer adapter for the project-local store.
 * @param root     Canonical project root that owns `.superskill/`.
 */
export async function publishProjectSnapshot(adapter: DbAdapter, root: string): Promise<void> {
    const dataDir = projectDataDirectory(root);
    if (dataDir === null) throw historyError('Project history data directory is missing');
    const snapshotPath = join(dataDir, PROJECT_HISTORY_SNAPSHOT);
    const stageDir = mkdtempSync(join(dataDir, '.snapshot-stage-'));
    const stagePath = join(stageDir, PROJECT_HISTORY_SNAPSHOT);
    try {
        await adapter.run('VACUUM INTO ?', stagePath);
        chmodSync(stagePath, 0o600);
        renameSync(stagePath, snapshotPath);
    } finally {
        rmSync(stageDir, { recursive: true, force: true });
    }
}

/** Project one snapshot row into the shared Evaluation shape. */
function rowToEvaluation(row: Record<string, unknown>): Evaluation {
    return {
        id: row.id as number,
        content_type: row.content_type as string,
        content_name: row.content_name as string,
        target_agent: row.target_agent as string,
        operation: row.operation as Evaluation['operation'],
        aggregate: row.aggregate as number,
        dimensions: JSON.parse(row.dimensions as string),
        file_hash: (row.file_hash as string | null) ?? undefined,
        scorer: (row.scorer as string | null) ?? undefined,
        rubric_version: (row.rubric_version as number | null) ?? undefined,
        source_path: (row.source_path as string | null) ?? undefined,
        created_at: row.created_at as number,
    };
}

/**
 * Read attributable project history from the published snapshot without touching the live store.
 *
 * Rejects symbolic links at the snapshot filename and SQLite sidecars alongside it, opens the
 * snapshot with `bun:sqlite` through a `pathToFileURL` immutable read-only URI (ADR-014 amended by
 * ADR-043), binds the query parameters and always closes the connection. Missing snapshots,
 * legacy snapshots without `source_path` and zero matching rows return `null`.
 *
 * @param root          Canonical project root that owns `.superskill/`.
 * @param relativePath  Root-relative canonical `SKILL.md` path to attribute.
 * @param target        Target agent platform to filter by.
 * @param type          Content type to filter by (defaults to `skill`).
 * @returns             Matching evaluations and baseline, or `null` when there is no attributable history.
 */
export async function readProjectHistory(
    root: string,
    relativePath: string,
    target: string,
    type: ContentType = 'skill',
): Promise<ProjectHistory | null> {
    const dataDir = projectDataDirectory(root);
    if (dataDir === null) return null;
    const snapshotPath = join(dataDir, PROJECT_HISTORY_SNAPSHOT);
    const stat = lstatOrNull(snapshotPath);
    if (stat === null) return null;
    if (stat.isSymbolicLink()) {
        throw historyError('Project history snapshot must not be a symbolic link');
    }
    if (!stat.isFile()) {
        throw historyError('Project history snapshot must be a regular file');
    }
    for (const suffix of SIDECAR_SUFFIXES) {
        if (lstatOrNull(`${snapshotPath}${suffix}`) !== null) {
            throw historyError(`Project history snapshot has an unexpected SQLite sidecar (${suffix})`);
        }
    }

    let db: Database | undefined;
    try {
        const uri = `${pathToFileURL(snapshotPath).href}?mode=ro&immutable=1`;
        // Bun's bundled SQLite can leave URI parsing disabled by default.
        db = new Database(uri, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
        const columns = db.query('PRAGMA table_info(evaluations)').all() as Array<{ name: string }>;
        if (!columns.some((column) => column.name === 'source_path')) return null;
        const rows = db
            .query(
                'SELECT id, content_type, content_name, target_agent, operation, aggregate, dimensions, file_hash, scorer, rubric_version, source_path, created_at FROM evaluations WHERE content_type = ? AND source_path = ? AND target_agent = ? ORDER BY created_at ASC, id ASC',
            )
            .all(type, relativePath, target) as Array<Record<string, unknown>>;
        if (rows.length === 0) return null;
        const evaluations = rows.map(rowToEvaluation);
        const newest = evaluations.at(-1);
        if (newest === undefined) return null;
        return {
            evaluations,
            baseline: {
                score: newest.aggregate,
                evaluatedAt: new Date(newest.created_at).toISOString(),
            },
        };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw historyError(`Cannot read project history snapshot: ${message}`);
    } finally {
        db?.close();
    }
}
