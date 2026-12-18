---
schema_version: 1
name: Qualify replay evidence and add representative first-party skill cases
status: done
template: standard
created_at: 2026-12-17T23:34:30.188Z
updated_at: "2026-12-18T04:51:40.887Z"
feature_id: G5
priority: P2
estimate_hours: 5

dependencies: ["0177", "0178"]
done_forced: "false"
done_reason: unforced close
---

## 0179. Qualify replay evidence and add representative first-party skill cases

### Background

apps/cli/src/operations/replay-runner.ts:137 injects skill text into prompt, with no production tool trace supplied. packages/core/src/quality/replay.ts:14 accepts substrings as exact. apps/cli/src/operations/evolve.ts:501 skips behavior when cases absent. No shipped tracked cases.yaml exists at review revision.

**Refine corrections (2026-12-17)**

- Strict equality already exists as rule check op equals → retain legacy exact substring semantics and use existing equals in strict fixtures rather than create a new reference kind (quality/replay.ts:78).
- Installed ts-ai-runner 0.9.5 AgentRunResult supplies stdout/stderr/status only → real default replay cannot claim observed tool calls (dist/ai-runner.d.ts:8).
- Plain --eval-gate currently skips absent cases by intentional ADR-018 compatibility → change explicit request outcome deliberately, default no-gate unchanged. no claim of real host activation from replay.

### Requirements

- [x] R1. Make explicit --eval-gate requests disclose missing evidence and block evidence-required promotion. Distinguish static lint, text replay and installed-host trace/outcomes.
- [x] R2. Preserve existing substring compatibility while offering strict equality semantics. Reject trace-dependent checks with no observable trace and consume trace only where the backend supplies it.
- [x] R3. Provide representative first-party eval fixtures, including failure, positive and near-miss activation cases for the Spur I651 pilot. Mark skill trigger metrics as proxy until actual activation is observed.

### Acceptance Criteria

