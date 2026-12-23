import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chdir, cwd } from 'node:process';
import { getEnvVar, hashBytes, type QualityReport, removeEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import { createDbAdapter, type DbAdapter } from '@gobing-ai/ts-db';
import type { ProposedChange, TrendEntry } from '../../src/operations/evolve';
import {
    applyProposalTransaction,
    computeTrends,
    evolve,
    finalizeApply,
    generateChanges,
    generateProposalId,
    getCommitRecordPath,
    interactiveReview,
    isHookApplyCapableOpt,
    reconcileEvolveCommit,
} from '../../src/operations/evolve';
import type { JudgeBackend, PairwiseVerdict } from '../../src/operations/pairwise-judge';
import { MockReplayBackend, type ReplayBackend } from '../../src/operations/replay-runner';
import type { Evaluation, Proposal } from '../../src/store';
import { EvaluationDao } from '../../src/store/evaluations';
import { ProposalDao } from '../../src/store/proposals';
import { evaluations, proposals } from '../../src/store/schema';

function makeEval(overrides: Partial<Evaluation> = {}): Evaluation {
    return {
        id: overrides.id ?? 1,
        content_type: overrides.content_type ?? 'skill',
        content_name: overrides.content_name ?? 'test',
        target_agent: overrides.target_agent ?? 'claude',
        operation: overrides.operation ?? 'evaluate',
        aggregate: overrides.aggregate ?? 0.8,
        dimensions: overrides.dimensions ?? ({} as Record<string, { score: number; note: string }>),
        file_hash: overrides.file_hash,
        created_at: overrides.created_at ?? 1000,
    };
}

function makeEvalWithDims(aggregate: number, dims: Record<string, number>, createdAt: number): Evaluation {
    const dimensionEntries: Record<string, { score: number; note: string }> = {};
    for (const [k, v] of Object.entries(dims)) {
        dimensionEntries[k] = { score: v, note: `${k} note` };
    }
    return makeEval({ aggregate, created_at: createdAt, dimensions: dimensionEntries });
}
function makeReport(dims: Record<string, { score: number; note: string }>): QualityReport {
    return {
        content: 'test',
        type: 'skill',
        target: 'claude',
        aggregate: Object.values(dims).reduce((a, b) => a + b.score, 0) / Object.values(dims).length,
        dimensions: dims,
    };
}

describe('computeTrends', () => {
    it('returns empty array for fewer than 2 evaluations', () => {
        expect(computeTrends([])).toEqual([]);
        expect(computeTrends([makeEvalWithDims(0.5, { clarity: 0.5 }, 1000)])).toEqual([]);
    });

    it('computes improving trend', () => {
        const evals = [makeEvalWithDims(0.5, { clarity: 0.3 }, 1000), makeEvalWithDims(0.7, { clarity: 0.6 }, 2000)];
        const trends = computeTrends(evals);
        expect(trends).toHaveLength(1);
        expect(trends[0]?.dimension).toBe('clarity');
        expect(trends[0]?.earliest).toBe(0.3);
        expect(trends[0]?.latest).toBe(0.6);
        expect(trends[0]?.delta).toBe(0.3);
        expect(trends[0]?.trend).toBe('improving');
    });

    it('computes declining trend', () => {
        const evals = [makeEvalWithDims(0.8, { clarity: 0.9 }, 1000), makeEvalWithDims(0.6, { clarity: 0.5 }, 2000)];
        const trends = computeTrends(evals);
        expect(trends[0]?.trend).toBe('declining');
        expect(trends[0]?.delta).toBe(-0.4);
    });

    it('computes flat trend for small delta', () => {
        const evals = [makeEvalWithDims(0.8, { clarity: 0.5 }, 1000), makeEvalWithDims(0.8, { clarity: 0.52 }, 2000)];
        const trends = computeTrends(evals);
        expect(trends[0]?.trend).toBe('flat');
    });

    it('computes trends across multiple dimensions', () => {
        const evals = [
            makeEvalWithDims(0.5, { clarity: 0.3, completeness: 0.8 }, 1000),
            makeEvalWithDims(0.7, { clarity: 0.7, completeness: 0.6 }, 2000),
        ];
        const trends = computeTrends(evals);
        expect(trends).toHaveLength(2);
    });

    it('sorts declining first, then flat, then improving', () => {
        const evals = [
            makeEvalWithDims(0.5, { improving: 0.3, declining: 0.8, flat: 0.5 }, 1000),
            makeEvalWithDims(0.7, { improving: 0.7, declining: 0.3, flat: 0.53 }, 2000),
        ];
        const trends = computeTrends(evals);
        expect(trends[0]?.trend).toBe('declining');
    });

    it('handles evaluations where dimensions changed between evals', () => {
        const evals = [makeEvalWithDims(0.5, { a: 0.5 }, 1000), makeEvalWithDims(0.6, { a: 0.6, b: 0.4 }, 2000)];
        const trends = computeTrends(evals);
        expect(trends).toHaveLength(2);
        // a: 0.5 → 0.6 (improving)
        // b: appears only in second eval — earliest=latest=0.4, flat
        const b = trends.find((t) => t.dimension === 'b');
        expect(b?.earliest).toBe(0.4);
        expect(b?.latest).toBe(0.4);
    });

    it('sorts by latest score within same trend category', () => {
        const evals = [
            makeEvalWithDims(0.5, { a: 0.2, b: 0.8 }, 1000),
            makeEvalWithDims(0.5, { a: 0.21, b: 0.81 }, 2000),
        ];
        const trends = computeTrends(evals);
        // Both flat, sorted by latest score → a (0.21) before b (0.81)? No, lower first
        expect(trends[0]?.dimension).toBe('a');
    });
});

describe('generateChanges', () => {
    const report = makeReport({
        completeness: { score: 0.85, note: 'Missing error-handling guidance' },
        clarity: { score: 0.9, note: 'Well-structured sections' },
        conciseness: { score: 0.55, note: 'Too verbose, redundant examples' },
    });

    it('generates changes for declining dimensions', () => {
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.8, latest: 0.55, delta: -0.25, trend: 'declining' },
        ];
        const changes = generateChanges(report, trends);
        expect(changes).toHaveLength(1);
        expect(changes[0]?.dimension).toBe('conciseness');
    });

    it('generates changes for flat dimensions below 0.7', () => {
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.55, latest: 0.55, delta: 0, trend: 'flat' },
        ];
        const changes = generateChanges(report, trends);
        expect(changes).toHaveLength(1);
    });

    it('skips improving dimensions', () => {
        const trends: TrendEntry[] = [
            { dimension: 'completeness', earliest: 0.5, latest: 0.85, delta: 0.35, trend: 'improving' },
        ];
        const changes = generateChanges(report, trends);
        expect(changes).toHaveLength(0);
    });

    it('skips flat dimensions above 0.7', () => {
        const trends: TrendEntry[] = [
            { dimension: 'clarity', earliest: 0.9, latest: 0.92, delta: 0.02, trend: 'flat' },
        ];
        const changes = generateChanges(report, trends);
        expect(changes).toHaveLength(0);
    });

    it('uses dimension note in reason when available', () => {
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.8, latest: 0.55, delta: -0.25, trend: 'declining' },
        ];
        const changes = generateChanges(report, trends);
        expect(changes[0]?.reason).toContain('Too verbose');
    });

    it('generates fallback reason when no note', () => {
        const emptyReport = makeReport({
            completeness: { score: 0.5, note: '' },
        });
        const trends: TrendEntry[] = [
            { dimension: 'completeness', earliest: 0.5, latest: 0.5, delta: 0, trend: 'flat' },
        ];
        const changes = generateChanges(emptyReport, trends);
        expect(changes[0]?.reason).toContain('Score below threshold');
    });

    it('emits frontmatter.description location with meaningful proposed text', () => {
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.8, latest: 0.55, delta: -0.25, trend: 'declining' },
        ];
        const changes = generateChanges(report, trends);
        expect(changes[0]?.location).toBe('frontmatter.description');
        expect(changes[0]?.proposed).toContain('[Improve conciseness]');
        expect(changes[0]?.proposed).toContain('Too verbose');
        expect(changes[0]?.current).toBe('conciseness score: 0.55');
    });

    it('emits frontmatter.description even when no dimension note', () => {
        const emptyReport = makeReport({
            completeness: { score: 0.5, note: '' },
        });
        const trends: TrendEntry[] = [
            { dimension: 'completeness', earliest: 0.5, latest: 0.5, delta: 0, trend: 'flat' },
        ];
        const changes = generateChanges(emptyReport, trends);
        expect(changes[0]?.location).toBe('frontmatter.description');
        expect(changes[0]?.proposed).toContain('[Improve completeness]');
        expect(changes[0]?.proposed).toContain('review and enhance the description');
    });

    it('targets the body (not frontmatter.description) when content has no frontmatter (task 0054)', () => {
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.8, latest: 0.55, delta: -0.25, trend: 'declining' },
        ];
        const frontmatterLess = '# AGENTS.md\n\nGuidance for coding agents.\n';
        const changes = generateChanges(report, trends, frontmatterLess);
        expect(changes).toHaveLength(1);
        expect(changes[0]?.location).toBe('body');
        expect(changes[0]?.proposed).toContain('[Improve conciseness]');
        // Body anchor is the first non-empty line
        expect(changes[0]?.current).toBe('# AGENTS.md');
        expect(changes[0]?.proposed).toBe('# AGENTS.md\n\n[Improve conciseness]: Too verbose, redundant examples');
    });

    it('falls back to bare suggestion when frontmatter-less body is empty (task 0054)', () => {
        const emptyBodyReport = makeReport({ conciseness: { score: 0.4, note: '' } });
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.6, latest: 0.4, delta: -0.2, trend: 'declining' },
        ];
        const changes = generateChanges(emptyBodyReport, trends, '\n  \n');
        expect(changes).toHaveLength(1);
        expect(changes[0]?.location).toBe('body');
        expect(changes[0]?.current).toBe('');
        expect(changes[0]?.proposed).toBe(
            '[Improve conciseness]: review and enhance this config for better conciseness.',
        );
    });

    it('preserves frontmatter.description targeting when content has frontmatter (task 0054)', () => {
        const trends: TrendEntry[] = [
            { dimension: 'conciseness', earliest: 0.8, latest: 0.55, delta: -0.25, trend: 'declining' },
        ];
        const withFrontmatter = '---\nname: test\ndescription: A test config\n---\n\nBody.\n';
        const changes = generateChanges(report, trends, withFrontmatter);
        expect(changes[0]?.location).toBe('frontmatter.description');
    });
});

describe('generateProposalId', () => {
    it('formats proposal ID correctly', () => {
        const id = generateProposalId('skill', 'test', []);
        expect(id).toMatch(/^skill-evolve-\d{4}-\d{2}-\d{2}-001$/);
    });

    it('increments sequence number based on existing proposals', () => {
        const existing: Proposal[] = [
            {
                id: 1,
                content_type: 'skill',
                content_name: 'test',
                baseline_id: undefined,
                proposal_json: {},
                status: 'draft',
                applied_at: null,
                verify_id: null,
                created_at: 1000,
                updated_at: 1000,
            },
        ];
        const id = generateProposalId('skill', 'test', existing);
        expect(id).toMatch(/skill-evolve-\d{4}-\d{2}-\d{2}-002$/);
    });
});

// ── Orchestrator integration (in-memory adapter, hermetic cwd) ─────────────────

