import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
    applyChange,
    assertSafePathSegment,
    type Change,
    type ContentType,
    getProposalsDir,
    hashBytes,
    hashContent,
    loadEvalCases,
    loadRubric,
    parseFrontmatter,
    type QualityReport,
    type RubricRef,
    type RuleJudge,
    requiresToolTrace,
    resolveContentName,
    resolveContentPath,
    type Target,
    withSkillMutationGuard,
} from '@gobing-ai/superskill-core';
import { echo, echoError } from '@gobing-ai/ts-utils';
import { z } from 'zod';
import { resolveMcpSkillScope } from '../commands/mcp-project-scope';
import type { DbAdapter, Evaluation, Proposal } from '../store';
import { type EmpiricalCaseOutcome, EvaluationDao } from '../store/evaluations';
import { readProjectHistory } from '../store/project-history';
import { ProposalDao } from '../store/proposals';
import { evaluate } from './evaluate';
import { estimateNoiseFloor, rejectsWithinNoise } from './noise-floor';
import { classifyBalancedVerdicts, createJudgeBackend, type JudgeBackend, pairwiseJudge } from './pairwise-judge';
import {
    alignReplaySplitCases,
    createReplayBackend,
    normalizeReplayOutput,
    type ReplayBackend,
    replaySplit,
} from './replay-runner';
import { validate } from './validate';

// ── Types ────────────────────────────────────────────────────────────────────

/** Options controlling the evolve pipeline's behavior. */
export interface EvolveOptions {
    target?: Target;
    /** ISO date string for filtering evaluations (only those after this date). */
    from?: string;
    /** Write proposal file only, do not apply changes. */
    proposeOnly?: boolean;
    /** Accept and apply a proposal by its `proposal_id`. */
    acceptId?: string;
    /** Reject a proposal by its `proposal_id`. */
    rejectId?: string;
    /** Output machine-readable JSON (envelope-out mode with --propose-only). */
    json?: boolean;
    /** Path to an agent-authored proposal JSON (ingest-in mode). */
    ingest?: string;
    /** Δ-margin gate threshold: post must exceed baseline by at least this (default 0.05). */
    margin?: number;
    /** Internal test seam for isolating non-margin gates without accepting an invalid public margin. */
    skipDeltaGate?: boolean;
    /** Print analysis summary (trend table + score/grade + data sources) without writing a proposal. */
    analyze?: boolean;
    /** Read-only MCP project-history analysis mode: JSON trends from the published project snapshot. */
    mcpProjectHistory?: boolean;
    /** Project root authorizing `mcpProjectHistory` (required with it). */
    projectRoot?: string;
    /** List applied proposal versions from the store. */
    history?: boolean;
    /** Rollback to a prior version by proposal_id (requires --confirm). */
    rollback?: string;
    /** Confirm a destructive operation (required for --rollback). */
    confirm?: boolean;
    /** Enable the empirical behavior gate (requires skills/<name>/eval/cases.yaml). */
    evalGate?: boolean;
    /**
     * Prune (ablation) mode: accept a strictly smaller candidate whose replayed behavior is not
     * worse than baseline. Replaces the heuristic Δ-margin gate, because form heuristics reward
     * length and would veto every deletion. Requires `evalGate` + eval cases; fails closed otherwise.
     */
    prune?: boolean;
    /** Internal test seam for deterministic empirical-gate replay without model calls. */
    replayBackend?: ReplayBackend;
    /** Internal test seam for deterministic rubric judging without model calls. */
    judgeBackend?: JudgeBackend;
    /** Internal test seam for deterministic verification persistence failures. */
    evaluateFn?: typeof evaluate;
    /** Number of judge replays used to estimate the rubric noise floor. */
    judgeReplays?: number;
    /** Fail-loud model-call cap for the empirical gate. */
    judgeBudget?: { maxModelCalls?: number };
    /** Inject an already-open DbAdapter for testing. */
    adapter?: DbAdapter;
}

/** Immutable goal anchor emitted verbatim in every generation brief (design §2.2, anti-drift). */
export interface GenerationAnchor {
    /** Original frontmatter as parsed — never summarised. */
    frontmatter: Record<string, unknown>;
    /** Rubric criterion for this dimension, verbatim. */
    rubric_criteria: string;
    /** Negative constraints (DON'T/NEVER rules) from the description, verbatim. */
    negative_constraints: string[];
}

/** A work-order brief for the Author persona: what dimension, current text, target criterion, anchor. */
export interface GenerationBrief {
    dimension: string;
    current_text: string;
    target_criterion: string;
    anchor: GenerationAnchor;
    /** 16-hex sha256 of the anchor — the agent echoes this in the proposal so the gate detects drift (F024 R3). */
    anchor_hash: string;
}

/** A single dimension's trend over time: earliest score, latest score, delta, and trend direction. */
export interface TrendEntry {
    dimension: string;
    earliest: number;
    latest: number;
    delta: number;
    trend: 'improving' | 'declining' | 'flat';
    /** True when a rubric version boundary exists in the evaluation history (F022 R8). */
    version_boundary?: boolean;
}

/** A concrete change proposed by the evolve operation. */
/**
 * Failure-mode taxonomy (task 0070 R5): every evolve proposal names the failure mode it
 * cures, so proposal history doubles as a failure-mode ledger. Definitions live in
 * cc-skills' skill-engineering-theory reference.
 */
export const FAILURE_MODES = [
    'sprawl',
    'sediment',
    'duplication',
    'no-op',
    'premature-completion',
    'negation',
    'contradiction',
] as const;

/** One of the seven failure modes an evolve proposal may declare it cures. */
export type FailureMode = (typeof FAILURE_MODES)[number];

/** A single agent-authored change within an evolve proposal (the `changes[]` element shape). */
export interface ProposedChange {
    dimension: string;
    location: string;
    current: string;
    proposed: string;
    reason: string;
    /** Which failure mode this change cures (optional for hand-written proposals; validated when present). */
    failure_mode?: FailureMode;
}

/** Summary of an empirical behavior gate run, including per-case outcomes. */
export interface EmpiricalGateSummary {
    /** Aggregate candidate holdout score (`0..1`). */
    hard: number;
    /** Number of holdout cases evaluated. */
    holdout_n: number;
    /** Number of train cases in the eval suite. */
    train_n: number;
    /** Maximum rubric signed-margin standard deviation across rubric cases. */
    noise_floor?: number;
    /** Mean signed rubric margin delta (`candidate - baseline`). */
    rubric_delta?: number;
    /** Pre-set non-inferiority margin used for prune comparisons (never widened by noise). */
    non_inferiority_margin?: number;
    /** Per-case baseline and candidate outcomes with reasons. */
    cases?: EmpiricalCaseOutcome[];
    /** Evidence qualification status for this empirical gate run. */
    evidence_status?: 'measured' | 'missing_cases' | 'missing_holdout' | 'unsupported_trace';
    /** Replay observation scope (e.g. `text-replay-only` or `text-replay+tool-trace`). */
    evidence_scope?: string;
    /** Named missing evidence items when qualification was refused. */
    missing_evidence?: string[];
}

/** Result of an evolve() call: baseline/post scores, delta, changes applied, and proposal path. */
export interface EvolveResult {
    baselineScore: number;
    postScore: number;
    delta: number;
    changesApplied: number;
    proposalPath: string;
    /** True when the double-loop gate rejected the proposal (file restored, proposal stays draft). */
    rejected?: boolean;
    /** Human-readable reason the gate rejected the proposal (names the failed gate). */
    rejectionReason?: string;
    /** Empirical behavior gate summary and per-case outcomes when `--eval-gate` ran. */
    empirical?: EmpiricalGateSummary;
}

/** Skeptic persona verdict carried on an ingested proposal (F024 R4). Absent ⇒ treated as ok. */
export interface SkepticVerdict {
    ok: boolean;
    violations?: string[];
    note?: string;
}
// ── Pure Helpers ─────────────────────────────────────────────────────────────

/**
 * Task 0056 decision C: hooks are analyze-only. Detect whether any apply-capable
 * option is set so `evolve()` can refuse early for hook content.
 */
export function isHookApplyCapableOpt(opts?: EvolveOptions): boolean {
    if (!opts) return false;
    return Boolean(opts.proposeOnly || opts.acceptId || opts.rejectId || opts.ingest || opts.history || opts.rollback);
}
/**
 * Compute per-dimension trends from a list of evaluations (sorted by created_at ASC).
 * Returns empty array when fewer than 2 evaluations exist.
 *
 * Trend classification:
 * - `'improving'` if delta ≥ 0.05
 * - `'declining'` if delta ≤ -0.05
 * - `'flat'` if |delta| < 0.05
 *
 * Version-aware (F022 R8): evaluations are partitioned by rubric_version. Trends are
 * computed within each partition only — a rubric version change is never compared as a
 * regression. When multiple version partitions exist, every TrendEntry carries
 * `version_boundary: true` so callers can flag the boundary.
 *
 * Sorted: declining first, then flat, then improving; within same trend, lowest latest first.
 */
export function computeTrends(evaluations: Evaluation[]): TrendEntry[] {
    if (evaluations.length < 2) return [];

    const ordered = [...evaluations].sort((a, b) => a.created_at - b.created_at);

    // Partition by rubric_version (null/undefined = heuristic group). F022 R8:
    // only compare scores within the same rubric version, or flag a version boundary.
    const partitions = new Map<string, Evaluation[]>();
    for (const record of ordered) {
        const key = record.rubric_version !== undefined ? String(record.rubric_version) : 'heuristic';
        const group = partitions.get(key);
        if (group) {
            group.push(record);
        } else {
            partitions.set(key, [record]);
        }
    }

    const hasVersionBoundary = partitions.size > 1;
    const trends: TrendEntry[] = [];

    for (const group of partitions.values()) {
        if (group.length < 2) continue;

        const dims = new Map<string, { earliest: number; earliestDate: number; latest: number; latestDate: number }>();
        for (const record of group) {
            const dimsData = record.dimensions as Record<string, { score: number }> | undefined;
            if (!dimsData || typeof dimsData !== 'object') continue;
            for (const [dim, { score }] of Object.entries(dimsData)) {
                const existing = dims.get(dim);
                if (!existing) {
                    dims.set(dim, {
                        earliest: score,
                        earliestDate: record.created_at,
                        latest: score,
                        latestDate: record.created_at,
                    });
                } else if (record.created_at > existing.latestDate) {
                    existing.latest = score;
                    existing.latestDate = record.created_at;
                }
            }
        }

        for (const [dimension, { earliest, latest }] of dims) {
            const delta = earliest === latest ? 0 : latest - earliest;
            const trend = delta >= 0.05 ? 'improving' : delta <= -0.05 ? 'declining' : 'flat';
            trends.push({
                dimension,
                earliest,
                latest,
                delta,
                trend,
                ...(hasVersionBoundary ? { version_boundary: true } : {}),
            });
        }
    }

    trends.sort((a, b) => {
        const rank = (t: TrendEntry) => (t.trend === 'declining' ? 0 : t.trend === 'flat' ? 1 : 2);
        const r = rank(a) - rank(b);
        if (r !== 0) return r;
        return a.latest - b.latest;
    });

    return trends;
}

/**
 * Detect whether a content string carries a YAML frontmatter block (`---\n…\n---\n`).
 * Used to gate frontmatter-only code paths so frontmatter-OPTIONAL types (magents) degrade gracefully.
 */
function hasFrontmatter(content: string): boolean {
    if (!content.startsWith('---\n')) return false;
    return /\n---(?=\n|$)/.test(content.slice(4));
}

/** Extract the first non-empty line of a content body as a stable text anchor for body-targeted changes. */
function firstBodyLine(content: string): string {
    for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed) return trimmed;
    }
    return '';
}

/**
 * Generate proposed changes from a quality report and trend table.
 * Only proposes for declining dimensions or flat dimensions below 0.7.
 *
 * Frontmatter-OPTIONAL guard (task 0054): when `content` has no frontmatter (e.g. a plain-markdown
 * magent like AGENTS.md/CLAUDE.md/GEMINI.md), the change targets the body (`location: 'body'`) using
 * the first non-empty line as a text anchor, and `proposed` appends the suggestion — never a
 * `frontmatter.description` edit on a config that has no frontmatter.
 */