- [x] AC1 — Behavior reports distinguish measured outcomes from missing evidence (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:45:10.283Z

Closed: reuse existing equals; no new reference kind. Default runner has no observed tool trace, so unsupported is explicit. Explicit --eval-gate must qualify or refuse; without flag preserve legacy path.

### Design

Build on 0177 per-case gate evidence and 0178 resource fidelity. Own packages/core/src/quality/{eval-cases,replay,skill}.ts and apps/cli/src/operations/{replay-runner,evolve}.ts; same CLI flags across skill, agent, command, magent. Keep ReferenceKind exact as documented normalized substring compatibility. Use existing RuleCheck op equals for strict normalized equality and explicit examples instead of adding a duplicate kind. Distinguish no cases and no holdout from data-backed score: when --eval-gate is explicit fail qualification with named missing evidence (update ADR-018 skip-when-absent policy and docs; default no --eval-gate remains legacy behavior). For tool_called, extend internal ReplayBackend.run return from Promise<string> to Promise<string|ReplayOutput>, where ReplayOutput={output:string,toolsCalled?:string[]}; old mocks returning string remain valid, missing field means unsupported vs [] means observed none. Normalize once in replay-runner and adapt rubric callers to output text. Consume toolsCalled only from an observed backend trace, never parse output claims or inject synthetic trace into production. Installed AiRunner output has no such trace field; TsAiRunnerBackend stays text-only and explicitly refuses tool-required qualification. Distinguish unsupported case outcome from a failed observed check and propagate to 0177 gate; do not spend judge budget when evidence unavailable. Tests use trace-capable injected backend for positive/negative cases; test actual TsAiRunnerBackend result adapter rejects trace-dependent case even when stdout says tool ran.

For first-party cases choose plugins/cc/skills/cc-skills/eval/cases.yaml (actual path exists) as representative local text replay cases with exact/rule/rubric controls and positive/near-miss realistic prompts. Use fixture descriptions and expected observable task outcomes for Spur 1617 to qualify via installed host; separate source and emitted identity. Keep tuning and evaluator-only protected holdout inputs outside the candidate-visible workspace in the native pilot; report any contamination. Do not label text proxy score trigger-accuracy as activation rate; report lexical versus measured evidence separately. Actual native tool effects and activation belong to Spur I651, so this task supplies fixtures and evidence scope only; no unconditional model calls in CI. Tests packages/core/tests/quality/{replay,eval-cases}.test.ts and apps/cli/tests/operations/{replay-runner,evolve}.test.ts verify real scoring and gate path. Handoff to 0180 once cases and local qualification contract stable.

### Plan

- [x] Pin legacy substring, strict equals denial, absent cases/holdout, unsupported tool trace vs observed empty and real trace regression checks.
- [x] Thread normalized ReplayOutput through replay and rubric calls, mark unavailable traces and explicit missing evidence, keep legacy text-only calls valid.
- [x] Add first-party representative local case file plus organic positive/near-miss fixture expectations for Spur pilot; distinguish text replay from actual host activation and trace outcomes.
- [x] Run focused scoring/gate suite and repo gate; update ADR/design and help references for intentional explicit --eval-gate semantics.

### Solution

Goal: Qualify empirical replay evidence so explicit `--eval-gate` fails closed with named missing evidence, `tool_called` requires observed backend traces, `equals` enforces strict equality alongside legacy `exact` substring compatibility, `trigger-accuracy` is labeled as a lexical proxy, and representative first-party `cases.yaml` fixtures ship for `cc-skills` and `cc-hooks`. Non-goals: unconditional CI model calls, native host execution (owned by Spur I651), or modifying sibling task 0180. Covers AC1 (R1, R2, R3).

Change map:
- `packages/core/src/quality/replay.ts:28` — added `requiresToolTrace(judge)` while preserving `scoreExact` substring compatibility and `scoreRule` `equals` strict normalized equality.
- `packages/core/src/quality/skill.ts:168,196` — labeled `trigger-accuracy` notes as `[lexical proxy — activation not observed]` / `[lexical proxy]` so lexical branch counts are never presented as observed activation rates.
- `apps/cli/src/store/evaluations.ts:15,39` — extended `EmpiricalCaseOutcome['outcome']` with `'unsupported'` and added `evidence_status`, `evidence_scope`, and `missing_evidence` to `EvaluationDimension`.
- `apps/cli/src/store/proposals.ts:49,136` — persisted `evidence_status`, `evidence_scope`, and `missing_evidence` in `acceptWithEvaluationsBatch`.
- `apps/cli/src/operations/replay-runner.ts:11,39,179` — added `ReplayOutput`, `normalizeReplayOutput`, and trace-capability checking in `replayCase`/`replaySplit` (`unsupported: true` when `tool_called` runs with `toolsCalled === undefined`, distinguishing `undefined` from observed `[]`).
- `apps/cli/src/operations/evolve.ts:167,525,591,636,701,852` — updated `runGate` so explicit `--eval-gate` fails closed with `missing_cases` / `missing_holdout` / `unsupported_trace` before spending rubric judge budget, normalized rubric replay outputs via `normalizeReplayOutput`, and recorded `evidence_status` and `evidence_scope` (`text-replay-only` vs `text-replay+tool-trace`).
- `plugins/cc/skills/cc-skills/eval/cases.yaml:1` & `plugins/cc/skills/cc-hooks/eval/cases.yaml:1` — added representative first-party `train` + `holdout` eval fixtures with `exact`, `rule` (`equals`, `contains`, `not_contains`, `regex`), and `rubric` cases covering positive and near-miss activation prompts.
- `docs/00_ADR.md:273`, `docs/04_DESIGN.md:419`, `docs/help/quality_system.md:140` — documented the ADR-018 amendment for explicit `--eval-gate` missing-evidence and trace-capability qualification.
- `packages/core/tests/quality/{replay,eval-cases,evaluators}.test.ts` & `apps/cli/tests/operations/{replay-runner,evolve}.test.ts` — added regression tests for strict `equals`, `requiresToolTrace`, `TsAiRunnerBackend` trace refusal, observed `[]` vs `['Read']`, missing cases/holdout, zero-judge-budget on unsupported trace, and shipped `cases.yaml` validation.

CLI probe:
- Command: `bun run apps/cli/src/index.ts skill evaluate plugins/cc/skills/cc-skills/SKILL.md --json | grep -A3 '"trigger-accuracy"'`
- Observed: `"trigger-accuracy":{"score":1,"note":"9 distinct trigger branch(es) (9 phrases) [lexical proxy — activation not observed]","findings":[],"recommendations":[]}`

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | bunx biome check apps/cli/src/operations/evolve.ts apps/cli/src/operations/replay-runner.ts apps/cli/src/store/evaluations.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve.test.ts apps/cli/tests/operations/replay-runner.test.ts packages/core/src/quality/replay.ts packages/core/src/quality/skill.ts packages/core/tests/quality/eval-cases.test.ts packages/core/tests/quality/evaluators.test.ts packages/core/tests/quality/replay.test.ts plugins/cc/skills/cc-hooks/eval/cases.yaml plugins/cc/skills/cc-skills/eval/cases.yaml (PASS), bun run test-pre-check (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS) |
| R2 | MET | bunx biome check apps/cli/src/operations/evolve.ts apps/cli/src/operations/replay-runner.ts apps/cli/src/store/evaluations.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve.test.ts apps/cli/tests/operations/replay-runner.test.ts packages/core/src/quality/replay.ts packages/core/src/quality/skill.ts packages/core/tests/quality/eval-cases.test.ts packages/core/tests/quality/evaluators.test.ts packages/core/tests/quality/replay.test.ts plugins/cc/skills/cc-hooks/eval/cases.yaml plugins/cc/skills/cc-skills/eval/cases.yaml (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/quality/eval-cases.test.ts tests/quality/evaluators.test.ts tests/quality/replay.test.ts (PASS) |
| R3 | MET | bunx biome check apps/cli/src/operations/evolve.ts apps/cli/src/operations/replay-runner.ts apps/cli/src/store/evaluations.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve.test.ts apps/cli/tests/operations/replay-runner.test.ts packages/core/src/quality/replay.ts packages/core/src/quality/skill.ts packages/core/tests/quality/eval-cases.test.ts packages/core/tests/quality/evaluators.test.ts packages/core/tests/quality/replay.test.ts plugins/cc/skills/cc-hooks/eval/cases.yaml plugins/cc/skills/cc-skills/eval/cases.yaml (PASS), bun run test-pre-check (PASS), cd packages/core && bun run typecheck (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/quality/eval-cases.test.ts tests/quality/evaluators.test.ts tests/quality/replay.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | bunx biome check apps/cli/src/operations/evolve.ts apps/cli/src/operations/replay-runner.ts apps/cli/src/store/evaluations.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve.test.ts apps/cli/tests/operations/replay-runner.test.ts packages/core/src/quality/replay.ts packages/core/src/quality/skill.ts packages/core/tests/quality/eval-cases.test.ts packages/core/tests/quality/evaluators.test.ts packages/core/tests/quality/replay.test.ts plugins/cc/skills/cc-hooks/eval/cases.yaml plugins/cc/skills/cc-skills/eval/cases.yaml (PASS), bun run test-pre-check (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/replay-runner.test.ts tests/store/evaluations.test.ts tests/store/proposals.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/quality/eval-cases.test.ts tests/quality/evaluators.test.ts tests/quality/replay.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**Verdict: PASS** (run `622f1ddb-fcbf-4f8c-a9e6-b13f8b8c64a3`, 0 findings).

- **R1 (MET):** Explicit `--eval-gate` fails closed with named missing evidence (`missing_cases` / `missing_holdout`) in `apps/cli/src/operations/evolve.ts:537` while leaving default `evolve` without `--eval-gate` unchanged; `evidence_status`, `evidence_scope` (`text-replay-only` vs `text-replay+tool-trace`), and `missing_evidence` are persisted via `apps/cli/src/store/evaluations.ts:31` and `apps/cli/src/store/proposals.ts:139` and documented in `docs/00_ADR.md:273`, `docs/04_DESIGN.md:419`, and `docs/help/quality_system.md:142`.
- **R2 (MET):** `packages/core/src/quality/replay.ts:14` preserves `scoreExact` normalized substring compatibility while `packages/core/src/quality/replay.ts:85` enforces strict normalized equality for `equals`. `packages/core/src/quality/replay.ts:28` (`requiresToolTrace`), `apps/cli/src/operations/replay-runner.ts:11` (`ReplayOutput`, `normalizeReplayOutput`), and `apps/cli/src/operations/replay-runner.ts:200` reject `tool_called` when `toolsCalled === undefined` (distinct from observed `[]`); `apps/cli/src/operations/replay-runner.ts:90` (`TsAiRunnerBackend`) stays text-only, and `apps/cli/src/operations/evolve.ts:675` fails closed with `unsupported_trace` before spending rubric judge budget.
- **R3 (MET):** Representative first-party `train` + `holdout` eval fixtures ship in `plugins/cc/skills/cc-skills/eval/cases.yaml:1` and `plugins/cc/skills/cc-hooks/eval/cases.yaml:1` covering positive activation, near-miss strict `equals`, `exact`, `rule`, and `rubric` cases. `packages/core/src/quality/skill.ts:168` and `packages/core/src/quality/skill.ts:196` mark `trigger-accuracy` notes as lexical proxies.
- **AC1 (MET):** All 6 captured gates (`gate:format-lint:changed`, `gate:rules:pre`, `gate:typecheck:apps/cli`, `gate:typecheck:packages/core`, `gate:test:apps/cli`, `gate:test:packages/core`) passed; behavior reports and stored dimensions distinguish measured outcomes from missing or unsupported evidence.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T04:49:46.227Z todo → wip (system)
- 2026-12-18T04:51:38.685Z wip → testing (system)
- 2026-12-18T04:51:40.877Z testing → done (system)

