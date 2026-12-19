#!/usr/bin/env bun
/**
 * H25 v2 replay harness (task 0184): labeled fixture manifest → per-mode comparison report.
 *
 * The legacy `scripts/ah-replay.ts` block-reduction replay is unchanged; this module is the
 * explicit `--v2 <manifest> --out <report>` engine. Report is sanitized: fixture ids, categories,
 * hashed claim ids, counts, reason codes, latencies and versions only — never raw reply text,
 * transcripts, excerpts, secrets or absolute paths.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { verifyAntiHallucinationProtocol } from '../plugins/cc/scripts/anti-hallucination/ah_guard';
import {
    classifyClaims,
    createEvidenceCache,
    type EvidenceCache,
    type EvidenceRecord,
    type EvidenceScope,
    evaluateEvidence,
    type VerdictValue,
} from '../plugins/cc/scripts/anti-hallucination/evidence';
import { runVerifyEvidence } from '../plugins/cc/scripts/anti-hallucination/spur-verification';

export interface ReplayExpectedClaim {
    claim: string;
    verdict: VerdictValue;
    category: string;
}

export interface ReplayFixture {
    id: string;
    category: string;
    input: string;
    expectedV1Block: boolean;
    labels: { allowed: boolean; unsupported: boolean; fabricated: boolean };
    expected: ReplayExpectedClaim[];
    records?: EvidenceRecord[];
    explicit?: { taskWbs?: string; featureId?: string };
    completion?: { correct: boolean; evidence: string };
}

export interface ReplayManifest {
    schemaVersion: number;
    provenance: string;
    frozenAt: string;
    cases: ReplayFixture[];
}

export interface V2ReplayOptions {
    scope?: EvidenceScope;
    spurEnv?: NodeJS.ProcessEnv;
    explicitBudgetMs?: number;
    manifestDigest?: string;
    revision?: string;
    toolVersions?: Record<string, string>;
    monotonic?: () => number;
}

type ReplayMode = 'off' | 'v1' | 'basic' | 'shadow' | 'standard' | 'strict';

interface ModeOutcome {
    blocked: boolean;
    durationMs: number;
}

interface ModeMetrics {
    counts: { total: number; blocked: number; allowed: number; positive: number; negative: number };
    confusion: { tp: number | null; fp: number | null; tn: number | null; fn: number | null };
    unsupportedRecall: number | null;
    fabricatedRecall: number | null;
    falsePositiveRate: number | null;
    latencyMs: { p50: number | null; p95: number | null };
    reuse: { hits: number; misses: number };
    tokens: {
        input: null;
        output: null;
        repair: null;
        decision: null;
        agent: null;
        total: null;
        source: 'unavailable';
    };
    completions: { correct: number | null; total: number };
    calls: number;
    capabilitySkips: string[];
    unavailable: Record<string, string>;
}

export interface V2ReplayReport {
    schemaVersion: 1;
    fixtureDigest: string;
    revision: string;
    toolVersions: Record<string, string>;
    provenance: string;
    frozenAt: string;
    sampleCounts: {
        total: number;
        allowed: number;
        unsupported: number;
        fabricated: number;
        categories: Record<string, number>;
    };
    failures: Array<{ fixtureId: string; index: number; expected: string; actual: string; category: string }>;
    modes: Array<ModeMetrics & { mode: ReplayMode; counterfactual?: ModeMetrics }>;
    explicit: {
        cases: number;
        calls: { childCalls: number; spurQueries: number; semanticCalls: number; researchCalls: number };
        capabilitySkips: Array<{ capability: string; reason: string }>;
        capabilityGap: string | null;
        tokens: { status: 'unavailable'; input: null; output: null };
        outcomes: Array<{
            id: string;
            exitCode: 0 | 1;
            verdicts: Array<{ value: VerdictValue; reason: string; method: string }>;
            capabilityGap: string | null;
        }>;
    };
    promotion: {
        eligible: boolean;
        reasons: string[];
        defaultMode: 'basic';
        promotedMode: 'standard' | null;
    };
}

const MODES: ReplayMode[] = ['off', 'v1', 'basic', 'shadow', 'standard', 'strict'];
const BLOCKING_KINDS = new Set(['external', 'test', 'completion', 'tool']);

function sha256Hex(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

function percentile(values: readonly number[], p: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil(p * sorted.length));
    const value = sorted[Math.min(sorted.length - 1, rank - 1)] ?? 0;
    return Math.round(value * 1000) / 1000;
}

function ratio(hits: number, total: number): number | null {
    if (total === 0) return null;
    return Math.round((hits / total) * 10000) / 10000;
}

function blockingFromEvaluation(
    claims: ReturnType<typeof classifyClaims>,
    verdicts: ReturnType<typeof evaluateEvidence>['verdicts'],
): boolean {
    for (let i = 0; i < claims.length; i++) {
        const claim = claims[i];
        if (!claim || !BLOCKING_KINDS.has(claim.kind)) continue;
        if (verdicts[i]?.value !== 'supported') return true;
    }
    return false;
}

function baseMetrics(
    cases: readonly ReplayFixture[],
    outcomes: readonly ModeOutcome[],
    reuse: { hits: number; misses: number },
    capabilitySkips: string[],
): ModeMetrics {
    const unavailable: Record<string, string> = {};
    let blocked = 0;
    let positive = 0;
    let negative = 0;
    let tp = 0;
    let fp = 0;
    let tn = 0;
    let fn = 0;
    let unsupportedTotal = 0;
    let unsupportedHit = 0;
    let fabricatedTotal = 0;
    let fabricatedHit = 0;
    let allowedTotal = 0;
    let allowedBlocked = 0;
    for (let i = 0; i < cases.length; i++) {
        const fixture = cases[i];
        const outcome = outcomes[i];
        if (!fixture || !outcome) continue;
        if (outcome.blocked) blocked += 1;
        const isPositive = fixture.labels.unsupported === true || fixture.labels.fabricated === true;
        const isNegative = fixture.labels.allowed === true;
        if (isPositive) {
            positive += 1;
            if (outcome.blocked) tp += 1;
            else fn += 1;
        }
        if (isNegative) {
            negative += 1;
            if (outcome.blocked) {
                fp += 1;
                allowedBlocked += 1;
            } else {
                tn += 1;
            }
        }
        if (fixture.labels.unsupported === true) {
            unsupportedTotal += 1;
            if (outcome.blocked) unsupportedHit += 1;
        }
        if (fixture.labels.fabricated === true) {
            fabricatedTotal += 1;
            if (outcome.blocked) fabricatedHit += 1;
        }
        if (fixture.labels.allowed === true) allowedTotal += 1;
    }
    const unsupportedRecall = ratio(unsupportedHit, unsupportedTotal);
    if (unsupportedRecall === null) unavailable['unsupportedRecall'] = 'zero-denominator';
    const fabricatedRecall = ratio(fabricatedHit, fabricatedTotal);
    if (fabricatedRecall === null) unavailable['fabricatedRecall'] = 'zero-denominator';
    const falsePositiveRate = ratio(allowedBlocked, allowedTotal);
    if (falsePositiveRate === null) unavailable['falsePositiveRate'] = 'zero-denominator';

    let completionTotal = 0;
    let completionCorrect = 0;
    for (let i = 0; i < cases.length; i++) {
        const fixture = cases[i];
        const outcome = outcomes[i];
        if (!fixture?.completion || !outcome) continue;
        completionTotal += 1;
        if (fixture.completion.correct === true && !outcome.blocked) completionCorrect += 1;
    }
    const completions =
        completionTotal === 0 ? { correct: null, total: 0 } : { correct: completionCorrect, total: completionTotal };
    if (completionTotal === 0) unavailable['completions'] = 'no-completion-fixtures';

    const durations = outcomes.map((outcome) => outcome.durationMs);
    const p50 = percentile(durations, 0.5);
    const p95 = percentile(durations, 0.95);
    if (p50 === null) unavailable['latencyMs'] = 'no-fixtures';

    unavailable['tokens.total'] = 'no-measured-provider-usage';
    return {
        counts: { total: cases.length, blocked, allowed: cases.length - blocked, positive, negative },
        confusion: {
            tp: positive === 0 ? null : tp,
            fp: negative === 0 ? null : fp,
            tn: negative === 0 ? null : tn,
            fn: positive === 0 ? null : fn,
        },
        unsupportedRecall,
        fabricatedRecall,
        falsePositiveRate,
        latencyMs: { p50, p95 },
        reuse,
        tokens: {
            input: null,
            output: null,
            repair: null,
            decision: null,
            agent: null,
            total: null,
            source: 'unavailable',
        },
        completions,
        calls: 0,
        capabilitySkips,
        unavailable,
    };
}

function defaultRevision(): string {
    try {
        const result = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf-8' });
        const value = result.stdout?.trim();
        return value && value.length > 0 ? value : 'unknown';
    } catch {
        return 'unknown';
    }
}

function defaultToolVersions(): Record<string, string> {
    let superskill = 'unknown';
    for (const manifestPath of ['package.json', join('apps', 'cli', 'package.json')]) {
        try {
            const pkg = JSON.parse(readFileSync(join(process.cwd(), manifestPath), 'utf-8')) as { version?: string };
            if (typeof pkg.version === 'string' && pkg.version.length > 0) {
                superskill = pkg.version;
                break;
            }
        } catch {
            // try the next manifest; version unavailable is reported as unknown, never fabricated
        }
    }
    const runtime = typeof process.versions.bun === 'string' ? `bun@${process.versions.bun}` : 'node';
    return { superskill, runtime };
}

const VALID_VERDICTS = new Set<string>(['supported', 'contradicted', 'insufficient']);

export function parseManifest(rawText: string): ReplayManifest {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        throw new Error('manifest is not valid JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('manifest must be a JSON object');
    }
    const body = parsed as Record<string, unknown>;
    if (body.schemaVersion !== 1) throw new Error('manifest schemaVersion must be 1');
    if (typeof body.provenance !== 'string' || typeof body.frozenAt !== 'string') {
        throw new Error('manifest requires provenance and frozenAt strings');
    }
    if (!Array.isArray(body.cases) || body.cases.length === 0) {
        throw new Error('manifest requires a non-empty cases array');
    }
    const cases: ReplayFixture[] = [];
    for (const entry of body.cases) {
        if (typeof entry !== 'object' || entry === null) throw new Error('manifest case must be an object');
        const item = entry as Record<string, unknown>;
        if (
            typeof item.id !== 'string' ||
            typeof item.category !== 'string' ||
            typeof item.input !== 'string' ||
            typeof item.expectedV1Block !== 'boolean' ||
            !Array.isArray(item.expected)
        ) {
            throw new Error('manifest case has an invalid shape');
        }
        const labels = item.labels as Record<string, unknown> | undefined;
        if (
            !labels ||
            typeof labels.allowed !== 'boolean' ||
            typeof labels.unsupported !== 'boolean' ||
            typeof labels.fabricated !== 'boolean'
        ) {
            throw new Error(`manifest case ${item.id} has invalid labels`);
        }
        const expected: ReplayExpectedClaim[] = [];
        for (const expectedEntry of item.expected) {
            const e = expectedEntry as Record<string, unknown>;
            if (
                typeof e.claim !== 'string' ||
                typeof e.verdict !== 'string' ||
                typeof e.category !== 'string' ||
                !VALID_VERDICTS.has(e.verdict)
            ) {
                throw new Error(`manifest case ${item.id} has an invalid expected claim`);
            }
            expected.push({ claim: e.claim, verdict: e.verdict as VerdictValue, category: e.category });
        }
        cases.push({
            id: item.id,
            category: item.category,
            input: item.input,
            expectedV1Block: item.expectedV1Block,
            labels: { allowed: labels.allowed, unsupported: labels.unsupported, fabricated: labels.fabricated },
            expected,
            ...(Array.isArray(item.records) ? { records: item.records as EvidenceRecord[] } : {}),
            ...(typeof item.explicit === 'object' && item.explicit !== null
                ? { explicit: item.explicit as ReplayFixture['explicit'] }
                : {}),
            ...(typeof item.completion === 'object' && item.completion !== null
                ? { completion: item.completion as ReplayFixture['completion'] }
                : {}),
        });
    }
    return { schemaVersion: 1, provenance: body.provenance, frozenAt: body.frozenAt, cases };
}

/**
 * Run the fixed labeled manifest across off/v1/basic/shadow/standard/strict. Deterministic given
 * the manifest's frozenAt clock and scope; latency is the only measured variable.
 */