export function generateChanges(report: QualityReport, trends: TrendEntry[], content?: string): ProposedChange[] {
    const changes: ProposedChange[] = [];
    const dimMap = new Map(Object.entries(report.dimensions));
    const withFrontmatter = content === undefined ? true : hasFrontmatter(content);
    const bodyAnchor = withFrontmatter ? '' : firstBodyLine(content ?? '');

    for (const trend of trends) {
        if (trend.trend === 'declining' || (trend.trend === 'flat' && trend.latest < 0.7)) {
            const dimData = dimMap.get(trend.dimension);
            const note = dimData?.note ?? '';
            const scoreLine = `Score: ${trend.latest.toFixed(2)} (trend: ${trend.trend}, Δ${trend.delta >= 0 ? '+' : ''}${trend.delta.toFixed(2)}).`;
            if (withFrontmatter) {
                const suggestion = note
                    ? `[Improve ${trend.dimension}]: ${note}`
                    : `[Improve ${trend.dimension}]: review and enhance the description for better ${trend.dimension}.`;
                changes.push({
                    dimension: trend.dimension,
                    location: 'frontmatter.description',
                    current: `${trend.dimension} score: ${trend.latest.toFixed(2)}`,
                    proposed: suggestion,
                    reason: note ? `${scoreLine} Note: "${note}".` : `${scoreLine} Score below threshold.`,
                });
            } else {
                // Frontmatter-less config: target the body. Proposed text appends the suggestion to the
                // first non-empty line so stepApply's text-replace branch can apply it safely.
                const suggestion = note
                    ? `[Improve ${trend.dimension}]: ${note}`
                    : `[Improve ${trend.dimension}]: review and enhance this config for better ${trend.dimension}.`;
                changes.push({
                    dimension: trend.dimension,
                    location: 'body',
                    current: bodyAnchor,
                    proposed: bodyAnchor ? `${bodyAnchor}\n\n${suggestion}` : suggestion,
                    reason: `${scoreLine} Config has no frontmatter; suggesting a body addition rather than a frontmatter.description edit.`,
                });
            }
        }
    }

    return changes;
}

/**
 * Generate a proposal ID in the format `<type>-evolve-<YYYY-MM-DD>-<NNN>`.
 * NNN is the next sequence number, zero-padded to 3 digits.
 */
export function generateProposalId(type: ContentType, _name: string, existingProposals: Proposal[]): string {
    const date = new Date().toISOString().slice(0, 10);
    const seq = String(existingProposals.length + 1).padStart(3, '0');
    return `${type}-evolve-${date}-${seq}`;
}

// ── Generation Seam (F023) ───────────────────────────────────────────────────

/**
 * Extract negative constraints (DON'T/NEVER rules) from a description string.
 * Each rule is returned verbatim. Returns empty array if none found.
 */
function extractNegativeConstraints(description: unknown): string[] {
    if (typeof description !== 'string') return [];
    const constraints: string[] = [];
    for (const line of description.split('\n')) {
        const trimmed = line.trim();
        if (/^(DON['']T|NEVER)\b/i.test(trimmed)) {
            constraints.push(trimmed);
        }
    }
    return constraints;
}

/**
 * Compute a stable 16-hex-char sha256 hash of a generation anchor (F024 R3).
 *
 * The anchor is serialized with its keys in a fixed order so the hash is reproducible
 * across CLI and agent: tampering with or summarising the frontmatter / criteria /
 * constraints changes the hash, which the gate detects as an anchor violation.
 */
export function computeAnchorHash(anchor: GenerationAnchor): string {
    const stable = JSON.stringify({
        frontmatter: anchor.frontmatter,
        rubric_criteria: anchor.rubric_criteria,
        negative_constraints: anchor.negative_constraints,
    });
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(stable);
    return hasher.digest('hex').slice(0, 16);
}

/**
 * Recompute the baseline anchor hash for a content file's current frontmatter (F024 R3).
 * Mirrors the anchor that `emitGenerationEnvelope` emits, so a faithful agent round-trip
 * yields a matching `anchor_hash`. The rubric criterion is omitted (dimension-specific) —
 * the anchor gate guards the frontmatter + negative constraints that bound the goal.
 *
 * Frontmatter-OPTIONAL guard (task 0054): when the content has no frontmatter (e.g. a plain-markdown
 * magent), the hash is computed over an empty frontmatter mapping. This keeps the anchor stable and
 * crash-free without proposing a bogus frontmatter.description edit.
 */
function computeBaselineAnchorHash(content: string): string {
    let frontmatter: Record<string, unknown> = {};
    if (hasFrontmatter(content)) {
        try {
            frontmatter = parseFrontmatter(content).data;
        } catch {
            frontmatter = {};
        }
    }
    return computeAnchorHash({
        frontmatter,
        rubric_criteria: '',
        negative_constraints: extractNegativeConstraints(frontmatter.description),
    });
}

// ── Double-Loop Gate (F024) ──────────────────────────────────────────────────

/** Inputs to the double-loop gate. */
interface GateInput {
    type: ContentType;
    resolvedPath: string;
    /** Staged candidate content validated in memory against `resolvedPath`'s directory/layout. */
    candidateContent: string;
    postScore: number;
    baselineScore: number;
    margin: number;
    /** Internal test seam; never exposed as a CLI option. */
    skipDeltaGate?: boolean;
    /** anchor_hash carried on the ingested proposal (optional — absent ⇒ anchor gate skipped). */
    ingestedAnchorHash?: string;
    /** Baseline anchor hash recomputed from the current file (paired with ingestedAnchorHash). */
    baselineAnchorHash?: string;
    /** Skeptic persona verdict (optional — absent ⇒ treated as ok). */
    skeptic?: SkepticVerdict;
    /** Prune mode: non-inferiority + strictly-smaller acceptance instead of strict improvement. */
    prune?: boolean;
    /** Empirical behavior gate context (optional — absent ⇒ empirical gate skipped). */
    evalGate?: {
        name: string;
        candidateSkillText: string;
        baselineSkillText: string;
        margin: number;
        target: Target;
        replayBackend?: ReplayBackend;
        judgeBackend?: JudgeBackend;
        judgeReplays?: number;
        judgeBudget?: { maxModelCalls?: number };
    };
}

/** Outcome of the double-loop gate: ok, plus the failed gate name + reason when ok=false. */
interface GateResult {
    ok: boolean;
    failedGate?: 'deterministic' | 'delta-margin' | 'prune' | 'empirical' | 'anchor' | 'skeptic';
    reason?: string;
    /** Empirical scores and per-case outcomes captured when the empirical gate ran. */
    empirical?: EmpiricalGateSummary;
}

/**
 * The double-loop gate (design §4). A proposal is accepted only if it passes ALL gates:
 * 1. Deterministic — the rewritten file validates with zero errors (R1).
 * 2. Δ-margin — postScore − baselineScore ≥ margin (R2).
 * 3. Anchor — the ingested anchor_hash matches the recomputed baseline hash (R3).
 * 4. Skeptic — the proposal carries no `skeptic.ok === false` veto (R4).
 *
 * Evaluated in order; the first failure wins and names the gate. No I/O beyond `validate`.
 */
