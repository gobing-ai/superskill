---
schema_version: 1
name: Assess optional Spur experiment receipt for safe Superskill promotion
status: todo
template: standard
created_at: 2026-12-17T23:34:30.188Z
updated_at: "2026-12-17T23:45:12.887Z"
feature_id: G5
priority: P3
estimate_hours: 3

dependencies: ["0176", "0179"]
---

## 0180. Assess optional Spur experiment receipt for safe Superskill promotion

### Background

Spur feature I651 is planned with pilot task 1617 and receipt assessment task 1618. Superskill already has local replay and proposal admission (apps/cli/src/operations/evolve.ts:1170); toolchain review recommends an optional versioned result seam, subject to actual pilot evidence.

**Refine corrections (2026-12-17)**

- Spur tasks 1617 and 1618 are currently todo, not completed → no external receipt exists to assert interoperability. This is bounded assessment with external execution prerequisite, not implementation.
- I65 loaded-skill evidence already includes manifest and execution identity and excludes native action proof. use actual pilot output, do not invent new receipt fields in advance.

### Requirements

- [ ] R1. Use the completed I651 pilot and receipt assessment to verify source/base, candidate, grading, executor and host evidence identities against Superskill acceptance needs.
- [ ] R2. Demonstrate stale/missing/unsupported evidence with deterministic negative examples. Retain standalone replay and Superskill as the artifact application owner.
- [ ] R3. Propose the smallest backward-compatible interchange extension only for a demonstrated gap; record keep/reuse or follow-up decision without adding a mandatory cross-project dependency.

### Acceptance Criteria

- [ ] AC1 — Optional Spur evidence is bound to candidate and base (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:45:12.886Z

Closed: no interchange implementation until the external pilot yields actual evidence. This task is READY as a specification but has an external execution prerequisite; begin only after both Spur tasks complete.

### Design

Research/decision task only. Local prerequisites 0176 and 0179 provide staged candidate/base hash and evidence semantics. Cross-project prerequisites: completed Spur I651 WBS 1617 (native activation/outcome pilot) and 1618 (receipt consumer assessment), verified via sibling spur task show and their actual trial artifacts. If absent, report blocked and retain todo; do not execute assessment on fabricated evidence or dispatch unrelated Spur tasks. No cross-repo code imports, new schema/command or required Spur process. Existing Spur docs/design/measured-improvement.md:90 describes frozen contract/evaluator/input hash, baseline/incumbent lineage and raw measurements; measured-improvement-evaluator-catalog.md:156–170 describes loaded manifest and execution receipt, but not native trace proof. Actual current artifacts from 1617/1618 determine sufficient fields.

Assess file-based interoperability against Superskill staged source/base hash, candidate digest and manifest, required evaluator outcomes and actual execution identity. Demonstrate with a repeatable offline check/example: equivalent byte identities pass eligibility, mismatched base/candidate, stale or absent required evidence, unsupported trace/capability and unknown result do not. Distinguish evidence validity from actual apply authorization. Do not change acceptance code or introduce another engine within this task; produce report with field mapping plus concrete missing fields if any, exact artifact paths, and an explicit reuse vs justified new follow-up decision. Maintain standalone behavior. If new extension is warranted, file through Spur idea pipeline after report. Test/evidence oracle is actual pilot receipt plus small independent fixture check run locally; no test mocks of evidence identity.

### Plan

- [ ] Confirm 0176 and 0179 completion; verify Spur 1617/1618 done and locate their evidence artifacts. Stop as blocked if unavailable.
- [ ] Read actual pilot receipt and existing versioned schema/identity contract; map source/base, candidate, evaluator, result, model/host and trace scope to Superskill requirements.
- [ ] Produce repeatable offline identity comparison with matching, mismatched, stale, missing and unsupported receipts; record actual artifact paths and result.
- [ ] Write decision report and only if a proven gap remains file a scoped follow-up; preserve standalone behavior.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
