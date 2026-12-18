import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, relative, resolve, sep } from 'node:path';
import { cwd } from 'node:process';
import {
    type ContentType,
    type DimensionScore,
    evaluate as evaluateContent,
    getDataRoot,
    hashBytes,
    hashContent,
    loadPackagedRubric,
    loadRubric,
    pathIsOrUnder,
    type QualityReport,
    type Rubric,
    resolveContentName,
    resolveContentPath,
    type Target,
} from '@gobing-ai/superskill-core';
import { echo, echoError } from '@gobing-ai/ts-utils';
import { z } from 'zod';
import { resolveMcpSkillScope } from '../commands/mcp-project-scope';
import type { DbAdapter } from '../store';
import { openStore } from '../store/db';
import { EvaluationDao } from '../store/evaluations';
import { publishProjectSnapshot, validateProjectHistoryStorage } from '../store/project-history';

// ── Types ────────────────────────────────────────────────────────────────────

/** Options for the evaluate operation. */
export interface EvaluateOptions {
    /** Target agent (defaults to 'claude'). */
    target?: Target;
    /** Output as JSON instead of human-readable table. */
    json?: boolean;
    /** Persist the evaluation to the SQLite store. */
    save?: boolean;
    /** Treat a persistence failure as fatal. Internal transactional seam used by evolve verification. */
    requireSave?: boolean;
    /** Operation label stored in the evaluations table (defaults to 'evaluate'; refine passes 'refine'). */
    operation?: string;
    /** Inject an already-open DbAdapter (e.g. from F013 evolve or tests). When absent and `save` is true, openStore() is called. */
    adapter?: DbAdapter;
    /** Path to a rubric file → envelope-out mode: emit scoring work-order JSON (with --json). No scoring, no DB write. */
    rubric?: string;
    /** Path to an agent-produced scores JSON → ingest-in mode: validate against rubric, persist (with --save). */
    ingest?: string;
    /** Show evaluation history from the store for the given content (--history mode). */
    history?: boolean;
    /** Read-only MCP work-order mode: fixed packaged rubric, allowlisted project root scope. */
    mcpWorkOrder?: boolean;
    /** Project root authorizing an MCP work order (required with `mcpWorkOrder`). */
    projectRoot?: string;
    /** With `save`: publish an immutable project history snapshot after a project-local heuristic save. */
    publishProjectHistory?: boolean;
    /**
     * Directory that relative markdown links in the content resolve against. Defaults to the
     * evaluated file's own directory, which is what relative links mean. Override when the content
     * is authored to live somewhere else — a scaffold template scored as if already at a project root.
     */
    basePath?: string;
    /** Internal seam: score staged text against the logical file's basePath and identity without writing to disk. */
    contentOverride?: string;
}

/** Show prior evaluation rows from the SQLite store for a given content type and name. */
async function showHistory(type: ContentType, contentName: string, opts: EvaluateOptions): Promise<void> {
    const adapter = opts.adapter ?? (await openStore());
    const dao = new EvaluationDao(adapter);
    const rows = await dao.getEvaluations(type, contentName);

    if (rows.length === 0) {
        echo(`No evaluation history for ${contentName}.`);
        return;
    }

    const cols = { date: 19, agg: 9, verdict: 7 };
    const lines: string[] = [];
    lines.push(`Evaluation history for ${contentName} (${rows.length} entries):`);
    lines.push('');
    const header = `${'Date'.padEnd(cols.date)}  ${'Aggregate'.padEnd(cols.agg)}  ${'Verdict'.padEnd(cols.verdict)}  Scorer`;
    lines.push(header);
    lines.push('-'.repeat(header.length));

    for (const row of rows) {
        const date = new Date(row.created_at).toISOString().slice(0, 19).replace('T', ' ');
        const agg = row.aggregate.toFixed(2).padEnd(cols.agg);
        const verdict = (row.aggregate >= 0.7 ? 'PASS' : 'FAIL').padEnd(cols.verdict);
        const scorer = row.scorer ?? 'heuristic';
        const rv = row.rubric_version ? ` v${row.rubric_version}` : '';
        lines.push(`${date.padEnd(cols.date)}  ${agg}  ${verdict}  ${scorer}${rv}`);
    }

    echo(lines.join('\n'));
}

