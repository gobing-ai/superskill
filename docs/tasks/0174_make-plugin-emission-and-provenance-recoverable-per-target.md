---
schema_version: 1
name: Make plugin emission and provenance recoverable per target
status: todo
template: standard
created_at: 2026-12-17T23:34:30.182Z
updated_at: "2026-12-17T23:44:57.340Z"
feature_id: G5
priority: P1
estimate_hours: 6

---

## 0174. Make plugin emission and provenance recoverable per target

### Background

Receipt failure probe in docs/analysis/2026-12-17-superskill-pstack-review.md left a real emitted project rule without its receipt. apps/cli/src/commands/install.ts:1559 writes receipts after emission. Standalone skill operations already roll back filesystem writes on lock failure (packages/core/src/skills-ecosystem/operations.ts:308).

**Refine corrections (2026-12-17)**

- Existing FilesystemTransaction is in-memory with same-parent backups, not crash-recoverable → persist recovery intent before live writes and retain evidence on uncertain rollback (installer.ts:236–303).
- Rulesync explicit outputRoot forces project layout → stage actual target layout and account for shared target paths. do not stage global installs by passing a temporary outputRoot (rulesync.ts:65–71).
- Existing Bot transaction and native receipts are separate owners → reuse their boundaries and distinguish local writes from external effects.

### Requirements

- [ ] R1. Use the existing transaction primitives for Superskill-owned local writes and their manifest so a late receipt failure restores prior owned state or gives a recoverable record.
- [ ] R2. Report per-target native dispatch and partial outcomes without claiming rollback of external host writes; retry reconciles known completed effects.
- [ ] R3. Exercise injected receipt failure, second-target failure and retry using hermetic fixtures.

### Acceptance Criteria

- [ ] AC1 — Failed plugin receipt writes leave recoverable state (req: R1, R2, R3)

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

- [ ] Pin fixture for late receipt failure with pre-existing edited rule and verify rollback of emitted bytes and prior manifest; add later-target/shared-path and retry cases before code.
- [ ] Identify all local mutation paths and effective global/project roots; prove Rulesync planning output matches actual emitted global/project paths in hermetic home fixtures.
- [ ] Implement scoped journal/preimage capture, cooperative guard and commit/recovery; preserve existing Bot/DSH transactions and native effect reporting.
- [ ] Run failure/retry, dry-run, symlink, shared-path and native-partial E2E with real local emit; run relevant install suite and final repo gate. Update ADR/design only for changed contracts.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
