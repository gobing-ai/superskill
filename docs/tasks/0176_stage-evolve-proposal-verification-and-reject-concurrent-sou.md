---
schema_version: 1
name: Stage evolve proposal verification and reject concurrent source drift
status: done
template: standard
created_at: 2026-12-17T23:34:30.186Z
updated_at: "2026-12-18T04:17:37.338Z"
feature_id: G5
priority: P1
estimate_hours: 5

done_forced: "false"
done_reason: unforced close
---

## 0176. Stage evolve proposal verification and reject concurrent source drift

### Background

Review replay backend injected an independent edit while proposal was being evaluated, then rollback erased it. apps/cli/src/operations/evolve.ts:1482 writes candidate before gate, and packages/core/src/content/backup.ts:31 restores backup over live original.

**Refine corrections (2026-12-17)**

- stepVerify currently persists empirical/form evaluations and links proposal before snapshot finalization → split verification from persistence and guard commit after all gates (evolve.ts:1255–1337).
- Old proposals have optional anchor_hash, not a full base hash → add optional immutable base_hash and handle legacy drafts explicitly (evolve.ts:755–766,823,939).
- Per-skill mutation guard covers cooperating writers only → no claim of OS-wide atomic compare-and-swap for arbitrary editors. recheck and retain recovery evidence on conflict.

### Requirements

- [x] R1. Evaluate a candidate staged away from the live source. Preserve resource lookup and existing anchor/validation/gate semantics.
- [x] R2. At acceptance acquire the existing mutation guard or a narrow equivalent, check the baseline hash and candidate identity, then atomically replace the source. Refuse drift and retain a reviewable proposal.
- [x] R3. Provide recoverable file/proposal persistence and retry semantics. A rejection leaves concurrent edits untouched.

### Acceptance Criteria

- [x] AC1 — Rejected or stale proposals preserve concurrent edits (req: R1, R2, R3)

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

- [x] Pin concurrent-edit loss and stale draft / two accepting writers before edit; pin existing linked evaluation and rollback version behavior.
- [x] Separate render and candidate verify from persistence; retain logical validation and eval resource identity; add optional base_hash to all draft paths and legacy validation.
- [x] Implement canonical-path guard, snapshot and atomic commit/recovery; ensure rejected attempts and DB/snapshot failure preserve independent edits and do not pollute history.
- [x] Run real file/DB tests for all acceptance modes, rollback and injected mid-evaluation edits; run repo checks and sync proposal surface/ADR.

### Solution

**Goal:** Stage evolve candidate rendering and gate verification away from the live skill path, serialize cooperating writers at commit, reject concurrent source drift, and provide atomic replacement with a recoverable commit record (`AC1`, `R1`, `R2`, `R3`).

**Non-goals:** OS-wide atomic compare-and-swap against arbitrary external editors, broad DB schema migrations, or redesigning the `refine` workflow.

**Change map:**
- `packages/core/src/content/hash.ts:11` — added `hashBytes(data)` for in-memory SHA-256 digests shared by baseline/candidate identity checks.
- `packages/core/src/operations/validate.ts:24` — added `ValidateOptions.contentOverride` so `validate()` checks staged text against the original logical file's directory, links, and plugin layout without writing to disk.
- `apps/cli/src/operations/evaluate.ts:64` — added `EvaluateOptions.contentOverride` so `evaluate()` scores staged text against the original logical file's `basePath` and identity without writing to disk.
- `apps/cli/src/store/proposals.ts:113` — added `ProposalDao.acceptWithEvaluationsBatch()` using Drizzle `.toSQL()` + `DbAdapter.batch()` to atomically persist empirical/heuristic verification rows and link the `accepted` proposal via `verify_id`.
- `apps/cli/src/operations/evolve.ts:712` — added `base_hash` to `emitGenerationEnvelope()`, `proposalDocumentSchema`, `ingestProposal()`, `stepPropose()`, `--accept`, and interactive apply.
- `apps/cli/src/operations/evolve.ts:1104` — added `getSkillMutationGuardPath()`, `getCommitRecordPath()`, `EvolveCommitRecord`, `reconcileEvolveCommit()`, `renderStagedChanges()`, `evaluateStagedCandidate()`, and `persistCommitBatch()`.
- `apps/cli/src/operations/evolve.ts:1647` — updated `applyProposalTransaction()` to evaluate/gate staged text in memory, acquire `withSkillMutationGuard`, run `reconcileEvolveCommit()` strictly inside the guard (`:1756`), recheck `base_hash` and candidate identity, write `.version-<proposalId>` and `.commits/` record, atomically rename from a same-parent temp file after an immediate pre-rename hash check, and preserve external edits on post-commit divergence; guarded `--rollback` at `:2096`.
- `apps/cli/src/operations/refine.ts:488` — scoped `refine --auto` write/restore under `withSkillMutationGuard(getSkillMutationGuardPath(filePath), ...)`.
- `docs/04_DESIGN.md:413`, `docs/03_ARCHITECTURE.md:811` — synced `base_hash`, legacy draft validation, staged verification, cooperative guard, and recovery-record contract.
- `apps/cli/tests/operations/evolve.test.ts:2110`, `apps/cli/tests/operations/evolve-ingest.test.ts:351` — added tests for concurrent edits during gate rejection and pass, same-base two-proposal race, ambiguous legacy drafts, crash/recovery of pending/committed records, `DbAdapter.batch` failure with external edits, and concurrent `applyProposalTransaction` serialization without clobbering in-flight commit records.

