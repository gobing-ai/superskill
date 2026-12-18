import { randomUUID } from 'node:crypto';
import {
    chmodSync,
    constants,
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import {
    chmod,
    lstat,
    mkdir,
    open,
    readdir,
    readlink,
    realpath,
    rename,
    rm,
    symlink,
    writeFile,
} from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isLexicallyContained } from '../content/paths';
import type { BlobSkill } from './fetch';
import { computeContentHash, computeStructuredContentHash } from './locks';
import { sanitizeName } from './sanitize';

/** File names excluded when copying a skill directory into the canonical store. */
export const EXCLUDE_FILES = new Set(['metadata.json']);
/** Directory names excluded when copying a skill directory into the canonical store. */
export const EXCLUDE_DIRS = new Set(['.git', '__pycache__', '__pypackages__', 'node_modules', 'dist', 'build']);

/**
 * Validate that targetPath remains strictly within basePath (prevents path traversal).
 * Delegates to the shared lexical containment predicate (R2/C1) so installer, source
 * parser, and fetch agree on one containment definition.
 */
export function isPathSafe(basePath: string, targetPath: string): boolean {
    return isLexicallyContained(basePath, targetPath);
}

/**
 * Check if two paths overlap (one is inside the other or equal).
 */
export function pathsOverlap(pathA: string, pathB: string): boolean {
    return isPathSafe(pathA, pathB) || isPathSafe(pathB, pathA);
}

/**
 * Get the canonical skills directory path (`.agents/skills`).
 */
export function getCanonicalSkillsDir(global: boolean, cwd?: string, homeDir?: string): string {
    const baseDir = global ? (homeDir ?? homedir()) : cwd || process.cwd();
    return join(baseDir, '.agents', 'skills');
}

/**
 * Clean and recreate a directory.
 */
export async function cleanAndCreateDir(dir: string): Promise<void> {
    try {
        await rm(dir, { recursive: true, force: true });
    } catch {
        // Ignore cleanup error
    }
    await mkdir(dir, { recursive: true });
}

/**
 * Resolve parent directory symlinks using realpath to prevent broken relative symlinks.
 */
async function resolveParentSymlinks(targetPath: string): Promise<string> {
    const resolved = resolve(targetPath);
    const dir = dirname(resolved);
    const base = basename(resolved);
    try {
        const realDir = await realpath(dir);
        return join(realDir, base);
    } catch {
        return resolved;
    }
}

/**
 * Create a relative symlink from linkPath pointing to targetDir.
 * Returns true on success, false if fallback to copy is needed.
 */
export async function createSymlink(targetDir: string, linkPath: string): Promise<boolean> {
    try {
        const resolvedTarget = resolve(targetDir);
        const resolvedLinkPath = resolve(linkPath);

        const [realTarget, realLinkPath] = await Promise.all([
            realpath(resolvedTarget).catch(() => resolvedTarget),
            realpath(resolvedLinkPath).catch(() => resolvedLinkPath),
        ]);

        if (realTarget === realLinkPath) {
            return true;
        }

        const realTargetParents = await resolveParentSymlinks(targetDir);
        const realLinkParents = await resolveParentSymlinks(linkPath);
        if (realTargetParents === realLinkParents) {
            return true;
        }

        try {
            const stats = await lstat(linkPath);
            if (stats.isSymbolicLink()) {
                const existingTarget = await readlink(linkPath);
                if (resolve(dirname(linkPath), existingTarget) === resolvedTarget) {
                    return true;
                }
                await rm(linkPath, { force: true });
            } else {
                await rm(linkPath, { recursive: true, force: true });
            }
        } catch (err: unknown) {
            if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOOP') {
                await rm(linkPath, { force: true }).catch(() => {});
            }
        }

        const linkDir = dirname(linkPath);
        await mkdir(linkDir, { recursive: true });

        const realLinkDir = await resolveParentSymlinks(linkDir);
        const relativePath = relative(realLinkDir, resolvedTarget);
        const symlinkType = platform() === 'win32' ? 'junction' : undefined;
        const symlinkTarget = symlinkType === 'junction' ? resolvedTarget : relativePath;

        await symlink(symlinkTarget, linkPath, symlinkType);
        return true;
    } catch {
        return false;
    }
}

/**
 * Recursively copy directory contents with path security checks.
 */
export async function copyDir(src: string, dest: string): Promise<void> {
    const sourceRootStats = await lstat(src);
    if (sourceRootStats.isSymbolicLink()) {
        throw new Error(`Refusing to copy symbolic link: ${src}`);
    }
    if (!sourceRootStats.isDirectory()) {
        throw new Error(`Refusing to copy non-directory source: ${src}`);
    }

    await mkdir(dest, { recursive: true });
    const entries = await readdir(src, { withFileTypes: true });

    // C5/R5: settle every sibling entry before failing. `Promise.all` left earlier
    // rejections racing against sibling copies still in flight — a caller rolling back
    // the destination could race a writer still mid-copy. Same failure, deterministic
    // teardown: every child has finished or failed before the first error is thrown.
    const results = await Promise.allSettled(
        entries.map(async (entry) => {
            if (EXCLUDE_FILES.has(entry.name) || (entry.isDirectory() && EXCLUDE_DIRS.has(entry.name))) {
                return;
            }

            const srcPath = join(src, entry.name);
            const destPath = join(dest, entry.name);

            if (!isPathSafe(dest, destPath)) {
                throw new Error(`Path traversal detected during copy: ${entry.name}`);
            }

            const sourceStats = await lstat(srcPath);
            if (sourceStats.isSymbolicLink()) {
                throw new Error(`Refusing to copy symbolic link: ${srcPath}`);
            }

            if (sourceStats.isDirectory()) {
                await copyDir(srcPath, destPath);
            } else if (sourceStats.isFile()) {
                const sourceFile = await open(srcPath, constants.O_RDONLY | constants.O_NOFOLLOW);
                try {
                    const content = await sourceFile.readFile();
                    await writeFile(destPath, content);
                    await chmod(destPath, sourceStats.mode & 0o777);
                } finally {
                    await sourceFile.close();
                }
            } else {
                throw new Error(`Refusing to copy special file: ${srcPath}`);
            }
        }),
    );
    const failed = results.find((r) => r.status === 'rejected');
    if (failed && failed.status === 'rejected') {
        throw failed.reason;
    }
    await chmod(dest, sourceRootStats.mode & 0o777);
}

/**
 * Write a BlobSkill snapshot (in-memory files array) to a destination directory.
 */
export async function writeBlobSkill(skill: BlobSkill, destDir: string): Promise<void> {
    await mkdir(destDir, { recursive: true });
    for (const file of skill.files) {
        const targetPath = join(destDir, file.path);
        if (!isPathSafe(destDir, targetPath)) {
            throw new Error(`Invalid file path in BlobSkill: ${file.path}`);
        }
        await mkdir(dirname(targetPath), { recursive: true });
        await writeFile(targetPath, file.contents, 'utf-8');
    }
}

/** Result of installing a skill to the canonical location. */
export interface CanonicalInstallResult {
    success: boolean;
    canonicalPath: string;
    skillName: string;
    skipped?: boolean;
    error?: string;
}

/** Lifecycle phase of a durable filesystem transaction journal. */
export type TransactionPhase = 'prepared' | 'applied' | 'committed' | 'recovery-required';

/** Root ownership domain for a planned transaction path. */
export type TransactionRootKind = 'scope' | 'home';