async function runGate(input: GateInput): Promise<GateResult> {
    // 1. Deterministic gate (R1): validate staged content against the logical file's directory/layout.
    const validation = await validate(input.type, input.resolvedPath, {
        contentOverride: input.candidateContent,
    });
    const errorCount = validation.findings.filter((f) => f.severity === 'error').length;
    if (errorCount > 0) {
        return {
            ok: false,
            failedGate: 'deterministic',
            reason: `Deterministic gate failed: rewritten file has ${errorCount} validation error(s).`,
        };
    }

    // 2a. Prune gate: deletion is judged by behavior, never by form heuristics. Without replayable
    // evidence there is no way to show the deleted text was dead weight, so fail closed.
    if (input.prune) {
        const pruneFail = (why: string): GateResult => ({
            ok: false,
            failedGate: 'prune',
            reason: `Prune gate failed: ${why}`,
        });
        if (!input.evalGate) return pruneFail('prune requires --eval-gate (behavior evidence).');
        const cases = loadEvalCases(input.evalGate.name, { contentPath: input.resolvedPath });
        if (!cases?.cases.some((c) => c.split === 'holdout')) {
            return pruneFail(`no holdout eval cases for '${input.evalGate.name}'.`);
        }
        const baseBytes = Buffer.byteLength(input.evalGate.baselineSkillText);
        const candBytes = Buffer.byteLength(input.evalGate.candidateSkillText);
        if (candBytes >= baseBytes) {
            return pruneFail(`candidate (${candBytes} bytes) is not smaller than baseline (${baseBytes} bytes).`);
        }
    }

    // 2b. Δ-margin gate (R2): the post-aggregate must exceed baseline by at least the margin.
    const delta = input.postScore - input.baselineScore;
    if (!input.skipDeltaGate && !input.prune && delta < input.margin) {
        return {
            ok: false,
            failedGate: 'delta-margin',
            reason: `Δ-margin gate failed: Δ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} < required margin ${input.margin.toFixed(2)}.`,
        };
    }

    let empiricalScores: EmpiricalGateSummary | undefined;
    if (input.evalGate) {
        const cases = loadEvalCases(input.evalGate.name, { contentPath: input.resolvedPath });
        if (!cases) {
            return {
                ok: false,
                failedGate: 'empirical',
                reason: `Empirical gate failed: missing eval evidence — no eval/cases.yaml found for '${input.evalGate.name}'.`,
                empirical: {
                    hard: 0,
                    holdout_n: 0,
                    train_n: 0,
                    evidence_status: 'missing_cases',
                    evidence_scope: 'text-replay-only',
                    missing_evidence: ['eval/cases.yaml'],
                    cases: [],
                },
            };
        }
        const holdout = cases.cases.filter((c) => c.split === 'holdout');
        const trainCases = cases.cases.filter((c) => c.split === 'train');
        if (holdout.length === 0) {
            return {
                ok: false,
                failedGate: 'empirical',
                reason: `Empirical gate failed: missing eval evidence — no holdout cases for '${input.evalGate.name}' (train_n=${trainCases.length}, holdout_n=0).`,
                empirical: {
                    hard: 0,
                    holdout_n: 0,
                    train_n: trainCases.length,
                    evidence_status: 'missing_holdout',
                    evidence_scope: 'text-replay-only',
                    missing_evidence: ['holdout cases'],
                    cases: [],
                },
            };
        }
        {
            const rubricCases = holdout.filter((c) => c.reference_kind === 'rubric');
            const detCases = holdout.filter((c) => c.reference_kind !== 'rubric');
            const maxModelCalls = input.evalGate.judgeBudget?.maxModelCalls ?? Number.POSITIVE_INFINITY;
            let modelCalls = 0;
            const consumeModelCalls = (count: number, reason: string): GateResult | null => {
                modelCalls += count;
                if (modelCalls > maxModelCalls) {
                    return {
                        ok: false,
                        failedGate: 'empirical',
                        reason: `Empirical gate budget cap hit: ${modelCalls} model call(s) for ${reason} exceeds max ${maxModelCalls}.`,
                    };
                }
                return null;
            };
            const replayBackend = createReplayBackend(input.evalGate.target, input.evalGate.replayBackend);
            const caseOutcomes: EmpiricalCaseOutcome[] = [];
            const detRegressions: string[] = [];
            const unsupportedDetIds: string[] = [];
            const nonInferiorityMargin = 0;
            const usesToolTrace = detCases.some(
                (c) => c.reference_kind === 'rule' && requiresToolTrace(c.reference as RuleJudge),
            );

            // Phase 1: score deterministic cases (exact/rule) and enforce independent non-regression veto
            let detBaseScore = 0;
            let detCandScore = 0;
            let detN = 0;
            if (detCases.length > 0) {
                const budgetResult = consumeModelCalls(detCases.length * 2, 'deterministic replay');
                if (budgetResult) return budgetResult;
                const baseDet = await replaySplit(replayBackend, input.evalGate.baselineSkillText, detCases, 'holdout');
                const candDet = await replaySplit(
                    replayBackend,
                    input.evalGate.candidateSkillText,
                    detCases,
                    'holdout',
                );
                const alignedDet = alignReplaySplitCases(baseDet, candDet);
                const detKindById = new Map(
                    detCases.map((c) => [c.id, c.reference_kind === 'exact' ? ('exact' as const) : ('rule' as const)]),
                );
                for (const pair of alignedDet) {
                    const kind = detKindById.get(pair.id) ?? 'rule';
                    if (pair.baseline.unsupported || pair.candidate.unsupported) {
                        const why =
                            pair.candidate.unsupportedReason ??
                            pair.baseline.unsupportedReason ??
                            'replay backend cannot observe required tool traces';
                        unsupportedDetIds.push(pair.id);
                        caseOutcomes.push({
                            id: pair.id,
                            kind,
                            baseline: pair.baseline.hard,
                            candidate: pair.candidate.hard,
                            outcome: 'unsupported',
                            reason: why,
                        });
                    } else if (pair.baseline.hard === 1 && pair.candidate.hard === 0) {
                        detRegressions.push(pair.id);
                        caseOutcomes.push({
                            id: pair.id,
                            kind,
                            baseline: pair.baseline.hard,
                            candidate: pair.candidate.hard,
                            outcome: 'regression',
                            reason: 'deterministic pass->fail regression (baseline=1, candidate=0)',
                        });
                    } else if (pair.baseline.hard === 0 && pair.candidate.hard === 1) {
                        caseOutcomes.push({
                            id: pair.id,
                            kind,
                            baseline: pair.baseline.hard,
                            candidate: pair.candidate.hard,
                            outcome: 'pass',
                            reason: 'deterministic improvement (baseline=0, candidate=1)',
                        });
                    } else if (pair.candidate.hard === 1) {
                        caseOutcomes.push({
                            id: pair.id,
                            kind,
                            baseline: pair.baseline.hard,
                            candidate: pair.candidate.hard,
                            outcome: 'pass',
                            reason: 'deterministic pass (baseline=1, candidate=1)',
                        });
                    } else {
                        caseOutcomes.push({
                            id: pair.id,
                            kind,
                            baseline: pair.baseline.hard,
                            candidate: pair.candidate.hard,
                            outcome: 'fail',
                            reason: 'baseline and candidate both failed (baseline=0, candidate=0)',
                        });
                    }
                }
                detBaseScore = baseDet.hard;
                detCandScore = candDet.hard;
                detN = detCases.length;

                // Fail closed before spending any rubric judge budget when trace evidence is unavailable
                if (unsupportedDetIds.length > 0) {
                    return {
                        ok: false,
                        failedGate: 'empirical',
                        reason: `Empirical gate failed: unsupported replay evidence for case(s) [${unsupportedDetIds.join(', ')}] — backend cannot observe tool traces.`,
                        empirical: {
                            hard: detCandScore,
                            holdout_n: detN,
                            train_n: trainCases.length,
                            evidence_status: 'unsupported_trace',
                            evidence_scope: 'text-replay-only',
                            missing_evidence: ['observed tool trace'],
                            ...(input.prune ? { non_inferiority_margin: nonInferiorityMargin } : {}),
                            cases: caseOutcomes,
                        },
                    };
                }

                // Veto immediately before consuming any rubric model calls
                if (detRegressions.length > 0) {
                    return {
                        ok: false,
                        failedGate: 'empirical',
                        reason: `Empirical gate failed: deterministic holdout regression(s) in case(s) [${detRegressions.join(', ')}] (baseline=${detBaseScore.toFixed(2)}, candidate=${detCandScore.toFixed(2)}).`,
                        empirical: {
                            hard: detCandScore,
                            holdout_n: detN,
                            train_n: trainCases.length,
                            evidence_status: 'measured',
                            evidence_scope: usesToolTrace ? 'text-replay+tool-trace' : 'text-replay-only',
                            ...(input.prune ? { non_inferiority_margin: nonInferiorityMargin } : {}),
                            cases: caseOutcomes,
                        },
                    };
                }
            }

            // Phase 2: score rubric cases with balanced counter-order pairwise judge
            let rubricBaseScore = 0;
            let rubricCandScore = 0;
            let maxNoiseFloor = 0;
            let signedDeltaTotal = 0;
            let rubricN = 0;
            const inconclusiveRubricIds: string[] = [];
            const rubricLossIds: string[] = [];
            if (rubricCases.length > 0) {
                const judge = createJudgeBackend(input.evalGate.target, input.evalGate.judgeBackend);
                const judgeReplays = input.evalGate.judgeReplays ?? 3;
                for (const rc of rubricCases) {
                    const replayBudget = consumeModelCalls(2, `rubric replay for ${rc.id}`);
                    if (replayBudget) return replayBudget;
                    const prompt = `[case:${rc.id}] ${rc.prompt}`;
                    const [candRaw, baseRaw] = await Promise.all([
                        replayBackend.run(input.evalGate.candidateSkillText, prompt),
                        replayBackend.run(input.evalGate.baselineSkillText, prompt),
                    ]);
                    const candOutput = normalizeReplayOutput(candRaw).output;
                    const baseOutput = normalizeReplayOutput(baseRaw).output;
                    const rubricRef = rc.reference as RubricRef;
                    // Both mandatory opposite-order calls must fit in budget before dispatch
                    const judgeBudget = consumeModelCalls(2, `balanced pairwise rubric judge for ${rc.id}`);
                    if (judgeBudget) return judgeBudget;
                    const candFirst = await pairwiseJudge(judge, rubricRef, prompt, candOutput, baseOutput, {
                        order: 'candidate-first',
                        seed: 0,
                        temperature: 0,
                    });
                    const baseFirst = await pairwiseJudge(judge, rubricRef, prompt, candOutput, baseOutput, {
                        order: 'baseline-first',
                        seed: 1,
                        temperature: 0,
                    });
                    if (judgeReplays > 0) {
                        const noiseBudget = consumeModelCalls(judgeReplays, `noise-floor replay for ${rc.id}`);
                        if (noiseBudget) return noiseBudget;
                    }
                    const noiseFloor =
                        judgeReplays > 0
                            ? await estimateNoiseFloor(judge, rubricRef, prompt, candOutput, baseOutput, judgeReplays)
                            : 0;
                    const balanced = classifyBalancedVerdicts(candFirst, baseFirst);
                    maxNoiseFloor = Math.max(maxNoiseFloor, noiseFloor);
                    signedDeltaTotal += balanced.signedDelta;

                    if (judgeReplays < 2) {
                        inconclusiveRubricIds.push(rc.id);
                        rubricCandScore += 0.5;
                        rubricBaseScore += 0.5;
                        caseOutcomes.push({
                            id: rc.id,
                            kind: 'rubric',
                            baseline: 0.5,
                            candidate: 0.5,
                            outcome: 'inconclusive',
                            reason: `insufficient judge samples (${judgeReplays} < 2) to characterize disagreement`,
                        });
                    } else if (balanced.outcome === 'inconclusive') {
                        inconclusiveRubricIds.push(rc.id);
                        rubricCandScore += 0.5;
                        rubricBaseScore += 0.5;
                        caseOutcomes.push({
                            id: rc.id,
                            kind: 'rubric',
                            baseline: 0.5,
                            candidate: 0.5,
                            outcome: 'inconclusive',
                            reason: `order-dependent or tie/win disagreement (candidate-first=${candFirst.winner}, baseline-first=${baseFirst.winner})`,
                        });
                    } else if (balanced.outcome === 'tie') {
                        if (noiseFloor > 0) {
                            inconclusiveRubricIds.push(rc.id);
                            rubricCandScore += 0.5;
                            rubricBaseScore += 0.5;
                            caseOutcomes.push({
                                id: rc.id,
                                kind: 'rubric',
                                baseline: 0.5,
                                candidate: 0.5,
                                outcome: 'inconclusive',
                                reason: `noisy tie across replays (noise_floor=${noiseFloor.toFixed(2)})`,
                            });
                        } else {
                            rubricCandScore += 0.5;
                            rubricBaseScore += 0.5;
                            caseOutcomes.push({
                                id: rc.id,
                                kind: 'rubric',
                                baseline: 0.5,
                                candidate: 0.5,
                                outcome: 'tie',
                                reason: 'stable tie across both orders (noise_floor=0.00)',
                            });
                        }
                    } else if (balanced.outcome === 'candidate') {
                        if (rejectsWithinNoise(balanced.signedDelta, noiseFloor)) {
                            inconclusiveRubricIds.push(rc.id);
                            rubricCandScore += 0.5;
                            rubricBaseScore += 0.5;
                            caseOutcomes.push({
                                id: rc.id,
                                kind: 'rubric',
                                baseline: 0.5,
                                candidate: 0.5,
                                outcome: 'inconclusive',
                                reason: `candidate preference (+${balanced.signedDelta.toFixed(2)}) within judge noise floor (${noiseFloor.toFixed(2)})`,
                            });
                        } else {
                            rubricCandScore += 1;
                            caseOutcomes.push({
                                id: rc.id,
                                kind: 'rubric',
                                baseline: 0,
                                candidate: 1,
                                outcome: 'candidate',
                                reason: `concordant candidate win (delta=+${balanced.signedDelta.toFixed(2)}, noise_floor=${noiseFloor.toFixed(2)})`,
                            });
                        }
                    } else if (rejectsWithinNoise(balanced.signedDelta, noiseFloor)) {
                        inconclusiveRubricIds.push(rc.id);
                        rubricCandScore += 0.5;
                        rubricBaseScore += 0.5;
                        caseOutcomes.push({
                            id: rc.id,
                            kind: 'rubric',
                            baseline: 0.5,
                            candidate: 0.5,
                            outcome: 'inconclusive',
                            reason: `baseline preference (${balanced.signedDelta.toFixed(2)}) within judge noise floor (${noiseFloor.toFixed(2)})`,
                        });
                    } else {
                        rubricBaseScore += 1;
                        rubricLossIds.push(rc.id);
                        caseOutcomes.push({
                            id: rc.id,
                            kind: 'rubric',
                            baseline: 1,
                            candidate: 0,
                            outcome: 'baseline',
                            reason: `confirmed baseline win (delta=${balanced.signedDelta.toFixed(2)}, noise_floor=${noiseFloor.toFixed(2)})`,
                        });
                    }
                    rubricN++;
                }
            }

            // Combine scores: weighted average of deterministic + rubric portions
            const totalN = detN + rubricN;
            const baseHard =
                totalN > 0 ? (detBaseScore * detN + (rubricBaseScore / Math.max(rubricN, 1)) * rubricN) / totalN : 0;
            const candHard =
                totalN > 0 ? (detCandScore * detN + (rubricCandScore / Math.max(rubricN, 1)) * rubricN) / totalN : 0;
            const rubricDelta = rubricN > 0 ? signedDeltaTotal / rubricN : undefined;

            empiricalScores = {
                hard: candHard,
                holdout_n: totalN,
                train_n: trainCases.length,
                evidence_status: 'measured',
                evidence_scope: usesToolTrace ? 'text-replay+tool-trace' : 'text-replay-only',
                ...(rubricN > 0 ? { noise_floor: maxNoiseFloor, rubric_delta: rubricDelta ?? 0 } : {}),
                ...(input.prune ? { non_inferiority_margin: nonInferiorityMargin } : {}),
                cases: caseOutcomes,
            };

            const rubricStatsSuffix =
                rubricDelta !== undefined
                    ? `, rubric_delta=${rubricDelta.toFixed(2)}, noise_floor=${maxNoiseFloor.toFixed(2)}`
                    : '';

            if (inconclusiveRubricIds.length > 0) {
                return {
                    ok: false,
                    failedGate: 'empirical',
                    reason: `Empirical gate failed: inconclusive rubric evidence for case(s) [${inconclusiveRubricIds.join(', ')}] (candidate behavior ${candHard.toFixed(2)} vs baseline ${baseHard.toFixed(2)}${rubricStatsSuffix}).`,
                    empirical: empiricalScores,
                };
            }

            if (input.prune && rubricLossIds.length > 0) {
                return {
                    ok: false,
                    failedGate: 'empirical',
                    reason: `Empirical gate failed: confirmed rubric loss in case(s) [${rubricLossIds.join(', ')}] (prune, non_inferiority_margin=${nonInferiorityMargin.toFixed(2)}${rubricStatsSuffix}).`,
                    empirical: empiricalScores,
                };
            }

            const passes = input.prune
                ? candHard + nonInferiorityMargin >= baseHard
                : candHard > baseHard && candHard - baseHard >= input.evalGate.margin;
            if (!passes) {
                return {
                    ok: false,
                    failedGate: 'empirical',
                    reason: `Empirical gate failed: candidate behavior ${candHard.toFixed(2)} ${input.prune ? '<' : '≤'} baseline ${baseHard.toFixed(2)} (${input.prune ? `prune, non_inferiority_margin=${nonInferiorityMargin.toFixed(2)}` : `margin ${input.evalGate.margin.toFixed(2)}`}${rubricStatsSuffix}).`,
                    empirical: empiricalScores,
                };
            }
        }
    }

    // 3. Anchor gate (R3): the ingested anchor_hash must match the recomputed baseline hash.
    if (input.ingestedAnchorHash !== undefined && input.baselineAnchorHash !== undefined) {
        if (input.ingestedAnchorHash !== input.baselineAnchorHash) {
            return {
                ok: false,
                failedGate: 'anchor',
                reason: `Anchor gate failed: anchor_hash mismatch (proposal ${input.ingestedAnchorHash}, baseline ${input.baselineAnchorHash}) — goal anchor was tampered or summarised.`,
            };
        }
    }

    // 4. Skeptic gate (R4): an explicit ok=false veto fails the gate.
    if (input.skeptic && input.skeptic.ok === false) {
        const violations = input.skeptic.violations?.length
            ? ` Violations: ${input.skeptic.violations.join('; ')}.`
            : '';
        return {
            ok: false,
            failedGate: 'skeptic',
            reason: `Skeptic gate failed: the Skeptic reported an anchor/invariant violation.${violations}`,
        };
    }
    return { ok: true, ...(empiricalScores ? { empirical: empiricalScores } : {}) };
}

