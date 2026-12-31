import { randomUUID } from 'node:crypto';
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertSafePathSegment } from '../content/identity';
import { STAGING_DIR_NAME } from '../content/paths';
import type { MapFeature } from '../mapper';
import { computeContentHash, computeStructuredContentHash } from '../skills-ecosystem/locks';
import { isRuntimeRequirement } from './runtime-requires';

/** Canonical order of configurable artifact classes recorded in {@link InstallProfile}. */
export const ALL_MAP_FEATURES: readonly MapFeature[] = ['skills', 'commands', 'subagents', 'hooks', 'mcp'];

const VALID_MAP_FEATURES = new Set<string>(ALL_MAP_FEATURES);

/** Effective install-time selection recorded per target so `superskill update` replays original choices. */
export interface InstallProfile {
    /** Enabled artifact classes in canonical order (deduplicated). */
    features: MapFeature[];
    /** Selected magent package name, or `null` when no magent was installed (`null` = none, not unspecified). */
    magent: string | null;
    /** Whether `--prune` was enabled during install. */
    prune: boolean;
}

/** Directory names skipped when walking an upstream plugin source tree. */
const DEFAULT_SKIP_DIR_NAMES = new Set(['.git', 'node_modules', STAGING_DIR_NAME, '.rulesync', '.targets']);

/** Install channel recorded in a provenance manifest. */
export type InstallChannel = 'bundled' | 'marketplace';

/**
 * Recorded grok-bot materialization mode (task 0161 adds `plugin`). Declared here
 * rather than imported from `operations/grok-bot` so the manifest module keeps no
 * runtime dependency on the emitter.
 */
export type GrokBotMaterializeRecord = 'bridge' | 'full' | 'plugin';

/** Recorded grok-bot unmet policy (task 0162). Declared here for the same reason as the mode. */
export type GrokBotUnmetPolicyRecord = 'exclude' | 'degrade';

/** Per-file SHA-256 map plus ADR-031 canonical hash over the same snapshot. */
export interface InstallSnapshot {
    /** Slash-normalized relative path → SHA-256 hex of the file bytes. */
    files: Record<string, string>;
    /** Length-framed canonical hash over the sorted path/content set. */
    canonicalHash: string;
}

/** Source metadata install already resolved — consumed by the update verb (task 0124). */
export interface InstallSourceMetadata {
    plugin: string;
    channel: InstallChannel;
    upstreamVersion: string;
    marketplaceLocator?: string;
    /** Git tree SHA from remote materialization, when known. */
    resolvedRef?: string;
}

/** Schema version 1 provenance manifest written per target + plugin. */
export interface InstallManifestV1 {
    schemaVersion: 1;
    plugin: string;
    target: string;
    channel: InstallChannel;
    upstreamVersion: string;
    marketplaceLocator?: string;
    resolvedRef?: string;
    installedAt: string;
    superskillVersion: string;
    installed: InstallSnapshot;
    upstream: InstallSnapshot;
    /** grok-bot only (task 0128): how the Bot catalog was materialized. */
    grokBot?: {
        materialize: GrokBotMaterializeRecord;
        /** Requirements the operator declared as provided (task 0162 R5); absent = none. */
        provides?: string[];
        /** Unmet-entry policy (task 0162 R5); absent = `exclude`. */
        unmet?: GrokBotUnmetPolicyRecord;
    };
    /**
     * `installed.files` keys are relative to the user home instead of the manifest
     * scope root (task 0140: native host trees at project scope).
     */
    installedRoot?: 'home';
    /** Effective artifact filter, magent selection, and prune setting recorded per target (task 0175). */
    installProfile?: InstallProfile;
}

/**
 * Normalize an install profile into canonical feature order and validated magent/prune fields.
 *
 * @param profile Raw profile input (`features` omitted defaults to all artifact classes).
 * @returns Validated canonical {@link InstallProfile}.
 */
