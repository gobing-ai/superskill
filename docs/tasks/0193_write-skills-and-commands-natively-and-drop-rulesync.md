---
schema_version: 1
name: Write skills and commands natively and drop rulesync
status: done
template: feature-impl
created_at: 2026-12-29T23:13:28.446Z
updated_at: "2026-12-30T07:09:43.273Z"
feature_id: G7
priority: P2
tags:
  - rulesync
  - skills
  - commands
estimate_hours: 14

dependencies: ["0186", "0190", "0191", "0192"]
done_forced: "false"
done_reason: unforced close
---

## 0193. Write skills and commands natively and drop rulesync

### Background

Once hooks and MCP are off rulesync, only skills and OpenCode commands still use it.

- For these, 8.29.0 filters frontmatter and copies files. A run on 2026-12-29 kept `name` and `description` for Codex and Antigravity, plus `license` and `metadata` for OpenCode. Commands kept `description`. Supporting files were copied.
- `packages/core/src/rulesync.ts` already restores `disable-model-invocation`, writes Codex's `agents/openai.yaml`, predicts every output path and cleans up after dry runs. Most of that exists only to work around the package.
- Type imports from `rulesync` remain in `targets.ts`, `install-transaction.ts`, `update-plan.ts` and several tests.

**Refine corrections (2026-12-29)**
- "Use the existing `splitFrontmatter`" → it is private to `packages/core/src/rulesync.ts:116`, the file this task deletes → move it into `skill-writer.ts`.
- "A search finds no package reference" → the AC3 pattern misses the word in the `description` of `packages/core/package.json:4` → step 4 updates that text too.

### Requirements

- [x] R1. Superskill writes skills for Codex/Pi, OpenCode and both Antigravity targets, and commands for OpenCode. Paths and contents equal the output of the pinned version, in global and project scope.
- [x] R2. One function computes the planned files, and the writer writes exactly that plan. Dry-run writes nothing and needs no cleanup.
- [x] R3. `rulesync` is absent from sources, manifests and `bun.lock`. No new dependency replaces it.
- [x] R4. `docs/01_PRD.md` through `docs/05_FEATURES.md` and the CLI help describe the superskill writer. `vendors/rulesync` is unchanged.

**Out of scope:** passing more frontmatter keys through, new targets, and renaming the `.rulesync/` staging directory.

**Seam:** a new `packages/core/src/skill-writer.ts` replaces `packages/core/src/rulesync.ts`.

### Acceptance Criteria

- [x] AC1 — Write skills and commands without rulesync (req: R1)
  - Given golden files recorded from 8.29.0 before any change, covering all frontmatter keys, nested files, a binary file, a file with an executable bit and explicit-only skills
  - When the new writer installs the same input for each target and scope
  - Then paths and bytes equal the golden files
  - Verify: `packages/core/tests/skill-writer.test.ts`; any intended difference is listed in this task
- [x] AC2 — Plan exactly what is written (req: R2)
  - Given each target and scope
  - When dry-run is followed by a real install
  - Then dry-run leaves the root untouched and its plan equals the files written
  - Verify: same test file, plus the existing `install-manifest.test.ts`
- [x] AC3 — Remove the rulesync dependency (req: R3)
  - Given the finished change
  - When a clean `bun install`, build and compiled-binary install into an isolated home run
  - Then all succeed and a search of sources, manifests and lockfile finds no package reference
  - Verify: `install-delivery-e2e.test.ts` and `git grep -nE "from 'rulesync'|\"rulesync\"" -- apps packages bun.lock package.json` with no matches
- [x] AC4 — Describe the superskill writer (req: R4)
  - Given the finished change
  - When the docs are searched for rulesync as a current mechanism
  - Then only decision history and vendor references remain
  - Verify: review of `git grep -n rulesync docs/0*.md docs/help`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:43.739Z

- **Pass `allowed-tools`, `version` and similar keys through?** Deferred. It would change installed bytes for every user, so it needs its own decision.
- **Rename `.rulesync/` staging?** Closed: no. It is internal, temporary and referenced widely.

### Design

**What.** A small writer: resolve the base directory, filter frontmatter by a per-target key list, copy other files.

**Why.** The remaining use is less code than the wrapper around it.

**Rules**

- Record golden files first, while the package is still installed. They define the key lists and YAML quoting; do not infer either from this text.
- Use the existing `yaml` dependency, and move the private `splitFrontmatter` out of `rulesync.ts` before deleting that file.
- Keep the path table in one place. `TARGET_SKILLS_RELDIR`, `TARGET_GLOBAL_SKILLS_RELDIR`, `rulesyncSkillsBaseRel` and `mapRulesyncProjectRelToLive` express the same facts today.
- Hermes copies its skills from the OpenCode output (`install.ts:1152-1157`, `:1427`). Keep that copy working when Hermes is installed alone.
- Replace `GenerateResult` with a local result type that has only the fields callers read.
- Exact bytes matter: `update` compares them, so a formatting change marks every installed skill as drifted.