/**
 * Envelope-out: emit `{ trends, baseline, rubric, briefs }` as JSON to stdout.
 * Each brief carries the immutable goal anchor (frontmatter + rubric criterion + negative constraints) verbatim.
 * No DB write, no model call (design §2.2, invariant #1 + #6).
 */
function emitGenerationEnvelope(
    type: ContentType,
    resolvedPath: string,
    content: string,
    baseline: QualityReport,
    trends: TrendEntry[],
): EvolveResult {
    const rubric = loadRubric(type);
    // Frontmatter-OPTIONAL guard (task 0054): parse only when present; fall back to empty mapping
    // so a plain-markdown magent (AGENTS.md/CLAUDE.md/GEMINI.md) emits a valid envelope without crashing.
    let frontmatter: Record<string, unknown> = {};
    if (hasFrontmatter(content)) {
        try {
            frontmatter = parseFrontmatter(content).data;
        } catch {
            frontmatter = {};
        }
    }
    const description = frontmatter.description;
    const negativeConstraints = extractNegativeConstraints(description);
    const contentName = resolveContentName(resolvedPath);

    // Build a brief for every dimension in the baseline report.
    const dimMap = new Map(Object.entries(baseline.dimensions));
    const rubricByName = new Map(rubric.dimensions.map((d) => [d.name, d]));

    // R3: the anchor_hash the gate later checks is computed from the frontmatter + constraints
    // (dimension-independent), so every brief shares the same baseline anchor hash.
    const anchorHash = computeAnchorHash({
        frontmatter,
        rubric_criteria: '',
        negative_constraints: negativeConstraints,
    });

    const briefs: GenerationBrief[] = [];
    for (const dimName of dimMap.keys()) {
        const rubricDim = rubricByName.get(dimName);
        const dimData = dimMap.get(dimName);
        briefs.push({
            dimension: dimName,
            current_text: typeof description === 'string' ? description : '',
            target_criterion: rubricDim?.criterion ?? `Improve ${dimName}`,
            anchor: {
                frontmatter,
                rubric_criteria: rubricDim?.criterion ?? '',
                negative_constraints: negativeConstraints,
            },
            anchor_hash: anchorHash,
        });
        void dimData; // dimData available for future use; not needed for the brief shape
    }

    const envelope = {
        type,
        content_name: contentName,
        base_hash: hashBytes(content),
        trends,
        baseline,
        rubric: { version: rubric.version, type: rubric.type, dimensions: rubric.dimensions },
        briefs,
    };

    echo(JSON.stringify(envelope, null, 2));
    return {
        baselineScore: baseline.aggregate,
        postScore: baseline.aggregate,
        delta: 0,
        changesApplied: 0,
        proposalPath: '',
    };
}

/**
 * Ingest-in: read agent-authored ProposedChange[] from a JSON file, validate, persist.
 * On accept (opts.acceptId), apply via stepApply + stepVerify.
 * The JSON shape: `{ proposal_id?: string, changes: ProposedChange[] }`.
 */
/**
 * F6 (task 0127 R6): runtime schemas for agent-authored proposal documents. JSON.parse output is
 * treated as unknown; the full envelope and every change must validate BEFORE any DAO lookup or
 * insert, proposal file write, or directory creation. The optional explicit `proposal_id` is
 * segment-checked here and the final (explicit or generated) ID is re-checked below before paths
 * are constructed. TypeScript interfaces (ProposedChange, SkepticVerdict) remain the domain contracts.
 */
const proposedChangeSchema = z.object({
    dimension: z.string().min(1),
    location: z.string().min(1),
    // Insertions legitimately have no current text — presence as a string is required, emptiness is not.
    current: z.string(),
    proposed: z.string().min(1),
    reason: z.string().min(1),
    failure_mode: z.enum(FAILURE_MODES).optional(),
});

const skepticVerdictSchema = z.object({
    ok: z.boolean(),
    // Optional, mirroring the SkepticVerdict domain contract — only types are enforced.
    violations: z.array(z.string()).optional(),
    note: z.string().optional(),
});

const proposalDocumentSchema = z.object({
    proposal_id: z
        .string()
        .refine((value) => {
            try {
                assertSafePathSegment(value, 'proposal_id');
                return true;
            } catch {
                return false;
            }
        })
        .optional(),
    anchor_hash: z.string().min(1).optional(),
    base_hash: z
        .string()
        .regex(/^[a-f0-9]{64}$/i, 'base_hash must be a 64-char SHA-256 hex digest')
        .optional(),
    skeptic: skepticVerdictSchema.optional(),
    changes: z.array(proposedChangeSchema).min(1),
});

async function ingestProposal(
    db: DbAdapter,
    type: ContentType,
    name: string,
    resolvedPath: string,
    ingestPath: string,
    opts: EvolveOptions | undefined,
    baselineScore: number,
): Promise<EvolveResult> {
    let raw: string;
    try {
        raw = readFileSync(ingestPath, 'utf-8');
    } catch {
        throw Object.assign(new Error(`Cannot read proposal file: ${ingestPath}`), { code: 2 });
    }

    let rawParsed: unknown;
    try {
        rawParsed = JSON.parse(raw);
    } catch {
        throw Object.assign(new Error(`Invalid JSON in proposal file: ${ingestPath}`), { code: 1 });
    }

    // F6 (task 0127 R6): parse unknown, validate the envelope and each change, then mutate.
    const check = proposalDocumentSchema.safeParse(rawParsed);
    if (!check.success) {
        const issue = check.error.issues[0];
        const path = issue && issue.path.length > 0 ? issue.path.join('.') : 'root';
        throw Object.assign(
            new Error(`Invalid proposal document at ${path}: ${issue ? issue.message : 'invalid shape'}`),
            {
                code: 1,
            },
        );
    }
    const parsed = check.data;

    const proposalDao = new ProposalDao(db);
    const existingProposals = await proposalDao.getProposals(type, name);
    const proposalId = parsed.proposal_id ?? generateProposalId(type, name, existingProposals);
    try {
        assertSafePathSegment(proposalId, 'proposal_id');
    } catch (err) {
        throw Object.assign(err instanceof Error ? err : new Error(String(err)), { code: 1 });
    }
    if (opts?.acceptId !== undefined && opts.acceptId !== proposalId) {
        throw Object.assign(new Error(`--accept ${opts.acceptId} does not match ingested proposal_id ${proposalId}`), {
            code: 1,
        });
    }

    const capturedBaseHash = parsed.base_hash ?? hashContent(resolvedPath);
    const proposalJson = {
        proposal_id: proposalId,
        base_hash: capturedBaseHash,
        changes: parsed.changes,
        ...(parsed.anchor_hash !== undefined ? { anchor_hash: parsed.anchor_hash } : {}),
        ...(parsed.skeptic !== undefined ? { skeptic: parsed.skeptic } : {}),
    };

    const proposalRecord = await proposalDao.insertProposal({
        content_type: type,
        content_name: name,
        baseline_id: 0,
        proposal_json: proposalJson,
    });

    const proposalsRoot = getProposalsDir();
    const proposalsDir = join(proposalsRoot, type, name);
    mkdirSync(proposalsDir, { recursive: true });
    const proposalPath = join(proposalsDir, `${proposalId}.json`);
    writeFileSync(proposalPath, JSON.stringify(proposalJson, null, 2));

    echo(`Proposal ${proposalId} ingested and persisted (ID: ${proposalRecord.id}).`);

    // If --accept <id> is also provided, apply the ingested proposal through the double-loop gate.
    if (opts?.acceptId) {
        return applyProposalTransaction({
            db,
            type,
            name,
            resolvedPath,
            baselineScore,
            proposalDbId: proposalRecord.id,
            proposalId,
            changes: parsed.changes,
            proposalPath,
            opts,
            enforceGate: true,
            ingestedAnchorHash: parsed.anchor_hash,
            baseHash: capturedBaseHash,
            skeptic: parsed.skeptic,
        });
    }

    echo(`Use --accept ${proposalId} to apply this proposal.`);
    return { baselineScore, postScore: baselineScore, delta: 0, changesApplied: 0, proposalPath };
}

// ── Internal Steps ───────────────────────────────────────────────────────────

async function openDb(opts?: EvolveOptions): Promise<DbAdapter> {
    if (opts?.adapter) return opts.adapter;
    const { openStore } = await import('../store/db');
    return openStore();
}

interface AnalyzeResult {
    evaluations: Evaluation[];
    trends: TrendEntry[];
    baselineScore: number;
    baselineDate: string;
}

async function stepAnalyze(
    db: DbAdapter,
    type: ContentType,
    name: string,
    opts?: EvolveOptions,
): Promise<AnalyzeResult> {
    const evalDao = new EvaluationDao(db);
    let evaluations = await evalDao.getEvaluations(type, name);

    if (opts?.from) {
        const fromMs = Date.parse(opts.from);
        evaluations = evaluations.filter((e) => e.created_at >= fromMs);
    }

    if (evaluations.length === 0) {
        throw Object.assign(
            new Error(
                `No historical evaluations found for ${type}/${name}. Run \`superskill ${type} evaluate ${name} --save\` first to build evaluation history.`,
            ),
            { code: 1 },
        );
    }

    const trends = computeTrends(evaluations);
    const newest = evaluations[0] as Evaluation;
    const baselineScore = newest.aggregate;
    const baselineDate = new Date(newest.created_at).toISOString();

    return { evaluations, trends, baselineScore, baselineDate };
}

async function stepPropose(
    db: DbAdapter,
    type: ContentType,
    name: string,
    report: QualityReport,
    trends: TrendEntry[],
    evaluations: Evaluation[],
    baselineScore: number,
    baselineDate: string,
    content?: string,
): Promise<{
    proposalId: string;
    proposalDbId: number;
    proposalPath: string;
    changes: ProposedChange[];
    proposalRecord: Proposal;
    baseHash?: string;
}> {
    const changes = generateChanges(report, trends, content);
    const proposalDao = new ProposalDao(db);

    const existingProposals = await proposalDao.getProposals(type, name);
    const proposalId = generateProposalId(type, name, existingProposals);

    const baselineId = evaluations[0]?.id ?? 0;
    const baseHash = content !== undefined ? hashBytes(content) : undefined;

    const proposalJson = {
        proposal_id: proposalId,
        ...(baseHash !== undefined ? { base_hash: baseHash } : {}),
        changes,
        trends,
        baselineScore,
        baselineDate,
        evaluationsCount: evaluations.length,
    };
    const proposalRecord = await proposalDao.insertProposal({
        content_type: type,
        content_name: name,
        baseline_id: baselineId,
        proposal_json: proposalJson,
    });
    const id = proposalRecord.id;

    const proposalsRoot = getProposalsDir();
    const proposalDir = join(proposalsRoot, type, name);
    mkdirSync(proposalDir, { recursive: true });

    const today = new Date().toISOString().slice(0, 10);
    const proposalPath = join(proposalDir, `${today}-${proposalId}.md`);

    writeProposalFile(proposalPath, {
        type,
        name,
        baselineScore,
        baselineDate,
        evaluationsCount: evaluations.length,
        trends,
        changes,
        proposalId,
    });

    return { proposalId, proposalDbId: id, proposalPath, changes, proposalRecord, baseHash };
}

