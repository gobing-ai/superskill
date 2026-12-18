---
schema_version: 1
name: Protect local plugin edits and preserve install choices during update
status: done
template: standard
created_at: 2026-12-17T23:34:30.185Z
updated_at: "2026-12-18T03:57:07.265Z"
feature_id: G5
priority: P1
estimate_hours: 6

dependencies: ["0174"]
done_forced: "false"
done_reason: unforced close
---

## 0175. Protect local plugin edits and preserve install choices during update

### Background

Review reproduced an unchanged-upstream false-current result after editing a local installed rule, followed by overwrite on upstream change. apps/cli/src/commands/update.ts:298 compares upstream only; update.ts:419 reconstructs reinstall without general filter or magent. packages/core/src/operations/install-manifest.ts:51 has two snapshots but no profile.

**Refine corrections (2026-12-17)**

- Upstream source hashes and installed target hashes are different namespaces → compare last installed bytes to planned emitted target bytes, not upstream source bytes (update.ts:298. install-manifest.ts:34–77).
- Marketplace actions currently group by plugin+locator only → profile and scope must be respected per target, with shared-path conflict protection.
- Receipt installedRoot can be home for native project installs → resolve the declared root before calculating drift. never infer all bytes from the project root.

### Requirements

- [x] R1. Compare last installed snapshot, live owned bytes and incoming content. Report local drift, missing owned paths and collisions, preserve non-overlapping local changes, and refuse overlapping writes by default.
- [x] R2. Record original effective artifact filter and magent selection per target and replay them; legacy ambiguous choices require explicit resolution rather than guessing.
- [x] R3. Bind remote apply to the reviewed source identity; reject source drift and avoid replacing unowned rules with the same basename.

### Acceptance Criteria

