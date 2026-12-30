---
schema_version: 1
name: Recover partial MCP updates and protect concurrent edits
status: todo
template: standard
created_at: 2026-12-29T20:18:16.032Z
updated_at: "2026-12-29T22:40:37.867Z"
feature_id: G6
priority: P1

dependencies: ["0186", "0187", "0188"]
estimate_hours: 8
---

## 0189. Recover partial MCP updates and protect concurrent edits

### Background

SS-MCP-007 · Feature G6 R10. One target can have several candidate paths. Bind rollback to the resolved file and original revision. See packages/core/src/rulesync.ts:169 and docs/design/mcp-configuration-portability.md:97.

**Refine corrections (2026-12-29)**

- "Bind rollback to the resolved file and original revision" → mostly exists. `FilesystemTransaction` journals before and after hashes and refuses to restore a file changed since (`packages/core/src/skills-ecosystem/installer.ts:796-856`) → reuse it; do not build a second journal.
- Gap found: that check covers whole files, so an unrelated user edit blocks recovery of our entry → recovery falls back to the 0186 entry splice.
- Gap found: one unresolved journal makes `recoverPendingTransactions` throw for its paths → use one transaction per config file, so other targets still converge.
- "One target can have several candidate paths" → confirmed for OpenCode and Antigravity (`packages/core/src/rulesync.ts:169`) → the plan records the resolved path, and apply fails if a different candidate would now be chosen.

### Requirements

- [ ] R1. Recover interrupted updates without losing user edits. A plan made before a user edit reports `stale-revision` and writes nothing to that target. Retry, rollback and uninstall finish the safe owned writes on other targets, keep user edits everywhere, and print a separate recovery instruction for each unresolved target.

**Out of scope:** changing recovery for skills, hooks or native plugin installs; revoking remote OAuth consent, which is reported but not performed; and locking against editors that ignore Superskill's guard.

**Seam:** `packages/core/src/mcp/recovery.ts`, `packages/core/src/mcp/writers.ts`, `apps/cli/src/commands/mcp.ts`; `packages/core/src/skills-ecosystem/installer.ts` is reused, not modified, unless a failing test requires it.

### Acceptance Criteria

- [ ] AC1 — Recover interrupted updates without losing user edits (req: R1)
  - Given a three-target update interrupted after the first write, and a user edit to another target after planning
  - When the operator retries, rolls back, or uninstalls
  - Then the edited target reports `stale-revision`, the safe owned writes converge, a second retry is empty, the user edits are intact and each unresolved target has its own recovery instruction
  - Verify: `apps/cli/tests/commands/mcp-recovery.test.ts`, which kills a child CLI process at an injected point and runs once each for retry, rollback and uninstall

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T22:40:36.644Z

- **How does an edit after planning get detected across commands?** Closed: `mcp plan --json` includes `revision`, and `mcp install --plan <file>` enforces it. Without `--plan`, install plans and applies under one guard.
- **Is there a rollback command?** Closed: `mcp install --rollback` for interrupted runs. A finished update is reversed by installing the earlier definition.
- **Can backups contain secrets?** Closed: yes, a user's config may. Backups stay in the existing transaction directory with mode 0600, are deleted on success and are never printed.
- **Merge automatically when the user edited our entry?** Closed: no. Report `externally-edited` and leave it.

### Design

**What.** Interrupted-run recovery around 0186's write order, one config file at a time.

**Why.** The existing journal protects whole files. MCP configs are shared with the user, so recovery has to work per entry.

**Frozen names.**

- `recoverMcpTransactions(scope, mode: 'retry' | 'rollback')` in `recovery.ts`, returning `{ target, path, outcome, reason?, instruction? }[]`. `outcome` is `converged | restored | conflict`.
- CLI: `superskill mcp install <source> … [--plan <file>] [--rollback]`. `--plan` and `--rollback` are exclusive.
- Transactions use source plugin `mcp:<source>`, so plugin installs do not claim them.

**Algorithm.** Under the guard, for each pending MCP journal:

1. Live hash equals the before-hash → nothing was written; clear the journal.
2. Live hash equals the after-hash → on retry, finish the read-back and ownership; on rollback, let `FilesystemTransaction` restore.
3. Neither → the user edited the file. If our entry still matches what we wrote, retry records ownership, and rollback splices the previous entry back into the live text.
4. Our entry also changed → `conflict`. Keep the journal and backup, print the path and the manual step, and continue with the next file.

Then replan and apply the requested operation to targets without a conflict. Exit non-zero if any target is unresolved.

**Ownership order.** Ownership is written after read-back, so a crash between them leaves an entry without a record. The journal's after-hash or matching entry is the only evidence that may complete that record; matching content without a journal stays external.

**Uninstall.** Recover first, then apply 0186's rules. Report pending remote disconnects separately.

**Anti-patterns.** No whole-file restore over a changed file. No single journal across targets. No automatic deletion of a conflicting journal.

**Dependencies and handoff.** Assumes 0186's splice, ownership and `revision`; recheck the write order when it is done. 0187 receipts and 0188 bundles are not journaled. This is the last G6 task, so its evidence completes the design doc's integrated acceptance.

### Plan

- [ ] 1. (R1) List interruption points: before write, after rename, after read-back, after ownership. Add a test-only way to stop a child process at each.
- [ ] 2. (R1) Write the failing three-target test for retry, rollback and uninstall.
- [ ] 3. (R1) Use one transaction per file in the MCP writer and add `--plan` with revision and path checks.
- [ ] 4. (R1) Implement `recovery.ts` and `--rollback`; confirm backup mode and cleanup.
- [ ] 5. (R1) Run the integrated scenario from the design doc in temporary homes and keep the diffs, exit codes and recovery output as evidence.
- [ ] 6. Update `docs/03_ARCHITECTURE.md` and `docs/04_DESIGN.md`, then run `bun run spur-check` and `bun run build`.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

- Feature: [G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md)
- Decision: `docs/00_ADR.md`, ADR-047
- Design: [MCP configuration portability](../design/mcp-configuration-portability.md)
- Plan: [Implementation plan](../plans/2026-12-29-mcp-configuration-portability.md)

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)