/** Source identity recorded in a durable transaction journal. */
export interface TransactionSourceIdentity {
    plugin: string;
    channel: 'bundled' | 'marketplace';
    upstreamVersion: string;
    upstreamCanonicalHash?: string;
    marketplaceLocator?: string;
    resolvedRef?: string;
}

/** One planned rooted path entry in a durable transaction journal. */
export interface TransactionPlannedEntry {
    /** Normalized absolute path (resolved against its owning root). */
    path: string;
    /** Whether the path belongs under the install scope root or user home root. */
    rootKind: TransactionRootKind;
    /** Slash-normalized path relative to the owning root. */
    relativePath: string;
    /** Targets that own or share this path in this commit unit. */
    targets: string[];
    /** Planned local mutation kind. */
    operation: 'write' | 'remove' | 'receipt';
    /** Whether the planned entry covers a whole directory subtree rather than a single file. */
    entryKind: 'file' | 'directory';
    /** Whether the path existed before mutation began. */
    priorExists: boolean;
    /** Pre-mutation filesystem entry kind. */
    priorKind: 'file' | 'directory' | 'absent';
    /** SHA-256 of pre-mutation file bytes or structured directory hash, else null. */
    priorHash: string | null;
    /** SHA-256 of intended or applied post-mutation bytes/tree, else null when absent/unknown. */
    intendedHash: string | null;
    /** Exact backup path holding the preimage while uncommitted, else null. */
    backupPath: string | null;
}

/** Status of an external native host CLI dispatch (not locally rollbackable). */
export type NativeDispatchStatus = 'attempted' | 'completed' | 'failed' | 'unknown';

/** Durable record of an external native host CLI side effect. */
export interface NativeDispatchRecord {
    target: string;
    status: NativeDispatchStatus;
    attemptedAt: string;
    completedAt?: string;
    error?: string;
    observableRoot?: TransactionRootKind;
    observableFiles?: Record<string, string>;
    reconciled?: boolean;
}

/** Exact path failure recorded when rollback or recovery cannot safely restore an entry. */
export interface TransactionRollbackFailure {
    path: string;
    backupPath: string | null;
    reason: string;
}

/** Schema-v1 durable journal written under `<scope>/.superskill/transactions/<runId>.json`. */
export interface TransactionJournalV1 {
    schemaVersion: 1;
    runId: string;
    source: TransactionSourceIdentity;
    targets: string[];
    roots: {
        scopeRoot: string;
        homeRoot?: string;
    };
    plannedPaths: TransactionPlannedEntry[];
    nativeDispatches: NativeDispatchRecord[];
    phase: TransactionPhase;
    createdAt: string;
    updatedAt: string;
    error?: string;
    rollbackErrors?: TransactionRollbackFailure[];
}

/** Options enabling durable journaling and preimage recovery on {@link FilesystemTransaction}. */
export interface FilesystemTransactionJournalOptions {
    /** Directory where `<runId>.json` lives (`<scopeRoot>/.superskill/transactions`). */
    transactionsDir: string;
    /** Optional deterministic run id (defaults to random UUID). */
    runId?: string;
    /** Source plugin identity recorded in the journal. */
    source: TransactionSourceIdentity;
    /** Targets participating in this commit unit. */
    targets: readonly string[];
    /** Scope root path for `rootKind: 'scope'` entries. */
    scopeRoot: string;
    /** Optional user home root path for `rootKind: 'home'` entries. */
    homeRoot?: string;
    /** Injectable clock returning ISO-8601 UTC strings. */
    nowIso?: () => string;
}

/** Input to {@link FilesystemTransaction.planPath} describing one planned local path. */
export interface PlanTransactionPathInput {
    path: string;
    rootKind: TransactionRootKind;
    targets: readonly string[];
    operation: 'write' | 'remove' | 'receipt';
    /** Whether this planned entry manages a directory subtree (default `'file'`). */
    entryKind?: 'file' | 'directory';
    /** Optional precomputed intended SHA-256 hash when known before mutation. */
    intendedHash?: string | null;
}

/** Outcome of rolling back a durable {@link FilesystemTransaction}. */
export interface DurableRollbackResult {
    restoredPaths: string[];
    failedPaths: TransactionRollbackFailure[];
    retainedJournalPath?: string;
    nativeDispatches: NativeDispatchRecord[];
}

/** Outcome of inspecting and recovering pending journals before a retry install. */
export interface PendingTransactionRecoveryResult {
    /** Journal files that were safely recovered or finalized and removed. */
    recoveredJournals: string[];
    /** Prior completed native dispatches verified on disk for the same source identity. */
    reconciledNativeDispatches: Map<string, NativeDispatchRecord>;
    /** Pending journal files kept until their reconciled targets commit. */
    supersededJournalPaths: string[];
    /** Reconciled target names each superseded journal path waits on before deletion. */
    supersededJournalTargets: Map<string, string[]>;
}

/** Validated rooted path result from {@link assertSafeRootedPath}. */
export interface SafeRootedPath {
    realRoot: string;
    normalizedPath: string;
    relativePath: string;
}

interface EntryState {
    exists: boolean;
    kind: 'file' | 'directory' | 'absent';
    hash: string | null;
}

interface FilesystemMutation {
    destination: string;
    backupPath?: string;
}

function isMissingPathError(error: unknown): boolean {
    return (
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: unknown }).code === 'ENOENT'
    );
}

/** Return the transactions journal directory under a scope root. */
export function installTransactionsDir(scopeRoot: string): string {
    return join(resolve(scopeRoot), '.superskill', 'transactions');
}

/** Return the journal path for one transaction run id under a scope root. */
export function transactionJournalPath(scopeRoot: string, runId: string): string {
    if (!runId || runId.includes('/') || runId.includes('\\') || runId.includes('..') || runId.includes('\0')) {
        throw new Error(`Invalid transaction runId: '${runId}'`);
    }
    return join(installTransactionsDir(scopeRoot), `${runId}.json`);
}

function canonicalizeRootDir(rootPath: string): string {
    const resolved = resolve(rootPath);
    if (existsSync(resolved)) {
        const st = statSync(resolved);
        if (!st.isDirectory()) {
            throw new Error(`Transaction root is not a directory: ${resolved}`);
        }
        return realpathSync(resolved);
    }
    // Walk up to the deepest existing ancestor so a non-existent root under a symlinked
    // parent (e.g. macOS /tmp -> /private/tmp) canonicalizes identically before and after
    // prepare() creates the directory.
    const trailing: string[] = [];
    let cursor = resolved;
    while (!existsSync(cursor)) {
        trailing.unshift(basename(cursor));
        const parent = dirname(cursor);
        if (parent === cursor) return resolved;
        cursor = parent;
    }
    const st = statSync(cursor);
    if (!st.isDirectory()) {
        throw new Error(`Transaction root ancestor is not a directory: ${cursor}`);
    }
    return join(realpathSync(cursor), ...trailing);
}

/**
 * Normalize a candidate path against its owning root (`scope` or `home`), enforce lexical
 * containment, and refuse any symlink or special-file escape at any existing segment below
 * the root.
 */
