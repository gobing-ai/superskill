---
schema_version: 1
name: Qualify replay evidence and add representative first-party skill cases
status: todo
template: standard
created_at: 2026-12-17T23:34:30.188Z
updated_at: "2026-12-17T23:45:10.283Z"
feature_id: G5
priority: P2
estimate_hours: 5

dependencies: ["0177", "0178"]
---

## 0179. Qualify replay evidence and add representative first-party skill cases

### Background

apps/cli/src/operations/replay-runner.ts:137 injects skill text into prompt, with no production tool trace supplied. packages/core/src/quality/replay.ts:14 accepts substrings as exact. apps/cli/src/operations/evolve.ts:501 skips behavior when cases absent. No shipped tracked cases.yaml exists at review revision.

**Refine corrections (2026-12-17)**

- Strict equality already exists as rule check op equals → retain legacy exact substring semantics and use existing equals in strict fixtures rather than create a new reference kind (quality/replay.ts:78).
- Installed ts-ai-runner 0.9.5 AgentRunResult supplies stdout/stderr/status only → real default replay cannot claim observed tool calls (dist/ai-runner.d.ts:8).
- Plain --eval-gate currently skips absent cases by intentional ADR-018 compatibility → change explicit request outcome deliberately, default no-gate unchanged. no claim of real host activation from replay.

### Requirements

- [ ] R1. Make explicit --eval-gate requests disclose missing evidence and block evidence-required promotion. Distinguish static lint, text replay and installed-host trace/outcomes.
- [ ] R2. Preserve existing substring compatibility while offering strict equality semantics. Reject trace-dependent checks with no observable trace and consume trace only where the backend supplies it.
- [ ] R3. Provide representative first-party eval fixtures, including failure, positive and near-miss activation cases for the Spur I651 pilot. Mark skill trigger metrics as proxy until actual activation is observed.

### Acceptance Criteria

- [ ] AC1 — Behavior reports distinguish measured outcomes from missing evidence (req: R1, R2, R3)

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

- [ ] Pin legacy substring, strict equals denial, absent cases/holdout, unsupported tool trace vs observed empty and real trace regression checks.
- [ ] Thread normalized ReplayOutput through replay and rubric calls, mark unavailable traces and explicit missing evidence, keep legacy text-only calls valid.
- [ ] Add first-party representative local case file plus organic positive/near-miss fixture expectations for Spur pilot; distinguish text replay from actual host activation and trace outcomes.
- [ ] Run focused scoring/gate suite and repo gate; update ADR/design and help references for intentional explicit --eval-gate semantics.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