describe('evolve — orchestrator', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;

    async function makeAdapter(): Promise<DbAdapter> {
        const a = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await a.exec(evaluations.createTableSql);
        await a.exec(proposals.createTableSql);
        return a;
    }

    /** Seed evaluations for skill 'widget' so trend analysis has history. */
    async function seedHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'skill',
                content_name: 'widget',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { clarity: { score, note: 'needs work' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    function writeWidgetEvalCases(): void {
        mkdirSync(join(dir, 'skills', 'widget', 'eval'), { recursive: true });
        writeFileSync(
            join(dir, 'skills', 'widget', 'eval', 'cases.yaml'),
            `version: 1
cases:
  - id: holdout-1
    split: holdout
    prompt: "Return the expected marker"
    reference_kind: exact
    reference: "PASS"
  - id: train-1
    split: train
    prompt: "Return the training marker"
    reference_kind: exact
    reference: "PASS"
`,
        );
    }

    function writeWidgetRubricEvalCases(): void {
        mkdirSync(join(dir, 'skills', 'widget', 'eval'), { recursive: true });
        writeFileSync(
            join(dir, 'skills', 'widget', 'eval', 'cases.yaml'),
            `version: 1
cases:
  - id: open-ended-1
    split: holdout
    prompt: "Explain the widget lifecycle clearly"
    reference_kind: rubric
    reference:
      criterion: "The answer explains lifecycle behavior clearly and concretely."
      excellent: "Specific lifecycle steps and actionable guidance."
      poor: "Vague or generic prose."
  - id: train-1
    split: train
    prompt: "Training case"
    reference_kind: exact
    reference: "PASS"
`,
        );
    }

    class ContentSensitiveReplayBackend implements ReplayBackend {
        constructor(private readonly marker: string) {}

        async run(systemPrompt: string): Promise<string> {
            return systemPrompt.includes(this.marker) ? 'PASS' : 'FAIL';
        }
    }

    class PassFailJudgeBackend implements JudgeBackend {
        calls = 0;

        async judge(
            _rubric: Parameters<JudgeBackend['judge']>[0],
            _prompt: string,
            candOutput: string,
            baseOutput: string,
        ): Promise<PairwiseVerdict> {
            this.calls++;
            if (candOutput.includes('PASS') && !baseOutput.includes('PASS')) {
                return { winner: 'candidate', margin: 0.9 };
            }
            if (!candOutput.includes('PASS') && baseOutput.includes('PASS')) {
                return { winner: 'baseline', margin: 0.9 };
            }
            return { winner: 'tie', margin: 0 };
        }
    }

    class NoisyJudgeBackend implements JudgeBackend {
        private replay = 0;
        calls = 0;

        async judge(): Promise<PairwiseVerdict> {
            this.calls++;
            if (this.calls % 2 === 1) this.replay++;
            return this.replay % 2 === 0 ? { winner: 'candidate', margin: 0.8 } : { winner: 'baseline', margin: 0.8 };
        }
    }
    /** Judge that gives a small candidate win on the primary call but flips across replays, so the noise floor exceeds the delta. */
    class WithinNoiseJudgeBackend implements JudgeBackend {
        calls = 0;

        async judge(): Promise<PairwiseVerdict> {
            this.calls++;
            if (this.calls === 1) return { winner: 'candidate', margin: 0.3 };
            return this.calls % 2 === 0 ? { winner: 'candidate', margin: 0.9 } : { winner: 'baseline', margin: 0.9 };
        }
    }

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        writeFileSync(
            join(dir, 'widget.md'),
            '---\nname: widget\ndescription: A widget skill that does widget things well\n---\n\nBody content here for the widget skill.',
        );
        chdir(dir);
        adapter = await makeAdapter();
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        chdir(prevCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    it('returns zero result and proposalPath="" when the content file is missing', async () => {
        const r = await evolve('skill', 'does-not-exist', { adapter });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('rejects invalid --from values instead of silently ignoring the filter', async () => {
        await expect(evolve('skill', 'widget', { adapter, from: 'not-a-date' })).rejects.toThrow(/Invalid --from date/);
    });

    it('rejects non-finite and out-of-range margins through the operation API', async () => {
        for (const margin of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1.01]) {
            await expect(evolve('skill', 'widget', { adapter, margin })).rejects.toThrow(
                /finite number between 0 and 1/,
            );
        }
    });

    it('errors (zero result) when no historical evaluations exist', async () => {
        const r = await evolve('skill', 'widget', { adapter });
        expect(r.baselineScore).toBe(0);
        expect(r.proposalPath).toBe('');
    });

    it('--propose-only seeds heuristic changes for declining dimensions (G1/A1)', async () => {
        await seedHistory(adapter, [0.9, 0.5]); // declining clarity
        const r = await evolve('skill', 'widget', { adapter, proposeOnly: true });
        expect(r.proposalPath).not.toBe('');
        // G1/A1: propose-only now seeds heuristic changes via generateChanges for declining dims.
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        expect(proposalContent).toContain('[Improve clarity]');
        expect(proposalContent).toContain('Fix clarity');
        expect(r.changesApplied).toBe(0);
        // Proposal persisted as draft.
        const props = await new ProposalDao(adapter).getProposals('skill', 'widget');
        expect(props).toHaveLength(1);
        expect(props[0]?.status).toBe('draft');
    });

    it('--accept marks the proposal accepted with applied_at (R9) and links verify_id (R10)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        // First create a draft proposal via propose-only.
        await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        expect(draft).toBeDefined();

        // Accept it by proposal_id string (as users see in the proposal file).
        // margin:0 — this test exercises the accept/link mechanics, not the Δ-margin gate (F024).
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('skill', 'widget', { adapter, acceptId: pid, skipDeltaGate: true });

        // R9: proposal status updated to accepted with a real applied_at timestamp.
        const after = (await new ProposalDao(adapter).getProposals('skill', 'widget')).find((p) => p.id === draft?.id);
        expect(after?.status).toBe('accepted');
        expect(after?.applied_at).toBeTruthy();

        // R10: a post-evolution evaluation was persisted with operation 'evolve' and linked as verify_id.
        const evolveEvals = (await new EvaluationDao(adapter).getEvaluations('skill', 'widget')).filter(
            (e) => e.operation === 'evolve',
        );
        expect(evolveEvals.length).toBeGreaterThanOrEqual(1);
        expect(after?.verify_id).toBe(evolveEvals[0]?.id ?? -1);
    });

    it('rejects re-accepting an accepted proposal without changing its file or rollback snapshot', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('skill', 'widget', { adapter, acceptId: pid, skipDeltaGate: true });
        const acceptedContent = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const snapshotPath = `${join(dir, 'widget.md')}.version-${pid}`;
        const snapshotContent = readFileSync(snapshotPath, 'utf-8');

        await expect(evolve('skill', 'widget', { adapter, acceptId: pid, skipDeltaGate: true })).rejects.toThrow(
            /only draft proposals can be accepted/,
        );

        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(acceptedContent);
        expect(readFileSync(snapshotPath, 'utf-8')).toBe(snapshotContent);
    });

    it('fully rolls back linkage, content, and partial snapshot when snapshot persistence fails', async () => {
        const resolvedPath = join(dir, 'widget.md');
        const original = readFileSync(resolvedPath, 'utf-8');
        const proposalId = 'skill-evolve-snapshot-failure-001';
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            proposal_json: { proposal_id: proposalId, changes: [] },
        });
        const versionPath = `${resolvedPath}.version-${proposalId}`;

        await expect(
            applyProposalTransaction({
                db: adapter,
                type: 'skill',
                name: 'widget',
                resolvedPath,
                baselineScore: 0.5,
                proposalDbId: proposal.id,
                proposalId,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'frontmatter.description',
                        current: 'A widget skill that does widget things well',
                        proposed: 'A transaction-safe widget skill',
                        reason: 'Exercise rollback after verification linkage.',
                    },
                ],
                proposalPath: '',
                persistSnapshotFn: async () => {
                    writeFileSync(versionPath, 'partial snapshot');
                    throw new Error('injected snapshot persistence failure');
                },
            }),
        ).rejects.toThrow(/injected snapshot persistence failure/);

        expect(readFileSync(resolvedPath, 'utf-8')).toBe(original);
        expect(existsSync(versionPath)).toBe(false);
        const rolledBack = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        expect(rolledBack?.status).toBe('draft');
        expect(rolledBack?.applied_at).toBeNull();
        expect(rolledBack?.verify_id).toBeNull();
    });

    it('--reject marks the proposal rejected without applying changes', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];

        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        const r = await evolve('skill', 'widget', { adapter, rejectId: pid });
        expect(r.changesApplied).toBe(0);
        const after = (await new ProposalDao(adapter).getProposals('skill', 'widget')).find((p) => p.id === draft?.id);
        expect(after?.status).toBe('rejected');
    });

    it('--accept returns zero result when the proposal id is not found', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const r = await evolve('skill', 'widget', { adapter, acceptId: '9999' });
        expect(r.changesApplied).toBe(0);
    });

    it('--reject returns zero result when the proposal id is not found', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const r = await evolve('skill', 'widget', { adapter, rejectId: 'nonexistent-id' });
        expect(r.changesApplied).toBe(0);
    });

    it('applies authored changes via --ingest + --accept (F023 R6, no placeholder)', async () => {
        await seedHistory(adapter, [0.9, 0.5]); // declining clarity
        // Author a real proposal (not a placeholder) and ingest it.
        const authoredProposal = {
            proposal_id: 'skill-evolve-authored-001',
            changes: [
                {
                    dimension: 'clarity',
                    location: 'frontmatter.description',
                    current: 'A widget skill that does widget things well',
                    proposed: 'A sharper widget skill for clear lifecycle management.',
                    reason: 'Score 0.50 declining — description is too vague.',
                },
            ],
        };
        const proposalPath = join(dir, 'authored-proposal.json');
        writeFileSync(proposalPath, JSON.stringify(authoredProposal, null, 2));

        const r = await evolve('skill', 'widget', {
            adapter,
            ingest: proposalPath,
            acceptId: 'skill-evolve-authored-001',
            skipDeltaGate: true, // test probes apply mechanics, not Δ
        });
        const content = readFileSync(join(dir, 'widget.md'), 'utf-8');
        // Authored change must actually modify the content
        expect(r.changesApplied).toBeGreaterThanOrEqual(1);
        // The authored proposed text is prepended to the existing description
        expect(content).toContain('A sharper widget skill for clear lifecycle management.');
        // No placeholder text
        expect(content).not.toContain('[Improve');
        // The original description is preserved (prepended, not replaced)
        expect(content).toContain('A widget skill that does widget things well');
    });

    it('warns when change.current is not found in content (guard)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        // Ingest a proposal whose `current` text does not exist in the file.
        const badCurrentProposal = {
            proposal_id: 'skill-evolve-bad-current-001',
            changes: [
                {
                    dimension: 'clarity',
                    location: 'body',
                    current: 'THIS TEXT DOES NOT EXIST IN THE FILE',
                    proposed: 'replacement text',
                    reason: 'test guard',
                },
            ],
        };
        const proposalPath = join(dir, 'bad-current.json');
        writeFileSync(proposalPath, JSON.stringify(badCurrentProposal, null, 2));

        const r = await evolve('skill', 'widget', {
            adapter,
            ingest: proposalPath,
            acceptId: 'skill-evolve-bad-current-001',
            skipDeltaGate: true, // test probes the skip-guard, not the Δ gate
        });
        // The change targeting nonexistent text is skipped — 0 applied
        expect(r.changesApplied).toBe(0);
    });

    it('--accept applies stored frontmatter and text changes', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const handPid = 'skill-evolve-2026-06-01-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: handPid,
                changes: [
                    {
                        dimension: 'description',
                        location: 'frontmatter.description',
                        current: 'A widget skill that does widget things well',
                        proposed: 'A sharper widget skill',
                        reason: 'frontmatter update',
                    },
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Improved body content here',
                        reason: 'text update',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', { adapter, acceptId: handPid, skipDeltaGate: true });
        const content = readFileSync(join(dir, 'widget.md'), 'utf-8');
        expect(r.changesApplied).toBe(2);
        expect(content).toContain('description: A sharper widget skill');
        expect(content).toContain('Improved body content here for the widget skill.');
    });

    it('opens DB without adapter (dynamic import path)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        // Without adapter, opens new DB via dynamic import — no historical evals there
        const r = await evolve('skill', 'widget', { proposeOnly: true });
        // Zero result because the new DB has no evaluations
        expect(r.baselineScore).toBe(0);
    });

    it('warns about single evaluation and proceeds', async () => {
        await seedHistory(adapter, [0.7]); // only 1 eval
        const r = await evolve('skill', 'widget', { adapter, proposeOnly: true });
        // Should still produce a proposal file
        expect(r.proposalPath).not.toBe('');
    });

    it('filters evaluations by --from date', async () => {
        // Seed 3 evals: 2026-06-01T00:00:00, :01, :02
        await seedHistory(adapter, [0.9, 0.8, 0.5]);
        // Use --from to keep only the last 2 (>= 2026-06-01T00:00:01)
        const r = await evolve('skill', 'widget', {
            adapter,
            proposeOnly: true,
            from: '2026-06-01T00:00:01Z',
        });
        // With 2 remaining evals, should produce a proposal
        expect(r.proposalPath).not.toBe('');
    });

    it('runs double-loop gate on --accept with default margin', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        expect(draft).toBeDefined();
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        // No margin override — defaults to 0.05, runs the full gate
        const r = await evolve('skill', 'widget', { adapter, acceptId: pid });
        // Gate may pass or reject; verify either outcome is clean (no throw)
        expect([true, undefined]).toContain(r.rejected);
    });

    it('--eval-gate accepts when candidate behavior improves and persists empirical dimensions', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const pid = 'skill-evolve-empirical-pass-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with empirical better',
                        reason: 'exercise empirical gate',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('empirical better'),
        });

        expect(r.rejected).toBeUndefined();
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toContain('empirical better');
        const rows = await new EvaluationDao(adapter).getEvaluations('skill', 'widget');
        const empirical = rows.find((row) => row.dimensions.empirical);
        expect(empirical?.dimensions.empirical?.score).toBe(1);
        expect(empirical?.dimensions.empirical?.hard).toBe(1);
        expect(empirical?.dimensions.empirical?.holdout_n).toBe(1);
        expect(empirical?.dimensions.empirical?.train_n).toBe(1);
        expect(empirical?.dimensions.empirical?.note).toContain('holdout_n=1');
    });

    it('--eval-gate blocks behavior regressions and restores the file', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-empirical-block-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with empirical worse',
                        reason: 'exercise empirical gate rejection',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('Body content here for the widget skill.'),
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('Empirical gate failed');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
        const proposal = (await new ProposalDao(adapter).getProposals('skill', 'widget')).find(
            (row) => (row.proposal_json as { proposal_id?: string }).proposal_id === pid,
        );
        expect(proposal?.status).toBe('draft');
        const rows = await new EvaluationDao(adapter).getEvaluations('skill', 'widget');
        expect(rows.some((row) => row.dimensions.empirical)).toBe(false);
    });

    async function insertPruneProposal(pid: string, current: string, proposed: string): Promise<void> {
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [{ dimension: 'body', location: 'body', current, proposed, reason: 'ablate prose' }],
            },
        });
    }

    it('--prune accepts a smaller candidate whose behavior is not worse (non-inferiority)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const pid = 'skill-evolve-prune-pass-001';
        await insertPruneProposal(pid, 'Body content here for the widget skill.', 'Body content here.');

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('Body content here'),
        });

        expect(r.rejected).toBeUndefined();
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).not.toContain('for the widget skill');
    });

    it('--prune rejects a candidate that is not smaller than the baseline', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-prune-grow-001';
        await insertPruneProposal(pid, 'Body content here', 'Body content here and some more prose');

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('Body content here'),
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('Prune gate failed');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--prune rejects a smaller candidate that regresses behavior', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-prune-regress-001';
        await insertPruneProposal(pid, 'Body content here for the widget skill.', 'Body content here.');

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('for the widget skill'),
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('Empirical gate failed');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--prune fails closed without behavior evidence (no --eval-gate)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-prune-noevidence-001';
        await insertPruneProposal(pid, 'Body content here for the widget skill.', 'Body content here.');

        const r = await evolve('skill', 'widget', { adapter, acceptId: pid, prune: true });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('Prune gate failed');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--prune fails closed when --eval-gate finds no eval cases', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const pid = 'skill-evolve-prune-nocases-001';
        await insertPruneProposal(pid, 'Body content here for the widget skill.', 'Body content here.');

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('Body content here'),
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('Prune gate failed');
    });

    it('--eval-gate rolls back when the replay runner throws (F5, task 0127 AC7)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-empirical-throw-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with empirical better',
                        reason: 'exercise thrown runner rollback',
                    },
                ],
            },
        });

        class ThrowingReplayBackend implements ReplayBackend {
            async run(): Promise<string> {
                throw new Error("Replay backend: agent 'claude' failed (exit code 2). stderr: boom");
            }
        }

        await expect(
            evolve('skill', 'widget', {
                adapter,
                acceptId: pid,
                skipDeltaGate: true,
                evalGate: true,
                replayBackend: new ThrowingReplayBackend(),
            }),
        ).rejects.toThrow("Replay backend: agent 'claude' failed (exit code 2)");

        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
        const proposal = (await new ProposalDao(adapter).getProposals('skill', 'widget')).find(
            (row) => (row.proposal_json as { proposal_id?: string }).proposal_id === pid,
        );
        expect(proposal?.status).toBe('draft');
        expect(proposal?.verify_id).toBeNull();
        const rows = await new EvaluationDao(adapter).getEvaluations('skill', 'widget');
        expect(rows.some((row) => row.operation === 'evolve')).toBe(false);
    });

    it('--eval-gate accepts rubric cases using replayed candidate/baseline outputs and persists noise data', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetRubricEvalCases();
        const judge = new PassFailJudgeBackend();
        const pid = 'skill-evolve-rubric-pass-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with rubric better',
                        reason: 'exercise rubric empirical gate',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('rubric better'),
            judgeBackend: judge,
        });

        expect(r.rejected).toBeUndefined();
        expect(judge.calls).toBeGreaterThan(0);
        const rows = await new EvaluationDao(adapter).getEvaluations('skill', 'widget');
        const empirical = rows.find((row) => row.dimensions.empirical);
        expect(empirical?.dimensions.empirical?.score).toBe(1);
        expect(empirical?.dimensions.empirical?.noise_floor).toBe(0);
        expect(empirical?.dimensions.empirical?.rubric_delta).toBe(0.9);
        expect(empirical?.dimensions.empirical?.note).toContain('noise_floor=0.00');
    });

    it('--eval-gate does not call the judge when no rubric cases exist', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetEvalCases();
        const judge = new PassFailJudgeBackend();
        const pid = 'skill-evolve-no-rubric-judge-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with empirical better',
                        reason: 'exercise exact empirical gate',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('empirical better'),
            judgeBackend: judge,
        });

        expect(r.rejected).toBeUndefined();
        expect(judge.calls).toBe(0);
    });

    it('--eval-gate rejects rubric wins that are within the judge noise floor', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetRubricEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-rubric-noisy-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with noisy better',
                        reason: 'exercise noise floor',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('noisy better'),
            judgeBackend: new NoisyJudgeBackend(),
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('noise_floor=');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });
    it('--eval-gate downgrades a within-noise candidate win to a tie (split, no strict improve)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetRubricEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-rubric-within-noise-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with within-noise better',
                        reason: 'exercise within-noise split branch',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('within-noise better'),
            judgeBackend: new WithinNoiseJudgeBackend(),
        });

        // Primary verdict is a candidate win (margin 0.3), but the noise floor (~0.85) exceeds the
        // delta, so rejectsWithinNoise is true → win downgraded to a 0.5/0.5 split → no strict
        // improve → gate rejects. This exercises evolve.ts:514-516, not a baseline-win rejection.
        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('noise_floor=');
        expect(r.rejectionReason).toContain('rubric_delta=');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--eval-gate fails loud when the rubric judge budget cap is exceeded', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        writeWidgetRubricEvalCases();
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-rubric-budget-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with budget better',
                        reason: 'exercise budget cap',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('budget better'),
            judgeBackend: new PassFailJudgeBackend(),
            judgeBudget: { maxModelCalls: 1 },
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('budget cap hit');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--eval-gate fails closed with named missing evidence when cases.yaml is absent (task 0179 R1)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-missing-cases-0179';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with improvement',
                        reason: 'test missing cases',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('missing eval evidence');
        expect(r.rejectionReason).toContain('cases.yaml');
        expect(r.empirical?.evidence_status).toBe('missing_cases');
        expect(r.empirical?.missing_evidence).toContain('eval/cases.yaml');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--eval-gate fails closed with named missing evidence when only train cases exist (no holdout, task 0179 R1)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        mkdirSync(join(dir, 'eval'), { recursive: true });
        writeFileSync(
            join(dir, 'eval', 'widget.cases.yaml'),
            `version: 1
cases:
  - id: train-only-1
    split: train
    prompt: "Train prompt"
    reference_kind: exact
    reference: "ok"
`,
        );
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-missing-holdout-0179';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with improvement',
                        reason: 'test missing holdout',
                    },
                ],
            },
        });

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('no holdout cases');
        expect(r.empirical?.evidence_status).toBe('missing_holdout');
        expect(r.empirical?.train_n).toBe(1);
        expect(r.empirical?.holdout_n).toBe(0);
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--eval-gate rejects tool_called on text-only backend without spending rubric judge budget (task 0179 R2)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        mkdirSync(join(dir, 'eval'), { recursive: true });
        writeFileSync(
            join(dir, 'eval', 'widget.cases.yaml'),
            `version: 1
cases:
  - id: tool-req
    split: holdout
    prompt: "Use Read tool"
    reference_kind: rule
    reference:
      checks:
        - op: tool_called
          arg: Read
  - id: open-rubric
    split: holdout
    prompt: "Explain clearly"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`,
        );
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');
        const pid = 'skill-evolve-unsupported-trace-0179';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with Read tool',
                        reason: 'test unsupported trace',
                    },
                ],
            },
        });

        let judgeCalls = 0;
        const countingJudge = {
            judge: async () => {
                judgeCalls++;
                return { winner: 'candidate' as const, margin: 1, reason: 'ok' };
            },
        };

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: new ContentSensitiveReplayBackend('Read tool'),
            judgeBackend: countingJudge,
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('unsupported replay evidence');
        expect(r.empirical?.evidence_status).toBe('unsupported_trace');
        expect(r.empirical?.cases?.[0]?.outcome).toBe('unsupported');
        expect(judgeCalls).toBe(0);
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('--eval-gate accepts tool_called when trace-capable backend observes the tool (task 0179 R2)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        mkdirSync(join(dir, 'eval'), { recursive: true });
        writeFileSync(
            join(dir, 'eval', 'widget.cases.yaml'),
            `version: 1
cases:
  - id: tool-req
    split: holdout
    prompt: "Use Read tool"
    reference_kind: rule
    reference:
      checks:
        - op: tool_called
          arg: Read
`,
        );
        const pid = 'skill-evolve-supported-trace-0179';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'body',
                        location: 'body',
                        current: 'Body content here',
                        proposed: 'Body content here with Read tool',
                        reason: 'test observed trace',
                    },
                ],
            },
        });

        const traceBackend = {
            run: async (skillText: string) => ({
                output: 'done',
                toolsCalled: skillText.includes('with Read tool') ? ['Read'] : [],
            }),
        };

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend: traceBackend,
        });

        expect(r.rejected).toBeUndefined();
        expect(r.empirical?.evidence_status).toBe('measured');
        expect(r.empirical?.evidence_scope).toBe('text-replay+tool-trace');
        expect(r.empirical?.hard).toBe(1);
    });

    // ── G1/A1: seeded proposals ───────────────────────────────────────────────

    it('--propose-only yields no changes for a perfect agent (G1/A1)', async () => {
        await seedHistory(adapter, [0.95, 0.95]); // flat, high — no declining/flat-low dims
        const r = await evolve('skill', 'widget', { adapter, proposeOnly: true });
        expect(r.proposalPath).not.toBe('');
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        // No proposed changes because all dims are high and flat (not declining, not flat-low < 0.7)
        expect(proposalContent).not.toContain('[Improve');
        expect(proposalContent).not.toContain('Fix clarity');
    });

    it('--propose-only seeds changes for flat-low dimensions (G1/A1)', async () => {
        await seedHistory(adapter, [0.5, 0.5]); // flat, low (< 0.7)
        const r = await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        expect(proposalContent).toContain('[Improve clarity]');
    });

    // ── G2/A2: --analyze ───────────────────────────────────────────────────────

    it('--analyze prints trend table, score/grade, and data sources without writing a proposal (G2/A2)', async () => {
        await seedHistory(adapter, [0.9, 0.5]); // declining clarity
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('skill', 'widget', { adapter, analyze: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Evolution Analysis ===');
        expect(output).toContain('Score:');
        expect(output).toContain('declining');
        expect(output).toContain('evaluation-history');
        // No proposal written
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--analyze works with a single evaluation (G2/A2)', async () => {
        await seedHistory(adapter, [0.85]);
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('skill', 'widget', { adapter, analyze: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Evolution Analysis ===');
        expect(r.proposalPath).toBe('');
    });

    // ── G3/A3: --history ───────────────────────────────────────────────────────

    it('--history reports no applied versions when none exist (G3/A3)', async () => {
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('skill', 'widget', { adapter, history: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('No applied versions');
        expect(r.changesApplied).toBe(0);
    });

    it('--history lists an applied version after --accept (G3/A3)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        // Create and accept a proposal.
        await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('skill', 'widget', { adapter, acceptId: pid, skipDeltaGate: true });

        // Query history.
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('skill', 'widget', { adapter, history: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Version History: widget ===');
        expect(output).toContain(pid);
        expect(output).toContain('✓'); // snapshot exists
        expect(r.changesApplied).toBe(0);
    });

    // ── G3/A3: --rollback ──────────────────────────────────────────────────────

    it('--rollback requires --confirm (G3/A3)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const r = await evolve('skill', 'widget', { adapter, rollback: 'some-id' });
        expect(r.changesApplied).toBe(0);
        // No file mutation occurred
    });

    it('--rollback restores byte-identical content after an applied evolve (G3/A3)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const originalContent = readFileSync(join(dir, 'widget.md'), 'utf-8');

        // Create and accept a proposal (this modifies the file and creates a version snapshot).
        await evolve('skill', 'widget', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('skill', 'widget', { adapter, acceptId: pid, skipDeltaGate: true });

        // File should now be different from original.
        const modifiedContent = readFileSync(join(dir, 'widget.md'), 'utf-8');
        expect(modifiedContent).not.toBe(originalContent);

        // Rollback to the pre-apply version.
        const r = await evolve('skill', 'widget', { adapter, rollback: pid, confirm: true });
        expect(r.changesApplied).toBe(0);

        // File should be byte-identical to the original.
        const restoredContent = readFileSync(join(dir, 'widget.md'), 'utf-8');
        expect(restoredContent).toBe(originalContent);
    });

    it('--rollback errors when the version snapshot does not exist (G3/A3)', async () => {
        await seedHistory(adapter, [0.9, 0.5]);
        const r = await evolve('skill', 'widget', {
            adapter,
            rollback: 'nonexistent-version',
            confirm: true,
        });
        expect(r.changesApplied).toBe(0);
    });
});

// ── Command-type regression (task 0053 C3: file-based .md commands) ────────────

describe('evolve — command type (0053)', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;

    async function makeAdapter(): Promise<DbAdapter> {
        const a = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await a.exec(evaluations.createTableSql);
        await a.exec(proposals.createTableSql);
        return a;
    }

    /** Seed command evaluations so trend analysis has declining history. */
    async function seedCommandHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'command',
                content_name: 'deploy',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { clarity: { score, note: 'declining clarity' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-command-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        writeFileSync(
            join(dir, 'deploy.md'),
            '---\nname: deploy\ndescription: Deploy command\n---\n\nRun the deployment.\n',
        );
        chdir(dir);
        adapter = await makeAdapter();
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        chdir(prevCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    it('--propose-only seeds heuristic changes for a sub-perfect command (C3/G1)', async () => {
        await seedCommandHistory(adapter, [0.9, 0.5]); // declining clarity
        const r = await evolve('command', 'deploy', { adapter, proposeOnly: true });
        expect(r.proposalPath).not.toBe('');
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        expect(proposalContent).toContain('[Improve clarity]');
        expect(r.changesApplied).toBe(0);
        const props = await new ProposalDao(adapter).getProposals('command', 'deploy');
        expect(props).toHaveLength(1);
        expect(props[0]?.status).toBe('draft');
    });

    it('--analyze prints summary for a command without writing a proposal (C3/G2)', async () => {
        await seedCommandHistory(adapter, [0.9, 0.5]);
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('command', 'deploy', { adapter, analyze: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Evolution Analysis ===');
        expect(output).toContain('Score:');
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--history lists an applied command version after --accept (C3/G3)', async () => {
        await seedCommandHistory(adapter, [0.9, 0.5]);
        await evolve('command', 'deploy', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('command', 'deploy'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('command', 'deploy', { adapter, acceptId: pid, skipDeltaGate: true });

        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('command', 'deploy', { adapter, history: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Version History: deploy ===');
        expect(output).toContain(pid);
        expect(r.changesApplied).toBe(0);
    });

    it('--rollback restores byte-identical command file after apply (C3/G3)', async () => {
        await seedCommandHistory(adapter, [0.9, 0.5]);
        const originalContent = readFileSync(join(dir, 'deploy.md'), 'utf-8');

        await evolve('command', 'deploy', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('command', 'deploy'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('command', 'deploy', { adapter, acceptId: pid, skipDeltaGate: true });

        const modifiedContent = readFileSync(join(dir, 'deploy.md'), 'utf-8');
        expect(modifiedContent).not.toBe(originalContent);

        const r = await evolve('command', 'deploy', { adapter, rollback: pid, confirm: true });
        expect(r.changesApplied).toBe(0);

        const restoredContent = readFileSync(join(dir, 'deploy.md'), 'utf-8');
        expect(restoredContent).toBe(originalContent);
    });

    it('--rollback without --confirm does not mutate the command file (C3/G3)', async () => {
        await seedCommandHistory(adapter, [0.9, 0.5]);
        const originalContent = readFileSync(join(dir, 'deploy.md'), 'utf-8');
        const r = await evolve('command', 'deploy', { adapter, rollback: 'some-id' });
        expect(r.changesApplied).toBe(0);
        expect(readFileSync(join(dir, 'deploy.md'), 'utf-8')).toBe(originalContent);
    });
});

describe('evolve — magent type, frontmatter-less (0054)', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;

    async function makeAdapter(): Promise<DbAdapter> {
        const a = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await a.exec(evaluations.createTableSql);
        await a.exec(proposals.createTableSql);
        return a;
    }

    /** Seed magent evaluations so trend analysis has declining history. */
    async function seedMagentHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'magent',
                content_name: 'AGENTS',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { completeness: { score, note: 'declining completeness' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-magent-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        // Frontmatter-LESS magent (plain markdown, like AGENTS.md/CLAUDE.md/GEMINI.md per task 0050).
        writeFileSync(join(dir, 'AGENTS.md'), '# AGENTS.md\n\nGuidance for coding agents in this repo.\n');
        chdir(dir);
        adapter = await makeAdapter();
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        chdir(prevCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    it('--propose-only seeds body-targeted changes (no frontmatter.description) for a frontmatter-less magent (M2/M4)', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]); // declining completeness
        const r = await evolve('magent', 'AGENTS', { adapter, proposeOnly: true });
        expect(r.proposalPath).not.toBe('');
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        expect(proposalContent).toContain('[Improve completeness]');
        // Critical: the change targets the body, not a frontmatter.description field edit
        // (the config has no frontmatter). Assert the Location line, not the whole file, since
        // the reason string legitimately mentions "frontmatter.description" by name.
        expect(proposalContent).toContain('**Location:** body');
        expect(proposalContent).not.toMatch(/\*\*Location:\*\* frontmatter\.description/);
        expect(r.changesApplied).toBe(0);
        const props = await new ProposalDao(adapter).getProposals('magent', 'AGENTS');
        expect(props).toHaveLength(1);
        expect(props[0]?.status).toBe('draft');
    });

    it('--prune --eval-gate accepts a non-inferior shrink of AGENTS.md using co-located eval/AGENTS.cases.yaml', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        writeFileSync(
            join(dir, 'AGENTS.md'),
            '# AGENTS.md\n\nGuidance for coding agents in this repo.\n\nUse 4 spaces and single quotes.\n',
        );
        mkdirSync(join(dir, 'eval'), { recursive: true });
        writeFileSync(
            join(dir, 'eval', 'AGENTS.cases.yaml'),
            'version: 1\ncases:\n  - id: h1\n    split: holdout\n    prompt: "marker"\n    reference_kind: exact\n    reference: "PASS"\n',
        );
        const pid = 'magent-evolve-prune-001';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'magent',
            content_name: 'AGENTS',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [
                    {
                        dimension: 'conciseness',
                        location: 'body',
                        current: '\n\nUse 4 spaces and single quotes.',
                        proposed: '',
                        reason: 'restates biome.json',
                    },
                ],
            },
        });
        const backend: ReplayBackend = {
            run: async (system: string) => (system.includes('Guidance for coding agents') ? 'PASS' : 'FAIL'),
        };

        const r = await evolve('magent', 'AGENTS', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend: backend,
        });

        expect(r.rejected).toBeUndefined();
        expect(readFileSync(join(dir, 'AGENTS.md'), 'utf-8')).not.toContain('single quotes');
    });

    it('--analyze prints summary for a frontmatter-less magent without crashing (M1/M4)', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('magent', 'AGENTS', { adapter, analyze: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Evolution Analysis ===');
        expect(output).toContain('Score:');
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--accept skips an agent-authored frontmatter change for a frontmatter-less magent', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        const proposalId = 'magent-frontmatter-less-guard-0076';
        await new ProposalDao(adapter).insertProposal({
            content_type: 'magent',
            content_name: 'AGENTS',
            baseline_id: 1,
            proposal_json: {
                proposal_id: proposalId,
                changes: [
                    {
                        dimension: 'description',
                        location: 'frontmatter.description',
                        current: '',
                        proposed: 'Agent-authored description',
                        reason: 'exercise frontmatter guard',
                    },
                ],
            },
        });
        const before = readFileSync(join(dir, 'AGENTS.md'), 'utf-8');
        const errors: string[] = [];
        const stderr = spyOn(process.stderr, 'write').mockImplementation((data) => {
            errors.push(typeof data === 'string' ? data : data.toString());
            return true;
        });

        const result = await evolve('magent', 'AGENTS', { adapter, acceptId: proposalId, skipDeltaGate: true });
        stderr.mockRestore();

        expect(result.changesApplied).toBe(0);
        expect(readFileSync(join(dir, 'AGENTS.md'), 'utf-8')).toBe(before);
        expect(errors.join('')).toContain('cannot parse frontmatter');
    });

    it('--history lists an applied version after --accept on a frontmatter-less magent (M1/M4)', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        await evolve('magent', 'AGENTS', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('magent', 'AGENTS'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('magent', 'AGENTS', { adapter, acceptId: pid, skipDeltaGate: true });

        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('magent', 'AGENTS', { adapter, history: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Version History: AGENTS ===');
        expect(output).toContain(pid);
        expect(r.changesApplied).toBe(0);
    });

    it('--rollback restores byte-identical frontmatter-less magent after apply (M1/M4)', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        const originalContent = readFileSync(join(dir, 'AGENTS.md'), 'utf-8');

        await evolve('magent', 'AGENTS', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('magent', 'AGENTS'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('magent', 'AGENTS', { adapter, acceptId: pid, skipDeltaGate: true });

        const modifiedContent = readFileSync(join(dir, 'AGENTS.md'), 'utf-8');
        expect(modifiedContent).not.toBe(originalContent);

        const r = await evolve('magent', 'AGENTS', { adapter, rollback: pid, confirm: true });
        expect(r.changesApplied).toBe(0);

        const restoredContent = readFileSync(join(dir, 'AGENTS.md'), 'utf-8');
        expect(restoredContent).toBe(originalContent);
    });

    it('--rollback without --confirm does not mutate the frontmatter-less magent (M1/M4)', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        const originalContent = readFileSync(join(dir, 'AGENTS.md'), 'utf-8');
        const r = await evolve('magent', 'AGENTS', { adapter, rollback: 'some-id' });
        expect(r.changesApplied).toBe(0);
        expect(readFileSync(join(dir, 'AGENTS.md'), 'utf-8')).toBe(originalContent);
    });

    it('--json --propose-only emits an envelope without crashing on a frontmatter-less magent (M2/M4)', async () => {
        await seedMagentHistory(adapter, [0.9, 0.5]);
        const r = await evolve('magent', 'AGENTS', { adapter, proposeOnly: true, json: true });
        // Envelope path returns proposalPath === '' and writes JSON to stdout; just assert no crash.
        expect(r.changesApplied).toBe(0);
    });
});
// ── Skill-type regression (task 0055: directory-based SKILL.md) ─────────────────

describe('evolve — skill type, directory-based (0055)', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;

    async function makeAdapter(): Promise<DbAdapter> {
        const a = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await a.exec(evaluations.createTableSql);
        await a.exec(proposals.createTableSql);
        return a;
    }

    /** Seed skill evaluations so trend analysis has declining history. */
    async function seedSkillHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'skill',
                content_name: 'my-skill',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { clarity: { score, note: 'declining clarity' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    const SKILL_CONTENT = [
        '---',
        'name: my-skill',
        'description: A test skill for evolve regression',
        'version: 1.0.0',
        '---',
        '',
        '# My Skill',
        '',
        'This is a directory-based skill.',
    ].join('\n');

    function writeSkill(dirPath: string) {
        mkdirSync(join(dirPath, 'skills', 'my-skill'), { recursive: true });
        writeFileSync(join(dirPath, 'skills', 'my-skill', 'SKILL.md'), SKILL_CONTENT);
    }

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-skill-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        writeSkill(dir);
        chdir(dir);
        adapter = await makeAdapter();
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        chdir(prevCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    it('--propose-only seeds heuristic changes for a sub-perfect directory-based skill', async () => {
        await seedSkillHistory(adapter, [0.9, 0.5]); // declining clarity
        const r = await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, proposeOnly: true });
        expect(r.proposalPath).not.toBe('');
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        expect(proposalContent).toContain('[Improve clarity]');
        expect(r.changesApplied).toBe(0);
        const props = await new ProposalDao(adapter).getProposals('skill', 'my-skill');
        expect(props).toHaveLength(1);
        expect(props[0]?.status).toBe('draft');
    });

    it('resolves directory path (no SKILL.md suffix) to SKILL.md inside the dir', async () => {
        await seedSkillHistory(adapter, [0.9, 0.5]);
        const r = await evolve('skill', 'skills/my-skill', { adapter, proposeOnly: true });
        expect(r.proposalPath).not.toBe('');
        const proposalContent = readFileSync(r.proposalPath, 'utf-8');
        expect(proposalContent).toContain('[Improve clarity]');
        const props = await new ProposalDao(adapter).getProposals('skill', 'my-skill');
        expect(props).toHaveLength(1);
    });

    it('--analyze prints summary for a directory-based skill without writing a proposal', async () => {
        await seedSkillHistory(adapter, [0.9, 0.5]);
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, analyze: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Evolution Analysis ===');
        expect(output).toContain('Score:');
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--history lists an applied skill version after --accept', async () => {
        await seedSkillHistory(adapter, [0.9, 0.5]);
        await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'my-skill'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, acceptId: pid, skipDeltaGate: true });

        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, history: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Version History: my-skill ===');
        expect(output).toContain(pid);
        expect(r.changesApplied).toBe(0);
    });

    it('--rollback restores byte-identical SKILL.md file after apply', async () => {
        await seedSkillHistory(adapter, [0.9, 0.5]);
        const skillPath = join(dir, 'skills', 'my-skill', 'SKILL.md');
        const originalContent = readFileSync(skillPath, 'utf-8');

        await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, proposeOnly: true });
        const draft = (await new ProposalDao(adapter).getProposals('skill', 'my-skill'))[0];
        const pid = ((draft?.proposal_json as Record<string, unknown>)?.proposal_id as string) ?? '';
        await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, acceptId: pid, skipDeltaGate: true });

        const modifiedContent = readFileSync(skillPath, 'utf-8');
        expect(modifiedContent).not.toBe(originalContent);

        const r = await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, rollback: pid, confirm: true });
        expect(r.changesApplied).toBe(0);

        const restoredContent = readFileSync(skillPath, 'utf-8');
        expect(restoredContent).toBe(originalContent);
    });

    it('--rollback without --confirm does not mutate the SKILL.md file', async () => {
        await seedSkillHistory(adapter, [0.9, 0.5]);
        const skillPath = join(dir, 'skills', 'my-skill', 'SKILL.md');
        const originalContent = readFileSync(skillPath, 'utf-8');
        const r = await evolve('skill', 'skills/my-skill/SKILL.md', { adapter, rollback: 'some-id' });
        expect(r.changesApplied).toBe(0);
        expect(readFileSync(skillPath, 'utf-8')).toBe(originalContent);
    });
});
// ── Hook-type: analyze-only guard (task 0056 decision C) ──────────────────────

describe('evolve — hook type, analyze-only (0056)', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;

    async function makeAdapter(): Promise<DbAdapter> {
        const a = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await a.exec(evaluations.createTableSql);
        await a.exec(proposals.createTableSql);
        return a;
    }

    /** Seed hook evaluations so trend analysis has declining history. */
    async function seedHookHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'hook',
                content_name: 'pre-tool',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { safety: { score, note: 'safety trend' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    const HOOK_CONTENT = [
        '---',
        'name: pre-tool',
        'description: A pre-tool-use hook for validation',
        'event: PreToolUse',
        'enabled: true',
        '---',
        '',
        '<!-- TODO: hook script or matcher -->',
    ].join('\n');

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-hook-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        writeFileSync(join(dir, 'pre-tool.md'), HOOK_CONTENT);
        chdir(dir);
        adapter = await makeAdapter();
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        chdir(prevCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    it('--analyze prints trend summary for hooks without writing a proposal (0056 C)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]); // declining safety
        const writes: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('hook', 'pre-tool', { adapter, analyze: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('=== Evolution Analysis ===');
        expect(output).toContain('Score:');
        expect(output).toContain('declining');
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--analyze works with a single hook evaluation (0056 C)', async () => {
        await seedHookHistory(adapter, [0.85]);
        const r = await evolve('hook', 'pre-tool', { adapter, analyze: true });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--propose-only is rejected for hooks (0056 C — analyze-only)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]);
        const writes: string[] = [];
        const spy = spyOn(process.stderr, 'write').mockImplementation((data) => {
            writes.push(typeof data === 'string' ? data : data.toString());
            return true;
        });
        const r = await evolve('hook', 'pre-tool', { adapter, proposeOnly: true });
        spy.mockRestore();
        const output = writes.join('');
        expect(output).toContain('analyze-only');
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--accept is rejected for hooks (0056 C — analyze-only)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]);
        const r = await evolve('hook', 'pre-tool', { adapter, acceptId: 'some-id', skipDeltaGate: true });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--reject is rejected for hooks (0056 C — analyze-only)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]);
        const r = await evolve('hook', 'pre-tool', { adapter, rejectId: 'some-id' });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--ingest is rejected for hooks (0056 C — analyze-only)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]);
        const r = await evolve('hook', 'pre-tool', { adapter, ingest: '/tmp/fake.json' });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--history is rejected for hooks (0056 C — analyze-only)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]);
        const r = await evolve('hook', 'pre-tool', { adapter, history: true });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
    });

    it('--rollback is rejected for hooks (0056 C — analyze-only)', async () => {
        await seedHookHistory(adapter, [0.9, 0.5]);
        const originalContent = readFileSync(join(dir, 'pre-tool.md'), 'utf-8');
        const r = await evolve('hook', 'pre-tool', { adapter, rollback: 'some-id', confirm: true });
        expect(r.proposalPath).toBe('');
        expect(r.changesApplied).toBe(0);
        // File must not be mutated
        expect(readFileSync(join(dir, 'pre-tool.md'), 'utf-8')).toBe(originalContent);
    });

    it('isHookApplyCapableOpt detects apply-capable options', () => {
        expect(isHookApplyCapableOpt()).toBe(false);
        expect(isHookApplyCapableOpt({})).toBe(false);
        expect(isHookApplyCapableOpt({ analyze: true })).toBe(false);
        expect(isHookApplyCapableOpt({ from: '2026-01-01' })).toBe(false);
        expect(isHookApplyCapableOpt({ json: true })).toBe(false);
        expect(isHookApplyCapableOpt({ proposeOnly: true })).toBe(true);
        expect(isHookApplyCapableOpt({ acceptId: 'x' })).toBe(true);
        expect(isHookApplyCapableOpt({ rejectId: 'x' })).toBe(true);
        expect(isHookApplyCapableOpt({ ingest: '/tmp/f.json' })).toBe(true);
        expect(isHookApplyCapableOpt({ history: true })).toBe(true);
        expect(isHookApplyCapableOpt({ rollback: 'x' })).toBe(true);
    });
});
// ── Interactive review (injectable readline) ───────────────────────────────────