export function assertSafeRootedPath(
    rootPath: string,
    candidatePath: string,
    rootKind: TransactionRootKind,
): SafeRootedPath {
    const resolvedRoot = resolve(rootPath);
    const realRoot = canonicalizeRootDir(resolvedRoot);
    const resolvedCandidate = resolve(candidatePath);

    let rel: string | undefined;
    if (isLexicallyContained(resolvedRoot, resolvedCandidate) && resolvedCandidate !== resolvedRoot) {
        rel = relative(resolvedRoot, resolvedCandidate);
    } else if (isLexicallyContained(realRoot, resolvedCandidate) && resolvedCandidate !== realRoot) {
        rel = relative(realRoot, resolvedCandidate);
    } else {
        // Handle symlinked ancestor prefixes at or above root (e.g. macOS /tmp -> /private/tmp
        // or a symlinked HOME_DIR, including before a new scopeRoot exists) without ever
        // following symlinks below realRoot.
        let cursor = dirname(resolvedCandidate);
        while (true) {
            if (existsSync(cursor)) {
                try {
                    const realCursor = realpathSync(cursor);
                    if (realCursor === realRoot) {
                        rel = relative(cursor, resolvedCandidate);
                        break;
                    }
                    if (isLexicallyContained(realCursor, realRoot)) {
                        const canonicalCandidate = join(realCursor, relative(cursor, resolvedCandidate));
                        if (isLexicallyContained(realRoot, canonicalCandidate) && canonicalCandidate !== realRoot) {
                            rel = relative(realRoot, canonicalCandidate);
                            break;
                        }
                    }
                } catch {
                    // Unresolvable ancestor — reject below.
                }
            }
            const parent = dirname(cursor);
            if (parent === cursor) break;
            cursor = parent;
        }
    }
    if (!rel) {
        throw new Error(`Refusing path outside ${rootKind} root (${resolvedRoot}): ${candidatePath}`);
    }

    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
        throw new Error(`Refusing invalid relative path inside ${rootKind} root: ${candidatePath}`);
    }
    const segments = rel.split(sep).filter((segment) => segment.length > 0);
    if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
        throw new Error(`Refusing traversal path inside ${rootKind} root: ${candidatePath}`);
    }

    const normalizedPath = join(realRoot, ...segments);
    let cursor = realRoot;
    for (let i = 0; i < segments.length; i++) {
        cursor = join(cursor, segments[i] as string);
        let st: ReturnType<typeof lstatSync>;
        try {
            st = lstatSync(cursor);
        } catch (error) {
            if (isMissingPathError(error)) break;
            throw error;
        }
        const isLeaf = i === segments.length - 1;
        if (st.isSymbolicLink()) {
            // Allow symlinked top-level tool config directories (e.g. ~/.claude, ~/.agents, ~/.config/opencode
            // managed by dotfiles tools) when they resolve to an existing directory, while still refusing
            // symlinks at any nested managed path or leaf.
            const isTopLevelToolDir = !isLeaf && (i === 0 || (i === 1 && segments[0] === '.config'));
            let targetIsDir = false;
            if (isTopLevelToolDir) {
                try {
                    targetIsDir = statSync(cursor).isDirectory();
                } catch {
                    targetIsDir = false;
                }
            }
            if (!targetIsDir) {
                throw new Error(`Refusing symlink escape inside ${rootKind} root: ${cursor}`);
            }
            continue;
        }
        if (!isLeaf && !st.isDirectory()) {
            throw new Error(`Refusing non-directory ancestor inside ${rootKind} root: ${cursor}`);
        }
        if (isLeaf && !st.isFile() && !st.isDirectory()) {
            throw new Error(`Refusing special file inside ${rootKind} root: ${cursor}`);
        }
    }

    return {
        realRoot,
        normalizedPath,
        relativePath: segments.join('/'),
    };
}

function collectSafeDirectoryEntries(
    baseDir: string,
    currentDir: string,
    acc: Array<{ path: string; contents: Buffer }>,
): void {
    for (const name of readdirSync(currentDir).sort()) {
        const full = join(currentDir, name);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) {
            throw new Error(`Refusing symlink inside managed directory: ${full}`);
        }
        if (st.isDirectory()) {
            collectSafeDirectoryEntries(baseDir, full, acc);
        } else if (st.isFile()) {
            const rel = relative(baseDir, full).split(sep).join('/');
            acc.push({ path: rel, contents: readFileSync(full) });
        } else {
            throw new Error(`Refusing special file inside managed directory: ${full}`);
        }
    }
}

function hashExistingPathSync(absPath: string): EntryState {
    let st: ReturnType<typeof lstatSync>;
    try {
        st = lstatSync(absPath);
    } catch (error) {
        if (isMissingPathError(error)) {
            return { exists: false, kind: 'absent', hash: null };
        }
        throw error;
    }
    if (st.isSymbolicLink()) {
        throw new Error(`Refusing symlink path: ${absPath}`);
    }
    if (st.isFile()) {
        return { exists: true, kind: 'file', hash: computeContentHash(readFileSync(absPath)) };
    }
    if (st.isDirectory()) {
        const entries: Array<{ path: string; contents: Buffer }> = [];
        collectSafeDirectoryEntries(absPath, absPath, entries);
        return { exists: true, kind: 'directory', hash: computeStructuredContentHash(entries) };
    }
    throw new Error(`Refusing special file path: ${absPath}`);
}

function copyTreeToBackupSync(src: string, dest: string): void {
    const st = lstatSync(src);
    if (st.isSymbolicLink()) {
        throw new Error(`Refusing to back up symlink: ${src}`);
    }
    if (st.isFile()) {
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(src, dest);
        chmodSync(dest, st.mode & 0o777);
        return;
    }
    if (st.isDirectory()) {
        mkdirSync(dest, { recursive: true });
        for (const name of readdirSync(src).sort()) {
            copyTreeToBackupSync(join(src, name), join(dest, name));
        }
        chmodSync(dest, st.mode & 0o777);
        return;
    }
    throw new Error(`Refusing to back up special file: ${src}`);
}

function writeJournalAtomicSync(journalPath: string, journal: TransactionJournalV1): void {
    const dir = dirname(journalPath);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.${basename(journalPath)}.${randomUUID()}.tmp`);
    try {
        writeFileSync(tmp, `${JSON.stringify(journal, null, 2)}\n`, 'utf-8');
        renameSync(tmp, journalPath);
    } finally {
        if (existsSync(tmp)) rmSync(tmp, { force: true });
    }
}

function collectMissingAncestors(realRoot: string, normalizedPath: string): string[] {
    const missing: string[] = [];
    let cursor = dirname(normalizedPath);
    while (cursor !== realRoot && cursor.startsWith(`${realRoot}${sep}`)) {
        if (!existsSync(cursor)) missing.push(cursor);
        const parent = dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
    }
    return missing;
}

function pruneEmptyDirsSync(dirs: readonly string[]): void {
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
        if (!existsSync(dir)) continue;
        try {
            if (readdirSync(dir).length === 0) rmdirSync(dir);
        } catch {
            // Leave non-empty or concurrently modified directories untouched.
        }
    }
}

function isValidPhase(value: unknown): value is TransactionPhase {
    return value === 'prepared' || value === 'applied' || value === 'committed' || value === 'recovery-required';
}

function isValidNativeStatus(value: unknown): value is NativeDispatchStatus {
    return value === 'attempted' || value === 'completed' || value === 'failed' || value === 'unknown';
}

/**
 * Read and validate a schema-v1 durable transaction journal from disk.
 * Throws an actionable error naming the path when unreadable, malformed, or schema-invalid.
 */
export function readTransactionJournal(journalPath: string): TransactionJournalV1 {
    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(journalPath, 'utf-8')) as unknown;
    } catch (error) {
        throw new Error(
            `Transaction journal is unreadable or corrupt (${journalPath}): ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`Transaction journal has invalid top-level shape: ${journalPath}`);
    }
    const rec = raw as Record<string, unknown>;
    if (rec.schemaVersion !== 1) {
        throw new Error(`Transaction journal has unsupported schemaVersion: ${journalPath}`);
    }
    if (typeof rec.runId !== 'string' || rec.runId.length === 0) {
        throw new Error(`Transaction journal missing runId: ${journalPath}`);
    }
    if (!isValidPhase(rec.phase)) {
        throw new Error(`Transaction journal has invalid phase: ${journalPath}`);
    }
    const source = rec.source as Record<string, unknown> | undefined;
    if (
        !source ||
        typeof source !== 'object' ||
        typeof source.plugin !== 'string' ||
        (source.channel !== 'bundled' && source.channel !== 'marketplace') ||
        typeof source.upstreamVersion !== 'string'
    ) {
        throw new Error(`Transaction journal has invalid source identity: ${journalPath}`);
    }
    const roots = rec.roots as Record<string, unknown> | undefined;
    if (!roots || typeof roots !== 'object' || typeof roots.scopeRoot !== 'string') {
        throw new Error(`Transaction journal has invalid roots: ${journalPath}`);
    }
    if (!Array.isArray(rec.targets) || !Array.isArray(rec.plannedPaths) || !Array.isArray(rec.nativeDispatches)) {
        throw new Error(`Transaction journal missing targets, plannedPaths, or nativeDispatches: ${journalPath}`);
    }
    for (const entry of rec.plannedPaths as Array<Record<string, unknown>>) {
        if (
            !entry ||
            typeof entry !== 'object' ||
            typeof entry.path !== 'string' ||
            (entry.rootKind !== 'scope' && entry.rootKind !== 'home') ||
            typeof entry.relativePath !== 'string' ||
            typeof entry.priorExists !== 'boolean'
        ) {
            throw new Error(`Transaction journal contains malformed plannedPaths entry: ${journalPath}`);
        }
    }
    for (const dispatch of rec.nativeDispatches as Array<Record<string, unknown>>) {
        if (
            !dispatch ||
            typeof dispatch !== 'object' ||
            typeof dispatch.target !== 'string' ||
            !isValidNativeStatus(dispatch.status)
        ) {
            throw new Error(`Transaction journal contains malformed nativeDispatches entry: ${journalPath}`);
        }
    }
    return raw as TransactionJournalV1;
}