function writeProposalFile(
    path: string,
    info: {
        type: ContentType;
        name: string;
        baselineScore: number;
        baselineDate: string;
        evaluationsCount: number;
        trends: TrendEntry[];
        changes: ProposedChange[];
        proposalId: string;
    },
): void {
    const lines: string[] = [];
    lines.push('---');
    lines.push(`proposal_id: ${info.proposalId}`);
    lines.push(`content: ${info.name}`);
    lines.push(`type: ${info.type}`);
    lines.push(`baseline_score: ${info.baselineScore.toFixed(2)}`);
    lines.push(`baseline_date: ${info.baselineDate}`);
    lines.push(`from_evaluations: ${info.evaluationsCount}`);
    lines.push('---');
    lines.push('');
    lines.push(`# Evolution Proposal: ${info.name}`);
    lines.push('');
    lines.push('## Trend analysis');
    lines.push('');
    lines.push('| Dimension | Baseline | Current | Trend |');
    lines.push('|-----------|----------|---------|-------|');

    for (const t of info.trends) {
        const arrow = t.trend === 'improving' ? '↑' : t.trend === 'declining' ? '↓' : '→';
        lines.push(`| ${t.dimension} | ${t.earliest.toFixed(2)} | ${t.latest.toFixed(2)} | ${arrow} ${t.trend} |`);
    }

    lines.push('');
    lines.push('## Proposed changes');
    lines.push('');
    for (let i = 0; i < info.changes.length; i++) {
        const c = info.changes[i];
        if (!c) continue;
        lines.push(`### ${i + 1}. Fix ${c.dimension}`);
        lines.push(`**Location:** ${c.location}`);
        lines.push(`**Current:** ${c.current}`);
        lines.push(`**Proposed:** ${c.proposed}`);
        lines.push(`**Reason:** ${c.reason}`);
        lines.push('');
    }

    writeFileSync(path, lines.join('\n'), 'utf-8');
}

// ── Interactive Review ───────────────────────────────────────────────────────

/**
 * Present proposed changes to the user via a readline interface.
 * Displays a trend table first, then prompts accept/reject/edit/quit per change.
 *
 * @param changes  Proposed changes to review.
 * @param trends  Trend entries for display.
 * @param _createRl  Injectable readline factory for testing.
 * @returns  Accepted and rejected changes.
 */
export async function interactiveReview(
    changes: ProposedChange[],
    trends: TrendEntry[],
    _createRl: typeof createInterface = createInterface,
): Promise<{ accepted: ProposedChange[]; rejected: ProposedChange[] }> {
    const rl = _createRl({ input: process.stdin, output: process.stdout });
    const q = (prompt: string): Promise<string> => new Promise((resolve) => rl.question(prompt, resolve));

    // Display trend table
    echo('\nTrend analysis:');
    for (const t of trends) {
        const arrow = t.trend === 'improving' ? '↑' : t.trend === 'declining' ? '↓' : '→';
        echo(`  ${t.dimension.padEnd(20)} ${t.earliest.toFixed(2)} → ${t.latest.toFixed(2)} ${arrow}`);
    }

    const accepted: ProposedChange[] = [];
    const rejected: ProposedChange[] = [];

    for (let i = 0; i < changes.length; i++) {
        const c = changes[i];
        if (!c) continue;
        echo(`\nChange ${i + 1}/${changes.length}: ${c.dimension}`);
        echo(`  Location: ${c.location}`);
        echo(`  Current:  ${c.current}`);
        echo(`  Proposed: ${c.proposed}`);
        echo(`  Reason:   ${c.reason}`);

        const prompt = '  (a)ccept / (r)eject / (e)dit / (q)uit: ';
        const answer = (await q(prompt)).trim().toLowerCase();

        if (answer === 'q') {
            rejected.push(...changes.slice(i));
            break;
        }

        if (answer === 'a') {
            accepted.push(c);
        } else if (answer === 'e') {
            const edited = (await q('  New proposed text: ')).trim();
            if (edited) {
                accepted.push({ ...c, proposed: edited });
            }
        } else {
            rejected.push(c);
        }
    }

    rl.close();
    return { accepted, rejected };
}

/**
 * Derive the canonical-path cooperative guard key for a content file so all cooperating
 * evolve/refine writers targeting the same underlying file serialize via `withSkillMutationGuard`.
 *
 * @param resolvedPath  Path to the content file.
 * @returns             Lock path under the proposals directory (never inside `skills/`).
 */
export function getSkillMutationGuardPath(resolvedPath: string): string {
    let canonical = resolve(resolvedPath);
    try {
        canonical = realpathSync(resolvedPath);
    } catch {
        // File may not exist yet in edge cases; fall back to resolved path.
    }
    return join(getProposalsDir(), '.locks', hashBytes(canonical));
}

/**
 * Derive the path to the recoverable commit record for a content file.
 *
 * @param resolvedPath  Path to the content file.
 * @returns             Absolute path to the commit record JSON file.
 */
export function getCommitRecordPath(resolvedPath: string): string {
    let canonical = resolve(resolvedPath);
    try {
        canonical = realpathSync(resolvedPath);
    } catch {
        // Fall back to resolved path if canonicalization fails.
    }
    return join(getProposalsDir(), '.commits', `${hashBytes(canonical)}.json`);
}

/**
 * Recoverable commit record persisted across atomic source replacement and DB linkage.
 * Allows restart/reconciliation to distinguish pending, committed, and accepted states.
 */
export interface EvolveCommitRecord {
    /** Proposal identifier (e.g. `skill-evolve-...`). */
    proposal_id: string;
    /** Database primary key of the proposal row. */
    proposal_db_id: number;
    /** Content type (`skill`, `agent`, `command`, `magent`, `hook`). */
    content_type: ContentType;
    /** Logical content name. */
    content_name: string;
    /** Canonical/resolved path of the target file. */
    resolved_path: string;
    /** Path to the `.version-<proposalId>` base snapshot. */
    snapshot_path: string;
    /** SHA-256 hex digest of the original baseline bytes. */
    base_hash: string;
    /** SHA-256 hex digest of the staged candidate bytes. */
    candidate_hash: string;
    /** Commit phase: `pending` (before rename), `committed` (after rename), `accepted` (DB linked). */
    state: 'pending' | 'committed' | 'accepted';
    /** ISO-8601 creation timestamp. */
    created_at: string;
    /** ISO-8601 last-update timestamp. */
    updated_at: string;
}

