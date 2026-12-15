---
schema_version: 1
name: Make skill trend analysis structured and project-scoped
status: done
template: feature-impl
created_at: 2026-12-15T06:20:31.563Z
updated_at: "2026-12-15T21:26:53.837Z"
feature_id: H23
priority: P2
estimate_hours: 5

dependencies: ["0168"]
done_forced: "false"
done_reason: unforced close
---

## 0169. Make skill trend analysis structured and project-scoped

### Background

The existing analysis path opens a writable store and resolves history by content type and name (`apps/cli/src/operations/evolve.ts:1599`, `apps/cli/src/store/db.ts:19`, `apps/cli/src/store/evaluations.ts:67`). The locked ts-db 0.9.4 adapter opens with create enabled, defaults to WAL, and has no read-only factory option. A Bun 1.4.3 fixture seeded by installed Superskill 0.4.2 showed a read-only query changing the live `evaluations.db-shm` bytes. A separate probe used ts-db's bound `VACUUM INTO` and read its output using an immutable URI. The published bytes stayed identical, no sidecar appeared, and a later live insert was absent from the published copy.

**Refine corrections (2026-12-14)**

- A read-only connection to the live store can still change shared-memory bytes. Replace that input with an explicitly published project snapshot and amend ADR-014 narrowly for the immutable reader.
- The existing writer can fall back to home. Keep ordinary store selection and write source identity only when the resolved project store and artifact are attributable. Require project-local storage and a successful save for publication.

### Requirements

- [x] R1. Persist canonical root-relative source_path for attributable normal heuristic skill evaluation saves using a nullable, backward-compatible field. Local `--save --publish-project-history` emits an atomic project snapshot.
- [x] R2. Return project/path/target-attributed JSON through the dedicated analysis mode using the validated published snapshot and existing trend calculation.
- [x] R3. Report stable success and no-history responses and surface invalid or unreadable inputs as errors. Reading changes neither the live database nor the snapshot and creates no sidecars.

Publication is a local writer operation. Existing local analysis and unattributable legacy rows retain their behavior.

### Acceptance Criteria