/**
 * Directory that relative markdown links resolve against: the caller's override, else the
 * evaluated file's own directory.
 *
 * Single source for the default so the heuristic path and `emitEnvelope`'s baseline cannot
 * diverge — the Scorer's deltas are only comparable while both score on the same basis. An empty
 * `--base-path ""` is meaningless as a directory and deliberately falls back to the default.
 */
function resolveBasePath(resolvedPath: string, opts?: EvaluateOptions): string {
    return opts?.basePath || dirname(resolvedPath);
}

/** Result of an evaluate call, including the exact persisted row when `save` succeeds. */
export interface EvaluationResult extends QualityReport {
    evaluationId?: number;
}

// ── Core ─────────────────────────────────────────────────────────────────────

/**
 * Score content across type-specific quality dimensions.
 *
 * Three modes:
 * - **Heuristic** (default): deterministic F009 evaluators, equal-weighted aggregate.
 * - **Envelope-out** (`--rubric <file> --json`): emit a scoring work-order JSON for the agent. No scoring, no DB write.
 * - **Ingest-in** (`--ingest <scores.json> --save`): validate agent-produced scores against the rubric, persist.
 */
export async function evaluate(
    type: ContentType,
    nameOrPath: string,
    opts?: EvaluateOptions,
): Promise<EvaluationResult | null> {
    if (opts?.mcpWorkOrder) {
        return evaluateWorkOrder(type, nameOrPath, opts);
    }
    if (opts?.publishProjectHistory) {
        validatePublishFlags(type, opts);
    }

    // 1. Resolve path
    const resolvedPath = resolveContentPath(type, nameOrPath);
    if (!resolvedPath) {
        throw Object.assign(new Error(`File not found: ${nameOrPath}`), { code: 2 });
    }
    const publishRoot = opts?.publishProjectHistory ? resolvePublishRoot(resolvedPath) : undefined;

    // History mode: show prior evaluations from the store (E7)
    if (opts?.history) {
        await showHistory(type, resolveContentName(resolvedPath), opts);
        return null;
    }

    // 2. Read content
    let content: string;
    if (opts?.contentOverride !== undefined) {
        content = opts.contentOverride;
    } else {
        try {
            content = await Bun.file(resolvedPath).text();
        } catch {
            throw Object.assign(new Error(`Cannot read file: ${resolvedPath}`), { code: 2 });
        }
    }

    // 3. Resolve target + link base
    const resolvedTarget = opts?.target ?? 'claude';
    const resolvedBasePath = resolveBasePath(resolvedPath, opts);

    // 4. Ingest-in mode: validate + persist agent-produced rubric scores
    if (opts?.ingest) {
        return ingestScores(type, resolvedPath, resolvedTarget, opts);
    }

    // 5. Envelope-out mode: emit rubric + content + baseline as JSON work order
    if (opts?.rubric) {
        return emitEnvelope(type, resolvedPath, content, resolvedTarget, opts);
    }

    // 6. Heuristic mode (default): deterministic F009 evaluators.
    // basePath defaults to the file's own directory — relative links in a doc resolve against it.
    // Link credit is additive only (see scoreCompleteness), so defaulting it on never lowers a score.
    const report: EvaluationResult = evaluateContent(type, content, resolvedTarget, resolvedBasePath);
    report.content = resolveContentName(resolvedPath);
    applyRubricWeightingAndVerdict(type, report, opts);

    if (opts?.save) {
        try {
            const adapter = opts.adapter ?? (await openStore());
            const sourcePath = attributableSourcePath(type, resolvedPath);
            report.evaluationId = await new EvaluationDao(adapter).insertEvaluation({
                content_type: type,
                content_name: resolveContentName(resolvedPath),
                target_agent: resolvedTarget,
                operation: (opts.operation as 'evaluate' | 'refine' | 'evolve') ?? 'evaluate',
                aggregate: report.aggregate,
                dimensions: report.dimensions as Record<string, { score: number; note: string }>,
                file_hash:
                    opts.contentOverride !== undefined ? hashBytes(opts.contentOverride) : hashContent(resolvedPath),
                scorer: 'heuristic',
                ...(sourcePath !== undefined ? { source_path: sourcePath } : {}),
            });
            if (publishRoot !== undefined) {
                try {
                    await publishProjectSnapshot(adapter, publishRoot);
                } catch (err) {
                    const detail = err instanceof Error ? err.message : String(err);
                    throw Object.assign(
                        new Error(
                            `Project history publication failed: ${detail}. The evaluation score was saved; the previous snapshot was retained.`,
                        ),
                        { code: 1 },
                    );
                }
            }
        } catch (err) {
            if (opts.requireSave || opts.publishProjectHistory) throw err;
            const msg = err instanceof Error ? err.message : String(err);
            echoError(`Warning: failed to save evaluation: ${msg}`);
        }
    }

    return report;
}