/** List all schema-v1 durable transaction journals currently stored under `<scopeRoot>/.superskill/transactions`. */
export function listTransactionJournals(scopeRoot: string): Array<{ path: string; journal: TransactionJournalV1 }> {
    const dir = installTransactionsDir(scopeRoot);
    if (!existsSync(dir)) return [];
    assertSafeRootedPath(scopeRoot, dir, 'scope');
    const results: Array<{ path: string; journal: TransactionJournalV1 }> = [];
    for (const entry of readdirSync(dir).sort()) {
        if (!entry.endsWith('.json') || entry.startsWith('.')) continue;
        const full = join(dir, entry);
        let st: ReturnType<typeof lstatSync>;
        try {
            st = lstatSync(full);
        } catch {
            continue;
        }
        if (!st.isFile()) continue;
        results.push({ path: full, journal: readTransactionJournal(full) });
    }
    return results.sort((a, b) => a.journal.createdAt.localeCompare(b.journal.createdAt));
}

function sourceIdentityMatches(a: TransactionSourceIdentity, b: TransactionSourceIdentity): boolean {
    return (
        a.plugin === b.plugin &&
        a.channel === b.channel &&
        a.upstreamVersion === b.upstreamVersion &&
        (a.upstreamCanonicalHash ?? '') === (b.upstreamCanonicalHash ?? '') &&
        (a.resolvedRef ?? '') === (b.resolvedRef ?? '')
    );
}

function resolveRootForKind(roots: { scopeRoot: string; homeRoot?: string }, rootKind: TransactionRootKind): string {
    if (rootKind === 'home') {
        if (!roots.homeRoot) {
            throw new Error('Transaction references home root but no homeRoot was recorded');
        }
        return roots.homeRoot;
    }
    return roots.scopeRoot;
}

function verifyObservedNativeFiles(
    roots: { scopeRoot: string; homeRoot?: string },
    dispatch: NativeDispatchRecord,
): { ok: boolean; mismatchPath?: string; reason?: string } {
    const files = dispatch.observableFiles;
    if (!files || Object.keys(files).length === 0 || !dispatch.observableRoot) {
        return { ok: false, reason: 'no observable native receipt files were recorded' };
    }
    const baseRoot = resolveRootForKind(roots, dispatch.observableRoot);
    for (const [rel, expectedHash] of Object.entries(files)) {
        const candidate = join(baseRoot, ...rel.split('/'));
        try {
            const safe = assertSafeRootedPath(baseRoot, candidate, dispatch.observableRoot);
            const state = hashExistingPathSync(safe.normalizedPath);
            if (!state.exists || state.kind !== 'file') {
                return { ok: false, mismatchPath: safe.normalizedPath, reason: 'recorded native file is missing' };
            }
            if (state.hash !== expectedHash) {
                return {
                    ok: false,
                    mismatchPath: safe.normalizedPath,
                    reason: 'recorded native file hash changed since dispatch',
                };
            }
        } catch (error) {
            return {
                ok: false,
                mismatchPath: candidate,
                reason: error instanceof Error ? error.message : String(error),
            };
        }
    }
    return { ok: true };
}

function restoreSingleEntry(
    roots: { scopeRoot: string; homeRoot?: string },
    entry: TransactionPlannedEntry,
    allowUnverifiedInProcessWrite: boolean,
    missingAncestors: readonly string[] = [],
): { restored: boolean; failure?: TransactionRollbackFailure } {
    const rootPath = resolveRootForKind(roots, entry.rootKind);
    let safe: SafeRootedPath;
    try {
        safe = assertSafeRootedPath(rootPath, entry.path, entry.rootKind);
    } catch (error) {
        return {
            restored: false,
            failure: {
                path: entry.path,
                backupPath: entry.backupPath,
                reason: error instanceof Error ? error.message : String(error),
            },
        };
    }

    let live: EntryState;
    try {
        live = hashExistingPathSync(safe.normalizedPath);
    } catch (error) {
        return {
            restored: false,
            failure: {
                path: safe.normalizedPath,
                backupPath: entry.backupPath,
                reason: error instanceof Error ? error.message : String(error),
            },
        };
    }

    // Already equal to preimage: nothing to restore on disk; clean up backup if present.
    if (live.exists === entry.priorExists && live.kind === entry.priorKind && live.hash === entry.priorHash) {
        if (entry.backupPath && existsSync(entry.backupPath)) {
            rmSync(entry.backupPath, { recursive: true, force: true });
        }
        entry.backupPath = null;
        return { restored: false };
    }

    const matchesIntended =
        (entry.intendedHash !== null && live.exists && live.hash === entry.intendedHash) ||
        (entry.operation === 'remove' && entry.priorExists && !live.exists && entry.intendedHash === null);
    const isReceiptEntry = entry.operation === 'receipt';
    const canRestore =
        matchesIntended || (allowUnverifiedInProcessWrite && (entry.intendedHash === null || isReceiptEntry));

    if (!canRestore) {
        return {
            restored: false,
            failure: {
                path: safe.normalizedPath,
                backupPath: entry.backupPath,
                reason:
                    entry.intendedHash === null
                        ? 'Live path differs from preimage and intended hash is uncertain; refusing overwrite'
                        : 'Live path was independently modified after write; refusing rollback',
            },
        };
    }

    if (!entry.priorExists) {
        try {
            rmSync(safe.normalizedPath, { recursive: true, force: true });
            pruneEmptyDirsSync(missingAncestors);
            return { restored: true };
        } catch (error) {
            return {
                restored: false,
                failure: {
                    path: safe.normalizedPath,
                    backupPath: entry.backupPath,
                    reason: error instanceof Error ? error.message : String(error),
                },
            };
        }
    }

    if (!entry.backupPath || !existsSync(entry.backupPath)) {
        return {
            restored: false,
            failure: {
                path: safe.normalizedPath,
                backupPath: entry.backupPath,
                reason: 'Preimage backup is missing; refusing rollback',
            },
        };
    }

    try {
        const backupState = hashExistingPathSync(entry.backupPath);
        if (!backupState.exists || backupState.kind !== entry.priorKind || backupState.hash !== entry.priorHash) {
            return {
                restored: false,
                failure: {
                    path: safe.normalizedPath,
                    backupPath: entry.backupPath,
                    reason: 'Preimage backup hash mismatch; refusing rollback',
                },
            };
        }
        mkdirSync(dirname(safe.normalizedPath), { recursive: true });
        if (live.exists && (entry.priorKind === 'directory' || live.kind === 'directory')) {
            rmSync(safe.normalizedPath, { recursive: true, force: true });
        }
        renameSync(entry.backupPath, safe.normalizedPath);
        entry.backupPath = null;
        return { restored: true };
    } catch (error) {
        return {
            restored: false,
            failure: {
                path: safe.normalizedPath,
                backupPath: entry.backupPath,
                reason: error instanceof Error ? error.message : String(error),
            },
        };
    }
}

