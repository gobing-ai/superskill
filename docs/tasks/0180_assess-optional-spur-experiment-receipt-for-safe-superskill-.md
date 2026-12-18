---
schema_version: 1
name: Assess optional Spur experiment receipt for safe Superskill promotion
status: done
template: standard
created_at: 2026-12-17T23:34:30.188Z
updated_at: "2026-12-18T06:08:45.922Z"
feature_id: G5
priority: P3
estimate_hours: 3

dependencies: ["0176", "0179"]
done_forced: "false"
done_reason: unforced close
---

## 0180. Assess optional Spur experiment receipt for safe Superskill promotion

### Background

Spur feature I651 is planned with pilot task 1617 and receipt assessment task 1618. Superskill already has local replay and proposal admission (apps/cli/src/operations/evolve.ts:1170); toolchain review recommends an optional versioned result seam, subject to actual pilot evidence.

**Refine corrections (2026-12-17)**

- Spur tasks 1617 and 1618 are currently todo, not completed → no external receipt exists to assert interoperability. This is bounded assessment with external execution prerequisite, not implementation.
- I65 loaded-skill evidence already includes manifest and execution identity and excludes native action proof. use actual pilot output, do not invent new receipt fields in advance.

### Requirements

- [x] R1. Use the completed I651 pilot and receipt assessment to verify source/base, candidate, grading, executor and host evidence identities against Superskill acceptance needs.
- [x] R2. Demonstrate stale/missing/unsupported evidence with deterministic negative examples. Retain standalone replay and Superskill as the artifact application owner.
- [x] R3. Propose the smallest backward-compatible interchange extension only for a demonstrated gap; record keep/reuse or follow-up decision without adding a mandatory cross-project dependency.

### Acceptance Criteria

- [x] AC1 — Optional Spur evidence is bound to candidate and base (req: R1, R2, R3)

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

- [x] Confirm 0176 and 0179 completion; verify Spur 1617/1618 done and locate their evidence artifacts. Stop as blocked if unavailable.
- [x] Read actual pilot receipt and existing versioned schema/identity contract; map source/base, candidate, evaluator, result, model/host and trace scope to Superskill requirements.
- [x] Produce repeatable offline identity comparison with matching, mismatched, stale, missing and unsupported receipts; record actual artifact paths and result.
- [x] Write decision report and only if a proven gap remains file a scoped follow-up; preserve standalone behavior.

### Solution

Goal: Assess whether Spur I651 pilot (`1617`) and consumer-assessment (`1618`) receipts satisfy Superskill's post-`0176`/`0179` promotion requirements, demonstrate deterministic positive/negative eligibility checks offline, and decide keep/reuse vs backward-compatible follow-up. Non-goals: modifying acceptance code (`evolve.ts`), adding CLI commands/schemas, or creating a cross-repo dependency. Satisfies AC1 (R1, R2, R3).

**Change map**

- `docs/reports/0180-spur-experiment-receipt/README.md:1-60` — Decision report mapping Spur `1617`/`1618` artifacts (`/Users/robin/xprojects/spur-new/docs/reports/1617-native-skill-pilot/{manifest.json,results.json,i65/final-envelope.json}`, `1618-portable-evidence/{README.md,field-matrix.md}`) against Superskill `apps/cli/src/operations/evolve.ts:423,492,1002,1942,1972,2008,2051`, `apps/cli/src/store/proposals.ts:49-51`, `apps/cli/src/store/evaluations.ts:15,32-36`, and `apps/cli/src/operations/replay-runner.ts:11,90,200`; records keep/reuse of standalone Superskill gating and the deferred additive `evidenceBinding` follow-up.
- `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:1-285` — Self-contained offline identity checker (`assessReceiptInterchange` at `:60`) verifying 7 deterministic cases: `matching-equivalent-bytes` (`eligible: true`, `applyAuthorized: false`), `mismatched-base`, `mismatched-candidate`, `stale-or-absent-evidence`, `unsupported-trace`, `unknown-result`, and `actual-1617-pilot` (reads real `1617` files and rejects with `no_candidate_change`, `mandatory_failure: 6/12`, `unavailable_or_stale_evidence`).