describe('interactiveReview', () => {
    function fakeRl(answers: string[]) {
        let idx = 0;
        return () => ({
            question: (_p: string, cb: (ans: string) => void) => {
                cb(idx < answers.length ? (answers[idx++] as string) : 'q');
            },
            close: () => {},
        });
    }

    const change: ProposedChange = {
        dimension: 'clarity',
        location: 'dimension:clarity',
        current: 'Score: 0.50',
        proposed: 'Improve clarity',
        reason: 'declining',
    };
    const trends: TrendEntry[] = [
        { dimension: 'clarity', earliest: 0.9, latest: 0.5, delta: -0.4, trend: 'declining' },
    ];

    it('accepts a change on "a"', async () => {
        const rl = fakeRl(['a']) as unknown as typeof import('node:readline').createInterface;
        const r = await interactiveReview([change], trends, rl);
        expect(r.accepted).toHaveLength(1);
        expect(r.rejected).toHaveLength(0);
    });

    it('rejects a change on "r"', async () => {
        const rl = fakeRl(['r']) as unknown as typeof import('node:readline').createInterface;
        const r = await interactiveReview([change], trends, rl);
        expect(r.accepted).toHaveLength(0);
        expect(r.rejected).toHaveLength(1);
    });

    it('edits proposed text on "e" then accepts', async () => {
        const rl = fakeRl(['e', 'My edited proposal']) as unknown as typeof import('node:readline').createInterface;
        const r = await interactiveReview([change], trends, rl);
        expect(r.accepted).toHaveLength(1);
        expect(r.accepted[0]?.proposed).toBe('My edited proposal');
    });

    it('quits on "q" and rejects the remaining changes', async () => {
        const rl = fakeRl(['q']) as unknown as typeof import('node:readline').createInterface;
        const r = await interactiveReview([change, { ...change, dimension: 'conciseness' }], trends, rl);
        expect(r.accepted).toHaveLength(0);
        expect(r.rejected).toHaveLength(2);
    });
});