function cleanupBackupDirIfEmpty(rootPath: string, runId: string): void {
    const dir = join(installTransactionsDir(rootPath), `${runId}.backups`);
    if (!existsSync(dir)) return;
    try {
        if (readdirSync(dir).length === 0) rmdirSync(dir);
    } catch {
        // Retain non-empty backup dir whenever any failed backup remains.
    }
}

function cleanupTransactionsDirIfEmpty(scopeRoot: string): void {
    const dir = installTransactionsDir(scopeRoot);
    if (!existsSync(dir)) return;
    try {
        if (readdirSync(dir).length === 0) rmdirSync(dir);
    } catch {
        // Non-empty transactions directory stays intact.
    }
}

/**
 * Inspect pending transaction journals under `<scopeRoot>/.superskill/transactions` before
 * starting a new install or retry.
 *
 * - Cleans up journals that already reached `committed` before a crash.
 * - Safely restores uncommitted `prepared`/`applied` entries whose live bytes match recorded
 *   `intendedHash`, or refuses uncertain / independently modified paths while retaining backups
 *   and marking `recovery-required`.
 * - Refuses automatic re-run when a prior native dispatch is in `unknown` or interrupted
 *   `attempted` state.
 * - Reconciles a prior `completed` native dispatch for the same source identity when its
 *   observable native receipt files still match recorded hashes on disk.
 */
export function recoverPendingTransactions(args: {
    scopeRoot: string;
    homeRoot?: string;
    plugin: string;
    targets: readonly string[];
    plannedPaths?: ReadonlySet<string>;
    source: TransactionSourceIdentity;
    nowIso?: () => string;
}): PendingTransactionRecoveryResult {
    const now = args.nowIso ?? (() => new Date().toISOString());
    const journals = listTransactionJournals(args.scopeRoot);
    const targetSet = new Set(args.targets);
    const recoveredJournals: string[] = [];
    const reconciledNativeDispatches = new Map<string, NativeDispatchRecord>();
    const supersededJournalPaths: string[] = [];
    const supersededJournalTargets = new Map<string, string[]>();

    for (const { path: journalPath, journal } of journals) {
        const samePlugin = journal.source.plugin === args.plugin;
        const overlappingTarget = journal.targets.some((t) => targetSet.has(t));
        const overlappingPath =
            args.plannedPaths !== undefined && journal.plannedPaths.some((p) => args.plannedPaths?.has(p.path));
        if (!samePlugin && !overlappingPath) continue;
        if (samePlugin && !overlappingTarget && !overlappingPath && journal.phase !== 'committed') continue;

        // A persisted journal is input, not authority to delete or restore arbitrary paths.
        if (
            canonicalizeRootDir(journal.roots.scopeRoot) !== canonicalizeRootDir(args.scopeRoot) ||
            (journal.roots.homeRoot !== undefined &&
                (args.homeRoot === undefined ||
                    canonicalizeRootDir(journal.roots.homeRoot) !== canonicalizeRootDir(args.homeRoot))) ||
            basename(transactionJournalPath(args.scopeRoot, journal.runId)) !== basename(journalPath)
        ) {
            throw new Error(`Transaction journal root or run identity mismatch: ${journalPath}`);
        }
        const effectiveRoots = {
            scopeRoot: canonicalizeRootDir(args.scopeRoot),
            homeRoot: args.homeRoot === undefined ? undefined : canonicalizeRootDir(args.homeRoot),
        };
        for (const entry of journal.plannedPaths) {
            const root = resolveRootForKind(effectiveRoots, entry.rootKind);
            const safe = assertSafeRootedPath(root, entry.path, entry.rootKind);
            if (safe.relativePath !== entry.relativePath) {
                throw new Error(`Transaction journal path identity mismatch: ${entry.path}`);
            }
            if (entry.backupPath !== null) {
                const backup = assertSafeRootedPath(root, entry.backupPath, entry.rootKind);
                const backupDir = join(installTransactionsDir(root), `${journal.runId}.backups`);
                if (dirname(backup.normalizedPath) !== backupDir) {
                    throw new Error(
                        `Transaction journal backup outside its transaction directory: ${entry.backupPath}`,
                    );
                }
            }
        }

        if (journal.phase === 'committed') {
            for (const entry of journal.plannedPaths) {
                if (entry.backupPath && existsSync(entry.backupPath)) {
                    rmSync(entry.backupPath, { recursive: true, force: true });
                }
            }
            cleanupBackupDirIfEmpty(journal.roots.scopeRoot, journal.runId);
            if (journal.roots.homeRoot) cleanupBackupDirIfEmpty(journal.roots.homeRoot, journal.runId);
            rmSync(journalPath, { force: true });
            recoveredJournals.push(journalPath);
            continue;
        }

        const conflicts: TransactionRollbackFailure[] = [];
        for (const entry of [...journal.plannedPaths].reverse()) {
            const outcome = restoreSingleEntry(effectiveRoots, entry, false);
            if (outcome.failure) conflicts.push(outcome.failure);
        }

        if (conflicts.length > 0) {
            journal.phase = 'recovery-required';
            journal.updatedAt = now();
            journal.rollbackErrors = conflicts;
            writeJournalAtomicSync(journalPath, journal);
            const detail = conflicts
                .map((c) => `${c.path} (${c.reason}${c.backupPath ? `; backup: ${c.backupPath}` : ''})`)
                .join('; ');
            throw new Error(`Pending install transaction requires manual recovery (${journalPath}): ${detail}`);
        }

        cleanupBackupDirIfEmpty(effectiveRoots.scopeRoot, journal.runId);
        if (effectiveRoots.homeRoot) cleanupBackupDirIfEmpty(effectiveRoots.homeRoot, journal.runId);

        const reconciledTargetsForJournal: string[] = [];
        for (const dispatch of journal.nativeDispatches) {
            if (dispatch.status === 'unknown' || dispatch.status === 'attempted') {
                dispatch.status = 'unknown';
                dispatch.error ??= 'External native dispatch state is unknown after an incomplete run';
                journal.phase = 'recovery-required';
                journal.updatedAt = now();
                writeJournalAtomicSync(journalPath, journal);
                throw new Error(
                    `Pending install transaction (${journalPath}) recorded unknown native dispatch state for target ` +
                        `'${dispatch.target}' (${dispatch.error}). Inspect host state and clear the journal before retrying.`,
                );
            }
            if (dispatch.status === 'completed' && targetSet.has(dispatch.target)) {
                if (sourceIdentityMatches(journal.source, args.source)) {
                    const check = verifyObservedNativeFiles(effectiveRoots, dispatch);
                    if (!check.ok) {
                        journal.phase = 'recovery-required';
                        journal.updatedAt = now();
                        writeJournalAtomicSync(journalPath, journal);
                        throw new Error(
                            `Cannot reconcile completed native dispatch for target '${dispatch.target}' from journal ` +
                                `${journalPath}: ${check.reason}${check.mismatchPath ? ` (${check.mismatchPath})` : ''}`,
                        );
                    }
                    reconciledNativeDispatches.set(dispatch.target, { ...dispatch, reconciled: true });
                    if (!reconciledTargetsForJournal.includes(dispatch.target)) {
                        reconciledTargetsForJournal.push(dispatch.target);
                    }
                }
            }
        }

        if (reconciledTargetsForJournal.length > 0) {
            supersededJournalPaths.push(journalPath);
            supersededJournalTargets.set(journalPath, reconciledTargetsForJournal);
        } else {
            rmSync(journalPath, { force: true });
            recoveredJournals.push(journalPath);
        }
    }

    cleanupTransactionsDirIfEmpty(args.scopeRoot);
    return { recoveredJournals, reconciledNativeDispatches, supersededJournalPaths, supersededJournalTargets };
}

