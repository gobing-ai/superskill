# Task 0180 — Optional Spur Experiment Receipt Assessment

**Feature:** G5 (`docs/features/G5_skill-lifecycle-integrity-and-evidence-based-compatibility.md`)  
**Scope:** Research and decision report only. No acceptance code, CLI surface, schema, or cross-repo dependency was added.  
**Confidence:** HIGH (verified directly against local `0176`/`0179` source files, Spur `1617`/`1618` artifacts, and offline script execution)

## 1. Prerequisites & Inspected Artifacts

| Prerequisite | Status | Inspected Artifact / Path |
| --- | --- | --- |
| Local `0176` | `done` | `apps/cli/src/operations/evolve.ts` (`base_hash` at `:1002`, `:1061`, `:1972`; `applyProposalTransaction` at `:1942`; `withSkillMutationGuard` at `:2051`) |
| Local `0179` | `done` | `apps/cli/src/operations/evolve.ts` (`runGate` at `:492`, `evidence_status` / `evidence_scope` / `missing_evidence` at `:176-180`, `:548-705`), `apps/cli/src/store/proposals.ts` (`:49-51`, `:139-148`), `apps/cli/src/store/evaluations.ts` (`:15`, `:32-36`), `apps/cli/src/operations/replay-runner.ts` (`:11`, `:90`, `:200`) |
| Spur `1617` | `done` | `/Users/robin/xprojects/spur-new/docs/reports/1617-native-skill-pilot/{manifest.json,results.json,i65/final-envelope.json,verification.json}` |
| Spur `1618` | `done` | `/Users/robin/xprojects/spur-new/docs/reports/1618-portable-evidence/{README.md,field-matrix.md,qualify.py,cases.json,results.json,run.sh}` |
| Spur Design | — | `/Users/robin/xprojects/spur-new/docs/design/measured-improvement.md:88-98`, `/Users/robin/xprojects/spur-new/docs/design/measured-improvement-evaluator-catalog.md:145-185` |

## 2. Field Mapping: Spur Evidence vs Post-0176/0179 Superskill Acceptance

| Requirement | Spur Artifact / Producer Field | Superskill Consumer (`0176` + `0179`) | Status / Gap |
| --- | --- | --- | --- |
| **Source / Base identity** | `1617/manifest.json` `host.superskillSource.skillFileSha256` (`f4a3561fa5e9f0e6cf5764bd7ce129cf9bf54e465db974ab3532121a46d6ecaa`); Spur `ImprovementState.sourceHashes` | `evolve.ts:1002` `base_hash` (full SHA-256 of source bytes, checked at `:1972` in `applyProposalTransaction`) and `computeBaselineAnchorHash` (`:423`) | **Gap (interchange):** Superskill already checks full `base_hash` locally, but has no reader for Spur `sourceHashes`. |
| **Candidate digest & manifest** | `1617/manifest.json` `arms.current.files` + `manifestHash`; `1617/i65/final-envelope.json` `diagnostics.skill.files[0].sha256` (`f4a3561fa5e9...`) | `evolve.ts:2008` `candidateHash = hashBytes(stagedContent)` rechecked under `withSkillMutationGuard` at `:2076` | **Gap (interchange + pilot):** `1617` has no candidate edit (`candidate == source`); Superskill has no reader for external `candidateHashes`. |
| **Evaluator outcomes** | `1617/results.json` `rows[].mandatoryPass` (6/12 failed near-miss); `1617/i65/final-envelope.json` `passed: false`, `score: 0` | `evolve.ts:492` `runGate` deterministic + prune + empirical replay (`evidence_status`, `missing_evidence`) | **Fail in pilot:** `1617` near-miss mandatory assertions failed 6/12 and comparator `passed: false`. |
| **Execution identity** | `1617/manifest.json` `host.{claudeVersion,model}`, `1617/i65/final-envelope.json` `diagnostics.expectedExecutionIdentity` (`claude-code`, `claude-opus-5-5`, `2.1.352`, `settingsHash: 5d9e0176...`) | None in `GateInput` (`evolve.ts:442-472`) or `ProposalDao` / `EvaluationDao` | **Gap:** Superskill cannot verify or refuse mismatched external executor/model/version/settings. |
| **Trace scope & capability** | `1617/results.json` `rows[].{traceComplete,tracePath,traceDigest}` | `evolve.ts:685-687` (`evidence_status: 'unsupported_trace'`, `evidence_scope: 'text-replay-only' \| 'text-replay+tool-trace'`) | **Gap (interchange):** Superskill handles local `toolsCalled === undefined`, but has no consumer field for Spur `traceDigests` / `traceComplete`. |
| **Workflow receipt & calibration** | Spur `receipt.json` (`calibration`, `finalValidation.verdict`, `measured-improvement.md:90`); absent in `1617` (only direct `i65/final-envelope.json`) | `evolve.ts:1942` `applyProposalTransaction` owns local verification and commit | **Absent in pilot / Gap:** Direct adapter envelopes are not workflow receipts and must fail closed. |