/** Write `content` to `targetPath` atomically via a same-parent temporary file and `renameSync`. */
function atomicWriteFile(targetPath: string, content: string, mode?: number): void {
    mkdirSync(dirname(targetPath), { recursive: true });
    const tmpPath = join(
        dirname(targetPath),
        `.${basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    try {
        const fileMode = mode ?? (existsSync(targetPath) ? lstatSync(targetPath).mode & 0o777 : 0o600);
        writeFileSync(tmpPath, content, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
        chmodSync(tmpPath, fileMode);
        renameSync(tmpPath, targetPath);
    } catch (err) {
        rmSync(tmpPath, { force: true });
        throw err;
    }
}

function writeCommitRecord(recordPath: string, record: EvolveCommitRecord): void {
    atomicWriteFile(recordPath, JSON.stringify(record, null, 2));
}

function readCommitRecord(recordPath: string): EvolveCommitRecord | null {
    if (!existsSync(recordPath)) return null;
    try {
        if (!lstatSync(recordPath).isFile()) throw new Error('Expected regular commit record file');
        const record = JSON.parse(readFileSync(recordPath, 'utf-8')) as EvolveCommitRecord | null;
        if (!record || typeof record !== 'object') throw new Error('Expected commit record');
        return record;
    } catch (error) {
        throw new Error(`Recovery required: invalid evolve commit record at ${recordPath}`, { cause: error });
    }
}

/**
 * Reconcile an interrupted evolve commit record for `resolvedPath`.
 * Distinguishes `pending`, `committed`, and `accepted` states, rolls back uncommitted
 * candidates only when live bytes still match `candidate_hash`, and preserves independent
 * external edits when the live file has diverged.
 *
 * @param db            Open database adapter.
 * @param resolvedPath  Target content file path.
 * @returns             Reconciliation outcome, including `recoveryRequired` on external divergence.
 */
export async function reconcileEvolveCommit(
    db: DbAdapter,
    resolvedPath: string,
): Promise<{ recovered: boolean; state?: EvolveCommitRecord['state']; recoveryRequired?: boolean; message?: string }> {
    const recordPath = getCommitRecordPath(resolvedPath);
    const record = readCommitRecord(recordPath);
    if (!record) return { recovered: false };
    assertSafePathSegment(record.proposal_id, 'recovery proposal ID');
    if (
        resolve(record.resolved_path) !== resolve(resolvedPath) ||
        resolve(record.snapshot_path) !== resolve(`${resolvedPath}.version-${record.proposal_id}`) ||
        !['pending', 'committed', 'accepted'].includes(record.state) ||
        !/^[a-f0-9]{64}$/i.test(record.base_hash) ||
        !/^[a-f0-9]{64}$/i.test(record.candidate_hash)
    ) {
        throw new Error(`Recovery required: evolve commit record identity mismatch at ${recordPath}`);
    }
    if (record.state === 'accepted') return { recovered: false, state: 'accepted' };

    const proposalDao = new ProposalDao(db);
    const proposals = await proposalDao.getProposals(record.content_type, record.content_name);
    const proposal = proposals.find((p) => p.id === record.proposal_db_id);

    if (record.state === 'pending') {
        const liveHash = existsSync(resolvedPath) ? hashContent(resolvedPath) : '';
        if (liveHash === record.candidate_hash) {
            // Crash occurred right after atomic rename before state transitioned to 'committed'.
            record.state = 'committed';
        } else {
            if (existsSync(record.snapshot_path)) {
                rmSync(record.snapshot_path, { force: true });
            }
            if (proposal && proposal.status !== 'draft') {
                await proposalDao.updateProposalStatus(proposal.id, 'draft', {
                    applied_at: null,
                    verify_id: null,
                });
            }
            rmSync(recordPath, { force: true });
            return {
                recovered: true,
                state: 'pending',
                message: `Cleaned up pending commit record for ${record.proposal_id}; live file preserved.`,
            };
        }
    }

    // record.state === 'committed'
    if (proposal && proposal.status === 'accepted' && proposal.verify_id !== null) {
        writeCommitRecord(recordPath, {
            ...record,
            state: 'accepted',
            updated_at: new Date().toISOString(),
        });
        return { recovered: true, state: 'accepted' };
    }

    const liveHash = existsSync(resolvedPath) ? hashContent(resolvedPath) : '';
    if (liveHash === record.candidate_hash && existsSync(record.snapshot_path)) {
        if (!lstatSync(record.snapshot_path).isFile()) {
            return {
                recovered: false,
                state: 'committed',
                recoveryRequired: true,
                message: `Recovery required: snapshot is not a regular file at ${record.snapshot_path}`,
            };
        }
        const snapshotContent = readFileSync(record.snapshot_path, 'utf-8');
        if (hashBytes(snapshotContent) !== record.base_hash) {
            return {
                recovered: false,
                state: 'committed',
                recoveryRequired: true,
                message: `Recovery required for ${record.proposal_id}: snapshot hash mismatch at ${record.snapshot_path}; live file preserved.`,
            };
        }
        atomicWriteFile(resolvedPath, snapshotContent);
        rmSync(record.snapshot_path, { force: true });
        if (proposal) {
            await proposalDao.updateProposalStatus(proposal.id, 'draft', {
                applied_at: null,
                verify_id: null,
            });
        }
        rmSync(recordPath, { force: true });
        return {
            recovered: true,
            state: 'committed',
            message: `Rolled back uncommitted candidate for ${record.proposal_id} to ${record.snapshot_path}.`,
        };
    }

    return {
        recovered: false,
        state: 'committed',
        recoveryRequired: true,
        message: `Recovery required for ${record.proposal_id}: live file ${resolvedPath} diverged from committed candidate ${record.candidate_hash.slice(0, 12)}; snapshot preserved at ${record.snapshot_path}.`,
    };
}

/**
 * Render `changes` against `baselineContent` in memory without touching disk.
 * Rejects empty, partly unmatched, or (for legacy drafts without `base_hash`) ambiguous snippets.
 */
function renderStagedChanges(
    baselineContent: string,
    changes: ProposedChange[],
    isLegacy: boolean,
    proposalId: string,
): { ok: true; content: string; appliedCount: number } | { ok: false; reason: string } {
    if (changes.length === 0) {
        return { ok: false, reason: `Proposal ${proposalId} has no changes to apply.` };
    }

    let content = baselineContent;
    let appliedCount = 0;

    for (const change of changes) {
        let c: Change;
        if (change.location.startsWith('frontmatter.')) {
            const key = change.location.replace(/^frontmatter\./, '');
            let value: unknown = change.proposed;
            if (key === 'description') {
                let existingDescription: unknown;
                try {
                    existingDescription = parseFrontmatter(content).data?.description;
                } catch {
                    return {
                        ok: false,
                        reason: isLegacy
                            ? `Legacy proposal ${proposalId} has no base_hash and cannot parse frontmatter for "${change.location}"; rebase or regenerate the proposal against the current file.`
                            : `Cannot parse frontmatter for "${change.location}" (${change.dimension}).`,
                    };
                }
                if (isLegacy && change.current.trim().length > 0) {
                    if (typeof existingDescription !== 'string' || !existingDescription.includes(change.current)) {
                        return {
                            ok: false,
                            reason: `Legacy proposal ${proposalId} has no base_hash and frontmatter description does not match stored current text; rebase or regenerate the proposal.`,
                        };
                    }
                }
                if (existingDescription && typeof existingDescription === 'string' && existingDescription.trim()) {
                    value = `${change.proposed}\n\n${existingDescription}`;
                }
            }
            c = { kind: 'frontmatter', key, value };
        } else {
            let bodyStart = 0;
            try {
                const { body } = parseFrontmatter(content);
                bodyStart = content.length - body.length;
            } catch {
                bodyStart = 0;
            }
            const searchRegion = content.slice(bodyStart);
            if (change.current.length === 0 || !searchRegion.includes(change.current)) {
                return {
                    ok: false,
                    reason: isLegacy
                        ? `Legacy proposal ${proposalId} has no base_hash and snippet "${change.current.slice(0, 60)}" was not found in the current file; rebase or regenerate the proposal.`
                        : `Change for ${change.dimension} could not be applied: target "${change.current.slice(0, 60)}" not found in content.`,
                };
            }
            if (isLegacy) {
                const firstIdx = searchRegion.indexOf(change.current);
                const lastIdx = searchRegion.lastIndexOf(change.current);
                if (firstIdx !== lastIdx) {
                    return {
                        ok: false,
                        reason: `Legacy proposal ${proposalId} has no base_hash and snippet "${change.current.slice(0, 60)}" matches multiple locations (ambiguous); rebase or regenerate the proposal.`,
                    };
                }
            }
            c = { kind: 'text', current: change.current, proposed: change.proposed };
        }
        content = applyChange(content, c);
        appliedCount++;
    }

    if (appliedCount === 0 || content.trim().length === 0) {
        return { ok: false, reason: `Proposal ${proposalId} produced an empty or unmatched candidate.` };
    }

    return { ok: true, content, appliedCount };
}

/** Empirical behavior gate context (F024). Absent ⇒ gate skipped. */
export interface EvalGateContext {
    name: string;
    candidateSkillText: string;
    baselineSkillText: string;
    margin: number;
    target: Target;
    replayBackend?: ReplayBackend;
    judgeBackend?: JudgeBackend;
    judgeReplays?: number;
    judgeBudget?: { maxModelCalls?: number };
}

/** Gate inputs threaded into staged candidate evaluation when an apply must pass the double-loop gate (F024). */
interface GateContext {
    /** Original baseline content frozen before staged evaluation. */
    baselineContent: string;
    /** anchor_hash carried on the ingested proposal (optional). */
    ingestedAnchorHash?: string;
    /** Skeptic persona verdict (optional). */
    skeptic?: SkepticVerdict;
    /** Empirical behavior gate context (optional — absent ⇒ empirical gate skipped). */
    evalGate?: EvalGateContext;
}

/**
 * Build the empirical eval-gate context shared by the three apply paths.
 * Returns undefined when the gate is disabled (`opts.evalGate` falsy).
 */
function buildEvalGateContext(
    name: string,
    candidateSkillText: string,
    baselineSkillText: string,
    opts: EvolveOptions | undefined,
): EvalGateContext | undefined {
    if (!opts?.evalGate) return undefined;
    return {
        name,
        candidateSkillText,
        baselineSkillText,
        margin: opts.margin ?? 0.05,
        target: opts.target ?? 'claude',
        replayBackend: opts.replayBackend,
        judgeBackend: opts.judgeBackend,
        judgeReplays: opts.judgeReplays,
        judgeBudget: opts.judgeBudget,
    };
}

interface StagedEvaluationOutcome {
    postScore: number;
    delta: number;
    rejected?: boolean;
    reason?: string;
    captured?: QualityReport;
    empirical?: GateResult['empirical'];
}

/**
 * Evaluate and gate a staged candidate in memory without writing the live file or persisting DB rows.
 */
async function evaluateStagedCandidate(
    type: ContentType,
    resolvedPath: string,
    stagedContent: string,
    baselineScore: number,
    opts: EvolveOptions | undefined,
    db: DbAdapter,
    gate?: GateContext,
): Promise<StagedEvaluationOutcome> {
    let postScore = baselineScore;
    let postReport: QualityReport | undefined;
    let captured: QualityReport | undefined;
    try {
        const report = await (opts?.evaluateFn ?? evaluate)(type, resolvedPath, {
            target: opts?.target,
            adapter: db,
            save: false,
            operation: 'evolve',
            contentOverride: stagedContent,
        });
        if (!report) throw new Error('evaluate returned null in heuristic mode');
        postScore = report.aggregate;
        postReport = report;
        captured = report;
    } catch (err) {
        const detail = err instanceof Error ? ` ${err.message}` : '';
        throw Object.assign(new Error(`Cannot re-evaluate changes.${detail}`), { code: 1 });
    }

    const delta = postScore - baselineScore;

    if (gate) {
        const margin = opts?.margin ?? 0.05;
        const baselineAnchorHash =
            gate.ingestedAnchorHash !== undefined ? computeBaselineAnchorHash(gate.baselineContent) : undefined;
        const gateResult = await runGate({
            type,
            resolvedPath,
            candidateContent: stagedContent,
            postScore: postReport ? postScore : baselineScore,
            baselineScore,
            margin,
            skipDeltaGate: opts?.skipDeltaGate,
            ingestedAnchorHash: gate.ingestedAnchorHash,
            baselineAnchorHash,
            skeptic: gate.skeptic,
            prune: opts?.prune,
            evalGate: gate.evalGate,
        });

        if (!gateResult.ok) {
            return {
                postScore: baselineScore,
                delta: 0,
                rejected: true,
                reason: gateResult.reason,
                ...(gateResult.empirical ? { empirical: gateResult.empirical } : {}),
            };
        }

        return {
            postScore,
            delta,
            captured,
            ...(gateResult.empirical ? { empirical: gateResult.empirical } : {}),
        };
    }

    return { postScore, delta, captured };
}

/**
 * Persist empirical (if any) + heuristic verification evaluation rows and link the proposal as `accepted`
 * in a single atomic `DbAdapter.batch` transaction.
 */
async function persistCommitBatch(
    db: DbAdapter,
    params: {
        type: ContentType;
        name: string;
        target: Target;
        proposalDbId: number;
        captured: QualityReport;
        candidateHash: string;
        empirical?: GateResult['empirical'];
    },
): Promise<void> {
    try {
        await new ProposalDao(db).acceptWithEvaluationsBatch({
            content_type: params.type,
            content_name: params.name,
            target_agent: params.target,
            proposal_db_id: params.proposalDbId,
            aggregate: params.captured.aggregate,
            dimensions: params.captured.dimensions as Record<string, { score: number; note: string }>,
            file_hash: params.candidateHash,
            empirical: params.empirical,
        });
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw Object.assign(new Error(`Cannot persist verification evaluation. ${detail}`), { code: 1 });
    }
}

// ── Analyze / History / Rollback (G2/G3) ─────────────────────────────────────

/** Map an aggregate score (0–1) to a letter grade, mirroring evaluate.ts. */
function scoreToGrade(score: number): string {
    if (score >= 0.9) return 'A';
    if (score >= 0.75) return 'B';
    if (score >= 0.6) return 'C';
    if (score >= 0.45) return 'D';
    return 'F';
}

/** Format the analysis summary for --analyze (no file mutation, no proposal write). */
function formatAnalyze(name: string, analysis: AnalyzeResult): string {
    const { trends, baselineScore, baselineDate, evaluations } = analysis;
    const grade = scoreToGrade(baselineScore);
    const verdict = baselineScore >= 0.7 ? 'PASS' : 'FAIL';
    const gitAvailable = existsSync(join(process.cwd(), '.git'));

    const lines: string[] = [];
    lines.push('=== Evolution Analysis ===');
    lines.push(`Target: ${name}   Score: ${(baselineScore * 100).toFixed(0)}% (${grade})   Status: ${verdict}`);
    lines.push(
        `Available data sources: evaluation-history (${evaluations.length}) · git-history (${gitAvailable ? '✓' : '✗'})`,
    );

    if (trends.length > 0) {
        lines.push('');
        lines.push('| Dimension | Earliest | Latest | Trend |');
        lines.push('|-----------|----------|--------|-------|');
        for (const t of trends) {
            const arrow = t.trend === 'improving' ? '↑' : t.trend === 'declining' ? '↓' : '→';
            lines.push(`| ${t.dimension} | ${t.earliest.toFixed(2)} | ${t.latest.toFixed(2)} | ${arrow} ${t.trend} |`);
        }
    }

    const declining = trends.filter((t) => t.trend === 'declining');
    const flatLow = trends.filter((t) => t.trend === 'flat' && t.latest < 0.7);
    if (declining.length > 0) {
        lines.push(`Patterns: [warning] declining dimensions: ${declining.map((t) => t.dimension).join(', ')}`);
    } else if (flatLow.length > 0) {
        lines.push(`Patterns: [warning] flat-low dimensions: ${flatLow.map((t) => t.dimension).join(', ')}`);
    } else {
        lines.push(`Patterns: [success] ${name} is currently stable at ${(baselineScore * 100).toFixed(0)}%`);
    }

    lines.push(`Baseline date: ${baselineDate}`);
    return lines.join('\n');
}

/** Persist a baseline snapshot to `<resolvedPath>.version-<proposalId>` atomically. */
async function persistVersionSnapshot(backupPath: string, resolvedPath: string, proposalId: string): Promise<string> {
    const versionPath = `${resolvedPath}.version-${proposalId}`;
    const content = readFileSync(backupPath, 'utf-8');
    atomicWriteFile(versionPath, content, lstatSync(backupPath).mode & 0o777);
    rmSync(backupPath, { force: true });
    return versionPath;
}

/**
 * Finalize an apply+verify sequence into an EvolveResult — the shared tail of the
 * ingest-accept, `--accept`, and interactive paths.
 *
 * On a gate rejection the backup was already consumed by `restoreFromBackup`
 * (restore deletes it), so persisting the snapshot would throw ENOENT — the
 * rejected branch must skip the snapshot and report `changesApplied: 0`.
 * Exported for direct tests of the rejection guard.
 */
export async function finalizeApply(
    verdict: { postScore: number; delta: number; rejected?: boolean; reason?: string; backupPath?: string },
    fallbackBackupPath: string,
    resolvedPath: string,
    versionId: string,
    baselineScore: number,
    appliedCount: number,
    proposalPath: string,
    persistSnapshot: typeof persistVersionSnapshot = persistVersionSnapshot,
): Promise<EvolveResult> {
    if (!verdict.rejected) {
        await persistSnapshot(verdict.backupPath ?? fallbackBackupPath, resolvedPath, versionId);
    }
    return {
        baselineScore,
        postScore: verdict.postScore,
        delta: verdict.delta,
        changesApplied: verdict.rejected ? 0 : appliedCount,
        proposalPath,
        ...(verdict.rejected ? { rejected: true, rejectionReason: verdict.reason } : {}),
    };
}

/** Inputs for the single proposal apply/verify/commit transaction (C2). */
export interface ProposalTransactionInput {
    db: DbAdapter;
    type: ContentType;
    name: string;
    resolvedPath: string;
    baselineScore: number;
    proposalDbId: number;
    proposalId: string;
    changes: ProposedChange[];
    proposalPath: string;
    opts?: EvolveOptions;
    /** Ingest and stored-accept paths always enforce the deterministic/delta/persona gates. */
    enforceGate?: boolean;
    ingestedAnchorHash?: string;
    /** Expected SHA-256 hex digest of the baseline source file (absent for legacy drafts). */
    baseHash?: string;
    skeptic?: SkepticVerdict;
    /** Internal test seam for deterministic snapshot-persistence failures. */
    persistSnapshotFn?: typeof persistVersionSnapshot;
}

/**
 * Apply a proposal atomically via staged evaluation and guarded commit.
 *
 * 1. Renders and evaluates the candidate in memory against the logical `resolvedPath` without
 *    exposing unaccepted bytes on the live path.
 * 2. Acquires the canonical-path cooperative guard (`withSkillMutationGuard`) at commit,
 *    rechecks base hash and candidate identity, writes snapshot + recovery record, and
 *    atomically replaces the live file via same-parent rename.
 * 3. Persists verification rows + proposal linkage in one `DbAdapter.batch` transaction.
 */
export async function applyProposalTransaction(input: ProposalTransactionInput): Promise<EvolveResult> {
    assertSafePathSegment(input.proposalId, 'proposal_id');
    const logicalPath = input.resolvedPath;
    if (lstatSync(logicalPath).isSymbolicLink()) input = { ...input, resolvedPath: realpathSync(logicalPath) };

    if (existsSync(getCommitRecordPath(input.resolvedPath))) {
        await withSkillMutationGuard(getSkillMutationGuardPath(input.resolvedPath), async () => {
            const recovery = await reconcileEvolveCommit(input.db, input.resolvedPath);
            if (recovery.recoveryRequired) {
                throw Object.assign(new Error(recovery.message ?? 'Recovery required before verification.'), {
                    code: 1,
                });
            }
        });
    }

    const proposalDao = new ProposalDao(input.db);
    const proposal = (await proposalDao.getProposals(input.type, input.name)).find(
        (candidate) => candidate.id === input.proposalDbId,
    );
    if (!proposal) {
        throw Object.assign(new Error(`Proposal ${input.proposalId} is unavailable for ${input.type}/${input.name}.`), {
            code: 1,
        });
    }
    if (proposal.status !== 'draft') {
        throw Object.assign(
            new Error(`Proposal ${input.proposalId} is ${proposal.status}; only draft proposals can be accepted.`),
            { code: 1 },
        );
    }

    const versionPath = `${input.resolvedPath}.version-${input.proposalId}`;
    if (existsSync(versionPath)) {
        throw Object.assign(
            new Error(
                `Version snapshot already exists for draft proposal ${input.proposalId}; refusing to overwrite it.`,
            ),
            { code: 1 },
        );
    }

    const baselineContent = readFileSync(input.resolvedPath, 'utf-8');
    const liveBaseHash = hashBytes(baselineContent);
    if (input.baseHash !== undefined && liveBaseHash !== input.baseHash) {
        const reason = `Conflict: source file ${input.resolvedPath} drifted since proposal ${input.proposalId} was authored (expected base ${input.baseHash.slice(0, 12)}, current ${liveBaseHash.slice(0, 12)}). Concurrent edits preserved; proposal remains draft.`;
        echoError(reason);
        return {
            baselineScore: input.baselineScore,
            postScore: input.baselineScore,
            delta: 0,
            changesApplied: 0,
            proposalPath: input.proposalPath,
            rejected: true,
            rejectionReason: reason,
        };
    }
    const expectedBaseHash = input.baseHash ?? liveBaseHash;

    const rendered = renderStagedChanges(
        baselineContent,
        input.changes,
        input.baseHash === undefined,
        input.proposalId,
    );
    if (!rendered.ok) {
        echoError(rendered.reason);
        return {
            baselineScore: input.baselineScore,
            postScore: input.baselineScore,
            delta: 0,
            changesApplied: 0,
            proposalPath: input.proposalPath,
            rejected: true,
            rejectionReason: rendered.reason,
        };
    }

    const stagedContent = rendered.content;
    const candidateHash = hashBytes(stagedContent);
    const evalGate = buildEvalGateContext(input.name, stagedContent, baselineContent, input.opts);
    const shouldGate = Boolean(input.enforceGate || evalGate);

    const verdict = await evaluateStagedCandidate(
        input.type,
        logicalPath,
        stagedContent,
        input.baselineScore,
        input.opts,
        input.db,
        shouldGate
            ? {
                  baselineContent,
                  ...(input.ingestedAnchorHash !== undefined ? { ingestedAnchorHash: input.ingestedAnchorHash } : {}),
                  ...(input.skeptic !== undefined ? { skeptic: input.skeptic } : {}),
                  ...(evalGate ? { evalGate } : {}),
              }
            : undefined,
    );

    if (verdict.rejected) {
        echoError(`Gate rejected proposal — ${verdict.reason} Live file untouched; proposal stays draft.`);
        return {
            baselineScore: input.baselineScore,
            postScore: input.baselineScore,
            delta: 0,
            changesApplied: 0,
            proposalPath: input.proposalPath,
            rejected: true,
            rejectionReason: verdict.reason,
            ...(verdict.empirical ? { empirical: verdict.empirical } : {}),
        };
    }

    if (!verdict.captured) {
        throw Object.assign(new Error('Cannot persist verification: candidate evaluation was not captured.'), {
            code: 1,
        });
    }
    const capturedReport = verdict.captured;
    const empirical = verdict.empirical;

    return withSkillMutationGuard(getSkillMutationGuardPath(input.resolvedPath), async () => {
        const lockReconcile = await reconcileEvolveCommit(input.db, input.resolvedPath);
        if (lockReconcile.recoveryRequired) {
            throw Object.assign(new Error(lockReconcile.message ?? 'Recovery required before commit.'), { code: 1 });
        }

        const freshProposal = (await proposalDao.getProposals(input.type, input.name)).find(
            (candidate) => candidate.id === input.proposalDbId,
        );
        if (freshProposal?.status !== 'draft') {
            throw Object.assign(
                new Error(
                    `Proposal ${input.proposalId} is ${freshProposal?.status ?? 'missing'}; only draft proposals can be accepted.`,
                ),
                { code: 1 },
            );
        }
        if (existsSync(versionPath)) {
            throw Object.assign(
                new Error(
                    `Version snapshot already exists for draft proposal ${input.proposalId}; refusing to overwrite it.`,
                ),
                { code: 1 },
            );
        }
        if (hashBytes(stagedContent) !== candidateHash) {
            throw Object.assign(new Error(`Staged candidate identity mismatch for ${input.proposalId}.`), { code: 1 });
        }

        const currentLiveHash = hashContent(input.resolvedPath);
        if (currentLiveHash !== expectedBaseHash) {
            const reason = `Conflict: source file ${input.resolvedPath} changed during verification (expected base ${expectedBaseHash.slice(0, 12)}, current ${currentLiveHash.slice(0, 12)}). Concurrent edits preserved; proposal ${input.proposalId} remains draft.`;
            echoError(reason);
            return {
                baselineScore: input.baselineScore,
                postScore: input.baselineScore,
                delta: 0,
                changesApplied: 0,
                proposalPath: input.proposalPath,
                rejected: true,
                rejectionReason: reason,
            };
        }

        const recordPath = getCommitRecordPath(input.resolvedPath);
        const nowIso = new Date().toISOString();
        const commitRecord: EvolveCommitRecord = {
            proposal_id: input.proposalId,
            proposal_db_id: input.proposalDbId,
            content_type: input.type,
            content_name: input.name,
            resolved_path: input.resolvedPath,
            snapshot_path: versionPath,
            base_hash: expectedBaseHash,
            candidate_hash: candidateHash,
            state: 'pending',
            created_at: nowIso,
            updated_at: nowIso,
        };

        const tempBackupPath = join(
            dirname(input.resolvedPath),
            `.${basename(input.resolvedPath)}.bak-tmp-${process.pid}-${Date.now()}`,
        );
        const tempCandidatePath = join(
            dirname(input.resolvedPath),
            `.${basename(input.resolvedPath)}.cand-tmp-${process.pid}-${Date.now()}`,
        );

        try {
            const sourceMode = lstatSync(input.resolvedPath).mode & 0o777;
            if (input.persistSnapshotFn) {
                writeFileSync(tempBackupPath, baselineContent, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
                chmodSync(tempBackupPath, sourceMode);
                await input.persistSnapshotFn(tempBackupPath, input.resolvedPath, input.proposalId);
            } else {
                atomicWriteFile(versionPath, baselineContent, sourceMode);
            }
            writeCommitRecord(recordPath, commitRecord);
            writeFileSync(tempCandidatePath, stagedContent, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
            chmodSync(tempCandidatePath, sourceMode);

            // Immediate pre-rename recheck against arbitrary external writers.
            const preRenameHash = hashContent(input.resolvedPath);
            if (preRenameHash !== expectedBaseHash) {
                rmSync(tempCandidatePath, { force: true });
                rmSync(versionPath, { force: true });
                rmSync(recordPath, { force: true });
                const reason = `Conflict: source file ${input.resolvedPath} modified immediately before commit (expected base ${expectedBaseHash.slice(0, 12)}, current ${preRenameHash.slice(0, 12)}). Concurrent edits preserved; proposal ${input.proposalId} remains draft.`;
                echoError(reason);
                return {
                    baselineScore: input.baselineScore,
                    postScore: input.baselineScore,
                    delta: 0,
                    changesApplied: 0,
                    proposalPath: input.proposalPath,
                    rejected: true,
                    rejectionReason: reason,
                };
            }

            renameSync(tempCandidatePath, input.resolvedPath);
            writeCommitRecord(recordPath, {
                ...commitRecord,
                state: 'committed',
                updated_at: new Date().toISOString(),
            });

            await persistCommitBatch(input.db, {
                type: input.type,
                name: input.name,
                target: input.opts?.target ?? 'claude',
                proposalDbId: input.proposalDbId,
                captured: capturedReport,
                candidateHash,
                empirical,
            });
        } catch (err) {
            rmSync(tempCandidatePath, { force: true });
            const liveAfterFail = existsSync(input.resolvedPath) ? hashContent(input.resolvedPath) : '';
            const rollbackErrors: string[] = [];

            if (liveAfterFail === candidateHash) {
                // Safe to restore baseline because no external edit overwrote our committed candidate.
                try {
                    atomicWriteFile(input.resolvedPath, baselineContent);
                } catch (rollbackErr) {
                    rollbackErrors.push(
                        `file restore failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
                    );
                }
                if (existsSync(versionPath)) {
                    try {
                        rmSync(versionPath, { force: true });
                    } catch (rollbackErr) {
                        rollbackErrors.push(
                            `snapshot cleanup failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
                        );
                    }
                }
                rmSync(recordPath, { force: true });
            } else if (liveAfterFail !== expectedBaseHash) {
                // External edit occurred after atomic rename: preserve independent bytes and retain recovery evidence.
                const original = err instanceof Error ? err.message : String(err);
                throw Object.assign(
                    new Error(
                        `${original} Recovery required: external edit detected on ${input.resolvedPath}; independent bytes preserved and snapshot retained at ${versionPath}.`,
                    ),
                    { code: 1, cause: err },
                );
            } else {
                // Failure happened before live file was replaced: clean up snapshot + pending commit record.
                if (existsSync(versionPath)) {
                    try {
                        rmSync(versionPath, { force: true });
                    } catch (rollbackErr) {
                        rollbackErrors.push(
                            `snapshot cleanup failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
                        );
                    }
                }
                rmSync(recordPath, { force: true });
            }

            try {
                const reset = await proposalDao.updateProposalStatus(input.proposalDbId, 'draft', {
                    applied_at: null,
                    verify_id: null,
                });
                if (!reset) rollbackErrors.push(`proposal ${input.proposalId} disappeared during rollback`);
            } catch (rollbackErr) {
                rollbackErrors.push(
                    `proposal reset failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
                );
            }

            if (rollbackErrors.length > 0) {
                const original = err instanceof Error ? err.message : String(err);
                throw Object.assign(new Error(`${original} Rollback incomplete: ${rollbackErrors.join('; ')}`), {
                    code: 1,
                    cause: err,
                });
            }
            throw err;
        } finally {
            rmSync(tempBackupPath, { force: true });
        }

        // The DB batch is authoritative once committed; a marker failure must not undo it.
        writeCommitRecord(recordPath, {
            ...commitRecord,
            state: 'accepted',
            updated_at: new Date().toISOString(),
        });

        if (empirical) {
            echo(
                `Empirical behavior: holdout ${empirical.hard.toFixed(2)} (holdout_n=${empirical.holdout_n}, train_n=${empirical.train_n}${empirical.evidence_scope ? `, scope=${empirical.evidence_scope}` : ''}${empirical.noise_floor !== undefined ? `, noise_floor=${empirical.noise_floor.toFixed(2)}` : ''})`,
            );
        }
        const pctStr =
            input.baselineScore > 0
                ? `, ${verdict.delta >= 0 ? '+' : ''}${((verdict.delta / input.baselineScore) * 100).toFixed(1)}%`
                : '';
        echo(
            `Score: ${input.baselineScore.toFixed(2)} → ${verdict.postScore.toFixed(2)} (${verdict.delta >= 0 ? '+' : ''}${verdict.delta.toFixed(2)}${pctStr})`,
        );

        return {
            baselineScore: input.baselineScore,
            postScore: verdict.postScore,
            delta: verdict.delta,
            changesApplied: rendered.appliedCount,
            proposalPath: input.proposalPath,
            ...(empirical ? { empirical } : {}),
        };
    });
}

// ── Core ─────────────────────────────────────────────────────────────────────

/**
 * MCP project-history mode (ADR-043): return attributable skill trends as JSON from the published
 * project snapshot. Runs before legacy store initialization and never opens the live database.
 */
async function analyzeMcpProjectHistory(
    type: ContentType,
    skillPath: string,
    opts: EvolveOptions,
): Promise<EvolveResult> {
    const rejected: Array<[string, unknown]> = [
        ['--from', opts.from],
        ['--propose-only', opts.proposeOnly],
        ['--accept', opts.acceptId],
        ['--reject', opts.rejectId],
        ['--ingest', opts.ingest],
        ['--history', opts.history],
        ['--rollback', opts.rollback],
        ['--confirm', opts.confirm],
        ['--eval-gate', opts.evalGate],
        ['--prune', opts.prune],
    ];
    for (const [flag, value] of rejected) {
        if (value !== undefined && value !== false) {
            throw Object.assign(new Error(`--mcp-project-history does not accept ${flag}`), { code: 1 });
        }
    }
    if (!opts.analyze || !opts.json) {
        throw Object.assign(new Error('--mcp-project-history requires --analyze --json'), { code: 1 });
    }
    if (type !== 'skill') {
        throw Object.assign(new Error('--mcp-project-history supports only skill evaluations'), { code: 1 });
    }
    const scope = resolveMcpSkillScope(opts.projectRoot, skillPath);
    const target = opts.target ?? 'claude';
    const history = await readProjectHistory(scope.root, scope.relativePath, target, 'skill');
    const result =
        history === null
            ? {
                  status: 'no_history',
                  path: scope.relativePath,
                  target,
                  sampleCount: 0,
                  baseline: null,
                  trends: [],
              }
            : {
                  status: 'ok',
                  path: scope.relativePath,
                  target,
                  sampleCount: history.evaluations.length,
                  baseline: history.baseline,
                  trends: computeTrends(history.evaluations),
              };
    echo(JSON.stringify(result, null, 2));
    const score = history?.baseline.score ?? 0;
    return { baselineScore: score, postScore: score, delta: 0, changesApplied: 0, proposalPath: '' };
}

/**
 * The self-evolution loop: analyze historical evaluations, propose improvements,
 * review/apply, and verify score improvement.
 *
 * 5-step workflow:
 * 1. ANALYZE — query evaluations, compute per-dimension trends
 * 2. PROPOSE — generate changes for declining/flat-low dimensions
 * 3. REVIEW — interactive, --propose-only, --accept, or --reject
 * 4. APPLY — apply accepted changes via `applyChange` from F007
 * 5. VERIFY — re-evaluate and display score delta
 */
export async function evolve(type: ContentType, name: string, opts?: EvolveOptions): Promise<EvolveResult> {
    if (opts?.mcpProjectHistory) {
        return analyzeMcpProjectHistory(type, name, opts);
    }
    if (opts?.margin !== undefined && (!Number.isFinite(opts.margin) || opts.margin < 0 || opts.margin > 1)) {
        throw Object.assign(new Error('--margin must be a finite number between 0 and 1'), { code: 1 });
    }
    if (opts?.from !== undefined && Number.isNaN(Date.parse(opts.from))) {
        throw Object.assign(new Error(`Invalid --from date "${opts.from}". Expected an ISO 8601 date.`), { code: 1 });
    }
    for (const [label, value] of [
        ['--accept', opts?.acceptId],
        ['--reject', opts?.rejectId],
        ['--rollback', opts?.rollback],
    ] as const) {
        if (value !== undefined) {
            try {
                assertSafePathSegment(value, `${label} proposal ID`);
            } catch (err) {
                throw Object.assign(err instanceof Error ? err : new Error(String(err)), { code: 1 });
            }
        }
    }

    // Resolve path
    let resolvedPath = resolveContentPath(type, name);
    if (!resolvedPath || !existsSync(resolvedPath)) {
        echoError(`File not found: ${name}`);
        return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
    }
    if (lstatSync(resolvedPath).isSymbolicLink()) resolvedPath = realpathSync(resolvedPath);
    const contentName = resolveContentName(resolvedPath);
    // Task 0056 decision C: hooks are analyze-only. No apply/history/rollback.
    if (type === 'hook' && isHookApplyCapableOpt(opts)) {
        echoError('hook evolve is analyze-only — apply/history/rollback are not supported for hooks.');
        return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    let db: DbAdapter;
    try {
        db = await openDb(opts);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        echoError(`Could not open the evaluation store. ${msg}`);
        return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    // --history: list applied proposal versions (no evaluation needed).
    if (opts?.history) {
        const proposals = await new ProposalDao(db).getProposals(type, contentName);
        const accepted = proposals.filter((p) => p.status === 'accepted');
        if (accepted.length === 0) {
            echo(`No applied versions found for ${type}/${contentName}.`);
            return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
        }
        const lines: string[] = [];
        lines.push(`=== Version History: ${contentName} ===`);
        lines.push('');
        lines.push('| Version | Applied At | Snapshot |');
        lines.push('|---------|------------|----------|');
        for (const p of accepted) {
            const json = typeof p.proposal_json === 'string' ? JSON.parse(p.proposal_json) : p.proposal_json;
            const proposalId = (json as Record<string, unknown>)?.proposal_id as string | undefined;
            const versionId = proposalId ?? `#${p.id}`;
            const appliedAt = p.applied_at ?? 'unknown';
            const versionPath = `${resolvedPath}.version-${versionId}`;
            const hasSnapshot = existsSync(versionPath) ? '✓' : '✗';
            lines.push(`| ${versionId} | ${appliedAt} | ${hasSnapshot} |`);
        }
        echo(lines.join('\n'));
        return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    // --rollback <ver>: restore from a version snapshot (requires --confirm).
    if (opts?.rollback) {
        if (!opts.confirm) {
            echoError('--rollback requires --confirm to proceed.');
            return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
        }
        return withSkillMutationGuard(getSkillMutationGuardPath(resolvedPath), async () => {
            const versionPath = `${resolvedPath}.version-${opts.rollback}`;
            if (!existsSync(versionPath)) {
                echoError(`Version snapshot not found: ${opts.rollback}`);
                return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
            }
            const snapshotContent = readFileSync(versionPath, 'utf-8');
            atomicWriteFile(resolvedPath, snapshotContent);
            echo(`Rolled back ${contentName} to version ${opts.rollback}.`);
            return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
        });
    }

    // Step 1: ANALYZE
    let analysis: AnalyzeResult;
    try {
        analysis = await stepAnalyze(db, type, contentName, opts);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        echoError(msg);
        return { baselineScore: 0, postScore: 0, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    const { trends, baselineScore, baselineDate, evaluations } = analysis;

    // --analyze: print analysis summary and exit (no proposal, no file mutation).
    if (opts?.analyze) {
        echo(formatAnalyze(contentName, analysis));
        return { baselineScore, postScore: baselineScore, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    // Single evaluation edge case
    if (evaluations.length < 2) {
        echo(
            'Only one evaluation found — need at least two for trend analysis. Running evaluation-based proposal instead.',
        );
    }

    // Get baseline report
    let baselineReport: QualityReport;
    try {
        const report = await (opts?.evaluateFn ?? evaluate)(type, resolvedPath, { target: opts?.target });
        if (!report) throw new Error('evaluate returned null in heuristic mode');
        baselineReport = report;
    } catch {
        echoError('Cannot evaluate content.');
        return { baselineScore, postScore: baselineScore, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    // F023: Envelope-out — emit generation briefs as JSON (no DB write, no model call).
    if (opts?.json && opts.proposeOnly) {
        const content = await Bun.file(resolvedPath).text();
        return emitGenerationEnvelope(type, resolvedPath, content, baselineReport, trends);
    }

    // F023: Ingest-in — consume agent-authored ProposedChange[] from a JSON file.
    if (opts?.ingest) {
        return ingestProposal(db, type, contentName, resolvedPath, opts.ingest, opts, baselineScore);
    }

    // Step 3 (early): --reject loads an existing proposal by id and rejects it; no new proposal, no apply.
    if (opts?.rejectId) {
        const proposalDao = new ProposalDao(db);
        const existing = await proposalDao.getProposals(type, contentName);
        const target = existing.find((p) => {
            const json = typeof p.proposal_json === 'string' ? JSON.parse(p.proposal_json) : p.proposal_json;
            return (json as Record<string, unknown>)?.proposal_id === opts.rejectId;
        });
        if (target) {
            await proposalDao.updateProposalStatus(target.id, 'rejected');
            echo(`Proposal ${opts.rejectId} rejected.`);
        } else {
            echoError(`Proposal ${opts.rejectId} not found for ${type}/${contentName}.`);
        }
        return { baselineScore, postScore: baselineScore, delta: 0, changesApplied: 0, proposalPath: '' };
    }

    // Step 3 (early): --accept loads an existing proposal by id and applies *its* changes against *its* id.
    if (opts?.acceptId) {
        const proposalDao = new ProposalDao(db);
        const existing = await proposalDao.getProposals(type, contentName);
        const target = existing.find((p) => {
            const json = typeof p.proposal_json === 'string' ? JSON.parse(p.proposal_json) : p.proposal_json;
            return (json as Record<string, unknown>)?.proposal_id === opts.acceptId;
        });
        if (!target) {
            echoError(`Proposal ${opts.acceptId} not found for ${type}/${contentName}.`);
            return { baselineScore, postScore: baselineScore, delta: 0, changesApplied: 0, proposalPath: '' };
        }
        let acceptedFromStore: ProposedChange[] = [];
        let storedAnchorHash: string | undefined;
        let storedBaseHash: string | undefined;
        let storedSkeptic: SkepticVerdict | undefined;
        try {
            const json =
                typeof target.proposal_json === 'string' ? JSON.parse(target.proposal_json) : target.proposal_json;
            acceptedFromStore = (json?.changes as ProposedChange[]) ?? [];
            storedAnchorHash = json?.anchor_hash as string | undefined;
            storedBaseHash = typeof json?.base_hash === 'string' ? json.base_hash : undefined;
            storedSkeptic = json?.skeptic as SkepticVerdict | undefined;
        } catch {
            acceptedFromStore = [];
        }
        return applyProposalTransaction({
            db,
            type,
            name: contentName,
            resolvedPath,
            baselineScore,
            proposalDbId: target.id,
            proposalId: opts.acceptId,
            changes: acceptedFromStore,
            proposalPath: '',
            opts,
            enforceGate: true,
            ingestedAnchorHash: storedAnchorHash,
            baseHash: storedBaseHash,
            skeptic: storedSkeptic,
        });
    }

    // Step 2: PROPOSE (interactive and --propose-only paths create a fresh draft).
    const proposeContent = await Bun.file(resolvedPath).text();
    const { proposalId, proposalDbId, proposalPath, changes, baseHash } = await stepPropose(
        db,
        type,
        contentName,
        baselineReport,
        trends,
        evaluations,
        baselineScore,
        baselineDate,
        proposeContent,
    );

    // Step 3: REVIEW — --propose-only writes the draft and stops.
    if (opts?.proposeOnly) {
        echo(`Proposal written to: ${proposalPath}`);
        return { baselineScore, postScore: baselineScore, delta: 0, changesApplied: 0, proposalPath };
    }

    // Interactive mode
    const { accepted: acceptedChanges } = await interactiveReview(changes, trends);

    // Steps 4–5: APPLY + VERIFY through the shared transaction seam.
    return applyProposalTransaction({
        db,
        type,
        name: contentName,
        resolvedPath,
        baselineScore,
        proposalDbId,
        proposalId,
        changes: acceptedChanges,
        proposalPath,
        baseHash,
        opts,
    });
}