/**
 * Reversible same-parent filesystem mutations used to keep canonical and target trees
 * recoverable until their lock-file update commits. Optionally supports a durable
 * preimage/recovery journal under `<scope>/.superskill/transactions/<runId>.json`.
 */
export class FilesystemTransaction {
    private readonly mutations: FilesystemMutation[] = [];
    private readonly destinations = new Set<string>();
    private readonly nowIso: () => string;
    private readonly plannedIndex = new Map<string, TransactionPlannedEntry>();
    private readonly missingAncestorsByPath = new Map<string, string[]>();
    private durableJournal?: TransactionJournalV1;
    private durableJournalPath?: string;

    constructor(journalOptions?: FilesystemTransactionJournalOptions) {
        this.nowIso = journalOptions?.nowIso ?? (() => new Date().toISOString());
        if (journalOptions) {
            const runId = journalOptions.runId ?? randomUUID();
            const now = this.nowIso();
            const scopeRoot = canonicalizeRootDir(journalOptions.scopeRoot);
            const homeRoot = journalOptions.homeRoot ? canonicalizeRootDir(journalOptions.homeRoot) : undefined;
            this.durableJournalPath = join(resolve(journalOptions.transactionsDir), `${runId}.json`);
            this.durableJournal = {
                schemaVersion: 1,
                runId,
                source: { ...journalOptions.source },
                targets: [...journalOptions.targets],
                roots: {
                    scopeRoot,
                    ...(homeRoot !== undefined ? { homeRoot } : {}),
                },
                plannedPaths: [],
                nativeDispatches: [],
                phase: 'prepared',
                createdAt: now,
                updatedAt: now,
            };
        }
    }

    /** Run id for a durable journaled transaction, else undefined. */
    get runId(): string | undefined {
        return this.durableJournal?.runId;
    }

    /** On-disk journal file path for a durable transaction, else undefined. */
    get journalPath(): string | undefined {
        return this.durableJournalPath;
    }

    /** Current in-memory journal snapshot for a durable transaction, else undefined. */
    get journal(): TransactionJournalV1 | undefined {
        return this.durableJournal;
    }

    private requireJournal(): { journal: TransactionJournalV1; journalPath: string } {
        if (!this.durableJournal || !this.durableJournalPath) {
            throw new Error('FilesystemTransaction was not initialized with durable journal options');
        }
        return { journal: this.durableJournal, journalPath: this.durableJournalPath };
    }

    /**
     * Validate and register a planned rooted local path, capturing its live preimage hash
     * before any mutation runs. Refuses paths escaping their root or traversing symlinks/special files.
     */
    planPath(input: PlanTransactionPathInput): TransactionPlannedEntry {
        const { journal } = this.requireJournal();
        const rootPath = resolveRootForKind(journal.roots, input.rootKind);
        const safe = assertSafeRootedPath(rootPath, input.path, input.rootKind);
        const existing = this.plannedIndex.get(safe.normalizedPath);
        if (existing) {
            for (const target of input.targets) {
                if (!existing.targets.includes(target)) existing.targets.push(target);
            }
            if (input.entryKind === 'directory') existing.entryKind = 'directory';
            if (existing.operation === 'remove' && input.operation === 'write') existing.operation = 'write';
            if (input.intendedHash !== undefined) existing.intendedHash = input.intendedHash;
            return existing;
        }

        const state = hashExistingPathSync(safe.normalizedPath);
        const entry: TransactionPlannedEntry = {
            path: safe.normalizedPath,
            rootKind: input.rootKind,
            relativePath: safe.relativePath,
            targets: [...new Set(input.targets)],
            operation: input.operation,
            entryKind: input.entryKind ?? (state.kind === 'directory' ? 'directory' : 'file'),
            priorExists: state.exists,
            priorKind: state.kind,
            priorHash: state.hash,
            intendedHash: input.intendedHash ?? null,
            backupPath: null,
        };
        if (!state.exists) {
            this.missingAncestorsByPath.set(
                safe.normalizedPath,
                collectMissingAncestors(safe.realRoot, safe.normalizedPath),
            );
        }
        this.plannedIndex.set(safe.normalizedPath, entry);
        journal.plannedPaths.push(entry);
        return entry;
    }

    /** Coalesce planned file entries that are descendants of a planned directory entry. */
    private coalescePlannedDirectories(): void {
        const { journal } = this.requireJournal();
        const dirEntries = journal.plannedPaths.filter((entry) => entry.entryKind === 'directory');
        if (dirEntries.length === 0) return;

        const kept: TransactionPlannedEntry[] = [];
        for (const entry of journal.plannedPaths) {
            const parentDir = dirEntries.find(
                (dir) => dir !== entry && dir.rootKind === entry.rootKind && entry.path.startsWith(`${dir.path}${sep}`),
            );
            if (parentDir) {
                for (const target of entry.targets) {
                    if (!parentDir.targets.includes(target)) parentDir.targets.push(target);
                }
                if (parentDir.operation === 'remove' && entry.operation === 'write') {
                    parentDir.operation = 'write';
                }
                this.plannedIndex.delete(entry.path);
                continue;
            }
            kept.push(entry);
        }
        journal.plannedPaths = kept;
    }

    /**
     * Persist the `prepared` journal atomically before any live target mutation or backup runs.
     */
    prepare(): void {
        const { journal, journalPath } = this.requireJournal();
        this.coalescePlannedDirectories();
        journal.phase = 'prepared';
        journal.updatedAt = this.nowIso();
        writeJournalAtomicSync(journalPath, journal);
    }