export function normalizeInstallProfile(profile: {
    features?: readonly MapFeature[];
    magent: string | null;
    prune?: boolean;
}): InstallProfile {
    const rawFeatures = profile.features ?? ALL_MAP_FEATURES;
    const enabled = new Set<MapFeature>();
    for (const feature of rawFeatures) {
        if (!VALID_MAP_FEATURES.has(feature)) {
            throw new Error(`Invalid installProfile feature '${String(feature)}'`);
        }
        enabled.add(feature);
    }
    const features = ALL_MAP_FEATURES.filter((feature) => enabled.has(feature));
    if (profile.magent !== null) {
        assertSafePathSegment(profile.magent, 'magent name');
    }
    return {
        features,
        magent: profile.magent,
        prune: profile.prune === true,
    };
}

/** Input entry for {@link buildSnapshotFromEntries}: raw bytes or a preserved baseline SHA-256 hash. */
export type SnapshotInputEntry = { path: string; contents: Uint8Array } | { path: string; hash: string };

/**
 * Build an {@link InstallSnapshot} directly from slash-normalized relative paths and bytes
 * (or preserved baseline SHA-256 hashes when pristine bytes predate local shared-config edits).
 *
 * @param entries Relative path + raw byte or baseline hash entries.
 * @returns Deterministic per-file SHA-256 map plus ADR-031 canonical hash.
 */
export function buildSnapshotFromEntries(entries: readonly SnapshotInputEntry[]): InstallSnapshot {
    const unique = new Map<string, SnapshotInputEntry>();
    for (const entry of entries) {
        const segments = entry.path.split('/');
        if (
            !entry.path ||
            entry.path.includes('\\') ||
            entry.path.includes('\0') ||
            entry.path.startsWith('/') ||
            /^[A-Za-z]:\//.test(entry.path) ||
            segments.some((segment) => segment === '' || segment === '.' || segment === '..')
        ) {
            throw new Error(`Install snapshot path is not slash-normalized and in-root: ${entry.path}`);
        }
        if ('hash' in entry && !/^[0-9a-f]{64}$/.test(entry.hash)) {
            throw new Error(`Install snapshot file hash must be 64 hex chars: ${entry.path}`);
        }
        unique.set(entry.path, entry);
    }
    const sortedRels = [...unique.keys()].sort((a, b) =>
        Buffer.compare(Buffer.from(a, 'utf-8'), Buffer.from(b, 'utf-8')),
    );
    const files: Record<string, string> = {};
    const ordered: Array<{ path: string; contents: Uint8Array }> = [];
    for (const rel of sortedRels) {
        const entry = unique.get(rel);
        if (!entry) continue;
        if ('contents' in entry) {
            files[rel] = computeContentHash(entry.contents);
            ordered.push({ path: rel, contents: entry.contents });
        } else {
            files[rel] = entry.hash;
            ordered.push({ path: rel, contents: Buffer.from(entry.hash, 'ascii') });
        }
    }
    return {
        files,
        canonicalHash: computeStructuredContentHash(ordered),
    };
}

/**
 * Derive the collision-safe manifest path for one plugin/target under a scope root.
 *
 * @param scopeRoot Explicit `outputRoot`, otherwise user home (global) or cwd (project).
 * @param target Target agent id (single path segment).
 * @param plugin Plugin id (single path segment).
 * @returns Absolute path to `.superskill-manifest.json`.
 */
export function installManifestPath(scopeRoot: string, target: string, plugin: string): string {
    assertSafePathSegment(target, 'target name');
    assertSafePathSegment(plugin, 'plugin name');
    return join(resolve(scopeRoot), '.superskill', 'manifests', target, plugin, '.superskill-manifest.json');
}

/**
 * Recursively list regular files under `root`, skipping configured directory names
 * and any symlink / special file. Paths are absolute.
 *
 * @param root Directory to walk.
 * @param options.skipDirNames Extra directory names to skip (merged with `.git` / `node_modules`).
 * @returns Absolute paths of regular files, UTF-8-byte-sorted by slash-normalized relative path.
 */
export function listRegularFilesUnder(root: string, options: { skipDirNames?: ReadonlySet<string> } = {}): string[] {
    const resolvedRoot = resolve(root);
    if (!existsSync(resolvedRoot) || !lstatSync(resolvedRoot).isDirectory()) {
        return [];
    }
    const skip = new Set([...DEFAULT_SKIP_DIR_NAMES, ...(options.skipDirNames ?? [])]);
    const collected: string[] = [];
    walkRegularFiles(resolvedRoot, resolvedRoot, skip, collected);
    return sortByUtf8Rel(resolvedRoot, collected);
}