/** Reject incompatible flags for `--publish-project-history` before any file or store access. */
function validatePublishFlags(type: ContentType, opts: EvaluateOptions): void {
    if (type !== 'skill') {
        throw Object.assign(new Error('--publish-project-history supports only skill evaluations'), { code: 1 });
    }
    if (!opts.save) {
        throw Object.assign(new Error('--publish-project-history requires --save'), { code: 1 });
    }
    const conflicts: Array<[string, unknown]> = [
        ['--ingest', opts.ingest],
        ['--rubric', opts.rubric],
        ['--history', opts.history],
        ['--mcp-work-order', opts.mcpWorkOrder],
    ];
    for (const [flag, value] of conflicts) {
        if (value) {
            throw Object.assign(new Error(`--publish-project-history does not accept ${flag}`), { code: 1 });
        }
    }
}

/** Resolve the project-local publish root, or reject a non-local store or out-of-root skill. */
function resolvePublishRoot(resolvedPath: string): string {
    const root = getDataRoot();
    const projectRoot = cwd();
    if (resolve(root) !== resolve(projectRoot)) {
        throw Object.assign(
            new Error(
                '--publish-project-history requires a project-local evaluation store (.superskill in the project root)',
            ),
            { code: 1 },
        );
    }
    const realRoot = realpathSync(root);
    if (realRoot === realpathSync(homedir())) {
        throw Object.assign(
            new Error(
                '--publish-project-history requires a project-local evaluation store (.superskill in the project root)',
            ),
            { code: 1 },
        );
    }
    validateProjectHistoryStorage(realRoot);
    const realSkill = realpathSync(resolvedPath);
    if (!pathIsOrUnder(realRoot, realSkill)) {
        throw Object.assign(
            new Error('--publish-project-history requires the skill file to lie inside the project root'),
            {
                code: 1,
            },
        );
    }
    return realRoot;
}

/** Attribute a saved skill row when the selected store is project-local and owns the canonical file. */
function attributableSourcePath(type: ContentType, resolvedPath: string): string | undefined {
    if (type !== 'skill') return undefined;
    const root = getDataRoot();
    if (resolve(root) !== resolve(cwd())) return undefined;
    try {
        const realRoot = realpathSync(root);
        if (realRoot === realpathSync(homedir())) return undefined;
        const realFile = realpathSync(resolvedPath);
        if (!pathIsOrUnder(realRoot, realFile)) return undefined;
        return relative(realRoot, realFile).split(sep).join('/');
    } catch {
        return undefined;
    }
}