    /**
     * Clean up any partial pre-mutation backups and remove an un-mutated `prepared`
     * journal when pre-mutation validation or backup creation fails before any live
     * target write occurs.
     */
    abortPrepared(): void {
        const { journal, journalPath } = this.requireJournal();
        for (const entry of journal.plannedPaths) {
            if (entry.backupPath && existsSync(entry.backupPath)) {
                try {
                    rmSync(entry.backupPath, { recursive: true, force: true });
                } catch {
                    // Best-effort cleanup of pre-mutation backup.
                }
            }
            entry.backupPath = null;
        }
        cleanupBackupDirIfEmpty(journal.roots.scopeRoot, journal.runId);
        if (journal.roots.homeRoot) cleanupBackupDirIfEmpty(journal.roots.homeRoot, journal.runId);
        if (existsSync(journalPath)) {
            try {
                rmSync(journalPath, { force: true });
            } catch {
                // Best-effort cleanup of un-mutated prepared journal.
            }
        }
        cleanupTransactionsDirIfEmpty(journal.roots.scopeRoot);
        if (journal.roots.homeRoot && journal.roots.homeRoot !== journal.roots.scopeRoot) {
            cleanupTransactionsDirIfEmpty(journal.roots.homeRoot);
        }
    }

    /**
     * Recheck every planned preimage against live disk state, create verified backups under
     * the owning root's `.superskill/transactions/<runId>.backups/` directory, and persist the
     * updated journal before live writers mutate any path. If any check or backup fails before
     * mutation starts, all partial backups and the un-mutated `prepared` journal are removed.
     */
    snapshotBackups(): void {
        const { journal, journalPath } = this.requireJournal();
        let inProgressBackup: string | undefined;
        try {
            for (let i = 0; i < journal.plannedPaths.length; i++) {
                const entry = journal.plannedPaths[i] as TransactionPlannedEntry;
                const rootPath = resolveRootForKind(journal.roots, entry.rootKind);
                const safe = assertSafeRootedPath(rootPath, entry.path, entry.rootKind);
                const live = hashExistingPathSync(safe.normalizedPath);
                if (
                    live.exists !== entry.priorExists ||
                    live.kind !== entry.priorKind ||
                    live.hash !== entry.priorHash
                ) {
                    throw new Error(
                        `Preimage changed before mutation for '${safe.normalizedPath}': refusing to overwrite independently modified path`,
                    );
                }
                if (!entry.priorExists || entry.backupPath !== null) continue;
                const backupDir = join(installTransactionsDir(rootPath), `${journal.runId}.backups`);
                const backupPath = join(backupDir, `${String(i).padStart(4, '0')}-${basename(safe.normalizedPath)}`);
                inProgressBackup = backupPath;
                copyTreeToBackupSync(safe.normalizedPath, backupPath);
                const verified = hashExistingPathSync(backupPath);
                if (verified.hash !== entry.priorHash) {
                    rmSync(backupPath, { recursive: true, force: true });
                    throw new Error(`Backup verification failed for '${safe.normalizedPath}'`);
                }
                entry.backupPath = backupPath;
                inProgressBackup = undefined;
            }
            journal.updatedAt = this.nowIso();
            writeJournalAtomicSync(journalPath, journal);
        } catch (err) {
            if (inProgressBackup && existsSync(inProgressBackup)) {
                try {
                    rmSync(inProgressBackup, { recursive: true, force: true });
                } catch {
                    // Best-effort cleanup of half-written backup.
                }
            }
            this.abortPrepared();
            throw err;
        }
    }

    /** Record or update an external native host CLI dispatch outcome and persist the journal. */
    recordNativeDispatch(record: NativeDispatchRecord): void {
        const { journal, journalPath } = this.requireJournal();
        const existingIdx = journal.nativeDispatches.findIndex((item) => item.target === record.target);
        if (existingIdx >= 0) {
            journal.nativeDispatches[existingIdx] = { ...record };
        } else {
            journal.nativeDispatches.push({ ...record });
        }
        journal.updatedAt = this.nowIso();
        writeJournalAtomicSync(journalPath, journal);
    }

    /**
     * Verify owned local files after writers finish, record post-write `intendedHash` values,
     * and persist `phase: 'applied'` before any success receipt (`InstallManifestV1`) is written.
     */
    markApplied(extraWrittenPaths: readonly PlanTransactionPathInput[] = []): void {
        const { journal, journalPath } = this.requireJournal();
        for (const extra of extraWrittenPaths) {
            const rootPath = resolveRootForKind(journal.roots, extra.rootKind);
            const safe = assertSafeRootedPath(rootPath, extra.path, extra.rootKind);
            const coveredByDir = journal.plannedPaths.some(
                (entry) =>
                    entry.entryKind === 'directory' &&
                    entry.rootKind === extra.rootKind &&
                    (entry.path === safe.normalizedPath || safe.normalizedPath.startsWith(`${entry.path}${sep}`)),
            );
            if (coveredByDir || this.plannedIndex.has(safe.normalizedPath)) continue;
            const live = hashExistingPathSync(safe.normalizedPath);
            const added: TransactionPlannedEntry = {
                path: safe.normalizedPath,
                rootKind: extra.rootKind,
                relativePath: safe.relativePath,
                targets: [...new Set(extra.targets)],
                operation: extra.operation,
                entryKind: extra.entryKind ?? (live.kind === 'directory' ? 'directory' : 'file'),
                priorExists: false,
                priorKind: 'absent',
                priorHash: null,
                intendedHash: live.hash,
                backupPath: null,
            };
            this.plannedIndex.set(safe.normalizedPath, added);
            journal.plannedPaths.push(added);
        }

        for (const entry of journal.plannedPaths) {
            if (entry.operation === 'receipt') continue;
            const rootPath = resolveRootForKind(journal.roots, entry.rootKind);
            const safe = assertSafeRootedPath(rootPath, entry.path, entry.rootKind);
            const live = hashExistingPathSync(safe.normalizedPath);
            entry.intendedHash = live.hash;
        }
        journal.phase = 'applied';
        journal.updatedAt = this.nowIso();
        writeJournalAtomicSync(journalPath, journal);
    }

    /**
     * Record the post-write hash of an individual provenance receipt right after it is
     * written so a failure on a later target's receipt in the same commit unit can safely
     * verify and restore earlier receipts in that unit.
     */
    recordReceiptWritten(manifestPath: string): void {
        const { journal, journalPath } = this.requireJournal();
        const safe = assertSafeRootedPath(journal.roots.scopeRoot, manifestPath, 'scope');
        const entry = this.plannedIndex.get(safe.normalizedPath);
        if (entry?.operation !== 'receipt') return;
        const live = hashExistingPathSync(safe.normalizedPath);
        entry.intendedHash = live.hash;
        journal.updatedAt = this.nowIso();
        writeJournalAtomicSync(journalPath, journal);
    }

    /**
     * Persist `phase: 'committed'` after success receipts are written and verified, then finish
     * cleanup of backups, the committed journal, and any superseded recovered journals.
     */
    markCommitted(supersededJournalPaths: readonly string[] = []): void {
        const { journal, journalPath } = this.requireJournal();
        for (const entry of journal.plannedPaths) {
            if (entry.operation !== 'receipt') continue;
            const rootPath = resolveRootForKind(journal.roots, entry.rootKind);
            const safe = assertSafeRootedPath(rootPath, entry.path, entry.rootKind);
            const live = hashExistingPathSync(safe.normalizedPath);
            entry.intendedHash = live.hash;
        }
        journal.phase = 'committed';
        journal.updatedAt = this.nowIso();
        writeJournalAtomicSync(journalPath, journal);

        // Cleanup runs strictly after durable `committed` persistence.
        for (const entry of journal.plannedPaths) {
            if (entry.backupPath && existsSync(entry.backupPath)) {
                try {
                    rmSync(entry.backupPath, { recursive: true, force: true });
                } catch {
                    // Committed destination is authoritative; orphaned backup is cleanup-only.
                }
            }
            entry.backupPath = null;
        }
        cleanupBackupDirIfEmpty(journal.roots.scopeRoot, journal.runId);
        if (journal.roots.homeRoot) cleanupBackupDirIfEmpty(journal.roots.homeRoot, journal.runId);
        try {
            rmSync(journalPath, { force: true });
        } catch {
            // Committed journal will be cleaned up on next run.
        }
        for (const oldPath of supersededJournalPaths) {
            if (oldPath !== journalPath && existsSync(oldPath)) {
                try {
                    rmSync(oldPath, { force: true });
                } catch {
                    // Best-effort cleanup of already-reconciled journal.
                }
            }
        }
        cleanupTransactionsDirIfEmpty(journal.roots.scopeRoot);
        if (journal.roots.homeRoot && journal.roots.homeRoot !== journal.roots.scopeRoot) {
            cleanupTransactionsDirIfEmpty(journal.roots.homeRoot);
        }
    }