/**
 * Snapshot regular files as slash-normalized relative paths under `root`.
 * Rejects paths outside `root`. Skips symlinks and special files. Directories
 * are expanded to their regular-file descendants. The manifest file itself is
 * excluded when it appears in the inventory.
 *
 * @param root Scope or source root the relative paths are computed against.
 * @param files Absolute or root-relative paths owned by this install.
 * @returns Per-file SHA-256 map plus canonical hash.
 */
export function snapshotFiles(root: string, files: readonly string[]): InstallSnapshot {
    const resolvedRoot = resolve(root);
    const unique = new Map<string, string>();
    const manifestRelPrefix = '.superskill/';
    for (const file of files) {
        const abs = isAbsolute(file) ? resolve(file) : resolve(resolvedRoot, file);
        expandIntoMap(resolvedRoot, abs, unique, manifestRelPrefix);
    }
    const sortedRels = [...unique.keys()].sort((a, b) =>
        Buffer.compare(Buffer.from(a, 'utf-8'), Buffer.from(b, 'utf-8')),
    );
    const filesMap: Record<string, string> = {};
    const entries: Array<{ path: string; contents: Uint8Array }> = [];
    for (const rel of sortedRels) {
        const abs = unique.get(rel);
        if (!abs) continue;
        const bytes = readFileSync(abs);
        filesMap[rel] = computeContentHash(bytes);
        entries.push({ path: rel, contents: bytes });
    }
    return {
        files: filesMap,
        canonicalHash: computeStructuredContentHash(entries),
    };
}

/**
 * Read and validate a schema-v1 install manifest.
 *
 * @param path Absolute or relative path to `.superskill-manifest.json`.
 * @returns Parsed manifest.
 * @throws When the file is missing, not JSON, or fails schema validation.
 */
export function readInstallManifest(path: string): InstallManifestV1 {
    if (!existsSync(path)) {
        throw new Error(`Install manifest not found: ${path}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
    } catch (err) {
        throw new Error(
            `Install manifest is not valid JSON: ${path}: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return validateInstallManifest(parsed, path);
}

/**
 * Atomically replace the plugin/target manifest. Writes a sibling temp file then
 * renames it over the destination — the previous file is never unlinked first.
 *
 * @param scopeRoot Scope root the registry lives under.
 * @param target Target agent id.
 * @param plugin Plugin id.
 * @param manifest Schema-v1 body (plugin/target must match the path segments).
 * @returns Absolute path written.
 */
export function writeInstallManifest(
    scopeRoot: string,
    target: string,
    plugin: string,
    manifest: InstallManifestV1,
): string {
    if (manifest.plugin !== plugin) {
        throw new Error(`Install manifest plugin '${manifest.plugin}' does not match path segment '${plugin}'`);
    }
    if (manifest.target !== target) {
        throw new Error(`Install manifest target '${manifest.target}' does not match path segment '${target}'`);
    }
    validateInstallManifest(manifest, 'in-memory');
    const dest = installManifestPath(scopeRoot, target, plugin);
    const dir = dirname(dest);
    mkdirSync(dir, { recursive: true });
    const payload = `${JSON.stringify(manifest, null, 2)}\n`;
    const temporaryPath = join(dir, `.superskill-manifest-${randomUUID()}.tmp`);
    try {
        writeFileSync(temporaryPath, payload, 'utf-8');
        renameSync(temporaryPath, dest);
    } finally {
        if (existsSync(temporaryPath)) {
            rmSync(temporaryPath, { force: true });
        }
    }
    return dest;
}

function expandIntoMap(
    resolvedRoot: string,
    abs: string,
    unique: Map<string, string>,
    manifestRelPrefix: string,
): void {
    if (!existsSync(abs)) {
        throw new Error(`Install snapshot missing file: ${abs}`);
    }
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
        return;
    }
    if (st.isDirectory()) {
        const nested: string[] = [];
        walkRegularFiles(abs, abs, DEFAULT_SKIP_DIR_NAMES, nested);
        for (const child of nested) {
            expandIntoMap(resolvedRoot, child, unique, manifestRelPrefix);
        }
        return;
    }
    if (!st.isFile()) {
        return;
    }
    const rel = toSlashRel(resolvedRoot, abs);
    if (rel.startsWith(manifestRelPrefix) || rel.endsWith('/.superskill-manifest.json')) {
        return;
    }
    unique.set(rel, abs);
}

function walkRegularFiles(baseDir: string, currentDir: string, skipDirNames: ReadonlySet<string>, acc: string[]): void {
    for (const entry of readdirSync(currentDir)) {
        const fullPath = join(currentDir, entry);
        const st = lstatSync(fullPath);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
            if (skipDirNames.has(entry)) continue;
            walkRegularFiles(baseDir, fullPath, skipDirNames, acc);
            continue;
        }
        if (st.isFile()) acc.push(fullPath);
    }
}

