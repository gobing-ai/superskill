import { createHash } from 'node:crypto';
import {
    chmodSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
    assertSafePathSegment,
    computeContentHash,
    getEnvVar,
    installManifestPath,
    listRegularFilesUnder,
    readInstallManifest,
    snapshotFiles,
} from '@gobing-ai/superskill-core';
import { NodeProcessExecutor, type ProcessExecutor, type ProcessResult } from '@gobing-ai/ts-runtime';
import { echo, echoError } from '@gobing-ai/ts-utils';

/** Distinct install exit code when `--scan-policy block` refuses the plugin. */
export const SCAN_BLOCKED_EXIT = 3;

/** Hint printed when `skillspector` is not on PATH. Never bundles Python. */
export const SKILLSPECTOR_INSTALL_HINT = 'uv tool install --python 3.13 skillspector';

/** Default scan deadline in seconds. */
export const DEFAULT_SCAN_TIMEOUT_S = 300;

const TRUSTED_GITHUB_OWNER = 'gobing-ai';
const SHIPPED_BASELINE_NAME = '.skillspector-baseline.yaml';
const SCAN_RECORD_NAME = 'record.json';
const SCAN_JSON_NAME = 'report.json';
const SCAN_SARIF_NAME = 'report.sarif';

type ScanPolicy = 'warn' | 'block';
type ScanFailOn = 'critical' | 'high';
type ScanStatus = 'scanned' | 'unscanned';

/** CLI / install options that control the optional SkillSpector pre-install scan. */
export interface ScanInstallOptions {
    enabled: boolean;
    llm: boolean;
    policy: ScanPolicy;
    failOn: ScanFailOn;
    timeoutSeconds: number;
    updateBaseline: boolean;
    baselineDir?: string;
}

/** Inputs describing the resolved plugin source that the scan must inspect. */
export interface ScanPluginSource {
    plugin: string;
    pluginRoot: string;
    marketplaceLocator?: string;
    marketplaceRoot?: string;
    channel: 'bundled' | 'marketplace';
    installedPackageRoot?: string | null;
}

/** Durable per-plugin scan record written next to the JSON/SARIF reports. */
export interface ScanRecord {
    schemaVersion: 1;
    plugin: string;
    pluginRoot: string;
    contentHash: string;
    status: ScanStatus;
    unscannedReason?: string;
    score: number | null;
    counts: SeverityCounts;
    newFindings: number;
    baselineFindings: number;
    coveragePercent: number | null;
    failOn: ScanFailOn;
    policy: ScanPolicy;
    llm: boolean;
    baselinePath: string | null;
    usedShippedBaseline: boolean;
    trustedMarketplace: boolean;
    jsonReportPath: string | null;
    sarifReportPath: string | null;
    scannedAt: string;
    cacheHit: boolean;
}

interface SeverityCounts {
    critical: number;
    high: number;
    medium: number;
    low: number;
    other: number;
}

interface ScanDoctorRow {
    plugin: string;
    issue: 'unscanned' | 'stale-hash' | 'new-findings';
    detail: string;
}

/** Thrown when block mode refuses the install. The CLI maps this to {@link SCAN_BLOCKED_EXIT}. */
export class ScanBlockedError extends Error {
    readonly exitCode = SCAN_BLOCKED_EXIT;

    constructor(message: string) {
        super(message);
        this.name = 'ScanBlockedError';
    }
}

const scanExecutor: ProcessExecutor = new NodeProcessExecutor();

/** Default directory for locally reviewed per-plugin SkillSpector baselines. */
export function defaultScanBaselineDir(homeDir: string): string {
    return join(homeDir, '.superskill', 'scan-baselines');
}

/** Directory that holds the latest JSON, SARIF, and record for one plugin. */
export function pluginScanDir(scopeRoot: string, plugin: string): string {
    assertSafePathSegment(plugin, 'plugin name');
    return join(resolve(scopeRoot), '.superskill', 'scans', plugin);
}

/** Cache root keyed by plugin name and content hash. */
export function scanCacheRoot(homeDir: string): string {
    return join(homeDir, '.cache', 'superskill', 'scans');
}