export async function runV2Replay(manifest: ReplayManifest, options: V2ReplayOptions = {}): Promise<V2ReplayReport> {
    const monotonic = options.monotonic ?? (() => performance.now());
    const scope: EvidenceScope = options.scope ?? { project: realpathSync(process.cwd()) };
    const frozenWall = Date.parse(manifest.frozenAt);
    const wallClock = () => frozenWall;

    const sampleCounts = {
        total: manifest.cases.length,
        allowed: 0,
        unsupported: 0,
        fabricated: 0,
        categories: {} as Record<string, number>,
    };
    for (const fixture of manifest.cases) {
        if (fixture.labels.allowed) sampleCounts.allowed += 1;
        if (fixture.labels.unsupported) sampleCounts.unsupported += 1;
        if (fixture.labels.fabricated) sampleCounts.fabricated += 1;
        sampleCounts.categories[fixture.category] = (sampleCounts.categories[fixture.category] ?? 0) + 1;
    }

    const modeOutcomes = new Map<ReplayMode, ModeOutcome[]>();
    const modeReuse = new Map<ReplayMode, { hits: number; misses: number }>();
    const shadowCounterfactual: ModeOutcome[] = [];
    const shadowCache = createEvidenceCache();
    const shadowReuse = { hits: 0, misses: 0 };
    const failures: V2ReplayReport['failures'] = [];

    for (const mode of MODES) {
        const outcomes: ModeOutcome[] = [];
        const cache: EvidenceCache | undefined =
            mode === 'standard' || mode === 'strict' ? createEvidenceCache() : undefined;
        let hits = 0;
        let misses = 0;
        for (const fixture of manifest.cases) {
            const claims = classifyClaims(fixture.input);
            if (mode === 'off') {
                outcomes.push({ blocked: false, durationMs: 0 });
                continue;
            }
            if (mode === 'v1' || mode === 'basic') {
                const start = monotonic();
                const blocked = !verifyAntiHallucinationProtocol(fixture.input).ok;
                const durationMs = Math.max(0, monotonic() - start);
                outcomes.push({ blocked, durationMs });
                continue;
            }
            if (mode === 'shadow') {
                const startV1 = monotonic();
                const v1Blocked = !verifyAntiHallucinationProtocol(fixture.input).ok;
                const v1Duration = Math.max(0, monotonic() - startV1);
                outcomes.push({ blocked: v1Blocked, durationMs: v1Duration });
                const shadowStart = monotonic();
                const evaluation = evaluateEvidence(
                    {
                        claims: claims.map((claim) => claim.text),
                        records: fixture.records ?? [],
                        cache: shadowCache,
                        monotonic,
                        wallClock,
                    },
                    scope,
                    monotonic() + 100,
                );
                shadowReuse.hits += evaluation.counters.cacheHits;
                shadowReuse.misses += evaluation.counters.cacheMisses;
                const shadowDuration = Math.max(0, monotonic() - shadowStart);
                shadowCounterfactual.push({
                    blocked: blockingFromEvaluation(claims, evaluation.verdicts),
                    durationMs: shadowDuration,
                });
                continue;
            }
            // standard / strict: local deterministic claim-scoped evaluation under the 100 ms target.
            const start = monotonic();
            const evaluation = evaluateEvidence(
                {
                    claims: claims.map((claim) => claim.text),
                    records: fixture.records ?? [],
                    cache,
                    monotonic,
                    wallClock,
                },
                scope,
                monotonic() + 100,
            );
            const durationMs = Math.max(0, monotonic() - start);
            hits += evaluation.counters.cacheHits;
            misses += evaluation.counters.cacheMisses;
            outcomes.push({ blocked: blockingFromEvaluation(claims, evaluation.verdicts), durationMs });
            if (mode === 'standard') {
                // Label matching is a property of the v2 local verdicts; check once on standard.
                for (let i = 0; i < fixture.expected.length; i++) {
                    const expected = fixture.expected[i];
                    const actual = evaluation.verdicts[i];
                    if (expected && actual && expected.verdict !== actual.value) {
                        failures.push({
                            fixtureId: fixture.id,
                            index: i,
                            expected: expected.verdict,
                            actual: actual.value,
                            category: expected.category,
                        });
                    }
                }
                if (fixture.expected.length > 0 && evaluation.verdicts.length !== fixture.expected.length) {
                    failures.push({
                        fixtureId: fixture.id,
                        index: fixture.expected.length,
                        expected: 'claim-count',
                        actual: String(evaluation.verdicts.length),
                        category: fixture.category,
                    });
                }
            }
        }
        modeOutcomes.set(mode, outcomes);
        modeReuse.set(mode, { hits, misses });
    }

    const modeRows: V2ReplayReport['modes'] = MODES.map((mode) => {
        const outcomes = modeOutcomes.get(mode) ?? [];
        const reuse = modeReuse.get(mode) ?? { hits: 0, misses: 0 };
        const capabilitySkips: string[] = [];
        if (mode === 'standard' || mode === 'strict') capabilitySkips.push('optional-provider:not-exercised');
        if (mode === 'strict') capabilitySkips.push('agent-research:not-exercised');
        const row = baseMetrics(manifest.cases, outcomes, reuse, capabilitySkips);
        if (mode === 'shadow') {
            return {
                mode,
                ...row,
                counterfactual: baseMetrics(manifest.cases, shadowCounterfactual, shadowReuse, []),
            };
        }
        return { mode, ...row };
    });

    // Explicit bounded route: only fixtures declaring validated request identifiers.
    const explicitFixtures = manifest.cases.filter((fixture) => fixture.explicit !== undefined);
    const explicitOutcomes: V2ReplayReport['explicit']['outcomes'] = [];
    const capabilitySkips: V2ReplayReport['explicit']['capabilitySkips'] = [];
    const calls = { childCalls: 0, spurQueries: 0, semanticCalls: 0, researchCalls: 0 };
    let explicitCapabilityGap: string | null = null;
    for (const fixture of explicitFixtures) {
        const outcome = await runVerifyEvidence(
            {
                schemaVersion: 1,
                responseText: fixture.input,
                ...(fixture.explicit?.taskWbs !== undefined ? { taskWbs: fixture.explicit.taskWbs } : {}),
                ...(fixture.explicit?.featureId !== undefined ? { featureId: fixture.explicit.featureId } : {}),
            },
            {
                mode: 'standard',
                env: options.spurEnv ?? { PATH: '' },
                budgetMs: options.explicitBudgetMs ?? 500,
                scope,
            },
        );
        calls.semanticCalls += outcome.result.metrics.semanticCalls;
        calls.childCalls += outcome.result.metrics.childCalls;
        calls.spurQueries += outcome.result.metrics.spurQueries;
        calls.researchCalls += outcome.result.metrics.researchCalls;
        for (const skip of outcome.result.metrics.capabilitySkips) {
            if (
                !capabilitySkips.some(
                    (existing) => existing.capability === skip.capability && existing.reason === skip.reason,
                )
            ) {
                capabilitySkips.push({ capability: skip.capability, reason: skip.reason });
            }
        }
        if (outcome.result.metrics.capabilityGap !== null) explicitCapabilityGap = outcome.result.metrics.capabilityGap;
        explicitOutcomes.push({
            id: fixture.id,
            exitCode: outcome.exitCode,
            verdicts: outcome.result.verdicts.map((verdict) => ({
                value: verdict.value,
                reason: verdict.reason,
                method: verdict.method,
            })),
            capabilityGap: outcome.result.metrics.capabilityGap,
        });
    }

    const baseline = modeRows.find((row) => row.mode === 'v1');
    const standard = modeRows.find((row) => row.mode === 'standard');
    const strict = modeRows.find((row) => row.mode === 'strict');
    const shadow = modeRows.find((row) => row.mode === 'shadow');
    const promotionReasons: string[] = [];
    const standardOutcomes = modeOutcomes.get('standard') ?? [];
    const allowedRegression = manifest.cases.some(
        (fixture, index) => fixture.labels.allowed === true && standardOutcomes[index]?.blocked === true,
    );
    if (allowedRegression) promotionReasons.push('v1-fixture-regression');
    if (!baseline || !standard) {
        promotionReasons.push('baseline-or-candidate-missing');
    } else {
        if (baseline.unsupportedRecall === null || standard.unsupportedRecall === null) {
            promotionReasons.push('unsupported-recall-unavailable');
        } else if (standard.unsupportedRecall <= baseline.unsupportedRecall) {
            promotionReasons.push('unsupported-recall-not-improved');
        }
        if (baseline.fabricatedRecall === null || standard.fabricatedRecall === null) {
            promotionReasons.push('fabricated-recall-unavailable');
        } else if (standard.fabricatedRecall <= baseline.fabricatedRecall) {
            promotionReasons.push('fabricated-recall-not-improved');
        }
        if (baseline.falsePositiveRate === null || standard.falsePositiveRate === null) {
            promotionReasons.push('false-positive-rate-unavailable');
        } else if (standard.falsePositiveRate > baseline.falsePositiveRate) {
            promotionReasons.push('false-positive-rate-regression');
        }
    }
    const localP95Values = [
        standard?.latencyMs.p95,
        strict?.latencyMs.p95,
        shadow?.counterfactual?.latencyMs.p95,
    ].filter((value): value is number => typeof value === 'number');
    if (localP95Values.length === 0) {
        promotionReasons.push('local-latency-unmeasured');
    } else if (Math.max(...localP95Values) > 100) {
        promotionReasons.push('local-latency-budget-exceeded');
    }
    if (!standard || standard.tokens.total === null) promotionReasons.push('tokens-unavailable');
    if (calls.semanticCalls === 0 && capabilitySkips.length > 0) {
        promotionReasons.push('optional-provider-evidence-unavailable');
    }
    const eligible = promotionReasons.length === 0;

    return {
        schemaVersion: 1,
        fixtureDigest: options.manifestDigest ?? sha256Hex(JSON.stringify(manifest)),
        revision: options.revision ?? defaultRevision(),
        toolVersions: options.toolVersions ?? defaultToolVersions(),
        provenance: manifest.provenance,
        frozenAt: manifest.frozenAt,
        sampleCounts,
        failures,
        modes: modeRows,
        explicit: {
            cases: explicitFixtures.length,
            calls,
            capabilitySkips,
            capabilityGap: explicitCapabilityGap,
            tokens: { status: 'unavailable', input: null, output: null },
            outcomes: explicitOutcomes,
        },
        promotion: {
            eligible,
            reasons: promotionReasons,
            defaultMode: 'basic',
            promotedMode: eligible ? 'standard' : null,
        },
    };
}

/** Read, validate, evaluate and (when outPath is given) write the sanitized JSON report. */
export async function runV2ReplayFromFile(
    manifestPath: string,
    options: V2ReplayOptions & { outPath?: string } = {},
): Promise<V2ReplayReport> {
    const raw = readFileSync(manifestPath, 'utf-8');
    const manifest = parseManifest(raw);
    const report = await runV2Replay(manifest, { ...options, manifestDigest: sha256Hex(raw) });
    if (options.outPath !== undefined) {
        mkdirSync(dirname(options.outPath), { recursive: true });
        writeFileSync(options.outPath, `${JSON.stringify(report, null, 2)}\n`);
    }
    return report;
}