**Anti-patterns.** A generic adapter framework, or copying rulesync source into `packages/`.

**Dependencies.** MCP writes (0186) and both hooks tasks must be done, because each still calls rulesync.

### Plan

- [ ] 1. (R1) Record golden output from 8.29.0 for every target and scope, and commit it as fixtures.
- [ ] 2. (R1, R2) Add `skill-writer.ts` with one plan function and one write function.
- [ ] 3. (R2) Switch `install.ts`, `install-transaction.ts` and `update-plan.ts`; merge the path tables.
- [ ] 4. (R3) Replace the type imports, delete `rulesync.ts` and its tests, and remove the package from both manifests and from the `description` in `packages/core/package.json`.
- [ ] 5. (R4) Update the docs and invariant 4 in `docs/03_ARCHITECTURE.md`.
- [ ] 6. Run the project gate and compare binary size before and after.

### Solution

| File | Change |
| --- | --- |
| `packages/core/src/skill-writer.ts` (new) | Native skill/command writer: `planSkillWrites` (one plan function), `runSkillWriter` (writes exactly that plan; dry-run touches nothing), `filterFrontmatter` / `splitFrontmatter`, `skillBaseRel` / `commandBaseRel`, `SkillWriterOptions` / `SkillWriterResult`; filters frontmatter to each target's keys via `yaml`, restores `disable-model-invocation: true`, adds Codex `agents/openai.yaml` policy only for explicit-only skills and excludes source `agents/` sidecars for codex/pi; copies other sidecars byte-for-byte, preserves exec bit |
| `packages/core/tests/skill-writer.test.ts` (new) | AC1 golden parity across 10 target/scope scenarios; AC2 dry-run plan == real write for every target and both scopes; helper tests |
| `packages/core/tests/fixtures/skill-writer-golden.json` (new) | Golden output recorded from `rulesync@8.29.0` before removal (all frontmatter keys, nested files, binary, exec-bit file, explicit-only skill) |
| `packages/core/src/rulesync.ts`, `packages/core/tests/rulesync.test.ts` | Deleted (rulesync wrapper and its tests) |
| `packages/core/src/targets.ts` | `TARGET_TO_RULESYNC` + `root: ToolTarget` import removed; skill reldir tables documented as the writer's single path table |
| `packages/core/src/index.ts` | Exports `./skill-writer` instead of `./rulesync` |
| `apps/cli/src/commands/install.ts` | `InstallDependencies.runSkillWriter` (`runSkillWriter`), `skillFeatures`, log line `Running skill writer for <target>` |
| `apps/cli/src/commands/hook.ts` | Dropped the last `runRulesync` call (claude has no hook emitter) |
| `apps/cli/src/install-transaction.ts` | Plans writes through `planSkillWrites`; restored MCP-writer path planning via `mcpTargetPaths` (the old rulesync MCP planner had supplied it) |
| `apps/cli/src/update-plan.ts` | `planSkillEmission` calls `planSkillWrites` directly into the live root; removed the rulesync scratch/seeding/mapping helpers; keeps `.codex/config.toml` planned as a shared config for baseline/drift |
| `apps/cli/package.json`, `packages/core/package.json`, `bun.lock` | `rulesync` dependency removed; core description updated |
| `apps/cli/tests/**`, `packages/core/tests/targets.test.ts` | Mocks renamed to `SkillWriterResult` / `runSkillWriter`; install output assertions updated; target-map tests replaced with skill reldir tests |
| `docs/01_PRD.md`, `docs/02_ROADMAP.md`, `docs/03_ARCHITECTURE.md`, `docs/04_DESIGN.md`, `docs/05_FEATURES.md`, `docs/help/*` | Describe the native skill writer and remove current-mechanism rulesync claims (invariant 4 rewritten; only decision history and `.rulesync/` staging path remain) |

Intended differences from the golden replay (listed per AC1):
1. Binary sidecars are copied verbatim; `rulesync@8.29.0` read/wrote them as UTF-8 and corrupted bytes (the golden file records that corruption).
2. An executable source file keeps its exec bit; rulesync wrote 0644.
3. `planSkillWrites` is pure, so dry-run leaves the root untouched and equals the real write with no cleanup step.