## 3. Repeatable Offline Identity Check

Script: `docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts`

```bash
bun run docs/reports/0180-spur-experiment-receipt/check-receipt-interchange.ts
```

Observed results (`total: 7`):

| Case | Expected | Observed `status` | `eligible` | `applyAuthorized` | Reason |
| --- | --- | --- | --- | --- | --- |
| `matching-equivalent-bytes` | eligible (advisory only) | `sufficient` | `true` | `false` | `ok: bound to base, candidate, identity, and trace` |
| `mismatched-base` | reject | `insufficient` | `false` | `false` | `base_hash_mismatch: expected ed7032338c15, got 1deb13f6902c` |
| `mismatched-candidate` | reject | `insufficient` | `false` | `false` | `candidate_hash_mismatch: expected d14ede81b47e, got 80b73dce7cc7` |
| `stale-or-absent-evidence` | reject | `insufficient` | `false` | `false` | `unavailable_or_stale_evidence: missing evidenceBinding on receipt` |
| `unsupported-trace` | reject (unsupported) | `unsupported` | `false` | `false` | `unsupported_trace: native/tool trace required but incomplete or absent` |
| `unknown-result` | reject | `insufficient` | `false` | `false` | `unknown_or_failed_result: outcome=unknown, mandatoryPassed=true` |
| `actual-1617-pilot` | reject | `insufficient` | `false` | `false` | `no_candidate_change` (`f4a3561fa5e9`), `mandatory_failure: 6/12`, `unavailable_or_stale_evidence` (no workflow `receipt.json`) |

Spur's own offline checker also passes in `/Users/robin/xprojects/spur-new`:

```bash
bash docs/reports/1618-portable-evidence/run.sh
# {"cases": 19, "allMatchExpectation": true}
```

## 4. Decision: Keep/Reuse + Scoped Backward-Compatible Follow-Up

1. **Keep and reuse standalone Superskill ownership:** `applyProposalTransaction` (`apps/cli/src/operations/evolve.ts:1942`) and `runGate` (`:492`) remain the sole owner of local verification, `base_hash` drift protection, cooperative locking (`withSkillMutationGuard`), and artifact application. Standalone `superskill evolve` behavior is unchanged and requires zero Spur process or cross-repo dependency.
2. **Distinguish evidence validity from apply authorization:** Even when a future Spur receipt satisfies `evidenceBinding` (`eligible: true`), `applyAuthorized` remains `false` — external evidence is advisory review input beside Superskill's local gate, never an apply bypass.
3. **Smallest backward-compatible interchange extension (deferred follow-up):**
   - **Producer (Spur `receipt.json`, already proposed in Spur `1618`):** optional `evidenceBinding` (`schemaVersion: 1`, `sourceHashes`, `candidateHashes`, `executionIdentity`, `calibration`, `finalValidation`, `traceDigests`, `limits`). Legacy receipts without `evidenceBinding` must read as `unavailable` (fail closed).
   - **Consumer (Superskill, deferred until Spur produces `evidenceBinding`):** optional receipt reader on `runGate` that binds `sourceHashes[path]` to `base_hash` and `candidateHashes[path]` to `candidateHash`, records `executionIdentity`, and maps missing/incomplete `traceDigests` to `evidence_status: 'unsupported_trace'`.
   - **Follow-up routing:** File a scoped idea through the idea pipeline only if operator workflows require importing Spur `receipt.json` bundles after Spur `evidenceBinding` lands; no new task or code change is warranted in `0180`.
