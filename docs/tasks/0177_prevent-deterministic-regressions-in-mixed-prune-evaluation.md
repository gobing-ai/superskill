---
schema_version: 1
name: Prevent deterministic regressions in mixed prune evaluation
status: done
template: standard
created_at: 2026-12-17T23:34:30.187Z
updated_at: "2026-12-18T04:26:35.177Z"
feature_id: G5
priority: P2
estimate_hours: 3

dependencies: ["0176"]
done_forced: "false"
done_reason: unforced close
---

## 0177. Prevent deterministic regressions in mixed prune evaluation

### Background

Review mixed-suite probe accepted a shorter candidate with exact failure, baseline hard score 0.75 versus candidate 0.25, unrelated judge noise 0.75. apps/cli/src/operations/evolve.ts:601 applies rubric noise to the whole pass fraction; pairwise-judge.ts:152 supports ordered comparison.

**Refine corrections (2026-12-17)**

- Existing replaySplit returns only mean and count → retain per-case id/score evidence to implement a veto (replay-runner.ts:167).
- deBias currently averages opposite signed margins and may still prefer a candidate on an order flip → require concordant order for decisive result (pairwise-judge.ts:175).
- Noise magnitude is signed rubric margin SD, not pass-rate tolerance → remove mixed-score tolerance and report uncertainty at rubric scale.

### Requirements

- [x] R1. Keep required deterministic holdout cases as independent vetoes in prune and behavior promotion, even when aggregate improves.
- [x] R2. Separate subjective uncertainty from product tolerances. Counterbalance pairwise order and make conflicting or insufficient measured evidence inconclusive.
- [x] R3. Expose per-case baseline/candidate outcome and reasons using existing result and evaluation persistence interfaces.

### Acceptance Criteria

