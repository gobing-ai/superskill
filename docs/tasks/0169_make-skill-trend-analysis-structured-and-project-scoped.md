---
schema_version: 1
name: Make skill trend analysis structured and project-scoped
status: todo
template: feature-impl
created_at: 2026-12-15T06:20:31.563Z
updated_at: "2026-12-15T06:31:08.705Z"
feature_id: H23
priority: P2
estimate_hours: 5

dependencies: ["0168"]
---

## 0169. Make skill trend analysis structured and project-scoped

### Background

The existing analysis path opens a writable store and resolves history by content type and name (`apps/cli/src/operations/evolve.ts:1599`, `apps/cli/src/store/db.ts:19`, `apps/cli/src/store/evaluations.ts:67`). The locked ts-db 0.9.4 adapter opens with create enabled, defaults to WAL, and has no read-only factory option. A Bun 1.4.3 fixture seeded by installed Superskill 0.4.2 showed a read-only query changing the live `evaluations.db-shm` bytes. A separate probe used ts-db's bound `VACUUM INTO` and read its output using an immutable URI. The published bytes stayed identical, no sidecar appeared, and a later live insert was absent from the published copy.

**Refine corrections (2026-12-14)**

- A read-only connection to the live store can still change shared-memory bytes. Replace that input with an explicitly published project snapshot and amend ADR-014 narrowly for the immutable reader.
- The existing writer can fall back to home. Keep ordinary store selection and write source identity only when the resolved project store and artifact are attributable. Require project-local storage and a successful save for publication.

### Requirements

- [ ] R1. Persist canonical root-relative source_path for attributable normal heuristic skill evaluation saves using a nullable, backward-compatible field. Local `--save --publish-project-history` emits an atomic project snapshot.
- [ ] R2. Return project/path/target-attributed JSON through the dedicated analysis mode using the validated published snapshot and existing trend calculation.
- [ ] R3. Report stable success and no-history responses and surface invalid or unreadable inputs as errors. Reading changes neither the live database nor the snapshot and creates no sidecars.

Publication is a local writer operation. Existing local analysis and unattributable legacy rows retain their behavior.

### Acceptance Criteria

- [ ] AC1 — The analysis CLI reports attributable skill history without store writes (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Consume 0168's `resolveMcpSkillScope` and leave `skill evolve --analyze --json --mcp-project-history --project-root <root> <path>` for 0170. Use [the H23 history contract](../design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends). Extend `apps/cli/src/store/schema.ts`, `db.ts` and `evaluations.ts` for the nullable writer field and existing migration. Wire heuristic save in `apps/cli/src/operations/evaluate.ts` and the skill action in `apps/cli/src/commands/skill.ts`. Export a snapshot from the writer adapter and replace it atomically as specified. Diagnose failed publication separately from a stored score.

Own the immutable read and row projection in `apps/cli/src/store/project-history.ts` under ADR-043. Construct its SQLite URI with `pathToFileURL`. Validate the snapshot path, bind SQL parameters, close the connection after reading and return the shape frozen in the design. Reuse `computeTrends` in `apps/cli/src/operations/evolve.ts`, branching before any legacy database initialization. Leave manifest ownership to 0170.

### Plan

- [ ] R1–R3: Prepare a repeatable temporary-project CLI replay before code. Seed real saves, same-name paths and targets, snapshots with zero, one and multiple matching samples, a legacy snapshot and a corrupt snapshot. Include a committed post-publication sample and a snapshot publication failure.
- [ ] R1: Add the writer identity and local publication. Verify projects with existing stores, writer fallback, failure diagnostics and unchanged prior snapshot on failed publication.
- [ ] R2–R3: Add the immutable reader and scoped analysis. Verify stable ordering, no home fallback, legacy and absent snapshot results, and nonzero errors for corrupt, unreadable and out-of-project snapshots.
- [ ] R3: Compare live database, snapshot and sidecar hashes and inventories around history calls. Check existing store and evolve operation suites and run repository gates. Document the CLI and store contract.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