    /**
     * Roll back uncommitted Superskill-owned local writes with preimage/hash verification.
     * Refuses to overwrite independently modified or symlink-escaped paths, retaining backups
     * and the journal in `recovery-required` phase whenever rollback fails or an external native
     * dispatch needs reconciliation or inspection.
     */
    rollbackDurable(failureReason: string): DurableRollbackResult {
        const { journal, journalPath } = this.requireJournal();
        const restoredPaths: string[] = [];
        const failedPaths: TransactionRollbackFailure[] = [];
        const allowUnverifiedInProcessWrite = journal.phase === 'prepared';

        for (const entry of [...journal.plannedPaths].reverse()) {
            const outcome = restoreSingleEntry(
                journal.roots,
                entry,
                allowUnverifiedInProcessWrite,
                this.missingAncestorsByPath.get(entry.path) ?? [],
            );
            if (outcome.restored) restoredPaths.push(entry.path);
            if (outcome.failure) failedPaths.push(outcome.failure);
        }

        cleanupBackupDirIfEmpty(journal.roots.scopeRoot, journal.runId);
        if (journal.roots.homeRoot) cleanupBackupDirIfEmpty(journal.roots.homeRoot, journal.runId);

        const hasRetainableNative = journal.nativeDispatches.some(
            (dispatch) =>
                dispatch.status === 'completed' || dispatch.status === 'unknown' || dispatch.status === 'attempted',
        );

        if (failedPaths.length > 0 || hasRetainableNative) {
            journal.phase = 'recovery-required';
            journal.error = failureReason;
            journal.rollbackErrors = failedPaths;
            journal.updatedAt = this.nowIso();
            writeJournalAtomicSync(journalPath, journal);
            return {
                restoredPaths,
                failedPaths,
                retainedJournalPath: journalPath,
                nativeDispatches: [...journal.nativeDispatches],
            };
        }

        if (existsSync(journalPath)) {
            rmSync(journalPath, { force: true });
        }
        cleanupTransactionsDirIfEmpty(journal.roots.scopeRoot);
        if (journal.roots.homeRoot && journal.roots.homeRoot !== journal.roots.scopeRoot) {
            cleanupTransactionsDirIfEmpty(journal.roots.homeRoot);
        }
        return {
            restoredPaths,
            failedPaths: [],
            nativeDispatches: [...journal.nativeDispatches],
        };
    }

    private async reserve(destination: string): Promise<FilesystemMutation> {
        if (this.destinations.has(destination)) {
            throw new Error(`Filesystem transaction already contains destination: ${destination}`);
        }

        let backupPath: string | undefined;
        try {
            await lstat(destination);
            backupPath = join(dirname(destination), `.superskill-backup-${randomUUID()}`);
            await rename(destination, backupPath);
        } catch (error) {
            if (!isMissingPathError(error)) {
                throw error;
            }
        }

        const mutation = { destination, ...(backupPath ? { backupPath } : {}) };
        this.destinations.add(destination);
        this.mutations.push(mutation);
        return mutation;
    }

    async replace(destination: string, populate: (path: string) => Promise<void>): Promise<void> {
        await this.reserve(destination);
        await populate(destination);
    }

    async remove(destination: string): Promise<boolean> {
        const mutation = await this.reserve(destination);
        return mutation.backupPath !== undefined;
    }

    async commit(): Promise<void> {
        for (const mutation of this.mutations) {
            if (mutation.backupPath) {
                try {
                    await rm(mutation.backupPath, { recursive: true, force: true });
                } catch {
                    // The committed destination is authoritative; an orphaned backup is cleanup-only.
                }
            }
        }
        this.mutations.length = 0;
        this.destinations.clear();
    }

    async rollback(): Promise<void> {
        const errors: string[] = [];
        for (const mutation of [...this.mutations].reverse()) {
            try {
                await rm(mutation.destination, { recursive: true, force: true });
                if (mutation.backupPath) {
                    await rename(mutation.backupPath, mutation.destination);
                }
            } catch (error) {
                errors.push(error instanceof Error ? error.message : String(error));
            }
        }
        this.mutations.length = 0;
        this.destinations.clear();
        if (errors.length > 0) {
            throw new Error(`Filesystem rollback failed: ${errors.join('; ')}`);
        }
    }
}

/**
 * Install a skill (directory path or BlobSkill) into the canonical `.agents/skills/<skillName>` location.
 */
export async function installSkillCanonical(
    source: string | BlobSkill,
    options: {
        global?: boolean;
        cwd?: string;
        homeDir?: string;
        name?: string;
        transaction?: FilesystemTransaction;
    } = {},
): Promise<CanonicalInstallResult> {
    const global = options.global ?? false;
    const cwd = options.cwd || process.cwd();
    // Directory sources default to the source basename; callers that already resolved the
    // skill's declared (frontmatter) name pass it explicitly so the canonical dir, the lock
    // key, and the emission tiers all agree on one identity.
    const rawName = options.name ?? (typeof source === 'string' ? basename(resolve(source)) : source.name);
    const skillName = sanitizeName(rawName);

    const canonicalBase = getCanonicalSkillsDir(global, cwd, options.homeDir);
    const canonicalDir = join(canonicalBase, skillName);

    if (!isPathSafe(canonicalBase, canonicalDir)) {
        return {
            success: false,
            canonicalPath: canonicalDir,
            skillName,
            error: `Invalid skill name '${rawName}': path traversal detected`,
        };
    }

    const resolvedSource = typeof source === 'string' ? resolve(source) : undefined;
    if (resolvedSource && pathsOverlap(resolvedSource, canonicalDir)) {
        return {
            success: true,
            canonicalPath: canonicalDir,
            skillName,
            skipped: true,
        };
    }

    const transaction = options.transaction ?? new FilesystemTransaction();
    const ownsTransaction = options.transaction === undefined;
    try {
        await transaction.replace(canonicalDir, async (destination) => {
            if (resolvedSource) {
                await copyDir(resolvedSource, destination);
            } else {
                await writeBlobSkill(source as BlobSkill, destination);
            }
        });
        if (ownsTransaction) {
            await transaction.commit();
        }
        return { success: true, canonicalPath: canonicalDir, skillName };
    } catch (err) {
        if (ownsTransaction) {
            try {
                await transaction.rollback();
            } catch (rollbackError) {
                const installError = err instanceof Error ? err.message : String(err);
                const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                return {
                    success: false,
                    canonicalPath: canonicalDir,
                    skillName,
                    error: `${installError}; ${rollbackMessage}`,
                };
            }
        }
        return {
            success: false,
            canonicalPath: canonicalDir,
            skillName,
            error: err instanceof Error ? err.message : String(err),
        };
    }
}
