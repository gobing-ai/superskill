---
schema_version: 1
name: Recover partial MCP updates and protect concurrent edits
status: done
template: standard
created_at: 2026-12-29T20:18:16.032Z
updated_at: "2026-12-30T04:33:54.320Z"
feature_id: G6
priority: P1

dependencies: ["0186", "0187", "0188"]
estimate_hours: 8
done_forced: "false"
done_reason: unforced close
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

- [x] R1. Recover interrupted updates without losing user edits. A plan made before a user edit reports `stale-revision` and writes nothing to that target. Retry, rollback and uninstall finish the safe owned writes on other targets, keep user edits everywhere, and print a separate recovery instruction for each unresolved target.

**Out of scope:** changing recovery for skills, hooks or native plugin installs; revoking remote OAuth consent, which is reported but not performed; and locking against editors that ignore Superskill's guard.

**Seam:** `packages/core/src/mcp/recovery.ts`, `packages/core/src/mcp/writers.ts`, `apps/cli/src/commands/mcp.ts`; `packages/core/src/skills-ecosystem/installer.ts` is reused, not modified, unless a failing test requires it.

### Acceptance Criteria

- [x] AC1 — Recover interrupted updates without losing user edits (req: R1)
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

- [x] 1. (R1) List interruption points: before write, after rename, after read-back, after ownership. Add a test-only way to stop a child process at each.
- [x] 2. (R1) Write the failing three-target test for retry, rollback and uninstall.
- [x] 3. (R1) Use one transaction per file in the MCP writer and add `--plan` with revision and path checks.
- [x] 4. (R1) Implement `recovery.ts` and `--rollback`; confirm backup mode and cleanup.
- [x] 5. (R1) Run the integrated scenario from the design doc in temporary homes and keep the diffs, exit codes and recovery output as evidence.
- [x] 6. Update `docs/03_ARCHITECTURE.md` and `docs/04_DESIGN.md`, then run `bun run spur-check` and `bun run build`.

### Solution

Goal: recover interrupted MCP updates without losing user edits, and protect concurrent edits through a per-file journal bound to the resolved path and original revision. Non-goals: changing recovery for skills, hooks or native plugin installs; revoking remote OAuth consent; locking against editors that ignore Superskill's guard. Addresses R1 (AC1).

| File | Change |
| --- | --- |
| `packages/core/src/mcp/recovery.ts:42-70` | Pending ownership intent (`McpPendingOwnership`) stored at `<scopeRoot>/.superskill/mcp/pending.json` with owners, definition/rendered digests, format, container and journal run id |
| `packages/core/src/mcp/recovery.ts:98-135` | `addMcpPending`/`removeMcpPending`/read helpers for the pending document |
| `packages/core/src/mcp/recovery.ts:237-340` | `recoverMcpTransactions({ scopeRoot }, 'retry' \| 'rollback')`: scans MCP journals (`source.plugin` prefixed `mcp:`), compares live hash and live entry digest with the journal/pending intent, completes ownership on retry, restores the backup or splices the previous entry back on rollback, keeps the journal and returns a per-target `instruction` on conflict; a conflict on one file never stops the next file |
| `packages/core/src/mcp/install.ts:221-311` | `prepareFileJournal` / `commitFileJournal` / `abortFileJournal` / `planDrift` / `recoveryBlocked`: one `FilesystemTransaction` journal per config file (source `mcp:<source>`), pending intent before the mutation, backups chmod 0700/0600, ownership written after read-back then committed, rollback on error, plan revision/path drift → `stale-revision` only for targets that would be written |
| `packages/core/src/mcp/install.ts:330-520` | `installMcpSource` recovers pending journals before planning, skips unresolved targets with their instruction, journals every matrix write and the dsh patch write; `uninstallMcpSource` recovers first, re-reads ownership, then applies 0186 rules |
| `packages/core/src/mcp/writers.ts:317-345` | TOML entry spans stop at the entry's last key, so a trailing user comment after the block survives removal/rollback |
| `packages/core/src/index.ts:25-32` | Re-export `mcp/recovery` from the core barrel |
| `apps/cli/src/commands/mcp.ts:252-380` | `readMcpPlanFile`, `runMcpRollbackAction`, `--plan`/`--rollback` handling (mutually exclusive; rollback install-only), `SUPERSKILL_MCP_TEST_INTERRUPT` kill point, exit 2 when any outcome or recovery is unresolved |
| `apps/cli/src/commands/mcp.ts:694-696` | `mcp install`/`uninstall` flag surface (`--plan <file>`, `--rollback`) |
| `packages/core/tests/mcp/recovery.test.ts:1-277` | Core recovery: retry completes ownership from the pending digest and clears the journal, rollback splices the previous TOML entry while keeping an edit made elsewhere, conflict keeps the journal, unresolved file does not block the next, uninstall after retry removes only the owned entry |
| `apps/cli/tests/commands/mcp-recovery.test.ts:1-291` | AC1 through the real CLI with a `SIGKILL`-ed child at the after-write point: retry exits 2 with `stale-revision` for the edited target and a target-specific instruction while safe writes converge, second retry writes nothing, rollback restores bytes, conflict rollback retains the journal, uninstall converges and keeps user edits |
| `docs/03_ARCHITECTURE.md:273` | Document the MCP recovery seam and per-file journal |
| `docs/04_DESIGN.md:412-414` | Document `--plan`, `--rollback` and the journal/recovery contract |

Checks run (narrow, inside the execution tree):
- `(cd packages/core && bun test tests/mcp)` → 59 pass, 0 fail.
- `(cd apps/cli && bun test tests/commands/mcp.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp-recovery.test.ts)` → 22 pass, 0 fail.
- `(cd apps/cli && bun test tests/commands/install.integration.test.ts tests/commands/install-grok-bot.test.ts tests/commands/update-plan.test.ts)` → 76 pass, 0 fail.
- Core + CLI typecheck exit 0.
- CLI probe in temporary homes: killed child (`SIGKILL` at after-write) → retry exits 2 with codex `converged`/`unchanged`, pi `stale-revision` instruction, opencode `add`; second retry `writtenFiles: []`; rollback exits 0 with bytes restored and no pending/journal left (backup dir mode 0700); conflict rollback exits 2 and retains the journal; artifact `.spur/run/0189-mcp-recovery-evidence.json`.

Plan step 6: the full `bun run spur-check` and `bun run build` run in the pipeline's `gate` state, not inside implement.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

- Feature: [G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md)
- Decision: `docs/00_ADR.md`, ADR-047
- Design: [MCP configuration portability](../design/mcp-configuration-portability.md)
- Plan: [Implementation plan](../plans/2026-12-29-mcp-configuration-portability.md)

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)
- 2026-12-30T04:31:11.063Z todo → wip (system)
- 2026-12-30T04:33:53.009Z wip → testing (system)
- 2026-12-30T04:33:54.314Z testing → done (system)