// ── Empirical Gate Regression (0068 R6) ──────────────────────────────────────

describe('evolve — empirical gate default-path invariance', () => {
    let dir: string;
    let originalCwd: string;
    let adapter: DbAdapter;

    beforeEach(async () => {
        originalCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'evolve-empirical-'));
        // A cwd-local .superskill/ pins the data root here; without it proposals land in ~/.superskill.
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        chdir(dir);
        adapter = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await adapter.exec(evaluations.createTableSql);
        await adapter.exec(proposals.createTableSql);
    });

    afterEach(() => {
        chdir(originalCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    async function seedEvals(
        adapter: DbAdapter,
        contentType: string,
        contentName: string,
        scores: { aggregate: number; dims: Record<string, number>; createdAt: number }[],
    ): Promise<void> {
        const dao = new EvaluationDao(adapter);
        for (const s of scores) {
            const dims: Record<string, { score: number; note: string }> = {};
            for (const [k, v] of Object.entries(s.dims)) {
                dims[k] = { score: v, note: `${k} note` };
            }
            await dao.insertEvaluation({
                content_type: contentType,
                content_name: contentName,
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: s.aggregate,
                dimensions: dims,
            });
        }
    }
    it('evolve with --eval-gate flag but no cases.yaml does not crash (skip-when-absent)', async () => {
        const content = '---\nname: noevals\ndescription: No eval cases\n---\n\n# No Evals\n\nBody text.';
        mkdirSync(join(dir, 'skills', 'noevals'), { recursive: true });
        writeFileSync(join(dir, 'skills', 'noevals', 'SKILL.md'), content);

        await seedEvals(adapter, 'skill', 'noevals', [
            { aggregate: 0.5, dims: { clarity: 0.4, completeness: 0.6 }, createdAt: 1000 },
            { aggregate: 0.7, dims: { clarity: 0.6, completeness: 0.8 }, createdAt: 2000 },
        ]);

        // --propose-only with evalGate should not crash when cases.yaml is absent
        const r = await evolve('skill', 'skills/noevals/SKILL.md', {
            adapter,
            proposeOnly: true,
            evalGate: true,
        });

        // Proposal should be generated (form gate passed, empirical gate skipped)
        expect(r.proposalPath).toBeTruthy();
        expect(r.baselineScore).toBeGreaterThan(0);
    });

    it('evolve without --eval-gate works as before (default-path invariant)', async () => {
        const content = '---\nname: basic\ndescription: A basic skill\n---\n\n# Basic\n\nSimple body.';
        mkdirSync(join(dir, 'skills', 'basic'), { recursive: true });
        writeFileSync(join(dir, 'skills', 'basic', 'SKILL.md'), content);

        await seedEvals(adapter, 'skill', 'basic', [
            { aggregate: 0.5, dims: { clarity: 0.4, completeness: 0.6 }, createdAt: 1000 },
            { aggregate: 0.7, dims: { clarity: 0.6, completeness: 0.8 }, createdAt: 2000 },
        ]);

        // Without evalGate, evolve should work normally
        const r = await evolve('skill', 'skills/basic/SKILL.md', { adapter, proposeOnly: true });
        expect(r.proposalPath).toBeTruthy();
        expect(r.baselineScore).toBeGreaterThan(0);
    });
});

describe('finalizeApply', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'superskill-finalize-'));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('persists the version snapshot and reports applied changes on a clean pass', async () => {
        const resolvedPath = join(dir, 'skill.md');
        const backupPath = join(dir, 'skill.md.bak');
        writeFileSync(resolvedPath, 'post-apply content');
        writeFileSync(backupPath, 'baseline content');

        const result = await finalizeApply(
            { postScore: 0.8, delta: 0.1 },
            backupPath,
            resolvedPath,
            'prop-001',
            0.7,
            2,
            '/tmp/prop.json',
        );

        expect(result).toEqual({
            baselineScore: 0.7,
            postScore: 0.8,
            delta: 0.1,
            changesApplied: 2,
            proposalPath: '/tmp/prop.json',
        });
        expect(readFileSync(`${resolvedPath}.version-prop-001`, 'utf-8')).toBe('baseline content');
    });

    it('does not touch the consumed backup on a gate rejection (no ENOENT crash)', async () => {
        // A gate rejection restores from the backup and DELETES it; the interactive
        // evolve path previously persisted the snapshot unconditionally and crashed
        // reading the deleted backup.
        const resolvedPath = join(dir, 'skill.md');
        const backupPath = join(dir, 'skill.md.bak'); // deliberately never created
        writeFileSync(resolvedPath, 'restored baseline');

        const result = await finalizeApply(
            { postScore: 0.7, delta: 0, rejected: true, reason: 'Δ-margin gate failed' },
            backupPath,
            resolvedPath,
            'prop-002',
            0.7,
            2,
            '',
        );

        expect(result.rejected).toBe(true);
        expect(result.rejectionReason).toBe('Δ-margin gate failed');
        expect(result.changesApplied).toBe(0);
        expect(existsSync(`${resolvedPath}.version-prop-002`)).toBe(false);
    });
});