/**
 * True only for first-party gobing-ai sources. Local third-party paths, even
 * when they ship a `.skillspector-baseline.yaml`, are never trusted.
 */
export function isTrustedFirstPartyMarketplace(source: ScanPluginSource): boolean {
    if (source.channel === 'bundled') return true;
    const locator = source.marketplaceLocator;
    if (locator !== undefined && isGobingAiLocator(locator)) return true;
    if (source.marketplaceRoot !== undefined && source.installedPackageRoot) {
        try {
            if (resolve(source.marketplaceRoot) === resolve(source.installedPackageRoot)) return true;
        } catch {
            // Unreadable roots are untrusted.
        }
    }
    return false;
}

function isGobingAiLocator(locator: string): boolean {
    const shorthand = locator.match(/^([\w.-]+)\/([\w.-]+)$/);
    if (shorthand?.[1] === TRUSTED_GITHUB_OWNER) return true;
    const github = locator.match(
        /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+)\/([^/#?]+?)(?:\.git)?(?:[/#?]|$)/,
    );
    return github?.[1] === TRUSTED_GITHUB_OWNER;
}

/** Content hash of the plugin source tree. Unchanged content skips a rescan. */
export function hashPluginSource(pluginRoot: string): string {
    const files = listRegularFilesUnder(pluginRoot);
    return snapshotFiles(pluginRoot, files).canonicalHash;
}

/** Locate `skillspector` on PATH, then `~/.local/bin` (uv tool install default). */
export function resolveSkillspectorBinary(homeDir: string): string | undefined {
    const onPath = Bun.which('skillspector', { PATH: getEnvVar('PATH') ?? '' });
    if (onPath !== null) return onPath;
    const local = join(homeDir, '.local', 'bin', 'skillspector');
    try {
        if ((statSync(local).mode & 0o111) !== 0) return local;
    } catch {
        // Absent.
    }
    return undefined;
}

function emptyCounts(): SeverityCounts {
    return { critical: 0, high: 0, medium: 0, low: 0, other: 0 };
}

function countSeverities(issues: ReadonlyArray<{ severity?: unknown }>): SeverityCounts {
    const counts = emptyCounts();
    for (const issue of issues) {
        const severity = String(issue.severity ?? '').toUpperCase();
        if (severity === 'CRITICAL') counts.critical += 1;
        else if (severity === 'HIGH') counts.high += 1;
        else if (severity === 'MEDIUM') counts.medium += 1;
        else if (severity === 'LOW') counts.low += 1;
        else counts.other += 1;
    }
    return counts;
}

function gatedCount(counts: SeverityCounts, failOn: ScanFailOn): number {
    return failOn === 'high' ? counts.critical + counts.high : counts.critical;
}

function formatSummary(record: ScanRecord): string {
    if (record.status === 'unscanned') {
        return `SkillSpector: unscanned (${record.unscannedReason ?? 'unknown'}); report ${record.jsonReportPath ?? 'none'}`;
    }
    const score = record.score === null ? 'n/a' : String(record.score);
    const coverage = record.coveragePercent === null ? 'n/a' : `${record.coveragePercent}%`;
    const counts = record.counts;
    return (
        `SkillSpector: score ${score} (recorded, not gated); ` +
        `CRITICAL ${counts.critical} HIGH ${counts.high} MEDIUM ${counts.medium} LOW ${counts.low}; ` +
        `new vs baseline: ${record.newFindings}; coverage ${coverage}; report ${record.jsonReportPath}`
    );
}

function writeJson(path: string, value: unknown): void {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(path: string): unknown {
    return JSON.parse(readFileSync(path, 'utf-8')) as unknown;
}

function localBaselinePath(baselineDir: string, plugin: string): string {
    assertSafePathSegment(plugin, 'plugin name');
    return join(baselineDir, `${plugin}.skillspector-baseline.yaml`);
}

function cacheKey(contentHash: string, options: ScanInstallOptions, baselineIdentity: string): string {
    return createHash('sha256')
        .update(
            JSON.stringify({
                cacheVersion: 2,
                contentHash,
                llm: options.llm,
                baselineIdentity,
            }),
        )
        .digest('hex');
}

function baselineIdentity(path: string | null, shipped: boolean): string {
    if (path !== null && existsSync(path)) {
        return `file:${computeContentHash(readFileSync(path))}`;
    }
    return shipped ? 'shipped' : 'none';
}

interface ParsedReport {
    score: number | null;
    counts: SeverityCounts;
    newFindings: number;
    baselineFindings: number;
    coveragePercent: number | null;
}

function parseSkillSpectorJson(raw: unknown): ParsedReport {
    const report = raw as {
        execution_successful?: unknown;
        risk_assessment?: { score?: unknown };
        issues?: Array<{ severity?: unknown }>;
        suppressed?: unknown[];
        suppressed_count?: unknown;
        analysis_completeness?: { coverage_percent?: unknown };
    };
    const issues = report?.issues;
    if (
        report?.execution_successful !== true ||
        !Array.isArray(issues) ||
        issues.some((issue) => typeof issue?.severity !== 'string' || !issue.severity.trim())
    ) {
        throw new Error('Invalid or unsuccessful SkillSpector report');
    }
    const suppressedCount =
        typeof report.suppressed_count === 'number'
            ? report.suppressed_count
            : Array.isArray(report.suppressed)
              ? report.suppressed.length
              : 0;
    const score = typeof report.risk_assessment?.score === 'number' ? report.risk_assessment.score : null;
    const coverage =
        typeof report.analysis_completeness?.coverage_percent === 'number'
            ? report.analysis_completeness.coverage_percent
            : null;
    return {
        score,
        counts: countSeverities(issues),
        newFindings: issues.length,
        baselineFindings: suppressedCount,
        coveragePercent: coverage,
    };
}

async function runSkillspector(
    binary: string,
    args: string[],
    timeoutSeconds: number,
    executor: ProcessExecutor,
): Promise<ProcessResult> {
    return executor.run({
        command: binary,
        args,
        timeout: timeoutSeconds * 1000,
        label: 'skillspector',
        env: passthroughScanEnv(),
    });
}

/** Inherit the caller environment and keep `SKILLSPECTOR_OSV_DB_PATH` when set. */
function passthroughScanEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    const osv = getEnvVar('SKILLSPECTOR_OSV_DB_PATH');
    if (osv !== undefined) env.SKILLSPECTOR_OSV_DB_PATH = osv;
    return env;
}

function scanCompleted(result: ProcessResult): boolean {
    if (result.outcome === 'timeout') return false;
    // SkillSpector exits 1 for its own score/CRITICAL gate. We ignore that gate
    // and read the JSON. Exit 2 is a scanner error.
    return result.exitCode === 0 || result.exitCode === 1;
}

function persistReports(
    scopeRoot: string,
    plugin: string,
    jsonSrc: string,
    sarifSrc: string,
): {
    jsonReportPath: string;
    sarifReportPath: string;
} {
    const dir = pluginScanDir(scopeRoot, plugin);
    mkdirSync(dir, { recursive: true });
    const jsonReportPath = join(dir, SCAN_JSON_NAME);
    const sarifReportPath = join(dir, SCAN_SARIF_NAME);
    copyFileSync(jsonSrc, jsonReportPath);
    if (existsSync(sarifSrc)) copyFileSync(sarifSrc, sarifReportPath);
    try {
        chmodSync(jsonReportPath, 0o600);
        if (existsSync(sarifReportPath)) chmodSync(sarifReportPath, 0o600);
    } catch {
        // Best-effort private mode.
    }
    return { jsonReportPath, sarifReportPath };
}

function uniqueScopeRoots(scopeRoot: string, extraScopeRoots: readonly string[] = []): string[] {
    const roots = [scopeRoot, ...extraScopeRoots].map((root) => resolve(root));
    return [...new Set(roots)];
}

function writeRecord(scopeRoot: string, record: ScanRecord, extraScopeRoots: readonly string[] = []): void {
    for (const root of uniqueScopeRoots(scopeRoot, extraScopeRoots)) {
        writeJson(join(pluginScanDir(root, record.plugin), SCAN_RECORD_NAME), record);
    }
}

function unscannedRecord(
    source: ScanPluginSource,
    options: ScanInstallOptions,
    contentHash: string,
    reason: string,
    extras: Partial<ScanRecord> = {},
): ScanRecord {
    return {
        schemaVersion: 1,
        plugin: source.plugin,
        pluginRoot: source.pluginRoot,
        contentHash,
        status: 'unscanned',
        unscannedReason: reason,
        score: null,
        counts: emptyCounts(),
        newFindings: 0,
        baselineFindings: 0,
        coveragePercent: null,
        failOn: options.failOn,
        policy: options.policy,
        llm: options.llm,
        baselinePath: extras.baselinePath ?? null,
        usedShippedBaseline: extras.usedShippedBaseline ?? false,
        trustedMarketplace: extras.trustedMarketplace ?? false,
        jsonReportPath: extras.jsonReportPath ?? null,
        sarifReportPath: extras.sarifReportPath ?? null,
        scannedAt: new Date().toISOString(),
        cacheHit: false,
    };
}

function failOrWarn(options: ScanInstallOptions, message: string): void {
    if (options.policy === 'block') throw new ScanBlockedError(message);
    echoError(`Warning: ${message}`);
}

/**
 * Scan the marketplace plugin source before any target write.
 * Warn mode records failures and continues; block mode throws {@link ScanBlockedError}.
 */
export async function runPreInstallScan(args: {
    source: ScanPluginSource;
    options: ScanInstallOptions;
    homeDir: string;
    scopeRoot: string;
    extraScopeRoots?: readonly string[];
    verbose: boolean;
    executor?: ProcessExecutor;
}): Promise<ScanRecord> {
    const { source, options, homeDir, scopeRoot, verbose } = args;
    const extraScopeRoots = args.extraScopeRoots ?? [];
    const executor = args.executor ?? scanExecutor;
    assertSafePathSegment(source.plugin, 'plugin name');
    const contentHash = hashPluginSource(source.pluginRoot);
    const trusted = isTrustedFirstPartyMarketplace(source);
    const baselineDir = options.baselineDir ?? defaultScanBaselineDir(homeDir);
    const localBaseline = localBaselinePath(baselineDir, source.plugin);
    const shippedBaseline = join(source.pluginRoot, SHIPPED_BASELINE_NAME);
    const binary = resolveSkillspectorBinary(homeDir);

    if (options.llm) {
        echoError(
            'Warning: --scan-llm enables SkillSpector semantic mode, which sends plugin file contents to a model.',
        );
    }
    echoError(
        'SkillSpector static mode sends dependency names and versions to OSV.dev. Set SKILLSPECTOR_OSV_DB_PATH for offline snapshots.',
    );

    if (binary === undefined) {
        const hint = `skillspector not found on PATH. Install it with: ${SKILLSPECTOR_INSTALL_HINT}`;
        echoError(hint);
        const record = unscannedRecord(source, options, contentHash, 'skillspector not found', {
            trustedMarketplace: trusted,
        });
        writeRecord(scopeRoot, record, extraScopeRoots);
        echo(formatSummary(record));
        failOrWarn(options, hint);
        return record;
    }

    if (options.updateBaseline) {
        mkdirSync(baselineDir, { recursive: true });
        const baselineArgs = [
            'baseline',
            source.pluginRoot,
            '--reason',
            `superskill --scan-update-baseline for plugin ${source.plugin}`,
            '-o',
            localBaseline,
        ];
        if (!options.llm) baselineArgs.splice(2, 0, '--no-llm');
        if (verbose) echo(`Updating SkillSpector baseline at ${localBaseline}...`);
        const generated = await runSkillspector(binary, baselineArgs, options.timeoutSeconds, executor);
        if (generated.outcome === 'timeout') {
            const record = unscannedRecord(source, options, contentHash, `timeout after ${options.timeoutSeconds}s`, {
                trustedMarketplace: trusted,
            });
            writeRecord(scopeRoot, record, extraScopeRoots);
            echo(formatSummary(record));
            failOrWarn(options, `SkillSpector baseline timed out after ${options.timeoutSeconds}s; plugin unscanned`);
            return record;
        }
        if (generated.exitCode !== 0) {
            const message = `SkillSpector baseline failed: ${generated.stderr.trim() || `exit ${generated.exitCode}`}`;
            const record = unscannedRecord(source, options, contentHash, message, { trustedMarketplace: trusted });
            writeRecord(scopeRoot, record, extraScopeRoots);
            echo(formatSummary(record));
            failOrWarn(options, message);
            return record;
        }
    }

    const useLocalBaseline = existsSync(localBaseline);
    const useShippedBaseline = !useLocalBaseline && trusted && existsSync(shippedBaseline);
    const baselinePath = useLocalBaseline ? localBaseline : useShippedBaseline ? shippedBaseline : null;
    const identity = baselineIdentity(baselinePath, useShippedBaseline);
    const key = cacheKey(contentHash, options, identity);
    const cacheDir = join(scanCacheRoot(homeDir), source.plugin, key);
    const cachedJson = join(cacheDir, SCAN_JSON_NAME);
    const cachedSarif = join(cacheDir, SCAN_SARIF_NAME);

    let parsed: ParsedReport | undefined;
    if (existsSync(cachedJson) && existsSync(cachedSarif)) {
        try {
            parsed = parseSkillSpectorJson(readJson(cachedJson));
        } catch {
            // A damaged cache entry needs a fresh scan.
        }
    }
    const cacheHit = parsed !== undefined;
    if (parsed) {
        if (verbose) echo(`SkillSpector cache hit for ${source.plugin} (${contentHash.slice(0, 12)})`);
    } else {
        mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
        const staging = mkdtempSync(join(cacheDir, 'pending-'));
        try {
            const json = join(staging, SCAN_JSON_NAME);
            const sarif = join(staging, SCAN_SARIF_NAME);
            const scanArgs = [
                'scan',
                source.pluginRoot,
                '--format',
                'json',
                '--output',
                json,
                '--report',
                `sarif=${sarif}`,
                '--show-suppressed',
            ];
            if (!options.llm) scanArgs.push('--no-llm');
            if (useLocalBaseline) scanArgs.push('--baseline', localBaseline);
            else if (useShippedBaseline) scanArgs.push('--use-shipped-baseline');
            if (verbose) echo(`Scanning ${source.pluginRoot} with SkillSpector...`);
            const scanned = await runSkillspector(binary, scanArgs, options.timeoutSeconds, executor);
            if (scanned.outcome === 'timeout') throw new Error(`timeout after ${options.timeoutSeconds}s`);
            if (!scanCompleted(scanned)) throw new Error(scanned.stderr.trim() || `exit ${scanned.exitCode}`);
            parsed = parseSkillSpectorJson(readJson(json));
            renameSync(sarif, cachedSarif);
            renameSync(json, cachedJson);
        } catch (error) {
            const message = `SkillSpector scan failed: ${error instanceof Error ? error.message : String(error)}`;
            const record = unscannedRecord(source, options, contentHash, message, {
                baselinePath,
                usedShippedBaseline: useShippedBaseline,
                trustedMarketplace: trusted,
            });
            writeRecord(scopeRoot, record, extraScopeRoots);
            echo(formatSummary(record));
            failOrWarn(options, message);
            return record;
        } finally {
            rmSync(staging, { recursive: true, force: true });
        }
    }
    const reports = persistReports(scopeRoot, source.plugin, cachedJson, cachedSarif);
    for (const extra of extraScopeRoots) {
        if (resolve(extra) !== resolve(scopeRoot)) persistReports(extra, source.plugin, cachedJson, cachedSarif);
    }
    const record: ScanRecord = {
        schemaVersion: 1,
        plugin: source.plugin,
        pluginRoot: source.pluginRoot,
        contentHash,
        status: 'scanned',
        score: parsed.score,
        counts: parsed.counts,
        newFindings: parsed.newFindings,
        baselineFindings: parsed.baselineFindings,
        coveragePercent: parsed.coveragePercent,
        failOn: options.failOn,
        policy: options.policy,
        llm: options.llm,
        baselinePath,
        usedShippedBaseline: useShippedBaseline,
        trustedMarketplace: trusted,
        jsonReportPath: reports.jsonReportPath,
        sarifReportPath: existsSync(reports.sarifReportPath) ? reports.sarifReportPath : null,
        scannedAt: new Date().toISOString(),
        cacheHit,
    };
    writeRecord(scopeRoot, record, extraScopeRoots);
    echo(formatSummary(record));

    const gated = gatedCount(parsed.counts, options.failOn);
    if (gated > 0) {
        const message = `SkillSpector found ${gated} new ${options.failOn === 'high' ? 'CRITICAL/HIGH' : 'CRITICAL'} finding(s) not in the baseline`;
        failOrWarn(options, message);
    }
    return record;
}

function listInstalledPlugins(scopeRoot: string): Map<string, Set<string>> {
    const root = join(resolve(scopeRoot), '.superskill', 'manifests');
    const plugins = new Map<string, Set<string>>();
    if (!existsSync(root) || !statSync(root).isDirectory()) return plugins;
    for (const target of readdirSync(root)) {
        try {
            assertSafePathSegment(target, 'target name');
        } catch {
            continue;
        }
        const targetDir = join(root, target);
        try {
            if (!statSync(targetDir).isDirectory()) continue;
        } catch {
            continue;
        }
        for (const plugin of readdirSync(targetDir)) {
            try {
                assertSafePathSegment(plugin, 'plugin name');
                const path = installManifestPath(scopeRoot, target, plugin);
                if (!existsSync(path)) continue;
                const hashes = plugins.get(plugin) ?? new Set<string>();
                plugins.set(plugin, hashes);
                try {
                    hashes.add(readInstallManifest(path).upstream.canonicalHash);
                } catch {
                    hashes.add('unknown');
                }
            } catch {
                // Ignore unsafe names.
            }
        }
    }
    return new Map([...plugins].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
}

function readScanRecord(scopeRoots: readonly string[], plugin: string): ScanRecord | undefined {
    for (const scopeRoot of scopeRoots) {
        const record = readScanRecordAt(scopeRoot, plugin);
        if (record !== undefined) return record;
    }
    return undefined;
}

function readScanRecordAt(scopeRoot: string, plugin: string): ScanRecord | undefined {
    const path = join(pluginScanDir(scopeRoot, plugin), SCAN_RECORD_NAME);
    if (!existsSync(path)) return undefined;
    try {
        const record = readJson(path) as ScanRecord;
        if (
            record?.schemaVersion !== 1 ||
            record.plugin !== plugin ||
            (record.status !== 'scanned' && record.status !== 'unscanned') ||
            typeof record.contentHash !== 'string' ||
            !Number.isSafeInteger(record.counts?.critical) ||
            !Number.isSafeInteger(record.counts?.high)
        )
            return undefined;
        return record;
    } catch {
        return undefined;
    }
}

/** Doctor rows for installed plugins whose scan is missing, stale, or has new gated findings. */
export function listScanDoctorRows(scopeRoots: readonly string[]): ScanDoctorRow[] {
    const rows: ScanDoctorRow[] = [];
    const seen = new Set<string>();
    for (const scopeRoot of scopeRoots) {
        for (const [plugin, hashes] of listInstalledPlugins(scopeRoot)) {
            const key = `${resolve(scopeRoot)}\0${plugin}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const record = readScanRecord(scopeRoots, plugin);
            if (record === undefined || record.status === 'unscanned') {
                rows.push({
                    plugin,
                    issue: 'unscanned',
                    detail: record?.unscannedReason ?? 'no SkillSpector scan record',
                });
                continue;
            }
            if (hashes.size !== 1 || !hashes.has(record.contentHash)) {
                rows.push({
                    plugin,
                    issue: 'stale-hash',
                    detail: 'scan does not match all installed target manifests',
                });
            }
            const gated = gatedCount(record.counts, 'high');
            if (gated > 0) {
                rows.push({
                    plugin,
                    issue: 'new-findings',
                    detail: `${record.counts.critical} CRITICAL, ${record.counts.high} HIGH not in the baseline`,
                });
            }
        }
    }
    return rows;
}

/** Human-readable doctor lines for scan health. */
export function formatScanDoctorRows(rows: readonly ScanDoctorRow[]): string[] {
    if (rows.length === 0) return ['scan: no unscanned, stale, or new CRITICAL/HIGH plugin findings'];
    return rows.map((row) => `scan: ${row.plugin}: ${row.issue} — ${row.detail}`);
}
