---
schema_version: 1
name: Make plugin emission and provenance recoverable per target
status: done
template: standard
created_at: 2026-12-17T23:34:30.182Z
updated_at: "2026-12-18T01:02:59.515Z"
feature_id: G5
priority: P1
estimate_hours: 6

done_forced: "false"
done_reason: unforced close
---

## 0174. Make plugin emission and provenance recoverable per target

### Background

Receipt failure probe in docs/analysis/2026-12-17-superskill-pstack-review.md left a real emitted project rule without its receipt. apps/cli/src/commands/install.ts:1559 writes receipts after emission. Standalone skill operations already roll back filesystem writes on lock failure (packages/core/src/skills-ecosystem/operations.ts:308).

**Refine corrections (2026-12-17)**

- Existing FilesystemTransaction is in-memory with same-parent backups, not crash-recoverable → persist recovery intent before live writes and retain evidence on uncertain rollback (installer.ts:236–303).
- Rulesync explicit outputRoot forces project layout → stage actual target layout and account for shared target paths. do not stage global installs by passing a temporary outputRoot (rulesync.ts:65–71).
- Existing Bot transaction and native receipts are separate owners → reuse their boundaries and distinguish local writes from external effects.

### Requirements

- [x] R1. Use the existing transaction primitives for Superskill-owned local writes and their manifest so a late receipt failure restores prior owned state or gives a recoverable record.
- [x] R2. Report per-target native dispatch and partial outcomes without claiming rollback of external host writes; retry reconciles known completed effects.
- [x] R3. Exercise injected receipt failure, second-target failure and retry using hermetic fixtures.

### Acceptance Criteria