- [x] AC1 — The analysis CLI reports attributable skill history without store writes (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Consume 0168's `resolveMcpSkillScope` and leave `skill evolve --analyze --json --mcp-project-history --project-root <root> <path>` for 0170. Use [the H23 history contract](../design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends). Extend `apps/cli/src/store/schema.ts`, `db.ts` and `evaluations.ts` for the nullable writer field and existing migration. Wire heuristic save in `apps/cli/src/operations/evaluate.ts` and the skill action in `apps/cli/src/commands/skill.ts`. Export a snapshot from the writer adapter and replace it atomically as specified. Diagnose failed publication separately from a stored score.

Own the immutable read and row projection in `apps/cli/src/store/project-history.ts` under ADR-043. Construct its SQLite URI with `pathToFileURL`. Validate the snapshot path, bind SQL parameters, close the connection after reading and return the shape frozen in the design. Reuse `computeTrends` in `apps/cli/src/operations/evolve.ts`, branching before any legacy database initialization. Leave manifest ownership to 0170.

### Plan

- [x] R1–R3: Prepare a repeatable temporary-project CLI replay before code. Seed real saves, same-name paths and targets, snapshots with zero, one and multiple matching samples, a legacy snapshot and a corrupt snapshot. Include a committed post-publication sample and a snapshot publication failure.
- [x] R1: Add the writer identity and local publication. Verify projects with existing stores, writer fallback, failure diagnostics and unchanged prior snapshot on failed publication.
- [x] R2–R3: Add the immutable reader and scoped analysis. Verify stable ordering, no home fallback, legacy and absent snapshot results, and nonzero errors for corrupt, unreadable and out-of-project snapshots.
- [x] R3: Compare live database, snapshot and sidecar hashes and inventories around history calls. Check existing store and evolve operation suites and run repository gates. Document the CLI and store contract.

### Solution

Shipped attributable project history publication and the read-only JSON trend mode.

- `apps/cli/src/store/schema.ts:22`, `apps/cli/src/store/db.ts:55`, `apps/cli/src/store/evaluations.ts:30,64,121` — nullable `source_path` column, idempotent migration for existing stores, and DAO insert/deserialize support.
- `apps/cli/src/operations/evaluate.ts:215,236,269` — publish-mode flag validation (requires `--save` + skill, rejects `--ingest`/`--rubric`/`--history`/`--mcp-work-order`), project-local root + in-root containment check, and `source_path` attribution only when the data root is the project-local cwd (not the home fallback) and the canonical file lies under it. The heuristic save branch persists `source_path`, then at :193 publishes the snapshot strictly (a save failure publishes nothing; a publish failure exits 1 saying the score was saved and the previous snapshot retained).
- `apps/cli/src/store/project-history.ts:56` — `publishProjectSnapshot` runs `VACUUM INTO ?` through the writer adapter into a `0700` staging dir under `.superskill/`, chmods the output `0600`, and atomically renames it over `evaluations.snapshot.db`, cleaning staging on every path. `:102` `readProjectHistory` validates the snapshot with `lstat` (regular file, no symlink), rejects `-wal`/`-shm`/`-journal` sidecars, opens a `pathToFileURL` `mode=ro&immutable=1` `bun:sqlite` connection (ADR-014 amendment at `docs/00_ADR.md:206`), binds `content_type`/`source_path`/`target_agent`, orders by `created_at` then id, projects `Evaluation` rows, returns `{evaluations, baseline}` or `null`, and always closes the connection.
- `apps/cli/src/operations/evolve.ts:1575` — `analyzeMcpProjectHistory` runs at the very top of `evolve()` before legacy store initialization: rejects other evolve modes/writer flags and missing `--analyze --json`, resolves the scope through 0168's `resolveMcpSkillScope`, reads the immutable snapshot, reuses `computeTrends`, and emits the frozen `ok`/`no_history` JSON shape with project-relative `path` and `target`.
- `apps/cli/src/commands/skill.ts:530,550,553` — registers `skill evaluate --publish-project-history` and `skill evolve --mcp-project-history --project-root <root>` and forwards them.
- `docs/04_DESIGN.md:656` — store/CLI contract for `source_path`, snapshot publication, immutable reader validation and JSON shapes; `docs/00_ADR.md:206` — ADR-014 narrow amendment.
- Tests (written first): `apps/cli/tests/store/project-history.test.ts:63,108` covers atomic private publish, replacement, failed-export retention, filtering/order/baseline, missing/legacy/no-match `null`, corrupt/unreadable/symlink/sidecar errors; `apps/cli/tests/commands/skill-project-history.test.ts:97,235` is the repeatable temp-project CLI replay covering attribution, publish, two-sample trends, single sample, no snapshot, legacy snapshot, target filtering, unchanged `.superskill` hashes around reads, rejected publish cases, rejected evolve modes and out-of-scope roots.
- `.spur/rules/boundary/dao-boundary.yaml` — excludes the ADR-043 immutable snapshot DAO (`apps/cli/src/store/project-history.ts`) from the `raw-sql-only-in-domain` path rule, since its bound read query is the sanctioned raw-SQL home.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | apps/cli/src/operations/evaluate.ts:176 and apps/cli/tests/commands/skill-project-history.test.ts:98 verify source identity, local publication and snapshot mode. |
| R2 | MET | apps/cli/src/operations/evolve.ts:1594 and apps/cli/src/store/project-history.ts:128, with the fresh gateway replay, verify project, path and target attribution. |
| R3 | MET | apps/cli/tests/commands/skill-project-history.test.ts:236 verifies both rejected data-directory operations and preserved hashes. The focused suite also covers missing, legacy and corrupt snapshots. apps/cli/tests/commands/skill-project-history.test.ts:337 confirms later saves remain outside the snapshot until publication. |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| The analysis CLI reports attributable skill history without store writes | MET | command | Focused CLI snapshot suite passed, including test at apps/cli/tests/commands/skill-project-history.test.ts:236, plus python3 .spur/run/H23-force-gateway.py (PASS). |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**SECU findings** (pipeline review step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|---------|
| P4 | Correctness | `apps/cli/src/operations/evaluate.ts:269` | Attribution compares the resolved data root to cwd; a project reached through a symlinked cwd still matches because both sides resolve identically. No action. |

No P1–P3 findings. R1–R3 and AC1 certified MET in `.spur/run/ff687064-7867-4830-a955-5189525f289d-review-cert.json`; project-history tests cover publication atomicity, error retention, immutable read validation and unchanged store/snapshot hashes.

**Forced verification (2026-12-15)**

Added project containment checks for the snapshot parent directory before analysis and before publication opens the live writer. The CLI regression checks both denial paths and verifies the separate project's store and snapshot hashes stay identical.

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T18:09:17.566Z todo → wip (system)
- 2026-12-15T18:12:43.310Z wip → testing (system)
- 2026-12-15T18:12:44.483Z testing → done (system)