function toSlashRel(root: string, abs: string): string {
    const rel = relative(root, abs);
    if (rel.startsWith('..') || rel === '') {
        throw new Error(`Install snapshot path escapes scope root: ${abs}`);
    }
    if (rel.includes('\0')) {
        throw new Error(`Install snapshot path contains a NUL: ${abs}`);
    }
    return rel.split(sep).join('/');
}

function sortByUtf8Rel(root: string, files: string[]): string[] {
    return [...files].sort((a, b) =>
        Buffer.compare(Buffer.from(toSlashRel(root, a), 'utf-8'), Buffer.from(toSlashRel(root, b), 'utf-8')),
    );
}

/** True when a recorded `grokBot.provides` item is a valid requirement token. */
function isRuntimeRequirementValue(value: unknown): boolean {
    return typeof value === 'string' && isRuntimeRequirement(value);
}

function validateInstallManifest(value: unknown, label: string): InstallManifestV1 {
    if (!value || typeof value !== 'object') {
        throw new Error(`Install manifest is not an object: ${label}`);
    }
    const rec = value as Record<string, unknown>;
    if (rec.schemaVersion !== 1) {
        throw new Error(`Install manifest schemaVersion must be 1: ${label}`);
    }
    const plugin = requiredString(rec, 'plugin', label);
    const target = requiredString(rec, 'target', label);
    assertManifestPathSegment(plugin, 'plugin', label);
    assertManifestPathSegment(target, 'target', label);
    const channel = rec.channel;
    if (channel !== 'bundled' && channel !== 'marketplace') {
        throw new Error(`Install manifest channel must be bundled or marketplace: ${label}`);
    }
    const upstreamVersion = requiredString(rec, 'upstreamVersion', label);
    const installedAt = requiredString(rec, 'installedAt', label);
    const superskillVersion = requiredString(rec, 'superskillVersion', label);
    const marketplaceLocator =
        rec.marketplaceLocator === undefined ? undefined : requiredString(rec, 'marketplaceLocator', label);
    const resolvedRef = rec.resolvedRef === undefined ? undefined : requiredString(rec, 'resolvedRef', label);
    let grokBot: InstallManifestV1['grokBot'];
    if (rec.grokBot !== undefined) {
        const g = rec.grokBot as Record<string, unknown> | null;
        if (
            !g ||
            typeof g !== 'object' ||
            (g.materialize !== 'bridge' && g.materialize !== 'full' && g.materialize !== 'plugin')
        ) {
            throw new Error(`Install manifest grokBot.materialize must be bridge, full or plugin: ${label}`);
        }
        grokBot = { materialize: g.materialize };
        if (g.provides !== undefined) {
            if (!Array.isArray(g.provides) || g.provides.some((entry) => !isRuntimeRequirementValue(entry))) {
                throw new Error(`Install manifest grokBot.provides must be a list of runtime requirements: ${label}`);
            }
            grokBot.provides = g.provides as string[];
        }
        if (g.unmet !== undefined) {
            if (g.unmet !== 'exclude' && g.unmet !== 'degrade') {
                throw new Error(`Install manifest grokBot.unmet must be exclude or degrade: ${label}`);
            }
            grokBot.unmet = g.unmet;
        }
    }
    let installedRoot: InstallManifestV1['installedRoot'];
    if (rec.installedRoot !== undefined) {
        if (rec.installedRoot !== 'home') {
            throw new Error(`Install manifest installedRoot must be home: ${label}`);
        }
        installedRoot = 'home';
    }
    let installProfile: InstallProfile | undefined;
    if (rec.installProfile !== undefined) {
        installProfile = validateInstallProfile(rec.installProfile, label);
    }
    return {
        schemaVersion: 1,
        plugin,
        target,
        channel,
        upstreamVersion,
        ...(marketplaceLocator !== undefined ? { marketplaceLocator } : {}),
        ...(resolvedRef !== undefined ? { resolvedRef } : {}),
        installedAt,
        superskillVersion,
        installed: validateSnapshot(rec.installed, `${label} installed`),
        upstream: validateSnapshot(rec.upstream, `${label} upstream`),
        ...(grokBot !== undefined ? { grokBot } : {}),
        ...(installedRoot !== undefined ? { installedRoot } : {}),
        ...(installProfile !== undefined ? { installProfile } : {}),
    };
}