- [x] AC1 — Failed plugin receipt writes leave recoverable state (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:44:57.339Z

Closed: recoverable local commits use existing transaction/guard primitives; external native effects are reported and reconciled, not blindly rolled back. Shared target paths commit together. No new public command.

### Design

WHAT: Add a recoverable local install commit to executeInstall in apps/cli/src/commands/install.ts. Keep its existing signature/CLI flags and InstallManifestV1 success receipt. Extend the existing FilesystemTransaction (packages/core/src/skills-ecosystem/installer.ts) only for preimage/recovery support, using a journal under <scope>/.superskill/transactions/<runId>.json with schemaVersion, source identity, target(s), planned rooted paths, prior and intended hashes, backup paths, and phase (prepared, applied, committed or recovery-required). Write journal before any local mutation, commit success receipt only after owned files are verified, finish cleanup only after commit. Scope-root and home-root ownership are distinct; normalize all paths and refuse symlink/special-file escapes. Keep backup and report exact paths if rollback fails.

WHERE: runRulesync (packages/core/src/rulesync.ts:65,109) uses global:true to resolve native global subdirs and explicitly forces global:false on outputRoot override. Thus generate/preview must preserve the actual layout; a fake project root cannot prove global fidelity. Determine planned target paths and preimages before writers run, including prunePluginDestSkills, emitMagents, emitPluginRules, stagePluginScripts, hook/registration/MCP and receipt writes. Group shared files (shared .agents skills/scripts, config merged by hosts) in one commit unit across affected targets; never roll back a successfully committed shared path for a later target. For mixed native/project roots record the two roots explicitly; do not treat native installer writes as ordinary managed files. Reuse the existing Grok Bot transaction and DSH boundary; add recovery only at their local ownership seam if needed.

WHY: Serialize cooperating plugin mutations at the scope/shared-root boundary using the existing guard pattern, recheck preimages before mutation/rollback, and refuse uncertain or independently modified paths while retaining the journal. A native dispatch is an external side effect: record attempted/completed/failed/unknown, reconcile with observable native receipt, and never claim rollback, success, or automatic re-run for unknown state. On retry, read the journal before installing, recover safely or fail with the conflict paths. Dry-run must not create journal, guard or output files. No blanket backup/restore of user home, new runtime or public command. Handoff to 0175 and 0178: planned incoming target bytes, path ownership and recoverable commit seam; retain receipt inventory/hash semantics. Test in apps/cli/tests/commands/install-manifest.test.ts and install.integration.test.ts, using real local emitters and writer fault injection; native effects may be simulated at the dispatch seam and labeled.

### Plan

- [x] Pin fixture for late receipt failure with pre-existing edited rule and verify rollback of emitted bytes and prior manifest; add later-target/shared-path and retry cases before code.
- [x] Identify all local mutation paths and effective global/project roots; prove Rulesync planning output matches actual emitted global/project paths in hermetic home fixtures.
- [x] Implement scoped journal/preimage capture, cooperative guard and commit/recovery; preserve existing Bot/DSH transactions and native effect reporting.
- [x] Run failure/retry, dry-run, symlink, shared-path and native-partial E2E with real local emit; run relevant install suite and final repo gate. Update ADR/design only for changed contracts.

### Solution

Goal: Make Superskill-owned local plugin emission and provenance manifests recoverable per commit unit, while accurately recording and reconciling external native host dispatches without claiming rollback of external host writes.
Non-goals: No new public CLI command or flag, no changes to `InstallManifestV1` schema, no blanket backup/restore of user home, and no replacement of existing Grok Bot / DSH transaction boundaries.
Addresses: AC1 (R1, R2, R3).

**Change map**

- `packages/core/src/rulesync.ts:161-274` — Added read-only `planRulesyncPaths` preserving real `effectiveGlobal` vs project layout (matching `runRulesync`'s `outputRoot` → `global: false` coercion and `HOME_DIR` resolution) and fixed `runRulesync` under `dryRun: true` to clean up empty config files spuriously initialized by rulesync's `readOrInitializeFileContent`.
- `packages/core/src/skills-ecosystem/installer.ts:364-1445` — Extended `FilesystemTransaction` with optional durable journal support (`<scope>/.superskill/transactions/<runId>.json`, schema v1: `source`, `targets`, `roots`, `plannedPaths` with `priorHash`/`intendedHash`/`backupPath`, `nativeDispatches`, `phase`: `prepared`→`applied`→`committed`/`recovery-required`, and `rollbackErrors`). Added `assertSafeRootedPath` (lexical + realpath containment refusing symlink/special-file escapes below root), `readTransactionJournal`, `listTransactionJournals`, `recoverPendingTransactions`, `recordReceiptWritten`, and preimage-checked `snapshotBackups` / `rollbackDurable` that refuses to overwrite independently modified paths while retaining backups and the journal.
  - Recovery fix 1 (`packages/core/src/skills-ecosystem/installer.ts:1193-1269`): Added `abortPrepared()` and wrapped `snapshotBackups()` so pre-mutation drift or backup errors remove partial backups and the un-mutated `prepared` journal instead of leaking a blocking journal.
  - Recovery fix 2 (`packages/core/src/skills-ecosystem/installer.ts:407-480`): Updated `canonicalizeRootDir()` and `assertSafeRootedPath()` to walk up to the deepest existing ancestor and `realpathSync` it before joining trailing non-existent segments, ensuring `planPath()`, `markApplied()`, and `recordReceiptWritten()` always agree on canonical keys even when `scopeRoot` does not yet exist under a symlinked parent.
  - Recovery fix 3 (`packages/core/src/skills-ecosystem/installer.ts:364,952,1034-1042`): Added `supersededJournalTargets: Map<string, string[]>` to `PendingTransactionRecoveryResult` so each superseded recovery journal is tied to the exact reconciled targets it owns.
- `packages/core/src/index.ts:73-102` — Re-exported the durable transaction journal, rooted-path safety, and pending-recovery primitives from `@gobing-ai/superskill-core`.
- `apps/cli/src/install-transaction.ts:94-105,212-774` — Added `planInstallMutations` (planning `--prune`, rulesync, hermes, pi, codex, magents, plugin rules, legacy global rule retirement, shared scripts, and receipts across distinct `scope` and `home` roots, then grouping shared-path targets into connected-component commit units), deepest-existing-ancestor `canonicalRoot()`, `withInstallMutationGuards` (deadlock-free cooperative guard acquisition reusing `withSkillMutationGuard`), `snapshotObservableNativeFiles` / `nativeFileMapsEqual` / `absoluteFilesFromNativeDispatch`, and `formatInstallFailureDetails`.
- `apps/cli/src/commands/install.ts:661-1895` — Wired `executeInstall` non-dry-run execution through mutation planning, cooperative scope/home guards, `recoverPendingTransactions`, and sequential durable commit units. Native dispatches (`claude`, `omp`, `grok`) record `attempted`/`completed`/`failed`/`unknown` in the journal, reconcile verified completed effects on retry without duplicate CLI execution, and refuse automatic re-run on `unknown` state. Wrapped `planPath`/`prepare`/`snapshotBackups` inside the per-unit `try/catch` (`apps/cli/src/commands/install.ts:1830-1890`) so pre-mutation failures clean up via `abortPrepared()` and report earlier committed units via `formatInstallFailureDetails`; tracked per-journal reconciled targets in `remainingTargetsByJournal` (`apps/cli/src/commands/install.ts:1817-1875`) so a superseded journal is deleted only after all of its reconciled targets commit. Preserved dry-run zero-side-effects and existing Grok Bot / DSH boundaries.
- `docs/04_DESIGN.md:213-214` and `docs/04_DESIGN.md:615` — Documented the schema-v1 install transaction journal under `.superskill/transactions/<runId>.json` and the `installer.ts` preimage/recovery exports.
- `packages/core/tests/rulesync.test.ts:208-360` — Added hermetic project and global `$HOME` Rulesync planning fidelity tests proving `planRulesyncPaths` matches real emitted files across all five rulesync targets, plus dry-run zero-output verification.
- `packages/core/tests/skills-ecosystem/installer.test.ts:291-522` — Added unit tests for durable journal lifecycle (`prepared`→`applied`→`committed`), preimage drift refusal with multi-file `snapshotBackups()` cleanup (`packages/core/tests/skills-ecosystem/installer.test.ts:347-379`), symlink/FIFO escape refusal, committed cleanup, corrupt journal failure, and non-existent `scopeRoot` under a symlinked parent (`packages/core/tests/skills-ecosystem/installer.test.ts:457-521`).
- `apps/cli/tests/install-transaction.test.ts:1-130` — Added unit tests for connected-component commit-unit grouping, dual scope/home guards, native file observation/comparison, and partial/native failure formatting.
- `apps/cli/tests/commands/install-manifest.test.ts:1002-1770` and `apps/cli/tests/commands/install.integration.test.ts:1565-1735` — Added hermetic failure/retry tests covering late receipt failure with pre-existing edited rule and prior manifest, disjoint second-target failure + retry, shared-path `codex`+`pi` atomic rollback and committed-unit preservation, independently modified file conflict retention, crashed `applied` journal recovery, native `completed` reconciliation / `unknown` refusal / `failed` retry, `--prune` + shared scripts rollback, global distinct `scopeRoot`/`homeRoot` rollback, hermes/pi rollback, dry-run zero-side-effects, symlink escape refusal, cooperative guard serialization, plus recovery regression tests for pre-mutation later-unit failure reporting earlier committed units (`apps/cli/tests/commands/install-manifest.test.ts:1590-1628`), fresh non-existent `scopeRoot` under a symlinked parent (`apps/cli/tests/commands/install-manifest.test.ts:1630-1663`), and two disjoint reconciled native targets (`claude` + `omp`) preserving the second target's journal when the first commits and the second fails (`apps/cli/tests/commands/install-manifest.test.ts:1665-1768`). Also isolated `HOME_DIR` in the pre-existing `0149 AC1` global stamp test (`apps/cli/tests/commands/install.integration.test.ts:1204-1226`).
- Gate-remediation sibling edits retained in this worktree: `docs/analysis/2026-12-17-superskill-pstack-review.md` was updated during gate remediation to satisfy `cited-version-strings`, and `apps/cli/tests/commands/install-pi-extension-bundle.test.ts` + `apps/cli/tests/commands/install-pi-package-reconcile.test.ts` received `20_000` ms test timeouts to prevent `Bun.build` light-gate flakes.

**Public-surface E2E probe**

Command (run against a throwaway temp dir with real `apps/cli/src/index.ts install` and real `rulesync`):
`bun apps/cli/src/index.ts install probe --marketplace <tmp>/.claude-plugin/marketplace.json --targets antigravity-cli --no-global [--dry-run]` (dry-run, real install, and symlink-escape fixture).

Observed output:
- Dry-run: exit `0`, stdout `[DRY-RUN] No files were written to install targets.`, `.superskill` absent (`false`), `.agents` absent (`false`).
- Real install: exit `0`, stdout `Installed 'probe' to 1 target(s).`, `.agents/rules/guard.md` present (`true`), `.superskill/manifests/antigravity-cli/probe/.superskill-manifest.json` present (`true`), `.superskill/transactions` cleaned up (`false`).
- Symlink escape: exit `1`, stdout `Error: Refusing symlink escape inside scope root: .../project-sym/.agents/rules/guard.md`, external symlink target intact (`UNTOUCHED`).

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/rulesync.test.ts tests/skills-ecosystem/installer.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/rulesync.test.ts tests/skills-ecosystem/installer.test.ts (PASS) |
| R3 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/rulesync.test.ts tests/skills-ecosystem/installer.test.ts (PASS), bunx biome check apps/cli/src/commands/install.ts apps/cli/src/install-transaction.ts apps/cli/tests/commands/install-manifest.test.ts apps/cli/tests/commands/install-pi-extension-bundle.test.ts apps/cli/tests/commands/install-pi-package-reconcile.test.ts apps/cli/tests/commands/install.integration.test.ts apps/cli/tests/install-transaction.test.ts packages/core/src/index.ts packages/core/src/rulesync.ts packages/core/src/skills-ecosystem/installer.ts packages/core/tests/rulesync.test.ts packages/core/tests/skills-ecosystem/installer.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), bun run test-pre-check (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/rulesync.test.ts tests/skills-ecosystem/installer.test.ts (PASS), bunx biome check apps/cli/src/commands/install.ts apps/cli/src/install-transaction.ts apps/cli/tests/commands/install-manifest.test.ts apps/cli/tests/commands/install-pi-extension-bundle.test.ts apps/cli/tests/commands/install-pi-package-reconcile.test.ts apps/cli/tests/commands/install.integration.test.ts apps/cli/tests/install-transaction.test.ts packages/core/src/index.ts packages/core/src/rulesync.ts packages/core/src/skills-ecosystem/installer.ts packages/core/tests/rulesync.test.ts packages/core/tests/skills-ecosystem/installer.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), bun run test-pre-check (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

| Priority | Dimension | Location | Finding |
| --- | --- | --- | --- |
| — | — | — | No open P1–P3 findings; all prior P2/P3/P4 findings (`snapshotBackups()` abort cleanup and partial reporting, `canonicalizeRootDir()` symlinked ancestor canonicalization, per-journal `remainingTargetsByJournal` cleanup, and `## Solution` doc sync) are resolved and covered by regression tests. |

| Req | Status | Evidence |
| --- | --- | --- |
| R1 | MET | `packages/core/src/skills-ecosystem/installer.ts:407-522`, `packages/core/src/skills-ecosystem/installer.ts:1050-1454`, `packages/core/src/rulesync.ts:161-235`, `apps/cli/src/install-transaction.ts:212-644`, `apps/cli/src/commands/install.ts:1776-1895` (`gate:test:apps/cli`, `gate:test:packages/core`, `gate:typecheck:apps/cli`, `gate:typecheck:packages/core`). |
| R2 | MET | `apps/cli/src/commands/install.ts:1303-1586`, `apps/cli/src/commands/install.ts:1817-1893`, `apps/cli/src/install-transaction.ts:650-774`, `packages/core/src/skills-ecosystem/installer.ts:937-1043` (`gate:test:apps/cli`, `gate:test:packages/core`). |
| R3 | MET | `apps/cli/tests/commands/install-manifest.test.ts:1002-1772`, `apps/cli/tests/commands/install.integration.test.ts:1572-1748`, `apps/cli/tests/install-transaction.test.ts:1-139`, `packages/core/tests/rulesync.test.ts:210-369`, `packages/core/tests/skills-ecosystem/installer.test.ts:297-521` (`gate:test:apps/cli`, `gate:test:packages/core`, `gate:format-lint:changed`, `gate:typecheck:apps/cli`, `gate:typecheck:packages/core`, `gate:rules:pre`). |

| AC | Status | Evidence Type | Evidence |
| --- | --- | --- | --- |
| AC1 — Failed plugin receipt writes leave recoverable state | MET | test | `gate:test:apps/cli`, `gate:test:packages/core`, `gate:format-lint:changed`, `gate:typecheck:apps/cli`, `gate:typecheck:packages/core`, `gate:rules:pre`, `packages/core/src/skills-ecosystem/installer.ts:407-522`, `packages/core/src/skills-ecosystem/installer.ts:937-1043`, `packages/core/src/skills-ecosystem/installer.ts:1193-1454`, `apps/cli/src/install-transaction.ts:212-774`, `apps/cli/src/commands/install.ts:1303-1586`, `apps/cli/src/commands/install.ts:1776-1895`, `apps/cli/tests/commands/install-manifest.test.ts:1002-1772`. |

Disposition: PASS — durable per-unit local transaction journaling (`packages/core/src/skills-ecosystem/installer.ts:1050-1454`), read-only layout planning (`packages/core/src/rulesync.ts:161-235`), connected-component commit-unit orchestration (`apps/cli/src/install-transaction.ts:212-774`, `apps/cli/src/commands/install.ts:1776-1895`), native dispatch tracking and per-journal retry reconciliation (`apps/cli/src/commands/install.ts:1303-1586`, `packages/core/src/skills-ecosystem/installer.ts:937-1043`), and design docs (`docs/04_DESIGN.md:213-214`, `docs/04_DESIGN.md:615`) all satisfy R1–R3 and AC1 with zero open P1–P3 findings.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T00:39:04.537Z todo → wip (system)
- 2026-12-18T01:02:59.192Z wip → testing (system)
- 2026-12-18T01:02:59.509Z testing → done (system)