- [x] AC1 — Local plugin updates preserve operator edits (req: R1, R3)
- [x] AC2 — Plugin updates replay the effective installation profile (req: R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:44:59.895Z

Closed: compare emitted target bytes rather than upstream files. Keep existing status vocabulary and add diagnostics. Legacy ambiguity or unavailable native plan refuses automatic apply.

### Design

Implement in apps/cli/src/commands/update.ts, install.ts and packages/core/src/operations/{update,install-manifest}.ts; reuse 0174's planned output and local commit seam. Keep current UpdateRow.status enum (current/stale/unchecked/legacy/unavailable) and aggregate exit behavior for compatible consumers. Add optional path diagnostics fields localChangedPaths, missingPaths and conflictingPaths on rows; report local drift even with unchanged upstream. For unresolved conflict use unavailable with a reason and never enqueue apply. Treat locally changed but untouched upstream path as preserved, including on update; do not silently claim its bytes equal upstream. Existing bundled channel remains upgrade guidance, but live drift is still reportable. Standalone lock-tracked skills keep their existing mutation contract and are outside this plugin change.

Algorithm per planned owned target path: last installed hash B from receipt, current hash L, planned emitted hash N (missing represented distinctly). If L=B apply N; if N=B preserve L; if L=N no write; otherwise report conflict. For an unowned destination, allow absent or already identical bytes, refuse overwrite of different content. For shared merge/config files treat whole-file divergence conservatively unless ownership of individual entries is already provable. Consider removed upstream paths only when receipt proves ownership; respect existing --prune behavior. Track root for each path; installedRoot:'home' means resolveHomeDir, otherwise scope root, with 0174 mixed-root handling. A missing live file is a local change. Do not adopt local edit as pristine baseline on re-install; preserve the last installed reference hash for preserved paths or explicit drift metadata. Report unchecked when no native planned output can be obtained; require explicit native reinstall rather than unsafe automation. Recheck actual source digest/tree identity and live preimages under 0174's guard immediately before mutation; ref alone is insufficient when source local.

Extend InstallManifestV1 with optional installProfile:{features:MapFeature[], magent:string|null, prune:boolean} recording effective selection (null means no magent, not unspecified). Record per target, retain existing grokBot fields and legacy validation. Group actions only when literal effective profile, scope, source and shared write plan are compatible. For legacy absent profile preserve old behavior only where the original choices are provably unambiguous; otherwise return path-specific guidance to explicitly reinstall. No new force flag or package-manager action. Tests in apps/cli/tests/commands/update.test.ts, install-manifest.test.ts, install-magents-rules.test.ts and actual executeInstall/executeUpdate hermetic round trip. Link 0174 prerequisite and give 0178 compatible resource planning surface.

### Plan

- [x] Pin real local update conflict with unchanged upstream, missing file, nonoverlap, shared basename collision; add filtered and multiple-magent round-trip before changes.
- [x] Implement per-target effective profile serialization and strict legacy-compatible validation; migrate only by explicit safe reinstall.
- [x] Use 0174 plan to compute target B/L/N and report drift/conflicts in existing row envelope, retain unmodified paths and refuse ambiguity.
- [x] Bind apply to source identity and current target preimages; execute compatible targets with their profiles, preserve Bot and skill-lock semantics.
- [x] Run update/install E2E including bundled/native unsupported, global and project roots, retry, legacy and JSON checks; sync docs/04_DESIGN.md.

### Solution

Goal: Protect operator-owned local edits during `superskill update`, replay per-target effective installation profiles (`features`, `magent`, `prune`), refuse ambiguous legacy profiles and unsafe native automation, and bind apply to the reviewed source identity and live preimages (AC1, AC2; R1–R3).

Non-goals: Adding a `--force` overwrite flag, changing standalone lock-tracked skill mutation semantics, or automating external native host (`claude`/`omp`/`grok`) re-installs without planned emitted target output.

Change map:
- `packages/core/src/operations/install-manifest.ts:19-175`, `packages/core/src/operations/install-manifest.ts:389-478`: Add `ALL_MAP_FEATURES`, `InstallProfile`, `SnapshotInputEntry`, `normalizeInstallProfile`, `buildSnapshotFromEntries` (supporting both raw bytes and preserved baseline SHA-256 hashes for shared configs), optional `InstallManifestV1.installProfile`, and strict legacy-compatible manifest validation.
- `packages/core/src/operations/update.ts:7-84`, `packages/core/src/operations/update.ts:198-490`: Extend `UpdateRow` with `localChangedPaths`, `missingPaths`, and `conflictingPaths`; add pure three-way B/L/N `compareTargetSnapshots` (handling unowned `--prune` collisions and classifying locally drifted shared configs with unchanged upstream config as `preserve` before `l === n`) and `formatTargetConflictReason`; update `mergePluginUpdateRows` to merge diagnostic path lists and rank `unchecked` above `current`.
- `apps/cli/src/install-transaction.ts:76-222`: Export `PreservedPathRecord` (optional `pristineBytes` so preserved shared configs retain original baseline hash `B`), `InstallUpdateGuard`, `canonicalRoot`, `resolveRootKindForDir`, and `selectStagedMagents` (handling explicit `magent: null` suppression and exact/prefix precedence).
- `apps/cli/src/update-plan.ts:77-1522`: Add `PruneScope`, read-only target emission planning (`planTargetEmittedFiles`, including Pi `.pi/agent/settings.json` / `.pi/(agent/)?hooks.json` shim cleanup and standalone Hermes surrogate `opencode` rulesync parity across project & global scopes), declared-root live drift inspection (`inspectLiveOwnedDrift` honoring `installedRoot: 'home'`), legacy profile unambiguity resolver (`resolveEffectiveManifestProfile`), and three-way target evaluator (`evaluateTargetUpdate`) including unowned `--prune` victim detection, shared-config baseline-hash preservation, and Superskill-managed `.superskill-stamp.json` timestamp metadata handling.
- `apps/cli/src/commands/install.ts:276-299`, `apps/cli/src/commands/install.ts:355-363`, `apps/cli/src/commands/install.ts:586-667`, `apps/cli/src/commands/install.ts:772-827`, `apps/cli/src/commands/install.ts:1294-1339`, `apps/cli/src/commands/install.ts:1694-1706`, `apps/cli/src/commands/install.ts:1846-1964`, `apps/cli/src/commands/install.ts:2673-2842`, `apps/cli/src/commands/install.ts:3788-4122`: Return remote `commitSha` from `resolveRemoteMarketplace`; record per-target effective `installProfile` (including `grok-bot`), Pi `.pi/agent/settings.json`, and standalone Hermes surrogate `opencode` rulesync outputs in receipts; enforce `updateGuard.expectedSource`, `updateGuard.expectedPreimages`, and `updateGuard.ownedPaths` (`assertUnownedWriteSafety`) under the 0174 mutation guard before writing; preserve untouched-upstream local edits/deletions on disk and retain their original baseline hash `B` in updated receipts via `buildSnapshotFromEntries`.
- `apps/cli/src/commands/update.ts:169-849`, `apps/cli/src/commands/update.ts:1021-1226`, `apps/cli/src/commands/update.ts:1363-1466`: Wire per-target B/L/N evaluation (passing `suppressHermesSurrogateOpencode` only when `opencode` updates alongside `hermes` with identical profile), native `unchecked` reporting with explicit reinstall guidance, `unsafePaths` surfacing as `unavailable` for bundled, native (`claude`/`omp`/`grok`), and `grok-bot` targets (scoping `--targets grok-bot` cleanly), legacy ambiguity refusal, cross-target shared-path & `--prune` conflict protection plus sequential preimage chaining across compatible distinct-profile groups (`buildCompatibleMarketplaceActions`), unmerged exit-code aggregation, and text/JSON diagnostic formatting.
- `docs/04_DESIGN.md:211-230`: Document `installProfile`, `UpdateRow` diagnostic fields, B/L/N three-way conflict handling, native `unchecked` rows, legacy ambiguity refusal, and pre-apply source/preimage binding.
- Tests: `packages/core/tests/operations/install-manifest.test.ts:401-500`, `packages/core/tests/operations/update.test.ts:141-331`, `apps/cli/tests/commands/install-magents-rules.test.ts:343-411`, `apps/cli/tests/commands/install-manifest.test.ts:1774-1893`, `apps/cli/tests/commands/update.test.ts:1963-2820` (including shared-config real operator-key preservation + baseline hash retention and unsafe native/`grok-bot` symlink regressions), `apps/cli/tests/update-plan.test.ts:1-805` (with `30_000` ms timeout on the multi-target planning matrix test, sequential compatible distinct profiles, cross-target `--prune` conflict, Pi extension-bundle v1→v2→v3 apply-mode updates with foreign `.pi/hooks.json`, and standalone `hermes` v1→v2 apply-mode updates in both project and global scopes).

Public-surface CLI probe:
- Command: `bun apps/cli/src/index.ts install probe --marketplace <tmp>/market/.claude-plugin/marketplace.json --targets antigravity-cli --magent beta --no-global` (with `superskill.jsonc` `features: ["skills"]`), followed by editing `.agents/rules/policy.md` and running `bun apps/cli/src/index.ts update probe --check --json --targets antigravity-cli --no-global`, a non-overlapping upstream skill+magent update (`update probe --targets antigravity-cli --no-global`), and an overlapping upstream rule update (`update probe --check --json --targets antigravity-cli --no-global`).
- Observed output:
  - `1.install exit=0 stdout=Always-on descriptions: 9 chars across 1 entries (0 user-invoked excluded) / Installed 'probe' to 1 target(s).`
  - `2.unchanged-drift exit=1 status=stale localChanged=[".agents/rules/policy.md"]`
  - `3.nonoverlap-apply exit=0 skillV2=true rulePreserved=true betaV2=true cmdExcluded=true`
  - `4.overlap-conflict exit=2 status=unavailable conflicting=[".agents/rules/policy.md"] ruleIntact=true`

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.test.ts tests/commands/update.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/operations/install-manifest.test.ts tests/operations/update.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.test.ts tests/commands/update.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/operations/install-manifest.test.ts tests/operations/update.test.ts (PASS) |
| R3 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.test.ts tests/commands/update.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/operations/install-manifest.test.ts tests/operations/update.test.ts (PASS), bunx biome check apps/cli/src/commands/install.ts apps/cli/src/commands/update.ts apps/cli/src/install-transaction.ts apps/cli/src/update-plan.ts apps/cli/tests/commands/install-magents-rules.test.ts apps/cli/tests/commands/install-manifest.test.ts apps/cli/tests/commands/update.test.ts apps/cli/tests/update-plan.test.ts packages/core/src/operations/install-manifest.ts packages/core/src/operations/update.ts packages/core/tests/operations/install-manifest.test.ts packages/core/tests/operations/update.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), bun run test-pre-check (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.test.ts tests/commands/update.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/operations/install-manifest.test.ts tests/operations/update.test.ts (PASS), bunx biome check apps/cli/src/commands/install.ts apps/cli/src/commands/update.ts apps/cli/src/install-transaction.ts apps/cli/src/update-plan.ts apps/cli/tests/commands/install-magents-rules.test.ts apps/cli/tests/commands/install-manifest.test.ts apps/cli/tests/commands/update.test.ts apps/cli/tests/update-plan.test.ts packages/core/src/operations/install-manifest.ts packages/core/src/operations/update.ts packages/core/tests/operations/install-manifest.test.ts packages/core/tests/operations/update.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), bun run test-pre-check (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.test.ts tests/commands/update.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/operations/install-manifest.test.ts tests/operations/update.test.ts (PASS), bunx biome check apps/cli/src/commands/install.ts apps/cli/src/commands/update.ts apps/cli/src/install-transaction.ts apps/cli/src/update-plan.ts apps/cli/tests/commands/install-magents-rules.test.ts apps/cli/tests/commands/install-manifest.test.ts apps/cli/tests/commands/update.test.ts apps/cli/tests/update-plan.test.ts packages/core/src/operations/install-manifest.ts packages/core/src/operations/update.ts packages/core/tests/operations/install-manifest.test.ts packages/core/tests/operations/update.test.ts (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), bun run test-pre-check (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

Verdict: PASS (runId `21c5b038-cd48-48f7-963f-90b3047ed86a`; R1 MET, R2 MET, R3 MET; AC1 MET, AC2 MET). All 6 captured gates (`gate:format-lint:changed`, `gate:rules:pre`, `gate:typecheck:apps/cli`, `gate:typecheck:packages/core`, `gate:test:apps/cli`, `gate:test:packages/core`) passed, and the prior P2 `assertUnownedWriteSafety` parity finding is fixed with regression tests:

- Pi extension-bundle parity: `planTargetEmittedFiles` (`apps/cli/src/update-plan.ts:902-1046`), `executeInstall` (`apps/cli/src/commands/install.ts:1690-1706`), and `planInstallMutations` (`apps/cli/src/install-transaction.ts:459-501`) align on `.pi/agent/settings.json` (shared config `'pi-extensions'`), extension bundles, and `.pi/hooks.json` / `.pi/agent/hooks.json` shim cleanup, verified by apply-mode v1 -> v2 -> v3 tests with foreign `.pi/hooks.json` (`apps/cli/tests/update-plan.test.ts:610-715`).
- Standalone `hermes` parity: `executeInstall` (`apps/cli/src/commands/install.ts:1294-1338`), `planTargetEmittedFiles` (`apps/cli/src/update-plan.ts:858-899`), `planInstallMutations` (`apps/cli/src/install-transaction.ts:412-456`), and `executeUpdate` (`apps/cli/src/commands/update.ts:561-591`) align surrogate `opencode` rulesync outputs across project and global scopes (`suppressHermesSurrogateOpencode` only when `opencode` updates alongside `hermes` with identical profile), verified in `apps/cli/tests/update-plan.test.ts:717-820`.
- R1/R2/R3 and AC1/AC2: Three-way B/L/N comparison (`packages/core/src/operations/update.ts:198-490`, `apps/cli/src/update-plan.ts:1263-1522`), per-target `installProfile` persistence and legacy ambiguity refusal (`packages/core/src/operations/install-manifest.ts:19-175`, `apps/cli/src/commands/install.ts:3874-3910`), source/preimage/unowned-write binding (`apps/cli/src/commands/install.ts:1866-1888`, `apps/cli/src/commands/install.ts:3843-3872`), and `docs/04_DESIGN.md:211-230` sync all pass with zero P1-P3 findings.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T03:16:45.160Z todo → wip (system)
- 2026-12-18T03:57:06.348Z wip → testing (system)
- 2026-12-18T03:57:07.240Z testing → done (system)