// ── Scorer Seam (F022) ───────────────────────────────────────────────────────

/** Shape of the agent-produced scores JSON (ingest-in input). */
interface ScoresJson {
    rubric_version: number;
    dimensions: Record<string, { score: number; note: string }>;
}

/** Weighted aggregate: Σ(score × weight). Rubric weights sum to 1.0 (F021 R3). */
function computeWeightedAggregate(scores: Record<string, DimensionScore>, rubric: Rubric): number {
    let sum = 0;
    for (const dim of rubric.dimensions) {
        const entry = scores[dim.name];
        if (entry) {
            sum += entry.score * dim.weight;
        }
    }
    return sum;
}

/**
 * Apply rubric weighting and a verdict/grade to a heuristic report in place.
 *
 * `loadRubric` throws when no rubric ships for the type — in that case the
 * equal-weight aggregate from `evaluateContent` is kept. This is the single
 * source of truth for the default-path aggregate so the envelope baseline and
 * the default report share the same weighting basis (Scorer deltas stay comparable).
 */
function applyRubricWeightingAndVerdict(
    type: ContentType,
    report: QualityReport,
    opts?: EvaluateOptions,
    rubricOverride?: Rubric,
): void {
    try {
        const rubric = rubricOverride ?? loadRubric(type, opts?.rubric ? { path: opts.rubric } : undefined);
        report.aggregate = computeWeightedAggregate(report.dimensions, rubric);
    } catch {
        // No rubric available: keep the equal-weight aggregate from evaluateContent.
    }

    const agg = report.aggregate;
    report.verdict = agg >= 0.7 ? 'PASS' : 'FAIL';
    if (agg >= 0.9) report.grade = 'A';
    else if (agg >= 0.75) report.grade = 'B';
    else if (agg >= 0.6) report.grade = 'C';
    else if (agg >= 0.45) report.grade = 'D';
    else report.grade = 'F';
}

/**
 * Envelope-out: emit `{ type, content_name, target, content, rubric, baseline }` as JSON.
 * No scoring, no DB write, no model call. The agent scores offline and returns via --ingest.
 */
function emitEnvelope(
    type: ContentType,
    resolvedPath: string,
    content: string,
    resolvedTarget: string,
    opts: EvaluateOptions,
    rubricOverride?: Rubric,
): null {
    const rubric = rubricOverride ?? loadRubric(type, { path: opts.rubric });
    const contentName = resolveContentName(resolvedPath);

    // Baseline: heuristic QualityReport, weighted on the same basis as the default
    // report (P2#3) so the Scorer's deltas against the baseline stay comparable.
    const baseline = evaluateContent(type, content, resolvedTarget, resolveBasePath(resolvedPath, opts));
    baseline.content = contentName;
    applyRubricWeightingAndVerdict(type, baseline, opts, rubricOverride);

    const envelope = {
        type,
        content_name: contentName,
        target: resolvedTarget,
        content,
        rubric: { version: rubric.version, type: rubric.type, dimensions: rubric.dimensions },
        baseline,
    };

    echo(JSON.stringify(envelope, null, 2));
    return null;
}

/**
 * MCP work-order mode (ADR-043): emit the scoring work order for one authorized project skill.
 * Rejects every mutating or override mode before the scope is resolved or any source is read, and
 * pins the packaged rubric for both the emitted rubric and the weighted baseline.
 */
