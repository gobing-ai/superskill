---
schema_version: 1
name: Prevent deterministic regressions in mixed prune evaluation
status: todo
template: standard
created_at: 2026-12-17T23:34:30.187Z
updated_at: "2026-12-17T23:45:05.093Z"
feature_id: G5
priority: P2
estimate_hours: 3

dependencies: ["0176"]
---

## 0177. Prevent deterministic regressions in mixed prune evaluation

### Background

Review mixed-suite probe accepted a shorter candidate with exact failure, baseline hard score 0.75 versus candidate 0.25, unrelated judge noise 0.75. apps/cli/src/operations/evolve.ts:601 applies rubric noise to the whole pass fraction; pairwise-judge.ts:152 supports ordered comparison.

**Refine corrections (2026-12-17)**

- Existing replaySplit returns only mean and count → retain per-case id/score evidence to implement a veto (replay-runner.ts:167).
- deBias currently averages opposite signed margins and may still prefer a candidate on an order flip → require concordant order for decisive result (pairwise-judge.ts:175).
- Noise magnitude is signed rubric margin SD, not pass-rate tolerance → remove mixed-score tolerance and report uncertainty at rubric scale.

### Requirements

- [ ] R1. Keep required deterministic holdout cases as independent vetoes in prune and behavior promotion, even when aggregate improves.
- [ ] R2. Separate subjective uncertainty from product tolerances. Counterbalance pairwise order and make conflicting or insufficient measured evidence inconclusive.
- [ ] R3. Expose per-case baseline/candidate outcome and reasons using existing result and evaluation persistence interfaces.

### Acceptance Criteria

- [ ] AC1 — Deterministic holdout failures cannot be offset by rubric noise (req: R1, R2, R3)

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

- [ ] Write mixed exact/rubric failure, deterministic pass→fail despite other wins, stable prune, order-reversal and budget cap test before implementation.
- [ ] Extend replaySplit with case identity and outcomes; detect loss and stop before subjective budget consumption.
- [ ] Use balanced existing judge replay, separate rubric uncertainty from deterministic scoring; preserve strict improvement and stable tie pruning rules. Record reason and case data.
- [ ] Run evolve regression fixtures through actual staged proposal path and existing judge tests; synchronize docs/04_DESIGN.md and ADR-018/019 amendment as appropriate.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