**E2E CLI probe:**
- Command: `bun run apps/cli/src/index.ts skill evaluate skills/demo/SKILL.md --save` (x2) -> `skill evolve skills/demo/SKILL.md --propose-only --json` -> `skill evolve skills/demo/SKILL.md --ingest prop.json` -> concurrent edit to `skills/demo/SKILL.md` -> `skill evolve skills/demo/SKILL.md --accept skill-evolve-e2e-001` (in throwaway temp dir with `SUPERSKILL_DATA_DIR`).
- Observed output: `envelope_has_base_hash: true`, `ingest: Proposal skill-evolve-e2e-001 ingested and persisted (ID: 2).`, `accept_err: Conflict: source file skills/demo/SKILL.md drifted since proposal skill-evolve-e2e-001 was authored (expected base c045445cb6ff, current fe9dad0a7fa8). Concurrent edits preserved; proposal remains draft.`, `live_preserved: true`.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | bunx biome check apps/cli/src/operations/evaluate.ts apps/cli/src/operations/evolve.ts apps/cli/src/operations/refine.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve-ingest.test.ts apps/cli/tests/operations/evolve.test.ts packages/core/src/content/hash.ts packages/core/src/operations/validate.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evaluate-ingest.test.ts tests/operations/evaluate-publish.test.ts tests/operations/evaluate.test.ts tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/refine.test.ts tests/store/proposals.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/content/hash.test.ts tests/operations/validate.test.ts (PASS) |
| R2 | MET | bunx biome check apps/cli/src/operations/evaluate.ts apps/cli/src/operations/evolve.ts apps/cli/src/operations/refine.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve-ingest.test.ts apps/cli/tests/operations/evolve.test.ts packages/core/src/content/hash.ts packages/core/src/operations/validate.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evaluate-ingest.test.ts tests/operations/evaluate-publish.test.ts tests/operations/evaluate.test.ts tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/refine.test.ts tests/store/proposals.test.ts (PASS) |
| R3 | MET | bunx biome check apps/cli/src/operations/evaluate.ts apps/cli/src/operations/evolve.ts apps/cli/src/operations/refine.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve-ingest.test.ts apps/cli/tests/operations/evolve.test.ts packages/core/src/content/hash.ts packages/core/src/operations/validate.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evaluate-ingest.test.ts tests/operations/evaluate-publish.test.ts tests/operations/evaluate.test.ts tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/refine.test.ts tests/store/proposals.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | bunx biome check apps/cli/src/operations/evaluate.ts apps/cli/src/operations/evolve.ts apps/cli/src/operations/refine.ts apps/cli/src/store/proposals.ts apps/cli/tests/operations/evolve-ingest.test.ts apps/cli/tests/operations/evolve.test.ts packages/core/src/content/hash.ts packages/core/src/operations/validate.ts (PASS), bun run test-pre-check (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/operations/evaluate-ingest.test.ts tests/operations/evaluate-publish.test.ts tests/operations/evaluate.test.ts tests/operations/evolve-ingest.test.ts tests/operations/evolve.test.ts tests/operations/refine.test.ts tests/store/proposals.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/content/hash.test.ts tests/operations/validate.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**Verdict:** `PASS`

**Requirements & AC:**
- `R1` (`MET`): Staged candidate rendering (`apps/cli/src/operations/evolve.ts:1283-1364`), in-memory evaluation (`apps/cli/src/operations/evaluate.ts:64`, `apps/cli/src/operations/evolve.ts:1427-1490`), and in-memory validation (`packages/core/src/operations/validate.ts:24`, `apps/cli/src/operations/evolve.ts:460-462`) verify candidates against the original logical path without writing unapproved bytes to the live file.
- `R2` (`MET`): `applyProposalTransaction` acquires `withSkillMutationGuard` (`apps/cli/src/operations/evolve.ts:1755`), runs `reconcileEvolveCommit` strictly inside the guard (`apps/cli/src/operations/evolve.ts:1756`), rechecks `base_hash`, draft status, snapshot non-existence, and candidate hash (`apps/cli/src/operations/evolve.ts:1761-1797`), performs an immediate pre-rename hash check (`apps/cli/src/operations/evolve.ts:1834-1851`), and atomically replaces the live file (`apps/cli/src/operations/evolve.ts:1853`). Guarded `--rollback` (`apps/cli/src/operations/evolve.ts:2118-2128`) and `refine --auto` (`apps/cli/src/operations/refine.ts:599`) share the canonical-path guard.
- `R3` (`MET`): `ProposalDao.acceptWithEvaluationsBatch()` (`apps/cli/src/store/proposals.ts:113-189`), `EvolveCommitRecord` (`apps/cli/src/operations/evolve.ts:1141-1277`), and post-commit divergence handling (`apps/cli/src/operations/evolve.ts:1875-1935`) provide atomic DB linkage, crash recovery, and preservation of independent external edits with `.version-<proposalId>` snapshots retained.
- `AC1` (`MET`): Concurrent edits during evaluation/gate rejection, post-commit external writes, and concurrent `applyProposalTransaction` serialization are preserved (`apps/cli/tests/operations/evolve.test.ts:2110-2691`, `apps/cli/tests/operations/evolve-ingest.test.ts:351`).

**Findings:** None. Prior P2 finding (`reconcileEvolveCommit` before `withSkillMutationGuard`) is resolved at `apps/cli/src/operations/evolve.ts:1755-1756` and covered by regression test `apps/cli/tests/operations/evolve.test.ts:2586-2691`.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T04:10:59.007Z todo → wip (system)
- 2026-12-18T04:17:35.645Z wip → testing (system)
- 2026-12-18T04:17:37.325Z testing → done (system)