async function evaluateWorkOrder(type: ContentType, nameOrPath: string, opts: EvaluateOptions): Promise<null> {
    if (type !== 'skill') {
        throw Object.assign(new Error('--mcp-work-order supports only skill evaluations'), { code: 1 });
    }
    const rejected: Array<[string, unknown]> = [
        ['--save', opts.save],
        ['--publish-project-history', opts.publishProjectHistory],
        ['--ingest', opts.ingest],
        ['--history', opts.history],
        ['--rubric', opts.rubric],
    ];
    for (const [flag, value] of rejected) {
        if (value) {
            throw Object.assign(new Error(`--mcp-work-order does not accept ${flag}`), { code: 1 });
        }
    }
    const scope = resolveMcpSkillScope(opts.projectRoot, nameOrPath);
    let content: string;
    try {
        content = await Bun.file(scope.skillPath).text();
    } catch {
        throw Object.assign(new Error(`Cannot read file: ${scope.skillPath}`), { code: 2 });
    }
    const rubric = loadPackagedRubric(type);
    return emitEnvelope(type, scope.skillPath, content, opts.target ?? 'claude', opts, rubric);
}

/**
 * Ingest-in: validate agent-produced scores against the rubric, compute weighted aggregate, persist.
 * On validation failure: throw with code=1 and field name — no row inserted.
 */

/**
 * F6 (task 0127 R6): static shape/value schema for agent-authored scores, applied before the
 * dynamic exact-rubric-dimension comparison below. Nothing is persisted before both layers pass.
 * Every rubric dimension must appear exactly once with a finite score in [0,1] and a non-empty
 * string note; unexpected dimension names are rejected by the dynamic comparison.
 */
const scoresDocumentSchema = z.object({
    rubric_version: z.number().int(),
    dimensions: z.record(
        z.string(),
        z.object({
            score: z.number().finite().min(0).max(1),
            note: z.string().min(1),
        }),
    ),
});

async function ingestScores(
    type: ContentType,
    resolvedPath: string,
    resolvedTarget: string,
    opts: EvaluateOptions,
): Promise<EvaluationResult> {
    const rubric = loadRubric(type, opts.rubric ? { path: opts.rubric } : {});
    const contentName = resolveContentName(resolvedPath);
    const ingestPath = opts.ingest;
    if (!ingestPath) {
        throw Object.assign(new Error('No scores file provided'), { code: 1, field: 'ingest' });
    }

    // Read + parse scores JSON
    let raw: string;
    try {
        raw = readFileSync(ingestPath, 'utf-8');
    } catch {
        throw Object.assign(new Error(`Cannot read scores file: ${ingestPath}`), { code: 2 });
    }

    let rawParsed: unknown;
    try {
        rawParsed = JSON.parse(raw);
    } catch {
        throw Object.assign(new Error(`Invalid JSON in scores file: ${opts.ingest}`), { code: 1, field: 'json' });
    }

    // F6 (task 0127 R6): parse unknown, validate shape/values, only then mutate.
    const shapeResult = scoresDocumentSchema.safeParse(rawParsed);
    if (!shapeResult.success) {
        const issue = shapeResult.error.issues[0];
        const path = issue && issue.path.length > 0 ? issue.path.join('.') : 'root';
        throw Object.assign(
            new Error(`Invalid scores document at ${path}: ${issue ? issue.message : 'invalid shape'}`),
            {
                code: 1,
                field: path,
            },
        );
    }
    const scores: ScoresJson = shapeResult.data;

    // Validate rubric_version matches
    if (scores.rubric_version !== rubric.version) {
        throw Object.assign(
            new Error(`rubric_version mismatch: scores has ${scores.rubric_version}, rubric has ${rubric.version}`),
            { code: 1, field: 'rubric_version', actual: scores.rubric_version },
        );
    }

    // Validate every rubric dimension is present, no extras, scores in [0,1]
    const rubricDimNames = new Set(rubric.dimensions.map((d) => d.name));
    const scoreDimNames = new Set(Object.keys(scores.dimensions));

    for (const dimName of rubricDimNames) {
        if (!scoreDimNames.has(dimName)) {
            throw Object.assign(new Error(`Missing dimension in scores: ${dimName}`), {
                code: 1,
                field: `dimensions.${dimName}.missing`,
            });
        }
    }

    for (const dimName of scoreDimNames) {
        if (!rubricDimNames.has(dimName)) {
            throw Object.assign(new Error(`Unexpected dimension in scores: ${dimName}`), {
                code: 1,
                field: `dimensions.${dimName}.unexpected`,
            });
        }

        const entry = scores.dimensions[dimName];
        if (typeof entry?.score !== 'number' || entry.score < 0 || entry.score > 1) {
            throw Object.assign(new Error(`Score out of range [0,1] for dimension ${dimName}: ${entry?.score}`), {
                code: 1,
                field: `dimensions.${dimName}.score`,
                actual: entry?.score,
            });
        }
    }

    // Build QualityReport with weighted aggregate
    const dimensions = scores.dimensions as Record<string, DimensionScore>;
    const aggregate = computeWeightedAggregate(dimensions, rubric);
    const report: EvaluationResult = {
        content: contentName,
        type,
        target: resolvedTarget,
        aggregate,
        dimensions,
    };

    if (opts.save) {
        try {
            const adapter = opts.adapter ?? (await openStore());
            report.evaluationId = await new EvaluationDao(adapter).insertEvaluation({
                content_type: type,
                content_name: resolveContentName(resolvedPath),
                target_agent: resolvedTarget,
                operation: (opts.operation as 'evaluate' | 'refine' | 'evolve') ?? 'evaluate',
                aggregate: report.aggregate,
                dimensions: report.dimensions as Record<string, { score: number; note: string }>,
                file_hash:
                    opts.contentOverride !== undefined ? hashBytes(opts.contentOverride) : hashContent(resolvedPath),
                scorer: 'rubric',
                rubric_version: rubric.version,
            });
        } catch (err) {
            if (opts.requireSave) throw err;
            const msg = err instanceof Error ? err.message : String(err);
            echoError(`Warning: failed to save evaluation: ${msg}`);
        }
    }

    return report;
}