// ── Staged verification, concurrent drift & commit recovery (task 0176) ──────

describe('evolve — staged verification & concurrent drift (task 0176)', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;
    let skillPath: string;

    const INITIAL_SKILL = [
        '---',
        'name: widget',
        'description: A widget skill that does widget things well',
        '---',
        '',
        '# Widget',
        '',
        'See [reference guide](ref.md) for details.',
        '',
        'Baseline body instructions.',
        '',
    ].join('\n');

    async function seedSkillHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'skill',
                content_name: 'widget',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { clarity: { score, note: 'needs work' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-0176-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true }); // keeps proposals out of the real ~/.superskill
        mkdirSync(join(dir, 'skills', 'widget', 'eval'), { recursive: true });
        skillPath = join(dir, 'skills', 'widget', 'SKILL.md');
        writeFileSync(skillPath, INITIAL_SKILL);
        writeFileSync(join(dir, 'skills', 'widget', 'ref.md'), '# Reference\nDetails.\n');
        writeFileSync(
            join(dir, 'skills', 'widget', 'eval', 'cases.yaml'),
            `version: 1
cases:
  - id: holdout-1
    split: holdout
    prompt: "Return marker"
    reference_kind: exact
    reference: "PASS"
`,
        );
        chdir(dir);

        adapter = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await adapter.exec(evaluations.createTableSql);
        await adapter.exec(proposals.createTableSql);
        await seedSkillHistory(adapter, [0.9, 0.5]);

        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
        chdir(prevCwd);
        adapter.close();
        rmSync(dir, { recursive: true, force: true });
    });

    it('stages candidate away from live path and preserves concurrent edit on gate rejection (AC1)', async () => {
        const proposalId = 'skill-evolve-concurrent-reject-001';
        const baseHash = hashBytes(INITIAL_SKILL);
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: proposalId,
                base_hash: baseHash,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Baseline body instructions.',
                        proposed: 'REGRESSED candidate instructions.',
                        reason: 'Test staged rejection with concurrent edit.',
                    },
                ],
            },
        });

        let liveContentDuringReplay = '';
        let injectedConcurrentEdit = false;
        const concurrentContent = `${INITIAL_SKILL}\n<!-- concurrent operator edit -->\n`;

        const replayBackend: ReplayBackend = {
            async run(skillText: string): Promise<string> {
                // Live file must NEVER expose unaccepted candidate bytes during evaluation.
                liveContentDuringReplay = readFileSync(skillPath, 'utf-8');
                if (skillText.includes('REGRESSED candidate instructions.') && !injectedConcurrentEdit) {
                    writeFileSync(skillPath, concurrentContent);
                    injectedConcurrentEdit = true;
                    return 'FAIL';
                }
                return 'PASS';
            },
        };

        const result = await applyProposalTransaction({
            db: adapter,
            type: 'skill',
            name: 'widget',
            resolvedPath: skillPath,
            baselineScore: 0.5,
            proposalDbId: proposal.id,
            proposalId,
            baseHash,
            changes: [
                {
                    dimension: 'clarity',
                    location: 'body',
                    current: 'Baseline body instructions.',
                    proposed: 'REGRESSED candidate instructions.',
                    reason: 'Test staged rejection with concurrent edit.',
                },
            ],
            proposalPath: '',
            enforceGate: true,
            opts: { evalGate: true, skipDeltaGate: true, replayBackend },
        });

        expect(liveContentDuringReplay).toBe(INITIAL_SKILL);
        expect(result.rejected).toBe(true);
        expect(result.changesApplied).toBe(0);
        // Concurrent edit survived gate rejection untouched!
        expect(readFileSync(skillPath, 'utf-8')).toBe(concurrentContent);
        expect(existsSync(`${skillPath}.bak`)).toBe(false);
        expect(existsSync(`${skillPath}.version-${proposalId}`)).toBe(false);

        const stored = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        expect(stored?.status).toBe('draft');
        expect(stored?.verify_id).toBeNull();
        // No evaluation row persisted for rejected candidate.
        expect(await new EvaluationDao(adapter).getEvaluations('skill', 'widget')).toHaveLength(2);
    });

    it('rejects commit with conflict when a concurrent edit lands while candidate passes gates (R2/AC1)', async () => {
        const proposalId = 'skill-evolve-concurrent-pass-001';
        const baseHash = hashBytes(INITIAL_SKILL);
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: proposalId,
                base_hash: baseHash,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Baseline body instructions.',
                        proposed: 'IMPROVED candidate instructions.',
                        reason: 'Test drift detection at commit.',
                    },
                ],
            },
        });

        const concurrentContent = `${INITIAL_SKILL}\n<!-- concurrent edit during passing replay -->\n`;
        let injected = false;
        const replayBackend: ReplayBackend = {
            async run(skillText: string): Promise<string> {
                if (skillText.includes('IMPROVED candidate instructions.')) {
                    if (!injected) {
                        writeFileSync(skillPath, concurrentContent);
                        injected = true;
                    }
                    return 'PASS';
                }
                return 'FAIL';
            },
        };

        const result = await applyProposalTransaction({
            db: adapter,
            type: 'skill',
            name: 'widget',
            resolvedPath: skillPath,
            baselineScore: 0.5,
            proposalDbId: proposal.id,
            proposalId,
            baseHash,
            changes: [
                {
                    dimension: 'clarity',
                    location: 'body',
                    current: 'Baseline body instructions.',
                    proposed: 'IMPROVED candidate instructions.',
                    reason: 'Test drift detection at commit.',
                },
            ],
            proposalPath: '',
            enforceGate: true,
            opts: { evalGate: true, skipDeltaGate: true, replayBackend },
        });

        expect(result.rejected).toBe(true);
        expect(result.rejectionReason).toMatch(/Conflict: source file .* changed during verification/);
        expect(result.changesApplied).toBe(0);
        // Concurrent edit preserved; proposal stays reviewable ('draft').
        expect(readFileSync(skillPath, 'utf-8')).toBe(concurrentContent);
        const stored = (await new ProposalDao(adapter).getProposals('skill', 'widget'))[0];
        expect(stored?.status).toBe('draft');
        expect(stored?.verify_id).toBeNull();
    });

    it('rejects second proposal based on same original bytes after first commits (R2)', async () => {
        const baseHash = hashBytes(INITIAL_SKILL);
        const p1Path = join(dir, 'p1.json');
        const p2Path = join(dir, 'p2.json');
        writeFileSync(
            p1Path,
            JSON.stringify({
                proposal_id: 'skill-evolve-race-001',
                base_hash: baseHash,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Baseline body instructions.',
                        proposed: 'Winner body instructions.',
                        reason: 'First writer wins.',
                    },
                ],
            }),
        );
        writeFileSync(
            p2Path,
            JSON.stringify({
                proposal_id: 'skill-evolve-race-002',
                base_hash: baseHash,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Baseline body instructions.',
                        proposed: 'Stale second writer instructions.',
                        reason: 'Second writer should be rejected.',
                    },
                ],
            }),
        );

        await evolve('skill', 'skills/widget/SKILL.md', { adapter, ingest: p1Path });
        await evolve('skill', 'skills/widget/SKILL.md', { adapter, ingest: p2Path });

        const r1 = await evolve('skill', 'skills/widget/SKILL.md', {
            adapter,
            acceptId: 'skill-evolve-race-001',
            skipDeltaGate: true,
        });
        expect(r1.changesApplied).toBe(1);
        expect(readFileSync(skillPath, 'utf-8')).toContain('Winner body instructions.');

        const r2 = await evolve('skill', 'skills/widget/SKILL.md', {
            adapter,
            acceptId: 'skill-evolve-race-002',
            skipDeltaGate: true,
        });
        expect(r2.rejected).toBe(true);
        expect(r2.changesApplied).toBe(0);
        expect(r2.rejectionReason).toMatch(/Conflict: source file .* drifted/);
        expect(readFileSync(skillPath, 'utf-8')).toContain('Winner body instructions.');
        expect(readFileSync(skillPath, 'utf-8')).not.toContain('Stale second writer instructions.');

        const all = await new ProposalDao(adapter).getProposals('skill', 'widget');
        const p2Row = all.find(
            (p) => (p.proposal_json as Record<string, unknown>).proposal_id === 'skill-evolve-race-002',
        );
        expect(p2Row?.status).toBe('draft');
    });

    it('rejects ambiguous legacy draft without base_hash and requires rebase', async () => {
        const dupSkill = `${INITIAL_SKILL}\nRepeated snippet.\n\nRepeated snippet.\n`;
        writeFileSync(skillPath, dupSkill);
        const proposalId = 'skill-evolve-legacy-ambig-001';
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: proposalId,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Repeated snippet.',
                        proposed: 'Unique replacement.',
                        reason: 'Ambiguous legacy target.',
                    },
                ],
            },
        });

        const result = await applyProposalTransaction({
            db: adapter,
            type: 'skill',
            name: 'widget',
            resolvedPath: skillPath,
            baselineScore: 0.5,
            proposalDbId: proposal.id,
            proposalId,
            changes: [
                {
                    dimension: 'clarity',
                    location: 'body',
                    current: 'Repeated snippet.',
                    proposed: 'Unique replacement.',
                    reason: 'Ambiguous legacy target.',
                },
            ],
            proposalPath: '',
            enforceGate: true,
            opts: { skipDeltaGate: true },
        });

        expect(result.rejected).toBe(true);
        expect(result.changesApplied).toBe(0);
        expect(result.rejectionReason).toMatch(/no base_hash.*ambiguous.*rebase/i);
        expect(readFileSync(skillPath, 'utf-8')).toBe(dupSkill);
    });

    it('reconciles pending and committed crash records and preserves external edits on divergence (R3)', async () => {
        const proposalId = 'skill-evolve-recover-001';
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: proposalId, changes: [] },
        });
        const snapshotPath = `${skillPath}.version-${proposalId}`;
        const recordPath = getCommitRecordPath(skillPath);
        mkdirSync(dirname(recordPath), { recursive: true });

        // 1. Pending state: live file still at baseline -> cleans up snapshot + record.
        writeFileSync(snapshotPath, INITIAL_SKILL);
        writeFileSync(
            recordPath,
            JSON.stringify({
                proposal_id: proposalId,
                proposal_db_id: proposal.id,
                content_type: 'skill',
                content_name: 'widget',
                resolved_path: skillPath,
                snapshot_path: snapshotPath,
                base_hash: hashBytes(INITIAL_SKILL),
                candidate_hash: hashBytes('CANDIDATE'),
                state: 'pending',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            }),
        );
        const pendingRes = await reconcileEvolveCommit(adapter, skillPath);
        expect(pendingRes.recovered).toBe(true);
        expect(pendingRes.state).toBe('pending');
        expect(existsSync(snapshotPath)).toBe(false);
        expect(existsSync(recordPath)).toBe(false);
        expect(readFileSync(skillPath, 'utf-8')).toBe(INITIAL_SKILL);

        // 2. Committed state with live file matching candidate -> rolls back cleanly to snapshot.
        const candidateText = INITIAL_SKILL.replace('Baseline body instructions.', 'Committed candidate.');
        writeFileSync(snapshotPath, INITIAL_SKILL);
        writeFileSync(skillPath, candidateText);
        writeFileSync(
            recordPath,
            JSON.stringify({
                proposal_id: proposalId,
                proposal_db_id: proposal.id,
                content_type: 'skill',
                content_name: 'widget',
                resolved_path: skillPath,
                snapshot_path: snapshotPath,
                base_hash: hashBytes(INITIAL_SKILL),
                candidate_hash: hashBytes(candidateText),
                state: 'committed',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            }),
        );
        const committedRes = await reconcileEvolveCommit(adapter, skillPath);
        expect(committedRes.recovered).toBe(true);
        expect(committedRes.state).toBe('committed');
        expect(readFileSync(skillPath, 'utf-8')).toBe(INITIAL_SKILL);
        expect(existsSync(snapshotPath)).toBe(false);

        // 3. Committed state with external edit on live file -> preserves external edit & reports recoveryRequired.
        const externalText = `${INITIAL_SKILL}\n<!-- external edit after crash -->\n`;
        writeFileSync(snapshotPath, INITIAL_SKILL);
        writeFileSync(skillPath, externalText);
        writeFileSync(
            recordPath,
            JSON.stringify({
                proposal_id: proposalId,
                proposal_db_id: proposal.id,
                content_type: 'skill',
                content_name: 'widget',
                resolved_path: skillPath,
                snapshot_path: snapshotPath,
                base_hash: hashBytes(INITIAL_SKILL),
                candidate_hash: hashBytes(candidateText),
                state: 'committed',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            }),
        );
        const divergedRes = await reconcileEvolveCommit(adapter, skillPath);
        expect(divergedRes.recovered).toBe(false);
        expect(divergedRes.recoveryRequired).toBe(true);
        expect(readFileSync(skillPath, 'utf-8')).toBe(externalText);
        expect(existsSync(snapshotPath)).toBe(true);

        // A changed backup is not the verified preimage, even when the live file matches the candidate.
        writeFileSync(skillPath, candidateText);
        writeFileSync(snapshotPath, 'modified snapshot');
        const corruptRes = await reconcileEvolveCommit(adapter, skillPath);
        expect(corruptRes.recoveryRequired).toBe(true);
        expect(readFileSync(skillPath, 'utf-8')).toBe(candidateText);
        expect(readFileSync(snapshotPath, 'utf-8')).toBe('modified snapshot');
    });

    it('preserves external edits and reports recovery-required if DB batch fails after external write', async () => {
        const proposalId = 'skill-evolve-batch-ext-001';
        const baseHash = hashBytes(INITIAL_SKILL);
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: proposalId, base_hash: baseHash, changes: [] },
        });
        const externalAfterRename = `${INITIAL_SKILL}\n<!-- external write during DB commit -->\n`;
        const batchSpy = spyOn(adapter, 'batch').mockImplementation(async () => {
            writeFileSync(skillPath, externalAfterRename);
            throw new Error('injected batch failure');
        });

        try {
            await expect(
                applyProposalTransaction({
                    db: adapter,
                    type: 'skill',
                    name: 'widget',
                    resolvedPath: skillPath,
                    baselineScore: 0.5,
                    proposalDbId: proposal.id,
                    proposalId,
                    baseHash,
                    changes: [
                        {
                            dimension: 'clarity',
                            location: 'body',
                            current: 'Baseline body instructions.',
                            proposed: 'Updated body instructions.',
                            reason: 'Exercise recovery-required on external write.',
                        },
                    ],
                    proposalPath: '',
                    enforceGate: true,
                    opts: { skipDeltaGate: true },
                }),
            ).rejects.toThrow(/Recovery required: external edit detected/);
        } finally {
            batchSpy.mockRestore();
        }

        expect(readFileSync(skillPath, 'utf-8')).toBe(externalAfterRename);
        expect(existsSync(`${skillPath}.version-${proposalId}`)).toBe(true);
    });

    it('recovers an interrupted commit before retrying the same draft proposal', async () => {
        const proposalId = 'skill-evolve-retry-001';
        const baseHash = hashBytes(INITIAL_SKILL);
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: proposalId, base_hash: baseHash },
        });
        const snapshotPath = `${skillPath}.version-${proposalId}`;
        const recordPath = getCommitRecordPath(skillPath);
        mkdirSync(dirname(recordPath), { recursive: true });
        const candidateText = INITIAL_SKILL.replace('Baseline body instructions.', 'Updated body instructions.');
        writeFileSync(snapshotPath, INITIAL_SKILL);
        writeFileSync(skillPath, candidateText);
        writeFileSync(
            recordPath,
            JSON.stringify({
                proposal_id: proposalId,
                proposal_db_id: proposal.id,
                content_type: 'skill',
                content_name: 'widget',
                resolved_path: skillPath,
                snapshot_path: snapshotPath,
                base_hash: baseHash,
                candidate_hash: hashBytes(candidateText),
                state: 'committed',
            }),
        );
        const result = await applyProposalTransaction({
            db: adapter,
            type: 'skill',
            name: 'widget',
            resolvedPath: skillPath,
            baselineScore: 0.5,
            proposalDbId: proposal.id,
            proposalId,
            baseHash,
            changes: [
                {
                    dimension: 'clarity',
                    location: 'body',
                    current: 'Baseline body instructions.',
                    proposed: 'Updated body instructions.',
                    reason: 'Retry interrupted commit.',
                },
            ],
            proposalPath: '',
            enforceGate: true,
            opts: { skipDeltaGate: true },
        });
        expect(result.rejected).toBeUndefined();
        expect(readFileSync(skillPath, 'utf8')).toBe(candidateText);
        expect(readFileSync(snapshotPath, 'utf8')).toBe(INITIAL_SKILL);
    });

    it('updates the canonical skill through a file symlink without widening file permissions', async () => {
        const proposalId = 'skill-evolve-symlink-001';
        const baseHash = hashBytes(INITIAL_SKILL);
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: proposalId, base_hash: baseHash },
        });
        const alias = join(dirname(skillPath), 'alias.md');
        symlinkSync(skillPath, alias);
        chmodSync(skillPath, 0o600);
        const result = await applyProposalTransaction({
            db: adapter,
            type: 'skill',
            name: 'widget',
            resolvedPath: alias,
            baselineScore: 0.5,
            proposalDbId: proposal.id,
            proposalId,
            baseHash,
            changes: [
                {
                    dimension: 'clarity',
                    location: 'body',
                    current: 'Baseline body instructions.',
                    proposed: 'Updated canonical instructions.',
                    reason: 'Preserve alias and private mode.',
                },
            ],
            proposalPath: '',
            enforceGate: true,
            opts: { skipDeltaGate: true },
        });
        expect(result.rejected).toBeUndefined();
        expect(lstatSync(alias).isSymbolicLink()).toBe(true);
        expect(readFileSync(skillPath, 'utf8')).toContain('Updated canonical instructions.');
        expect(lstatSync(skillPath).mode & 0o777).toBe(0o600);
        expect(lstatSync(`${skillPath}.version-${proposalId}`).mode & 0o777).toBe(0o600);
        await evolve('skill', alias, { adapter, rollback: proposalId, confirm: true });
        expect(lstatSync(alias).isSymbolicLink()).toBe(true);
        expect(readFileSync(skillPath, 'utf8')).toBe(INITIAL_SKILL);
        expect(lstatSync(skillPath).mode & 0o777).toBe(0o600);
    });

    it('keeps the accepted proposal and candidate when the final recovery marker cannot be written', async () => {
        const proposalId = 'skill-evolve-marker-fail-001';
        const baseHash = hashBytes(INITIAL_SKILL);
        const proposal = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: proposalId, base_hash: baseHash },
        });
        const recordPath = getCommitRecordPath(skillPath);
        const originalBatch = adapter.batch.bind(adapter);
        const batchSpy = spyOn(adapter, 'batch').mockImplementation(async (operations) => {
            await originalBatch(operations);
            // Force only the final marker's rename to fail after the DB has committed.
            rmSync(recordPath, { force: true });
            mkdirSync(recordPath);
        });
        try {
            await expect(
                applyProposalTransaction({
                    db: adapter,
                    type: 'skill',
                    name: 'widget',
                    resolvedPath: skillPath,
                    baselineScore: 0.5,
                    proposalDbId: proposal.id,
                    proposalId,
                    baseHash,
                    changes: [
                        {
                            dimension: 'clarity',
                            location: 'body',
                            current: 'Baseline body instructions.',
                            proposed: 'Committed instructions.',
                            reason: 'Verify final marker failure.',
                        },
                    ],
                    proposalPath: '',
                    enforceGate: true,
                    opts: { skipDeltaGate: true },
                }),
            ).rejects.toThrow();
            expect(readFileSync(skillPath, 'utf8')).toContain('Committed instructions.');
            const stored = (await new ProposalDao(adapter).getProposals('skill', 'widget')).find(
                (p) => p.id === proposal.id,
            );
            expect(stored?.status).toBe('accepted');
            expect(existsSync(`${skillPath}.version-${proposalId}`)).toBe(true);
        } finally {
            batchSpy.mockRestore();
            rmSync(recordPath, { recursive: true, force: true });
        }
    });

    it('serializes concurrent applyProposalTransaction calls without clobbering in-flight commit records (P2 fix)', async () => {
        const baseHash = hashBytes(INITIAL_SKILL);
        const p1Id = 'skill-evolve-inflight-001';
        const p2Id = 'skill-evolve-inflight-002';
        const p1 = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: p1Id, base_hash: baseHash, changes: [] },
        });
        const p2 = await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: { proposal_id: p2Id, base_hash: baseHash, changes: [] },
        });

        let signalMidCommit!: () => void;
        const midCommitReached = new Promise<void>((resolve) => {
            signalMidCommit = resolve;
        });
        let releaseFirstWriter!: () => void;
        const allowFirstWriterToFinish = new Promise<void>((resolve) => {
            releaseFirstWriter = resolve;
        });

        try {
            const p1Promise = applyProposalTransaction({
                db: adapter,
                type: 'skill',
                name: 'widget',
                resolvedPath: skillPath,
                baselineScore: 0.5,
                proposalDbId: p1.id,
                proposalId: p1Id,
                baseHash,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Baseline body instructions.',
                        proposed: 'In-flight winner instructions.',
                        reason: 'First writer.',
                    },
                ],
                proposalPath: '',
                enforceGate: true,
                opts: { skipDeltaGate: true },
                persistSnapshotFn: async (backupPath, resolvedPath, proposalId) => {
                    const versionPath = `${resolvedPath}.version-${proposalId}`;
                    writeFileSync(versionPath, readFileSync(backupPath, 'utf-8'));
                    // First writer holds withSkillMutationGuard with snapshot written before rename/DB batch.
                    signalMidCommit();
                    await allowFirstWriterToFinish;
                    return versionPath;
                },
            });

            await midCommitReached;

            // Start second writer while first writer holds the guard mid-commit.
            const p2Promise = applyProposalTransaction({
                db: adapter,
                type: 'skill',
                name: 'widget',
                resolvedPath: skillPath,
                baselineScore: 0.5,
                proposalDbId: p2.id,
                proposalId: p2Id,
                baseHash,
                changes: [
                    {
                        dimension: 'clarity',
                        location: 'body',
                        current: 'Baseline body instructions.',
                        proposed: 'Second writer instructions.',
                        reason: 'Second writer.',
                    },
                ],
                proposalPath: '',
                enforceGate: true,
                opts: { skipDeltaGate: true },
            });

            // Give p2 time to stage/evaluate and block on withSkillMutationGuard before releasing p1.
            await new Promise((r) => setTimeout(r, 40));
            expect(existsSync(`${skillPath}.version-${p1Id}`)).toBe(true);

            releaseFirstWriter();
            const [r1, r2] = await Promise.all([p1Promise, p2Promise]);

            expect(r1.changesApplied).toBe(1);
            expect(r1.rejected).toBeUndefined();
            expect(r2.rejected).toBe(true);
            expect(r2.changesApplied).toBe(0);
            expect(r2.rejectionReason).toMatch(/Conflict: source file .* changed during verification/);
            expect(readFileSync(skillPath, 'utf-8')).toContain('In-flight winner instructions.');
            expect(existsSync(`${skillPath}.version-${p1Id}`)).toBe(true);

            const rows = await new ProposalDao(adapter).getProposals('skill', 'widget');
            expect(rows.find((r) => r.id === p1.id)?.status).toBe('accepted');
            expect(rows.find((r) => r.id === p2.id)?.status).toBe('draft');
        } finally {
            releaseFirstWriter();
        }
    });
});