**Probe & verification**

- Offline probe (`probe: not-applicable (no public surface changed)`; repeatable offline check):
  `bun run docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts` → exit 0, `total: 7` (`matching-equivalent-bytes`: `sufficient`/`eligible: true`/`applyAuthorized: false`; 5 synthetic negatives + `actual-1617-pilot`: `eligible: false`/`applyAuthorized: false`).
- Spur offline check: `cd /Users/robin/xprojects/spur-new && bash docs/reports/1618-portable-evidence/run.sh` → `{"cases": 19, "allMatchExpectation": true}`.
- `bunx biome check docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts docs/reports/0180-spur-experiment-receipt/README.md` → exit 0 (`Checked 1 file in 65ms. No fixes applied.`).
- `bun run test-pre-check` → exit 0 (`All 44 rules passed — no violations found.`).
- `spur rule run --preset recommended-post-check --rule every-export-has-tsdoc --no-logo` → exit 0 (`All 1 rule passed — no violations found.`).

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | Verified Spur 1617/1618 done and actual assessment inputs via `docs/reports/0180-spur-experiment-receipt/README.md:7-26`. Ran `bun docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts` exit 0 (7 cases) and sibling Spur `bash docs/reports/1618-portable-evidence/run.sh` exit 0 (19 expected); actual pilot insufficient. |
| R2 | MET | Executed the assessment check at `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:235` with matching synthetic, mismatched base/candidate, absent, unsupported, unknown and actual pilot negatives. Synthetic eligible does not authorize apply. |
| R3 | MET | Reuse/deferred extension decision `docs/reports/0180-spur-experiment-receipt/README.md:55`; existing local `applyProposalTransaction` remains owner. No cross-project runtime dependency or apply authorization. |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | `bun docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts` exit 0, 7/7 expected; actual candidate equals base, 6/12 mandatory failures, no workflow receipt, so insufficient and applyAuthorized false. Sibling checker 19/19 expected. |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

Verdict: **PASS** (R1, R2, R3, AC1 all MET; no P1–P3 findings).

- **R1 (pilot & field mapping):** `docs/reports/0180-spur-experiment-receipt/README.md:9-26` maps Spur `1617`/`1618` artifacts against Superskill `apps/cli/src/operations/evolve.ts:492,1002,1942,1972,2008,2051`, covering source/base hash, candidate digest, evaluator outcomes, execution identity, trace scope, and workflow receipt calibration. `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:176-232` verifies the real `1617` pilot files and rejects them (`no_candidate_change`, `mandatory_failure: 6/12`, `unavailable_or_stale_evidence`).
- **R2 (deterministic negatives & standalone ownership):** `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:66-138,235-283` exercises 7 deterministic cases (`matching-equivalent-bytes` as advisory `eligible: true` with `applyAuthorized: false`, plus `mismatched-base`, `mismatched-candidate`, `stale-or-absent-evidence`, `unsupported-trace` -> `status: 'unsupported'`, `unknown-result`, and `actual-1617-pilot`), while `docs/reports/0180-spur-experiment-receipt/README.md:57-58` retains `applyProposalTransaction` and standalone replay ownership in Superskill.
- **R3 & AC1 (smallest extension & binding):** `docs/reports/0180-spur-experiment-receipt/README.md:55-62` and `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:13-33,79-96` record the keep/reuse decision and scope only an optional backward-compatible `evidenceBinding` (`schemaVersion: 1`) extension without adding cross-repo dependencies or modifying acceptance code.
- **P4 (informational):** `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:177` references `/Users/robin/xprojects/spur-new/docs/reports/1617-native-skill-pilot`, guarded by `existsSync` at `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts:183` so offline checks degrade cleanly when the sibling checkout is absent.
- **Checks:** `bun run docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts` exited 0 (`total: 7`); `gate:format-lint:changed` and `gate:rules:pre` passed.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T04:55:51.665Z todo → wip (system)
- 2026-12-18T04:57:52.998Z wip → testing (system)
- 2026-12-18T04:57:53.464Z testing → done (system)