// ── Output ───────────────────────────────────────────────────────────────────

/**
 * Format a QualityReport for display.
 * - JSON mode: full report as JSON string.
 * - Human mode: aligned table with dimensions, scores, notes, and aggregate.
 */
export function formatEvaluationReport(report: QualityReport, json?: boolean): string {
    if (json) {
        return JSON.stringify(report);
    }

    const lines: string[] = [];
    const dimNames = Object.keys(report.dimensions);
    const maxNameLen = Math.max(...dimNames.map((n) => n.length), 'AGGREGATE'.length);

    for (const name of dimNames) {
        const dim = report.dimensions[name];
        if (!dim) continue;
        const score = dim.score.toFixed(2);
        const padded = name.padEnd(maxNameLen);
        lines.push(`  ${padded}  ${score}  ${dim.note}`);
    }

    lines.push(`  ${'─'.repeat(maxNameLen)}${'─'.repeat(30)}`);
    lines.push(`  ${'AGGREGATE'.padEnd(maxNameLen)}  ${report.aggregate.toFixed(2)}`);

    // Verdict + grade (E5)
    if (report.verdict || report.grade) {
        lines.push('');
        lines.push(`  Verdict: ${report.verdict ?? ''}  Grade: ${report.grade ?? ''}`);
    }

    // Findings + Recommendations (E5)
    const findings: string[] = [];
    const recommendations: string[] = [];
    for (const name of dimNames) {
        const dim = report.dimensions[name];
        if (!dim) continue;
        if (dim.findings) findings.push(...dim.findings.map((f) => `[${name}] ${f}`));
        if (dim.recommendations) recommendations.push(...dim.recommendations.map((r) => `[${name}] ${r}`));
    }

    if (findings.length > 0) {
        lines.push('');
        lines.push('Findings:');
        for (const f of findings) lines.push(`  • ${f}`);
    }
    if (recommendations.length > 0) {
        lines.push('');
        lines.push('Recommendations:');
        for (const r of recommendations) lines.push(`  → ${r}`);
    }

    return lines.join('\n');
}