function validateInstallProfile(value: unknown, label: string): InstallProfile {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Install manifest installProfile must be an object: ${label}`);
    }
    const rec = value as Record<string, unknown>;
    if (!Array.isArray(rec.features)) {
        throw new Error(`Install manifest installProfile.features must be an array: ${label}`);
    }
    const seen = new Set<string>();
    const features: MapFeature[] = [];
    for (const entry of rec.features) {
        if (typeof entry !== 'string' || !VALID_MAP_FEATURES.has(entry)) {
            throw new Error(
                `Install manifest installProfile.features contains invalid feature '${String(entry)}': ${label}`,
            );
        }
        if (seen.has(entry)) {
            throw new Error(`Install manifest installProfile.features contains duplicate feature '${entry}': ${label}`);
        }
        seen.add(entry);
        features.push(entry as MapFeature);
    }
    let magent: string | null;
    if (rec.magent === null) {
        magent = null;
    } else if (typeof rec.magent === 'string' && rec.magent.length > 0) {
        try {
            assertSafePathSegment(rec.magent, 'magent name');
        } catch {
            throw new Error(`Install manifest installProfile.magent must be null or a single path segment: ${label}`);
        }
        magent = rec.magent;
    } else {
        throw new Error(`Install manifest installProfile.magent must be null or a non-empty string: ${label}`);
    }
    if (typeof rec.prune !== 'boolean') {
        throw new Error(`Install manifest installProfile.prune must be a boolean: ${label}`);
    }
    return { features, magent, prune: rec.prune };
}

function validateSnapshot(value: unknown, label: string): InstallSnapshot {
    if (!value || typeof value !== 'object') {
        throw new Error(`Install snapshot is not an object: ${label}`);
    }
    const rec = value as Record<string, unknown>;
    const canonicalHash = requiredString(rec, 'canonicalHash', label);
    if (!/^[0-9a-f]{64}$/.test(canonicalHash)) {
        throw new Error(`Install snapshot canonicalHash must be 64 hex chars: ${label}`);
    }
    if (!rec.files || typeof rec.files !== 'object' || Array.isArray(rec.files)) {
        throw new Error(`Install snapshot files must be an object: ${label}`);
    }
    const files: Record<string, string> = {};
    for (const [key, hash] of Object.entries(rec.files as Record<string, unknown>)) {
        const segments = key.split('/');
        if (
            !key ||
            key.includes('\\') ||
            key.includes('\0') ||
            key.startsWith('/') ||
            /^[A-Za-z]:\//.test(key) ||
            segments.some((segment) => segment === '' || segment === '.' || segment === '..')
        ) {
            throw new Error(`Install snapshot path is not slash-normalized and in-root: ${key}`);
        }
        if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
            throw new Error(`Install snapshot file hash must be 64 hex chars: ${label} ${key}`);
        }
        files[key] = hash;
    }
    return { files, canonicalHash };
}

function assertManifestPathSegment(value: string, field: 'plugin' | 'target', label: string): void {
    try {
        assertSafePathSegment(value, `${field} name`);
    } catch {
        throw new Error(`Install manifest ${field} must be a single path segment: ${label}`);
    }
}

function requiredString(rec: Record<string, unknown>, key: string, label: string): string {
    const value = rec[key];
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`Install manifest ${key} must be a non-empty string: ${label}`);
    }
    return value;
}