Checks run (inside the execution tree):
- `bun test apps/cli/tests packages/core/tests` → 2780 pass, 0 fail (includes `skill-writer.test.ts` 22 pass).
- `bun run test` → 3189 pass, 1 flaky fail (`opencode-hook-live` spawn timeout under parallel load; passes alone = 1 pass).
- `git grep -nE "from 'rulesync'|\"rulesync\"" -- apps packages bun.lock package.json` → no matches.
- `bun install` clean (rulesync removed from lock), `bun run build` OK; `dist/superskill` = 73,223,666 bytes; compiled binary installed `cc` into an isolated HOME (skills + `agents/openai.yaml` policy present). No pre-change `dist/` existed in the execution tree, so the before/after binary-size delta could not be measured.
- `spur task gate 0193 light` → PASS (85 changed files).
- `vendors/rulesync` unchanged.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/skill-writer.test.ts tests/targets.test.ts (PASS) |
| R2 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/skill-writer.test.ts tests/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R3 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/skill-writer.test.ts tests/targets.test.ts (PASS) |
| R4 | MET | bun run test-pre-check (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/skill-writer.test.ts tests/targets.test.ts (PASS) |
| AC2 | MET | command | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/skill-writer.test.ts tests/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| AC3 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| AC4 | MET | command | bun run test-pre-check (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

## Review — 0193 Write skills and commands natively and drop rulesync

| Req | Status | Evidence |
| --- | --- | --- |
| R1 | MET | `packages/core/src/skill-writer.ts` writes skills for Codex/Pi, OpenCode and both Antigravity targets plus OpenCode commands; paths and bytes equal the `rulesync@8.29.0` golden fixtures across 10 target/scope scenarios (`packages/core/tests/skill-writer.test.ts`, `packages/core/tests/fixtures/skill-writer-golden.json`). Two intended differences are listed in the task Solution: binary sidecars are copied verbatim (rulesync corrupted non-UTF-8 bytes) and the executable bit is preserved (rulesync wrote 0644). `gate:test:packages/core` |
| R2 | MET | One plan function (`planSkillWrites`) feeds `runSkillWriter`, which writes exactly that plan; dry-run leaves the output root untouched and its paths/counts equal the real install for every target and both scopes (`skill-writer.test.ts` AC2, `install-manifest.test.ts`). No dry-run cleanup code exists. `gate:test:packages/core`, `gate:test:apps/cli` |
| R3 | MET | `rulesync` is absent from sources, both `package.json` manifests and `bun.lock` (`git grep -nE "from 'rulesync'|\"rulesync\"" -- apps packages bun.lock package.json` → no matches); no new dependency (uses the existing `yaml`). `bun install` (lock rewrite), `bun run build` and a compiled-binary install into an isolated HOME all succeed; `install-delivery-e2e.test.ts` passes in `gate:test:apps/cli`. `gate:test:apps/cli`, `gate:test:packages/core` |
| R4 | MET | `docs/01_PRD.md`–`docs/05_FEATURES.md` and `docs/help/*` describe the native superskill writer (invariant 4 rewritten; architecture/target tables/sequence diagrams updated); remaining `rulesync` mentions are decision history, the retained `.rulesync/` staging directory name, or `vendors/` references. `vendors/rulesync` is unchanged. `gate:rules:pre`, `gate:test:apps/cli` |

| AC | Status | Evidence Type | Evidence |
| --- | --- | --- | --- |
| AC1 | MET | command | `gate:test:packages/core` |
| AC2 | MET | command | `gate:test:packages/core`, `gate:test:apps/cli` |
| AC3 | MET | command | `gate:test:apps/cli` |
| AC4 | MET | command | `gate:rules:pre`, `gate:test:apps/cli` |

**Findings**

- P3 — `apps/cli/tests/opencode-hook-live.test.ts`, `packages/core/tests/mcp/recovery.test.ts`: both are load-sensitive (spawn timeout / mtime race) and occasionally fail in a parallel full-suite run while passing standalone; pre-existing, not introduced here.
- P3 — binary size: no pre-change `dist/` binary existed in the execution tree, so the before/after size delta could not be measured; after build `dist/superskill` is 73,223,666 bytes (rulesync removed from the bundle).
- P3 — `apps/cli/src/update-plan.ts`: `.codex/config.toml` stays a planned shared config from its live bytes for codex MCP baseline/drift tracking (carried from task 0192); MCP write content planning remains owned by the MCP writer.
- P3 — `packages/core/src/skill-writer.ts`: only `name`/`description` (+ `license`/`metadata` for OpenCode skills, `description` for commands) pass through; other frontmatter keys stay dropped per the Q&A deferral.

Verdict: PASS

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `packages/core/src/rulesync.ts`, `packages/core/src/targets.ts`
- `apps/cli/src/install-transaction.ts:445-560`, `apps/cli/src/update-plan.ts:219-300,773-810`
- [0186](0186_apply-server-ownership-through-native-mcp-configuration-writ.md)

### History

- 2026-12-30T07:04:58.198Z todo → wip (system)
- 2026-12-30T07:09:42.491Z wip → testing (system)
- 2026-12-30T07:09:43.267Z testing → done (system)