describe('evolve — mixed prune & balanced rubric evaluation (task 0177)', () => {
    let dir: string;
    let prevCwd: string;
    let adapter: DbAdapter;

    const baselineBody = 'Body content here for the widget skill with extra prose.';
    const shorterBody = 'Body content here.';

    async function makeAdapter(): Promise<DbAdapter> {
        const a = await createDbAdapter({ driver: 'bun-sqlite', url: ':memory:' });
        await a.exec(evaluations.createTableSql);
        await a.exec(proposals.createTableSql);
        return a;
    }

    async function seedHistory(a: DbAdapter, scores: number[]): Promise<void> {
        const dao = new EvaluationDao(a);
        for (let i = 0; i < scores.length; i++) {
            const score = scores[i];
            if (score === undefined) continue;
            const id = await dao.insertEvaluation({
                content_type: 'skill',
                content_name: 'widget',
                target_agent: 'claude',
                operation: 'evaluate',
                aggregate: score,
                dimensions: { clarity: { score, note: 'needs work' } },
                file_hash: 'abc',
            });
            await a.exec(`UPDATE evaluations SET created_at = ${Date.UTC(2026, 5, 1, 0, 0, i)} WHERE id = ${id}`);
        }
    }

    beforeEach(async () => {
        prevCwd = cwd();
        dir = mkdtempSync(join(tmpdir(), 'superskill-evolve-0177-'));
        mkdirSync(join(dir, '.superskill'), { recursive: true });
        writeFileSync(
            join(dir, 'widget.md'),
            `---\nname: widget\ndescription: A widget skill that does widget things well\n---\n\n${baselineBody}`,
        );
        chdir(dir);
        adapter = await makeAdapter();
        await seedHistory(adapter, [0.9, 0.5]);
        spyOn(process.stdout, 'write').mockImplementation(() => true);
        spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
        chdir(prevCwd);
        rmSync(dir, { recursive: true, force: true });
    });

    async function insertProposal(pid: string, current: string, proposed: string): Promise<void> {
        await new ProposalDao(adapter).insertProposal({
            content_type: 'skill',
            content_name: 'widget',
            baseline_id: 1,
            proposal_json: {
                proposal_id: pid,
                changes: [{ dimension: 'body', location: 'body', current, proposed, reason: 'task 0177 test' }],
            },
        });
    }

    function writeCasesYaml(yaml: string): void {
        mkdirSync(join(dir, 'skills', 'widget', 'eval'), { recursive: true });
        writeFileSync(join(dir, 'skills', 'widget', 'eval', 'cases.yaml'), yaml);
    }

    it('--prune rejects exact+noisy-rubric counterexample (0.75 vs 0.25 det, 0.75 noise) before rubric calls (AC1/R1/R3)', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: exact-1
    split: holdout
    prompt: "Check 1"
    reference_kind: exact
    reference: "OK-1"
  - id: exact-2
    split: holdout
    prompt: "Check 2"
    reference_kind: exact
    reference: "OK-2"
  - id: exact-3
    split: holdout
    prompt: "Check 3"
    reference_kind: exact
    reference: "OK-3"
  - id: exact-4
    split: holdout
    prompt: "Check 4"
    reference_kind: exact
    reference: "OK-4"
  - id: rubric-1
    split: holdout
    prompt: "Open ended"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend: ReplayBackend = {
            async run(systemPrompt: string, userPrompt: string): Promise<string> {
                const isBaseline = systemPrompt.includes('extra prose');
                const id = userPrompt.match(/^\[case:([^\]]+)\]/)?.[1] ?? '';
                if (isBaseline) {
                    // 3 of 4 pass -> 0.75
                    return id === 'exact-4' ? 'WRONG' : `OK-${id.split('-')[1]}`;
                }
                // Candidate: 1 of 4 passes -> 0.25 (exact-2 and exact-3 regress 1->0)
                return id === 'exact-1' ? 'OK-1' : 'WRONG';
            },
        };
        let judgeCalls = 0;
        const noisyJudge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                judgeCalls++;
                return judgeCalls % 2 === 0
                    ? { winner: 'candidate', margin: 0.75 }
                    : { winner: 'baseline', margin: 0.75 };
            },
        };

        const pid = 'skill-evolve-0177-mixed-counterexample';
        await insertProposal(pid, baselineBody, shorterBody);
        const before = readFileSync(join(dir, 'widget.md'), 'utf-8');

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend,
            judgeBackend: noisyJudge,
        });

        expect(r.rejected).toBe(true);
        expect(judgeCalls).toBe(0);
        expect(r.rejectionReason).toContain('exact-2');
        expect(r.rejectionReason).toContain('exact-3');
        expect(r.empirical?.cases?.find((c) => c.id === 'exact-2')?.outcome).toBe('regression');
        expect(r.empirical?.cases?.find((c) => c.id === 'exact-4')?.outcome).toBe('fail');
        expect(readFileSync(join(dir, 'widget.md'), 'utf-8')).toBe(before);
    });

    it('rejects deterministic pass->fail regression in normal evolve despite other wins (R1)', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: det-keep
    split: holdout
    prompt: "Must not regress"
    reference_kind: exact
    reference: "PASS"
  - id: det-gain
    split: holdout
    prompt: "Improves"
    reference_kind: exact
    reference: "PASS"
  - id: rubric-gain
    split: holdout
    prompt: "Style"
    reference_kind: rubric
    reference:
      criterion: "Style"
`);
        const replayBackend: ReplayBackend = {
            async run(systemPrompt: string, userPrompt: string): Promise<string> {
                const isBaseline = systemPrompt.includes('extra prose');
                if (userPrompt.includes('det-keep')) return isBaseline ? 'PASS' : 'FAIL';
                if (userPrompt.includes('det-gain')) return isBaseline ? 'FAIL' : 'PASS';
                return isBaseline ? 'base' : 'cand';
            },
        };
        let judgeCalls = 0;
        const candWinJudge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                judgeCalls++;
                return { winner: 'candidate', margin: 0.9 };
            },
        };

        const pid = 'skill-evolve-0177-det-veto-normal';
        await insertProposal(pid, baselineBody, shorterBody);

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend,
            judgeBackend: candWinJudge,
        });

        expect(r.rejected).toBe(true);
        expect(judgeCalls).toBe(0);
        expect(r.rejectionReason).toContain('det-keep');
    });

    it('does not conflate baseline deterministic failure (0->0) with a newly introduced regression', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: det-preexisting-fail
    split: holdout
    prompt: "Already failing"
    reference_kind: exact
    reference: "PASS"
  - id: rubric-1
    split: holdout
    prompt: "Open"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend: ReplayBackend = {
            async run(systemPrompt: string, userPrompt: string): Promise<string> {
                if (userPrompt.includes('det-preexisting-fail')) return 'FAIL';
                return systemPrompt.includes('extra prose') ? 'base' : 'cand';
            },
        };
        const tieJudge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                return { winner: 'tie', margin: 0 };
            },
        };

        const pid = 'skill-evolve-0177-baseline-fail-prune';
        await insertProposal(pid, baselineBody, shorterBody);

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend,
            judgeBackend: tieJudge,
        });

        expect(r.rejected).toBeUndefined();
        expect(r.empirical?.cases).toEqual([
            {
                id: 'det-preexisting-fail',
                kind: 'exact',
                baseline: 0,
                candidate: 0,
                outcome: 'fail',
                reason: 'baseline and candidate both failed (baseline=0, candidate=0)',
            },
            {
                id: 'rubric-1',
                kind: 'rubric',
                baseline: 0.5,
                candidate: 0.5,
                outcome: 'tie',
                reason: 'stable tie across both orders (noise_floor=0.00)',
            },
        ]);
    });

    it('--prune accepts stable tie on rubric + deterministic pass and persists per-case outcomes (R2/R3)', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: det-ok
    split: holdout
    prompt: "Exact"
    reference_kind: exact
    reference: "PASS"
  - id: rubric-tie
    split: holdout
    prompt: "Rubric"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend: ReplayBackend = {
            async run(_systemPrompt: string, userPrompt: string): Promise<string> {
                return userPrompt.includes('det-ok') ? 'PASS' : 'Same';
            },
        };
        const tieJudge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                return { winner: 'tie', margin: 0 };
            },
        };

        const pid = 'skill-evolve-0177-stable-prune';
        await insertProposal(pid, baselineBody, shorterBody);

        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend,
            judgeBackend: tieJudge,
        });

        expect(r.rejected).toBeUndefined();
        const rows = await new EvaluationDao(adapter).getEvaluations('skill', 'widget');
        const empirical = rows.find((row) => row.dimensions.empirical)?.dimensions.empirical;
        expect(empirical?.non_inferiority_margin).toBe(0);
        expect(empirical?.cases?.length).toBe(2);
        expect(empirical?.cases?.find((c) => c.id === 'rubric-tie')?.outcome).toBe('tie');
    });

    it('rejects order-reversal in rubric judging as inconclusive in both prune and evolve (R2)', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: rubric-flip
    split: holdout
    prompt: "Order sensitive"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend = new MockReplayBackend({ 'rubric-flip': 'Output' });
        const orderFlipJudge: JudgeBackend = {
            async judge(_rubric, _prompt, _cand, _base, options): Promise<PairwiseVerdict> {
                if (options?.order === 'baseline-first') {
                    return { winner: 'baseline', margin: 0.2 };
                }
                return { winner: 'candidate', margin: 0.9 };
            },
        };

        const pidPrune = 'skill-evolve-0177-flip-prune';
        await insertProposal(pidPrune, baselineBody, shorterBody);
        const rPrune = await evolve('skill', 'widget', {
            adapter,
            acceptId: pidPrune,
            prune: true,
            evalGate: true,
            replayBackend,
            judgeBackend: orderFlipJudge,
        });
        expect(rPrune.rejected).toBe(true);
        expect(rPrune.rejectionReason).toContain('inconclusive');
        expect(rPrune.rejectionReason).toContain('rubric-flip');
        expect(rPrune.empirical?.cases?.[0]?.outcome).toBe('inconclusive');

        const pidNormal = 'skill-evolve-0177-flip-normal';
        await insertProposal(pidNormal, baselineBody, shorterBody);
        const rNormal = await evolve('skill', 'widget', {
            adapter,
            acceptId: pidNormal,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend,
            judgeBackend: orderFlipJudge,
        });
        expect(rNormal.rejected).toBe(true);
        expect(rNormal.rejectionReason).toContain('inconclusive');
        expect(rNormal.rejectionReason).toContain('rubric-flip');
    });

    it('rejects as inconclusive when too few judge samples are configured to characterize disagreement (R2)', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: rubric-few-samples
    split: holdout
    prompt: "Few samples"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend = new MockReplayBackend({ 'rubric-few-samples': 'Output' });
        const candJudge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                return { winner: 'candidate', margin: 0.9 };
            },
        };

        const pid = 'skill-evolve-0177-few-samples';
        await insertProposal(pid, baselineBody, shorterBody);
        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            judgeReplays: 1,
            replayBackend,
            judgeBackend: candJudge,
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('inconclusive');
        expect(r.empirical?.cases?.[0]?.reason).toContain('insufficient judge samples');
    });

    it('enforces budget cap for both mandatory balanced judge calls before dispatch', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: rubric-cap
    split: holdout
    prompt: "Budget cap"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend = new MockReplayBackend({ 'rubric-cap': 'Output' });
        let judgeCalls = 0;
        const judge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                judgeCalls++;
                return { winner: 'candidate', margin: 0.9 };
            },
        };

        const pid = 'skill-evolve-0177-budget-cap';
        await insertProposal(pid, baselineBody, shorterBody);
        // 2 replay calls + 2 mandatory balanced judge calls = 4 > maxModelCalls(3)
        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            skipDeltaGate: true,
            evalGate: true,
            replayBackend,
            judgeBackend: judge,
            judgeBudget: { maxModelCalls: 3 },
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('budget cap hit');
        expect(judgeCalls).toBe(0);
    });

    it('--prune rejects confirmed rubric loss even when noise floor is non-zero (R2)', async () => {
        writeCasesYaml(`version: 1
cases:
  - id: rubric-loss
    split: holdout
    prompt: "Loss"
    reference_kind: rubric
    reference:
      criterion: "Clarity"
`);
        const replayBackend = new MockReplayBackend({ 'rubric-loss': 'Output' });
        let call = 0;
        const lossJudge: JudgeBackend = {
            async judge(): Promise<PairwiseVerdict> {
                call++;
                // First two calls: concordant baseline win (margin 0.8); noise replays: 0.7..0.9 (sd ~0.08 < 0.8)
                if (call <= 2) return { winner: 'baseline', margin: 0.8 };
                return { winner: 'baseline', margin: call % 2 === 0 ? 0.7 : 0.9 };
            },
        };

        const pid = 'skill-evolve-0177-rubric-loss';
        await insertProposal(pid, baselineBody, shorterBody);
        const r = await evolve('skill', 'widget', {
            adapter,
            acceptId: pid,
            prune: true,
            evalGate: true,
            replayBackend,
            judgeBackend: lossJudge,
        });

        expect(r.rejected).toBe(true);
        expect(r.rejectionReason).toContain('confirmed rubric loss');
        expect(r.rejectionReason).toContain('rubric-loss');
        expect(r.empirical?.cases?.[0]?.outcome).toBe('baseline');
    });

    it('handles mcpProjectHistory validation and empty-history snapshot cleanly', async () => {
        await expect(
            evolve('skill', 'widget', { adapter, mcpProjectHistory: true, analyze: true, json: true, prune: true }),
        ).rejects.toThrow('--mcp-project-history does not accept --prune');
        await expect(
            evolve('skill', 'widget', { adapter, mcpProjectHistory: true, analyze: false, json: true }),
        ).rejects.toThrow('--mcp-project-history requires --analyze --json');
        await expect(
            evolve('command', 'widget', { adapter, mcpProjectHistory: true, analyze: true, json: true }),
        ).rejects.toThrow('--mcp-project-history supports only skill evaluations');

        const skillFile = join(dir, 'skills', 'widget', 'SKILL.md');
        mkdirSync(dirname(skillFile), { recursive: true });
        writeFileSync(skillFile, '---\nname: widget\ndescription: widget\n---\n');
        const prevRoots = getEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS');
        setEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS', JSON.stringify([dir]));
        try {
            const res = await evolve('skill', skillFile, {
                adapter,
                mcpProjectHistory: true,
                analyze: true,
                json: true,
                projectRoot: dir,
            });
            expect(res.baselineScore).toBe(0);
            expect(res.changesApplied).toBe(0);
        } finally {
            if (prevRoots === undefined) removeEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS');
            else setEnvVar('SUPERSKILL_MCP_PROJECT_ROOTS', prevRoots);
        }
    });
});
