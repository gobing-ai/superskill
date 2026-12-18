---
schema_version: 1
name: Stage evolve proposal verification and reject concurrent source drift
status: todo
template: standard
created_at: 2026-12-17T23:34:30.186Z
updated_at: "2026-12-17T23:45:02.501Z"
feature_id: G5
priority: P1
estimate_hours: 5

---

## 0176. Stage evolve proposal verification and reject concurrent source drift

### Background

Review replay backend injected an independent edit while proposal was being evaluated, then rollback erased it. apps/cli/src/operations/evolve.ts:1482 writes candidate before gate, and packages/core/src/content/backup.ts:31 restores backup over live original.

**Refine corrections (2026-12-17)**

- stepVerify currently persists empirical/form evaluations and links proposal before snapshot finalization → split verification from persistence and guard commit after all gates (evolve.ts:1255–1337).
- Old proposals have optional anchor_hash, not a full base hash → add optional immutable base_hash and handle legacy drafts explicitly (evolve.ts:755–766,823,939).
- Per-skill mutation guard covers cooperating writers only → no claim of OS-wide atomic compare-and-swap for arbitrary editors. recheck and retain recovery evidence on conflict.

### Requirements

- [ ] R1. Evaluate a candidate staged away from the live source. Preserve resource lookup and existing anchor/validation/gate semantics.
- [ ] R2. At acceptance acquire the existing mutation guard or a narrow equivalent, check the baseline hash and candidate identity, then atomically replace the source. Refuse drift and retain a reviewable proposal.
- [ ] R3. Provide recoverable file/proposal persistence and retry semantics. A rejection leaves concurrent edits untouched.

### Acceptance Criteria

- [ ] AC1 — Rejected or stale proposals preserve concurrent edits (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:45:02.500Z

Closed: bind staged bytes and original logical context; base_hash is optional for legacy drafts. Cooperative lock plus immediate hash check is the guarantee boundary. Do not redesign unrelated refine behavior.

### Design

Own apps/cli/src/operations/evolve.ts shared applyProposalTransaction for ingest + accept, stored accept and interactive apply (calls at :846,:1805,:1846). Keep existing public flags and proposal/version naming. Add optional base_hash (SHA-256 of source bytes) to proposal JSON and generation/ingest contract; capture at authored draft/ingest. For existing draft without base_hash accept only after explicitly establishing current base at acceptance and validating all stored current snippets/anchors; reject ambiguous or absent snippets, report legacy rebase requirement where needed. Never treat anchor_hash as whole-file identity.

Render changes to staged text, verify using original logical path/name for resource and schema resolution. Core validate reads source dir for links and plugin layout (:276–299), evaluate uses resolved file target, loadEvalCases uses original SKILL.md/AGENTS.md sibling path (:142–161). Use a private candidate path preserving basename/context or an internal content override seam with logical original path; do not create a discoverable active skill and do not allow eval to use another skill's cases. Freeze relevant validation/eval inputs and candidate hash. Gate returns captured report plus empirical data without persistence or live writes. Recheck candidate stage and live base hash under canonical-path cooperative guard (reuse withSkillMutationGuard mechanism) at commit, and require proposal still draft. All cooperating evolve acceptance modes and explicit --rollback use this guard; scope refine only to its final write/restore interaction if essential for cooperating writers, do not redesign refine workflow. For arbitrary external edits, recheck immediately before atomic same-parent rename, and rollback only if live bytes still match committed candidate; otherwise preserve independent bytes and report recovery-required. Preserve base snapshot .version-<proposalId>. Keep recovery record for staged/committed hash, proposal id and snapshot path so restart can distinguish pending/accepted; no broad DB/schema migration unless justified. Ensure verification rows and proposal linkage are durably consistent; use ts-db's actual batch API where applicable, no imaginary transaction callback. Failed candidates do not become trend baselines. Preserve existing reject/history/propose-only/no-gate semantics and do not write an empty or partly unmatched candidate. Tests in apps/cli/tests/operations/evolve.test.ts and evolve-ingest.test.ts exercise actual applyProposalTransaction with injected replay writing an independent file edit; include successful and rejected concurrent edit, same-draft races, DB/persist snapshot failure and source/resource context checks. Deliver stage/commit interface to 0177, 0179 and 0180.

### Plan

- [ ] Pin concurrent-edit loss and stale draft / two accepting writers before edit; pin existing linked evaluation and rollback version behavior.
- [ ] Separate render and candidate verify from persistence; retain logical validation and eval resource identity; add optional base_hash to all draft paths and legacy validation.
- [ ] Implement canonical-path guard, snapshot and atomic commit/recovery; ensure rejected attempts and DB/snapshot failure preserve independent edits and do not pollute history.
- [ ] Run real file/DB tests for all acceptance modes, rollback and injected mid-evaluation edits; run repo checks and sync proposal surface/ADR.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