- [x] AC1 — Deterministic holdout failures cannot be offset by rubric noise (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:45:05.093Z

Closed: every existing exact/rule holdout is a non-regression veto. Stable equality can prune; noisy disagreement is inconclusive and cannot authorize deletion. 0179 owns reference semantics.

### Design

Use 0176's staged gate result and persistence seam. Own apps/cli/src/operations/{evolve,replay-runner,pairwise-judge,noise-floor}.ts and the existing evaluation dimension evidence shape. No new CLI flag, case kind, or judge service. Preserve existing case ID and hard-score scoring (0179 owns strict equality and trace capability). Extend replaySplit result with per-case id/hard result, retain n/hard aggregate; align baseline and candidate by case id (reject duplicates or ambiguous mapping). All existing exact/rule holdouts are required for non-regression: if baseline passes and candidate fails, reject before rubric model calls. A baseline failure may improve or remain failing under existing strict improvement/prune semantics; do not conflate a baseline failure with a newly introduced regression. Required trace-unavailable case from 0179 blocks qualification.

For each rubric case obtain both candidate-first and baseline-first verdicts using existing ordered judge calls plus budget accounting. Opposite winner or tie/win disagreement is inconclusive; stable ties are equal. Use signed margin noise only to classify whether a concordant winner is distinguishable; it never offsets deterministic fail or confirmed rubric loss. If too few judge samples to characterize disagreement, return inconclusive. Preserve existing default replay count and cap; include both mandatory calls in cap before dispatch; no hidden model calls. For prune require non-inferior deterministic and subjective outcomes, reject confirmed loss and inconclusive evidence rather than treating uncertainty as a positive tolerance. Equal stable case results with smaller candidate may pass. For normal evolve require no deterministic pass→fail and strict aggregate improvement beyond existing margin with qualified rubric evidence; keep deterministic, anchor, skeptic and delta rules. Persist summary and per-case reason in existing empirical dimension record with backward-compatible optional fields, including rejected case IDs in returned reason even when no candidate evaluation is persisted. Tests use exact+noisy rubric repro (0.75 vs 0.25, noise 0.75) and opposite-order pair in apps/cli/tests/operations/evolve.test.ts and pairwise-judge/replay-runner tests.

### Plan

- [x] Write mixed exact/rubric failure, deterministic pass→fail despite other wins, stable prune, order-reversal and budget cap test before implementation.
- [x] Extend replaySplit with case identity and outcomes; detect loss and stop before subjective budget consumption.
- [x] Use balanced existing judge replay, separate rubric uncertainty from deterministic scoring; preserve strict improvement and stable tie pruning rules. Record reason and case data.
- [x] Run evolve regression fixtures through actual staged proposal path and existing judge tests; synchronize docs/04_DESIGN.md and ADR-018/019 amendment as appropriate.

### Solution

Goal: Prevent deterministic holdout regressions from being masked by noisy rubric variance in `--prune` and normal `evolve`, enforce counterbalanced pairwise judging with explicit `inconclusive` classification, and expose per-case baseline/candidate outcomes and reasons (R1, R2, R3, AC1).
Non-goals: No new CLI flags, case kinds, or judge services; no changes to strict equality or trace capability semantics (owned by 0179).

Change map:
- `apps/cli/src/operations/replay-runner.ts:121-258` — Extend `ReplaySplitResult` with per-case `ReplaySplitCaseResult[]` (`id`, `hard`, `output`), reject duplicate case IDs in `replaySplit`, and export `alignReplaySplitCases` to reject ambiguous/missing baseline-to-candidate mappings.
- `apps/cli/src/operations/pairwise-judge.ts:174-219` — Fix `deBias` so opposite-direction or tie/win disagreements return `tie` instead of averaging signed margins, and add `classifyBalancedVerdicts` returning `'candidate' | 'baseline' | 'tie' | 'inconclusive'`.
- `apps/cli/src/store/evaluations.ts:4-30` — Add `EmpiricalCaseOutcome` interface and optional `non_inferiority_margin` and `cases` fields on `EvaluationDimension`.
- `apps/cli/src/store/proposals.ts:41-49,129-135` — Persist `non_inferiority_margin` and `cases` on the empirical evaluation dimension in `acceptWithEvaluationsBatch`.
- `apps/cli/src/operations/evolve.ts:156-175,527-799,1682-1691,1945-1956,2171-2178` — Enforce deterministic pass→fail holdout vetoes before any rubric model calls, dispatch both `candidate-first` and `baseline-first` judge calls (budget-checked before dispatch), classify order flips, tie/win mismatches, within-noise preferences, and `< 2` noise samples as `inconclusive`, fix `--prune` non-inferiority margin at `0` (never widened by `noise_floor`), and surface per-case outcomes + rejected case IDs on `EvolveResult` and `rejectionReason`.
- `apps/cli/tests/operations/replay-runner.test.ts:141-193`, `apps/cli/tests/operations/pairwise-judge.test.ts:110-158`, `apps/cli/tests/operations/evolve.test.ts:2694-3150` — Tests for `replaySplit` case identity/duplicate rejection, `alignReplaySplitCases`, `deBias` asymmetric order flip, `classifyBalancedVerdicts`, exact+noisy-rubric counterexample (0.75 vs 0.25 det, 0.75 noise), deterministic veto in normal `evolve`, baseline failure non-conflation, stable-tie prune, order-reversal inconclusive, insufficient judge samples, mandatory 2-call budget cap, and confirmed rubric loss.
- `docs/00_ADR.md:269,283` and `docs/04_DESIGN.md:421-426,447` — Record ADR-018/019 2026-12-18 amendments and sync empirical/prune design surface.

CLI probe (`probe: not-applicable (no new CLI surface added)` — verified existing surface):
`cd /Users/robin/xprojects/superskill-runall-g5-7f2b && bun run apps/cli/src/index.ts skill evolve --help` → exit 0, displays existing `--eval-gate` and `--prune` flags unchanged.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/pairwise-judge.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/pairwise-judge.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R3 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/pairwise-judge.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/pairwise-judge.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), bunx biome check apps/cli/src/operations/evolve.ts apps/cli/src/operations/pairwise-judge.ts apps/cli/src/operations/replay-runner.ts apps/cli/src/store/evaluations.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve.test.ts apps/cli/tests/operations/pairwise-judge.test.ts apps/cli/tests/operations/replay-runner.test.ts (PASS), bun run test-pre-check (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

Verdict: PASS (no P1-P4 findings).

- **R1 (MET):** `apps/cli/src/operations/replay-runner.ts:121-258` retains per-case outcomes in `ReplaySplitResult.cases`, rejects duplicate case IDs in `replaySplit`, and aligns baseline/candidate outcomes via `alignReplaySplitCases`. `apps/cli/src/operations/evolve.ts:548-626` enforces deterministic (`exact`/`rule`) holdout pass→fail vetoes in both `--prune` and normal `evolve` before any rubric model calls, while preserving `0->0` baseline failures as `fail` rather than new regressions.
- **R2 (MET):** `apps/cli/src/operations/pairwise-judge.ts:174-223` adds `classifyBalancedVerdicts` and updates `deBias` so opposite-direction or tie/win mismatches classify as `inconclusive` / `tie`. `apps/cli/src/operations/evolve.ts:546,648-816` budgets both `candidate-first` and `baseline-first` judge calls before dispatch, treats `< 2` judge samples, noisy ties, order flips, and within-noise preferences as `inconclusive`, and fixes `--prune` `non_inferiority_margin` at `0` (never widened by `noise_floor`).
- **R3 (MET):** `apps/cli/src/store/evaluations.ts:4-32` adds `EmpiricalCaseOutcome` and optional `non_inferiority_margin`/`cases` on `EvaluationDimension`; `apps/cli/src/store/proposals.ts:41-49,121-138` persists them in `acceptWithEvaluationsBatch`; `apps/cli/src/operations/evolve.ts:151-181,1678-1684,1950,2172` exposes `EvolveResult.empirical.cases` and rejected case IDs in `rejectionReason` on both rejected and accepted paths.
- **AC1 (MET):** Verified by `apps/cli/tests/operations/evolve.test.ts:2694-3155`, `apps/cli/tests/operations/pairwise-judge.test.ts:110-158`, `apps/cli/tests/operations/replay-runner.test.ts:141-193`, and docs sync in `docs/00_ADR.md:269-283` and `docs/04_DESIGN.md:421-447`.
- **Gates (PASS):** `gate:format-lint:changed`, `gate:rules:pre`, `gate:typecheck:apps/cli`, and `gate:test:apps/cli` all passed per `.spur/run/8bfff8f3-f0d1-498a-a6bd-2c7bba2cc09c-review-evidence.json`.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T04:24:50.853Z todo → wip (system)
- 2026-12-18T04:26:34.272Z wip → testing (system)
- 2026-12-18T04:26:35.166Z testing → done (system)

