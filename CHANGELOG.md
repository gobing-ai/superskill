# Changelog

All notable changes to `@gobing-ai/superskill` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to [Conventional Commits](https://www.conventionalcommits.org/).

## [Unreleased]

## [0.4.16] - 2026-12-31

### Added

- Opt-in `superskill install --scan` runs SkillSpector 2.14.0 on the marketplace plugin source before any target write. Default install behavior is unchanged. The scan always passes `--no-llm` unless `--scan-llm` is set; `--scan-policy warn|block` (default warn) and `--scan-fail-on critical|high` (default critical) gate only on findings that SkillSpector's native baseline did not suppress. The aggregate 0–100 score is recorded and never used as a gate. Missing `skillspector` prints `uv tool install --python 3.13 skillspector`. Reports land under `<scope>/.superskill/scans/<plugin>/`. `--scan-update-baseline` writes a local baseline under `--scan-baseline-dir` (default `<home>/.superskill/scan-baselines`). Shipped `.skillspector-baseline.yaml` files apply only for trusted gobing-ai marketplaces. Scan-blocked installs exit 3. `superskill doctor` lists unscanned, stale-hash, and new CRITICAL/HIGH plugins.
  <!-- src: apps/cli/src/commands/install.ts:204 · confidence: HIGH -->

## [0.4.15] - 2026-12-31

### Added

- `superskill mcp install --adopt` binds matching external Codex and OpenCode entries without taking ownership (2499b19c)
  <!-- src: packages/core/src/mcp/install.ts:423 · confidence: HIGH -->

### Fixed

- Uninstalling an adopted registration detaches it even after launch settings change, and adoption previews no longer write ownership (3cc5cacf)
  <!-- src: packages/core/src/mcp/ownership.ts:214 · confidence: HIGH -->

## [0.4.14] - 2026-12-31

### Changed

- Add the 2026-12-31 session review report (993e5e50)
  <!-- src: .spur/reports/session-review-2026-12-31.md · confidence: MEDIUM -->

### Fixed

- Tighten the Codex `#L` line-link boundary in source citations so mixed-case host fragments and trailing `/extra` or `.5` suffixes are no longer credited (f454b520)
  <!-- src: plugins/cc/scripts/anti-hallucination/ah_guard.ts:65 · confidence: HIGH -->

## [0.4.13] - 2026-12-30

### Fixed

- Credit Codex-formatted line links such as `src/api.ts#L12` as verifiable source citations, while still rejecting host and heading fragments (82af6bc7)
  <!-- src: plugins/cc/scripts/anti-hallucination/ah_guard.ts:65 · confidence: HIGH -->

## [0.4.12] - 2026-12-30

### Changed

- Rename the canonical staging directory from `.rulesync` to `.superskill-stage`, with the mapper and target-input APIs renamed to match (d9a1d0c3)
  <!-- src: packages/core/src/content/paths.ts:7 · confidence: HIGH -->

## [0.4.11] - 2026-12-30

### Added

- `superskill mcp` validates, plans, installs, verifies, lists, and uninstalls MCP servers per target, and `superskill install` uses the same ownership records (021a6ecd)
  <!-- src: apps/cli/src/commands/mcp.ts:60 · confidence: HIGH -->

### Changed

- `superskill install` exits 2 when an MCP server conflicts with an existing entry; the rest of the plugin is still installed
  <!-- src: apps/cli/src/commands/install.ts · confidence: HIGH -->
- **BREAKING:** superskill writes skills, commands, and hooks itself; the `rulesync` dependency is gone, and `rulesync` is no longer an install target or hook emitter (a1e0c16a)
  <!-- src: packages/core/src/skill-writer.ts:182 · confidence: HIGH -->
- Document `superskill mcp`, the native hook emitters and the post-rulesync install layout, and drop stale rulesync references (5a5829bc)
  <!-- src: docs/help2/install.md:80 · confidence: HIGH -->
- Close G6 and G7 as done in the roadmap, feature index and task checklists (d721b5b7)
  <!-- src: docs/05_FEATURES.md:380 · confidence: HIGH -->
- Enforce `.spur/` runtime paths over `config/` paths with a standing boundary rule (adcedb2b)
  <!-- src: .spur/rules/boundary/sp-runtime-path.yaml:38 · confidence: HIGH -->
- Record ADR-047 and ADR-048 and decompose G6 and G7 into tasks 0185–0193 (ed4a3722)
  <!-- src: docs/00_ADR.md:938 · confidence: HIGH -->
- Upgrade project dependencies (e0d87f1b)
  <!-- src: package.json:50 · confidence: HIGH -->
- Upgrade project dependencies (da807daa)
  <!-- src: package.json · confidence: MEDIUM -->
- Remove the retired `.env.example` (6fa64822)
- Upgrade the project spur config, dropping `.spur/config.yaml` (8a448bbf)
- Record G6 and G7 wrap-up metrics and learnings (cd361c45)

### Fixed

- Remove a plugin's installed hooks when the plugin drops its `hooks.json` (7912ca1d)
  <!-- src: apps/cli/src/hooks.ts:136 · confidence: HIGH -->
- Report an MCP server as `ready` only when every target that owns it is (4174b307)
  <!-- src: apps/cli/src/commands/mcp.ts:448 · confidence: HIGH -->
- Make `hook validate` check `hooks.json` files; it used to reject every one
  <!-- src: packages/core/src/operations/validate.ts · confidence: HIGH -->
- Keep an edited Pi hook module when the plugin drops that hook (51cf1666)
  <!-- src: apps/cli/src/update-plan.ts:433 · confidence: HIGH -->
- Drop the only server in a TOML config on `mcp uninstall` without an unsafe-splice conflict (6c84a8c0)
  <!-- src: packages/core/src/mcp/writers.ts:423 · confidence: HIGH -->
- Create the GitHub Release on publish so the repo homepage shows the version (625057a0)
  <!-- src: .github/workflows/publish.yml:63 · confidence: HIGH -->

### Other

- Use template literals in MCP test expectations (27073be5)
  <!-- src: apps/cli/tests/commands/mcp.test.ts:130 · confidence: HIGH -->
- Keep OpenCode install output out of the test reporter (8033f121)
  <!-- src: apps/cli/tests/opencode-hooks.test.ts:193 · confidence: HIGH -->

## [0.4.10] - 2026-12-22

### Fixed

- Keep the main-agent file when reinstalling into a host whose config folder is a symlink; 0.4.9 deleted it on every second install (8563c443)
  <!-- src: apps/cli/src/install-transaction.ts · confidence: HIGH -->

### Changed

- Score main-agent configs on contradictions, duplication and unguarded risky actions instead of keywords (rubric version 4); earlier scores are not comparable (33618229)
  <!-- src: packages/core/src/quality/magent.ts · confidence: HIGH -->

## [0.4.8] - 2026-12-22

### Added

- Install one self-contained main-agent file per host at the path that host reads, flattening Claude `@`-imports and retiring unmodified stale instruction files (b0efa78d)
  <!-- src: docs/00_ADR.md:926 · confidence: HIGH -->
- Drop the retired cc rule modules from the bundled plugin README file tree (e4e94270)
  <!-- src: plugins/cc/README.md · confidence: MEDIUM -->

### Changed

- Upgrade the `@gobing-ai/ts-*` catalog dependencies to 0.9.6 (ec90dd69)
  <!-- src: package.json:12 · confidence: HIGH -->

## [0.4.7] - 2026-12-18

### Added

- Implement optional evidence-driven anti-hallucination v2 modes (`shadow`, `standard`, `strict`; `basic` remains default) with claim-scoped evidence evaluation, bounded `--verify-evidence` Spur queries, and a v2 replay harness (76945ae6)
  <!-- src: plugins/cc/scripts/anti-hallucination/ah_guard.ts:160 · confidence: HIGH -->

### Fixed

- Accept version, command and quoted-source evidence only from standalone exact assertions, bind decision receipts to the submitted evidence digest, and cap piped verification input (96256930)
  <!-- src: plugins/cc/scripts/anti-hallucination/evidence.ts:154 · confidence: HIGH -->
- Reject expected claims with unknown verdict labels when parsing v2 replay manifests (568daf0d)
  <!-- src: scripts/ah-v2-replay.ts:343 · confidence: HIGH -->

### Changed

- Record ADR-045 and the H25 design for optional claim-scoped evidence verification with ready tasks 0181–0184 (8844d446)
  <!-- src: docs/00_ADR.md:914 · confidence: HIGH -->
- Amend ADR-045 and the architecture with H25 as built, retaining `basic` as default after the replay failed the promotion gates (66f051d2)
  <!-- src: docs/00_ADR.md:920 · confidence: HIGH -->
- Mark feature H25 done and refresh feature rosters (ccffc499)
  <!-- src: docs/features/INDEX.md:54 · confidence: HIGH -->

## [0.4.5] - 2026-12-18

### Added

- Make plugin emission and provenance recoverable per target through a persisted install transaction journal with rollback, mutation guard, and recovery (93439da)
  <!-- src: docs/04_DESIGN.md:213 · confidence: HIGH -->
- Protect local plugin edits during update and replay each target's recorded install profile, refusing conflicting or unsafe changes (703aa23)
  <!-- src: docs/04_DESIGN.md:226 · confidence: HIGH -->
- Stage evolve proposal evaluation and verification in memory and reject concurrent source drift via base hash checks (260d783)
  <!-- src: docs/03_ARCHITECTURE.md:811 · confidence: HIGH -->
- Prevent deterministic holdout regressions in mixed prune evaluation with a pre-set zero non-inferiority margin (3db1393)
  <!-- src: docs/00_ADR.md:271 · confidence: HIGH -->
- Allow portable skill layouts to keep skill-local resources while reporting unsupported or unverified target capabilities as validation warnings (5496b11)
  <!-- src: docs/04_DESIGN.md:478 · confidence: HIGH -->
- Qualify explicit `--eval-gate` replay evidence with named missing-evidence statuses (`missing_cases`, `missing_holdout`, `unsupported_trace`) (d745594)
  <!-- src: apps/cli/src/operations/evolve.ts:186 · confidence: HIGH -->
- Verify `cli:<name>` skill requirements against `PATH` during install validation and warn only for CLIs actually missing (bdeabdd)
  <!-- src: apps/cli/src/commands/install.ts:3299 · confidence: HIGH -->

### Fixed

- Refuse absolute or out-of-root Pi extension entrypoints and validate recovery journal root/run identity and transaction-owned backup paths (d60b791)
  <!-- src: apps/cli/src/install-transaction.ts:240 · confidence: HIGH -->
- Bind evolve commit recovery to target identity and snapshot base hash, reconciling interrupted commits before retry (553343e)
  <!-- src: apps/cli/src/operations/evolve.ts:1577 · confidence: HIGH -->
- Ignore Bun's runtime `.bun/` cache in the hermetic rulesync fixture emitted-path assertion (337b87e)
  <!-- src: packages/core/tests/rulesync.test.ts:328 · confidence: HIGH -->
- Allow symlinked top-level tool config directories during install while still refusing nested and leaf symlinks (7d6c849)
  <!-- src: packages/core/src/skills-ecosystem/installer.ts:507 · confidence: HIGH -->

### Changed

- Raise the workspace `@gobing-ai/ts-*` catalog from 0.9.4 to 0.9.5 (67cb2e9)
  <!-- src: package.json:12 · confidence: HIGH -->
- Record the pstack architecture review and plan G5 skill lifecycle integrity with tasks 0174-0180 (b1fa6fb)
  <!-- src: docs/analysis/2026-12-17-superskill-pstack-review.md:93 · confidence: HIGH -->
- Assess optional Spur experiment receipt with an offline receipt-interchange check and close G5 (ac1ab77)
  <!-- src: docs/features/INDEX.md:46 · confidence: HIGH -->
- Refresh G5 verification evidence rows with `file:line` anchors for tasks 0177-0180 (113d17d)
  <!-- src: docs/tasks/0177_prevent-deterministic-regressions-in-mixed-prune-evaluation.md:87 · confidence: HIGH -->
- Silence stderr output in the install manifest and integration test suites (3c22df6)
  <!-- src: apps/cli/tests/commands/install-manifest.test.ts:102 · confidence: HIGH -->
- Bump superskill and superskill-core to 0.4.4 (82c03cd)
  <!-- src: apps/cli/package.json:3 · confidence: HIGH -->
- Silence stdout noise in install test suites and restore spies after each case (8b56684)
  <!-- src: apps/cli/tests/commands/install-pi-package-reconcile.test.ts:57 · confidence: HIGH -->

## [0.4.3] - 2026-12-15

### Added

- Expose the `skill_rubric_work_order` MCP tool, a read-only skill scoring work order bounded by permitted project roots and backed by `--mcp-work-order` (90e1798)
  <!-- src: plugins/cc/mcp-tools.yaml:270 · confidence: HIGH -->
- Publish immutable per-project skill history snapshots (`evaluations.snapshot.db`) and read attributable evaluation trends from them (518c75b)
  <!-- src: apps/cli/src/store/project-history.ts:81 · confidence: HIGH -->
- Expose the `skill_analyze` MCP tool, reading attributable skill trends from a permitted project's published history snapshot (243d240)
  <!-- src: plugins/cc/mcp-tools.yaml:297 · confidence: HIGH -->
- Add `update --report-only` (requires `--check --json` and global scope) and the `update_check` MCP tool; process success marks a complete report whose domain outcome sits in `exitCode` (881a15b)
  <!-- src: apps/cli/src/commands/update.ts:165 · confidence: HIGH -->
- Add `doctor --report-only` (requires `--targets grok-bot --json` and the default receipt) and the `grok_bot_doctor` MCP tool; `available` and `issues` carry the health outcome (58f976e)
  <!-- src: apps/cli/src/commands/doctor.ts:76 · confidence: HIGH -->

### Fixed

- Let queued stdout writes drain before exiting report-only `doctor` and `update`, so slow consumers receive the complete JSON report (5adb6ce)
  <!-- src: apps/cli/src/commands/doctor.ts:107 · confidence: HIGH -->
- Reject `--publish-project-history` in MCP work-order mode and validate the project data directory and live DB symlink before snapshot publication or reads (8f82a94)
  <!-- src: apps/cli/src/store/project-history.ts:61 · confidence: HIGH -->

### Changed

- Record ADR-043 bounding MCP skill work orders and project history to permitted project roots, and ADR-044 defining the explicit `--report-only` report mode for read-only MCP checks (5b464e1)
  <!-- src: docs/00_ADR.md:886 · confidence: HIGH -->
- Document the read-only MCP analysis flow (project-scoped work orders and immutable trend history) in the architecture and design records (770a81f)
  <!-- src: docs/03_ARCHITECTURE.md:305 · confidence: HIGH -->
- Mark H24 shipped in the MCP follow-up design after tasks 0171-0173 closed (357a923)
  <!-- src: docs/design/mcp-read-only-follow-ups.md:5 · confidence: HIGH -->
- Mark features H23 and H24 done after their linked tasks closed (daf2cf6, 3de0cef)
  <!-- src: docs/features/INDEX.md:51 · confidence: HIGH -->
- Cover evaluate publish-project-history branches and the update report-only CLI error boundary (6bb3c50, 0497ede)
  <!-- src: apps/cli/tests/operations/evaluate-publish.test.ts:50 · confidence: HIGH -->

## [0.4.2] - 2026-12-14

### Added

- Ship `plugins/cc/mcp-tools.yaml` with 12 read-only `cc_*` MCP tools (five noun validate/evaluate pairs plus `skill_list` and `script_verify`) under Spur's downstream manifest contract (9a46538)
  <!-- src: plugins/cc/mcp-tools.yaml:3 · confidence: HIGH -->
- Route `validate` output by exit code in the CLI: a valid result now prints to stdout for all five nouns via `reportValidation`, with exit codes and content unchanged (9d3e05e)
  <!-- src: apps/cli/src/commands/helpers.ts:160 · confidence: HIGH -->

### Changed

- Cover the text-mode case in `validate-streams.test.ts`: a valid skill with a link warning exits 0 with the warning on stdout (c80d2b7)
  <!-- src: apps/cli/tests/commands/validate-streams.test.ts:41 · confidence: HIGH -->
- Raise the workspace `@gobing-ai/ts-*` catalog from 0.9.2 to 0.9.3 (779dba7)
  <!-- src: package.json:12 · confidence: HIGH -->
- Raise the workspace `@gobing-ai/ts-*` catalog from 0.9.3 to 0.9.4 (7da723a)
  <!-- src: package.json:12 · confidence: HIGH -->
- Add ADR-042 planning the read-only `cc_*` MCP tool manifest and splitting the deferred MCP work into H23/H24 (f648fa9)
  <!-- src: docs/00_ADR.md:863 · confidence: HIGH -->
- Mark feature H22 done after both linked tasks (0166, 0167) closed (0997f9b)
  <!-- src: docs/features/INDEX.md:50 · confidence: HIGH -->
- Record in the architecture invariants that read-only CLI checks reach MCP hosts through Spur's manifest, not a superskill-owned gateway (94e6c12)
  <!-- src: docs/03_ARCHITECTURE.md:872 · confidence: HIGH -->
- Tick the remaining 0167 close-out checkboxes with the live-E2E verify evidence (f24f577)
  <!-- src: docs/tasks/0167_register-the-12-read-only-cc-mcp-tools-in-plugins-cc-mcp-too.md:86 · confidence: HIGH -->

## [0.4.1] - 2026-12-12

### Fixed

- Run each `bun test` invocation in its own temp root, deleted after the run, so test fixtures no longer leak into the OS temp dir. On macOS the root lives under `/tmp`: a bloated `/var/folders/.../T` made cold Bun module resolution exceed hook and test deadlines. This replaces 7de3cee's per-file workarounds
  <!-- src: scripts/test-preload.ts:13 · confidence: HIGH -->
- Stop tests from creating temp fixtures inside the repo working tree. A relative `mkdtempSync` prefix resolved against the cwd, and `script path` tests escaped the fixture root into `./home/`. A new `tmp-dir-hygiene` boundary rule rejects relative `mkdtemp` prefixes
  <!-- src: .spur/rules/boundary/tmp-dir-hygiene.yaml:1 · confidence: HIGH -->

### Changed

- Raise the workspace `@gobing-ai/ts-*` catalog from 0.9.1 to 0.9.2 (aa0983a)
  <!-- src: package.json:12 · confidence: HIGH -->

## [0.4.0] - 2026-12-09

### Added

- `install` prints the always-on description budget — the `description` chars every model-invocable skill, agent and command keeps in context each turn, excluding `disable-model-invocation` entries (95986f7)
  <!-- src: apps/cli/src/commands/install.ts:827 · confidence: HIGH -->
- `agent|command|magent|skill evolve --prune` accepts a strictly smaller candidate whose replayed holdout behavior stays within the noise floor of baseline, skipping the length-biased form Δ-margin gate and failing closed without `--eval-gate` or holdout cases; eval cases also resolve beside the content file (`eval/<stem>.cases.yaml`) so magent configs can be pruned (be51fe3)
  <!-- src: apps/cli/src/operations/evolve.ts:464 · confidence: HIGH -->
- `magent evaluate` flags prose that restates a mechanically enforceable rule as an `enforceable_as=<lint|type|hook>` conciseness finding under a capped penalty, and the v3 rubrics classify claims as restates-code / enforceable / judgment (417b72f)
  <!-- src: packages/core/src/quality/heuristics.ts:434 · confidence: HIGH -->

### Changed

- Document `--prune`, the `enforceable_as` findings and the always-on description budget in the ADR and design docs (3660101)
  <!-- src: docs/00_ADR.md:261 · confidence: HIGH -->
- Raise the workspace `@gobing-ai/ts-*` catalog from 0.8.8 to 0.9.0 (bf7fc44)
  <!-- src: package.json:12 · confidence: HIGH -->
- Raise the workspace `@gobing-ai/ts-*` catalog from 0.9.0 to 0.9.1 (050cb97)
  <!-- src: package.json:12 · confidence: HIGH -->
- Isolate the SSH fallback test from a caller `GIT_SSH_COMMAND`, so an inherited value no longer defeats the default-argument assertion (7d0d930)
  <!-- src: packages/core/tests/skills-ecosystem/fetch.test.ts:576 · confidence: HIGH -->
- Regenerate the `validate_response` bundle from its source, shipping one exit-code pattern and sentence-scoped unsourced-version detection (3c1d3f5)
  <!-- src: plugins/cc/scripts/anti-hallucination/validate_response.mjs:43 · confidence: HIGH -->

## [0.3.49] - 2026-11-29

### Changed

- Raise the workspace `@gobing-ai/ts-*` catalog from 0.8.7 to 0.8.8 (da762b1)
  <!-- src: package.json:12 · confidence: HIGH -->
- Refine H22 and task 0165 after upstream 1447 landed, unblocking MCP tool registration and confirming only AC4 still needs a live MCP-enabled serve (365ae2a)
  <!-- src: docs/tasks/0165_register-cc-cli-mcp-tools-via-plugins-cc-mcp-tools-yaml.md:24 · confidence: HIGH -->

## [0.3.48] - 2026-11-27

### Added

- `--targets dsh` is a new install-only target that publishes the plugin's MCP servers into dsh's headless profile patch `~/.dsh/profiles/headless/cordis.patch.yml`, and refuses a plugin whose staged `mcp.json` declares no server (39c2bc3)
  <!-- src: apps/cli/src/commands/install.ts:1050 · confidence: HIGH -->

### Fixed

- Rework the dsh patch write: native `insert` entries keyed by (loader name, `config.serverName`), an owned entry replaced in place with an older flat declaration migrated under an `insert` and a byte-identical reinstall skipped, every env name emitted as a `!!js process.env.<NAME>` reference with an invalid name refused before writing, the `--dry-run` diff printed while nothing is written, and the YAML error code and line named when the existing patch cannot be parsed (807fa3d)
  <!-- src: packages/core/src/operations/dsh-mcp-patch.ts:179 · confidence: HIGH -->

### Changed

- Give spawn-heavy CLI suites a workable 30 s per-test budget and split the six-spawn Pi fail-open case by failure mode, so a slow child reports its exit code and signal instead of empty stderr (30054d7)
  <!-- src: apps/cli/tests/pi-hooks.test.ts:414 · confidence: HIGH -->
- Raise the workspace `@gobing-ai/ts-*` catalog from 0.8.4 to 0.8.7 (0ba5172)
  <!-- src: package.json:12 · confidence: HIGH -->

## [0.3.47] - 2026-11-23

### Fixed

- Seed a blank Antigravity `mcp_config.json` with `{}` before rulesync reads it, so a plugin that ships MCP servers no longer aborts mid-install with `JSON Parse error: Unexpected EOF` after the codex/pi/opencode targets (dd7324e)
  <!-- src: packages/core/src/rulesync.ts:28 · confidence: HIGH -->

### Changed

- Raise the workspace `@gobing-ai/ts-*` catalog from 0.5.33 to 0.8.4 (3a228f8)
  <!-- src: package.json:12 · confidence: HIGH -->

## [0.3.45] - 2026-11-05

### Added

- `superskill doctor --targets grok-bot` reads a Bot-written probe receipt (`--receipt <path>`) and reports it additively, never probing the host itself; ships the read-only `grok-bot-probe` skill that produces it (717eb5a)
  <!-- src: apps/cli/src/commands/doctor.ts:72 · confidence: HIGH -->
- `--materialize plugin --plugin-dir <path>` emits a Cursor-plugin bundle for grok-bot, with a skill budget and description lint before any write (f3db345)
  <!-- src: apps/cli/src/commands/install.ts:145 · confidence: HIGH -->
- `requires:` frontmatter contract with validator recognition, and grok-bot catalog filtering via `--bot-provides` / `--bot-unmet` (5cbc01b)
  <!-- src: packages/core/src/operations/runtime-requires.ts:40 · confidence: HIGH -->
- Annotate cc plugin entities with runtime `requires` frontmatter (db1caab)
  <!-- src: plugins/cc/skills/cc-skills/SKILL.md:4 · confidence: HIGH -->

### Fixed

- Drop the dead `isSymbolicLink()` check in the probe receipt reader; `statSync` follows links, so a symlink to a directory is still rejected (8634a30)
  <!-- src: packages/core/src/operations/grok-bot-probe.ts:132 · confidence: HIGH -->

### Changed

- Amend ADR-036/037 for the probe receipt, plugin materialize mode and the `requires` filter; sync owning docs (cc1a0d1)
  <!-- src: docs/00_ADR.md:760 · confidence: HIGH -->
- Mark the Bot plugin-route install and `${CURSOR_PLUGIN_ROOT}` expansion claims unverified until a probe receipt records them; re-verify tasks 0160-0164 (5190f65)
  <!-- src: docs/04_DESIGN.md:326 · confidence: HIGH -->

### Other

- Declare the `typescript` devDependency so workspace typecheck resolves `tsc` (55090e0)
  <!-- src: package.json:50 · confidence: HIGH -->
- Cover the claude target's `requires` pass-through (fbb2fcb)
  <!-- src: apps/cli/tests/commands/install-grok-bot-requires.test.ts:284 · confidence: HIGH -->
- Prefer template literals in the probe receipt test (25548b1)
- Record D1 DD-09 scenario coverage rows and feature closure (f6d9eb2)
- Feature refreshes mark 0160-0164 done (a75ecf2, fc4515d, 0c78617, 3fb3c4f, 49838bf)
- Record 0160 done in the feature corpus (90b2662)
- Declare 0162 test-suite surfaces touched by implementation (e6a5280)
- Refine D1 tasks 0160-0164 to implement-ready specs (a14be56)
- Renumber D1 tasks 0155-0159 to 0160-0164 (a99ee44)
- Record the 0155 refine run memory (94351a0)
- Add the D1 grok-bot plugin distribution feature and tasks 0155-0159 (c54aa74)

## [0.3.42] - 2026-10-21

### Added

- Evidence-gated anti-hallucination Stop guard: blocks an external claim only when neither the reply text nor the current turn carries evidence, and tags every block reason `[anti-hallucination/v1]`; ships the matching always-loaded feedback protocol rule, and moves the persona package to `plugins/cc/magents/` as the plugin tree's own discovery root (ADR-040, ADR-041) (5fee95d) <!-- src: docs/00_ADR.md:787 · confidence: HIGH -->

### Fixed

- Stop writing global plugin rules to a doubled path (`~/.claude/.claude/rules/`), retire a byte-identical copy left there, and give skipped native targets no magent, rule or shared-script writes; prune a superseded Pi package install (5d5ef40) <!-- src: packages/core/src/pipeline/select-magent.ts:280 · confidence: HIGH -->

### Other

- Bump the `@gobing-ai/ts-*` catalog from ^0.5.32 to ^0.5.33 (5a9dc3b) <!-- src: package.json:12 · confidence: HIGH -->
- Extend the hook-feedback drift gate to all four protocol statements and rename the filename-claim test off the removed label rule (f0dee2f) <!-- src: plugins/cc/scripts/anti-hallucination/tests/hook-feedback-protocol.test.ts:40 · confidence: HIGH -->
- Stop claiming the standalone validator requires confidence fields — it reads sources (ae3da59) <!-- src: plugins/cc/skills/anti-hallucination/references/non-hook-enforcement.md:122 · confidence: HIGH -->
- Re-point the `file:line` evidence anchors in tasks 0155-0157 after the batch's own edits shifted them (6c5e24b)
- Record the wrap metrics for the 0155-0157 batch (1e42163)
- Plan the quiet-guard and plugin-owned-magents work (43ddc2d)
- Fix the install command lines in the README (14afe1e)

## [0.3.41] - 2026-10-21

### Fixed

- Probe host CLIs only for a launch this process owns (cbe4772) <!-- src: apps/cli/src/commands/install.ts:1380 -->
- Resolve host CLIs outside PATH and skip missing ones (e914383) <!-- src: apps/cli/src/commands/install.ts:1396 -->

### Other

- Drop stale pre-absorption spur wiring (3074baf) <!-- src: docs/04_DESIGN.md:524 -->
- Upgrade project dependencies (3de1ff5) <!-- src: package.json:12 -->

## [0.3.39] - 2026-10-15

### Fixed

- Preserve declared plugin hook deadlines in flattened installs by staging the canonical registry beside hook entrypoints, covered by script-root stamps and install receipts. Reinstall flattened targets to activate the fix.

## [0.3.38] - 2026-10-15

### Added

- feat(hook-run): `superskill hook run <plugin> <id>` runs the hook script the plugin ships at `hooks/<id>.{ts,mjs,js}` or `scripts/hooks/<id>.*` (ADR-039). It looks under `SUPERSKILL_PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, the Claude Code / omp / Grok plugin caches, then staged `.agents/scripts/<plugin>/hooks/`. The script runs under Bun with the payload on stdin and `SUPERSKILL_PLUGIN_ROOT/HOOK_ID/HOOK_HOST/HOOK_EVENT/HOOK_PROFILE` in env. A new hook in any plugin is one script plus one `hooks.json` line, with no superskill change. The deadline is the declared `timeout` minus 500 ms (`SUPERSKILL_HOOK_TIMEOUT_MS` overrides). A spawn failure, timeout or non-0/2 exit fails open.
- feat(hook-run): host-neutral hook contract (`apps/cli/src/hook-host.ts`). Pi/omp events are normalized to the canonical payload. A script result `{"decision":"allow|deny|ask|block","reason"}` is rendered per host and event: Claude `permissionDecision` JSON, Codex/omp exit 2, Stop `decision:"block"`. Claude-native script output keeps working; off Claude Code its PreToolUse decision becomes an exit code. Generated omp hook modules now pass `SUPERSKILL_HOOK_HOST=omp` and `SUPERSKILL_HOOK_EVENT` (reinstall omp to pick this up).

- feat(pi): native Pi hook adapter (ADR-039). `superskill install --targets pi` (and `hook emit --target pi`) now generates one Pi extension module per declared hook (`~/.pi/agent/extensions/superskill-<plugin>-<hook>.ts`, project: `.pi/extensions/`) instead of `@vahor/pi-hooks` config. `hook run` under `SUPERSKILL_HOOK_HOST=pi` returns the neutral decision as JSON. The module blocks a denied tool call, routes `ask` to Pi's `ctx.ui.confirm` (blocks when Pi has no UI), continues the run on a Stop `block` via a follow-up message (next Stop gets `stop_hook_active: true`), annotates the tool result on PostToolUse, and drops the prompt on UserPromptSubmit. Verified on `@earendil-works/pi-coding-agent@1.2.0` (same extension surface still works on `@earendil-works/pi-coding-agent@0.85.1`). Reinstall prunes the plugin's old modules and its shim entries. **Existing Pi installs keep running through the shim until the plugin is reinstalled to Pi.**

### Removed

- refactor(hook-run): all `sp`-specific code. That covers the in-CLI `sp/*` context runners, `runSpTaskWriteGuard`, the `couldBeTaskCorpusPath` pre-filter, the sp plugin-file import (`loadSpPluginDelegate`/`resolveSpPluginScript`) and the interim `spur self hook` delegate. sp's existing `hooks.json` works unchanged: its seven `hooks/<id>.ts` scripts now resolve and run through the generic path, including `careful-guard`, `agent-lifecycle` and `fleet-guest-stop`, which used to silently no-op.

### Changed

- fix(hook-run): an unconfirmable `ask` on `PreToolUse` fails closed as a deny carrying the reason (exit 2 + stderr) on hosts without a confirm UI (Codex, omp, Hermes, …). Claude Code still gets `permissionDecision:"ask"`. Hook errors/timeouts/missing scripts still fail open (ADR-020).

### Fixed

- fix(grok-bot): treat host-rewritten bridge pointers as healthy when `canonical:` still targets the owned recipe (stops 113× owned-drift after Bot `update_state` register); still refuse canonical drift, full-mode edits, and unowned extras
- fix(grok-bot): handoff/doctor/README copy — slash fill is NOT automatic, Shell fallback for `.superskill` Read denial, soft-pedal unverified Settings > Plugins path

## [0.3.36] - 2026-10-12

### Added

- feat(gate): enforce the vendor-citation boundary for shipped plugin content (0154) (`f28eed9`)
- feat(project): add feature-verification workflow entry (`ca72a29`)

### Fixed

- fix: replace vendor citations with shipped anchors in hook docs (`3b255be`)
- fix(core): reject malformed skill lock entries at read and write (`fd36492`)
- fix(cli): refuse script convert output that aliases its source (`e214e7b`)
- fix(builder): point publish-manifest guidance at the spur CLI (`eaec3ec`)
- fix(anti-hallucination): tolerate malformed Stop content parts (`c5defbf`)
- fix(hook-run): delegate sp/context hooks to the plugin's own scripts (spur#1166) (`2196081`)
- fix(install): stage plugin sibling lib/ into the shared scripts root (`b42961b`)

### Changed

- chore(project): upgrade project dependencies (`7a9db45`)
- chore(merge): land sp/runall-0154-b7e4 — task 0154 vendor-citation boundary (`d3f9b3d`)
- chore(project): upgrade project dependencies (`b40bb4a`)
- docs(tasks): file 0154 to enforce the vendor-citation boundary (`e5625c1`)
- docs: mark H1 and F2 done after reverification (`c7016cb`)
- chore(wrap): record runall 0152,0153 learnings and metrics (`668900f`)
- chore(wrap): dev-runall 0152,0153 close-out doc writes (`a453fc4`)
- docs(tasks): add triage tasks 0152/0153 and reopen H1 and F2 (`1beae98`)
- chore(project): upgrade project dependencies (`e99d5c5`)
- docs(help2): document script verify and sibling lib staging (`0fe2818`)
- chore(project): upgrade project config (`91b6440`)

## [0.3.35] - 2026-10-02

### Added

- feat(cc): add openai publication workflow and listing metadata (`663d460`)

### Fixed

- fix(hooks): add bounded native Pi verification continuation (`cb5346b`)
- fix(hooks): preserve shared Stop contract across coding agents (`cd624ab`)

### Changed

- chore: switch public contact email to support@gobing.ai (`5ae1c46`)

## [0.3.33] - 2026-09-29

### Added

- feat(build): emit versioned Codex plugin ZIP from root build (`fcc4df5`)
- feat(cc): package the plugin for Codex with marketplace metadata (`bbf690c`)
- feat(core): write Codex openai.yaml companion on skill scaffold (`5652f96`)
- feat(cli): stamp staged plugin scripts with version and per-file hashes (`ab61cde`)

### Changed

- docs(cc): refresh plugin README and point support at gobing.ai (`b3c258e`)
- docs: record ADR-038 and sync numbered docs for the plugin ZIP build (`5a3ad59`)
- style(cli): prefer template literals over concatenation in tests (`521f4ca`)
- refactor(cc): migrate skill companions to the Codex interface schema (`119c246`)
- docs(cc): describe the Codex scaffold companion in skill references (`63fe06f`)
- docs(tasks): condense task 0149 evidence rows to file-line citations (`45a179c`)
- docs(cli): note walker skip dirs excluded from stamp integrity baseline (`95512b7`)
- chore(task): record 0149 pipeline evidence and close the task (`a4b1c16`)
- docs(tasks): refine 0149 requirements, AC, design, and plan (`af67637`)
- docs(tasks): add new tasks (`5209d38`)

## [0.3.32] - 2026-09-24

### Added

- feat(cli): local-npm-first resolution for owner/repo locators (`1fa27fc`)

### Fixed

- fix(cli): skip symlinks in script path lookup and skill counts (`416c494`)
- fix(cli): judge hermes ownership under the skills root (`dc81097`)
- fix(cli): resolve script path and update home through resolveHomeDir (`5231f90`)
- fix(core): harden skill locks, fetch integrity, and grok-bot binary safety (`c5117fc`)
- fix(cc): let expert agent, command, and hook run their cli (`905b2d0`)
- fix(cc): align the staged stdin reader with the cli idle contract (`40b336b`)
- fix(cc): read only the tail of a regular stop transcript (`53dc722`)
- fix(cc): keep filename dots in-sentence and widen stop-guard claim and confidence matches (`9b4f95a`)
- fix(cc): skip blank assistant turns in the stop guard (`076d486`)
- fix(release): atomic bump-ver via aggregatePackage + pre-push manifest gate (`4e20344`)

### Changed

- docs(wrapup): repair manifest-path home drift and advance H1 to verifying (`2210eaa`)
- chore(task): record 0148 pipeline results and sync feature H1 status (`b24f11f`)
- docs(cli): document script path home and regular-file rule (`928a51c`)
- chore(project): update the project dependency (`792f821`)
- docs(tasks): record 0147 solution, verify, and review evidence; close task (`742cc55`)
- docs(features): sync task status rows and reopen H2 for review findings (`6219250`)
- docs(tasks): add review-findings tasks 0146-0148 from advisory dev-review (`d6682a9`)
- docs(AGENTS.md): add rules for unit tests (`09ad0cd`)

## [0.3.29] - 2026-09-19

### Added

- feat(skills-ecosystem): revalidate marketplace cache freshness before warm-cache reuse (0145) (`1d85ee3`)

### Fixed

- fix(install): stage remote marketplace cache atomically and self-heal poisoned caches (`2cc9cdb`)

### Changed

- test(install): spy renameSync for AC5 promotion rollback; link task 0145 to feature B (`e9faf76`)
- refactor(env): route env access through getEnvVar gateway + hygiene boundary rule (`6478bd8`)
- docs(tasks): add new tasks (`759bf92`)

## [0.3.28] - 2026-09-14

### Fixed

- fix(cli): fall back to on-disk omp cache-tree receipts when registry manifest is absent (0141) (`96251ef`)
- fix(install): resolve project-scope provenance for native targets under $HOME (`1abe66e`)
- fix(install): fix installation issue with external github repo (`a1b163d`)

### Changed

- test(cli): isolate install claude dispatches from ambient home (`40d28af`)
- test(cli): pin cli-surface invariants for commander and stdout (0143) (`7af0c49`)
- docs(core): reword tryBlobInstall caveat for 0139 byte-exact streaming (`fda0d6e`)
- docs(adr): clarify scope-membership rule for provenance receipts (0140) (`1a33a9d`)
- docs: sync verification rows and mark feature F done (`6b7cf09`)
- docs: sync 03_ARCHITECTURE for task 0141 omp receipt resolution (wrap) (`bc91290`)
- docs(wrap): sync owning docs for the G1 batch (0139, 0140) (`a1b90a9`)
- docs(corpus): record 0139 verification and close G1 (`6e5377b`)
- docs(corpus): link G1 acceptance scenarios to tasks 0139/0140 (`6f51c71`)
- docs(tasks): add new tasks (`304b12d`)
- docs(tasks): update task status after refinement (`804daef`)
- docs(tasks): update task status after verification (`ad54e36`)

### Other

- chore(spur): sync feature F status after task 0141 (`a1a6340`)
- chore(config): declare bump-ver release knobs (values = defaults) alongside carriers (`2f31161`)
- chore(config): declare .cursor-plugin/.codex-plugin as bump-ver plugin-manifest carriers (`889d307`)

## [0.3.27] - 2026-09-13

### Added

- feat: add F8 unified update feature with 6-task decomposition (`2397e12`)
- feat(update): generalize update row model to UpdateRow with kind (task 0133) (`fe72f05`)
- feat(skills): add read-only checkSkills, precheck reuse, and honest skill update output (task 0134) (`1bc34a3`)
- feat(update): cover lock-tracked skills in update check and apply (task 0135) (`8bfa382`)
- feat(update): actionable plugin update rows and summary footer (task 0136) (`ec5ecdb`)
- feat(update): apply progress lines and --json envelope purity (task 0137) (`b403e04`)

### Fixed

- fix: raise marketplace materialization cap 2048 → 4096 (`e80c5aa`)

### Changed

- docs(help): add new external docs/help2/ (`d54094c`)
- docs(help): add new external docs/help2/ (`fe16c6d`)
- docs(help): add new external docs/help2/ (`a7e2b3e`)
- docs(update): stay-current help2 section and doc-set audit (task 0138) (`5045d43`)
- docs(features): canonicalize F8 acceptance criteria and close feature (batch wrap) (`4465c18`)

### Other

- chore(config): update upstream packages in ts-libs (`db371f7`)

## [0.3.24] - 2026-09-11

### Added

- feat: complete grok bot post-install skill registration with safe bootstrap fallback (0132) (`2bf08b4`)
- feat(cc): add grok-bot post-install registration recovery skill (`cd09dcf`)
- feat(help): native cc marketplace pilot verified + spec status flip (`28e3751`)

### Fixed

- fix(grok-bot): scope registration bootstrap and gate bridge pointer drift (`be51ff1`)

### Changed

- docs: unify canonical landing (README + installation.md) (`1f0994d`)
- docs: sync architecture + design docs for task 0131 (`bf720a3`)
- docs: sync 0132 follow-up guidance with observed-behavior honesty rules (`c937c1a`)
- docs(planning): plan task 0132 grok-bot registration completion (`468a4dd`)
- docs(grok-bot): documents clean up (`d685336`)

### Other

- chore(config): update the spur config file (`30535be`)
- chore(deps): bump @gobing-ai workspace deps to 0.4.62 (`5659d04`)
- chore(memory): task 0131 wrapup learnings + metrics (`b689487`)

## [0.3.23] - 2026-09-10

### Added

- **emit deterministic Grok Bot slash-registration handoffs from install/update (task 0130).** First consumer of the new post-install runner: every successful `grok-bot` install/update writes one byte-stable `<plugin>.json` under `<sandRoot>/.superskill/grok-bot/register/`, carrying `id`/`name`/`description`/`mode`, realpath-canonical recipe path, and a bridge body that instructs the host to read and follow the distinct canonical SKILL.md, pass arguments through, and resolve resources beside it (R3). Full-mode records carry the real recipe body and frontmatter; self-referential bodies are rejected preflight. The action runs inside `emitGrokBotInstall`'s `FilesystemTransaction` after catalog/prune writes and before the receipt snapshot — any action, catalog or receipt failure rolls back the handoff alongside prior artifacts (R2). Dry-run preview reuses the same registry with a guard writer, so preview and apply cannot drift (R1). Success messages say **prepared** — never **registered** (R6). `doctor --targets grok-bot` gains a `slashRegistry.status: unknown` section with the handoff directory and verified-host-method next steps; exit semantics 0/1/2 unchanged. (3917703)

### Fixed

- **include installed version in `superskill update` `up to date` row.** `formatUpdateRow` now emits `<plugin>: <installedVersion> up to date` when the manifest carries a version, falling back to the bare `<plugin>: up to date` when it does not — operators get an explicit version stamp to verify targeted reinstalls. (bc545bc)

### Changed

- **add reusable post-install action runner and registry (ADR-037).** New `packages/core/src/operations/post-install.ts`: per-invocation `PostInstallRegistry` keyed by target, ordered `PostInstallAction` contract with preview/apply, and a `runPostInstallActions` dispatcher that rejects duplicate ids, runs once per target/plugin invocation, surfaces dry-run previews without writes, and wraps failures with target/action identity. Re-exported from `packages/core/src/index.ts`. Foundation for the Grok Bot handoff and any future target customization. (bf427f7)

### Documentation

- **accept ADR-037 with internal post-install action contract.** Target-specific customization needs one consistent lifecycle and extension point rather than accumulating independent installer branches. ADR-037 binds that contract to core's runner and the CLI's target-keyed registry, with each action owning its own transaction. Architecture section documents runner boundaries (no cross-target transaction, no implicit remote transport, dry-run = preview only). Design names `PostInstallContext`/`PostInstallAction`/`PostInstallResult`/`runPostInstallActions` as planned types; no public command or flag change. Task 0130 applies the contract to Grok Bot as its first consumer; future customizations use the same registration path. (b36c3e6)
- **activate feature D and plan task 0130 for Grok Bot handoffs.** Feature D remains active: task 0128's filesystem installer is locally verified, but slash visibility depends on host registry registration that FS writes alone do not achieve. Cancellation of verification-only 0129 keeps its useful host checks and folds them into a single implementation task. Task 0130 carries R11–R19 acceptance scenarios and the shared post-install mechanism (ADR-037) before the Grok Bot consumer. The supplied slash-registry patch spec is captured as superseded review input. (812100a)
- **sync ADR-036/037 and architecture/design for task 0130; lift post-install runner into the implemented tree.** Flip ADR-036 and ADR-037 from "Accepted (design)" to "Accepted" — they are shipped, per the status transition rule recorded in `.spur/memory/learnings.md`. Architecture lifts the post-install runner into the implemented tree and adds the live transaction boundary, staging lifetime, and "prepared not registered" message discipline to the action lifecycle. Design documents the implemented contract (`TransactionalWrite`, registry, runner error wrapping) and adds the Grok Bot registration handoff subsection with `schemaVersion: 1` shape, determinism rules, and the dry-run preview path; `doctor` is added to the command surface table. Features note now reads "implemented" for D; the feature file flips active → done; INDEX reflects the transition. `help/entity_locations.md` and `README.md` describe the handoff location and the non-automatic caveat. `skill-update-notification.md` gets a Correction block pointing at ADR-035's `grokBot.materialize` amendment. Wrapup learnings and metrics appended. Task 0130 Solution and Testing sections record the implementation map and per-requirement evidence. (513b6b9)

## [0.3.22] - 2026-09-09

### Added

- **opt-in `grok-bot` install target with doctor diagnostic, marker-based ownership, and two materialize modes (task 0128, ADR-036).** New install-only target `grok-bot` (ADR-036): flat skill catalog into Grok Bot's Sand data root (`SAND_DATA` → `<home>/sand-data` → qualifying `<home>/agent-data`); opt-in via explicit `--targets grok-bot`, excluded from `all` and implicit config-driven selection; `--no-global` + Bot fails preflight. Two `--materialize` modes (`bridge` canonical copy under `<sandRoot>/.superskill/grok-bot/skills/<id>/` + thin `workflows/<id>/SKILL.md` pointer; `full` everything under `workflows/<id>/`). Marker-based ownership (`.superskill-origin.json` schema v1, per-workflow hashes); unmarked/foreign/malformed entries fail replace instead of overwrite. All writes inside one `FilesystemTransaction` with rollback. Install manifest gains optional `grokBot: { materialize }` field; receipts at `<sandRoot>/.superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json`. `update` threads the recorded mode into Bot reinstalls. New `superskill doctor --targets grok-bot [--json]` (exit 0 healthy/creatable, 1 broken, 2 usage). Core: `operations/grok-bot.ts`; `targets.ts` gains `INSTALL_TARGETS`/`InstallTarget`/`isInstallTarget`; Bot never joins execution dialect or rulesync paths; CLI install/update share `resolveInstallTargets` that filters Bot from non-explicit selections. Bot runtime is install-only: hooks/MCP/magents/scripts reported as skipped on install, never silently dropped. ADR-036 in `docs/00_ADR.md`; feature D + task0128; grok-bot target spec + discovery-channel spec; architecture, design, features, entity-locations, README updated. (21469bb)

### Fixed

- **reject grok-bot roots resolving into protected Sand trees (task 0128).** R6 requires never resolving a Sand root into `managed-skills/plugins/plugin-skills`; the resolver had no guard. Verify-pass SECUA finding repaired under `/sp-dev-verify 0128 --fix all`: reject protected-tree basenames (realpath-resolved, symlink-following, and creatable-missing env roots) with actionable SAND_DATA guidance. (9184457)

### Documentation

- **close 0128 with PASS verdict; split VPS host smoke to follow-up 0129 (feature D → done).** Operator decision 2026-09-09: AC12's authorized Grok Bot host smoke (slash discovery, argument passing, relative-resource invocation) is not performable from the development laptop and is split to follow-up task 0129, which carries the full host-evidence contract and requires explicit VPS authorization. 0128's AC12 narrowed to the locally-verifiable scope (docs sync + repository gates). Re-verify 2026-09-09: verdict PASS (R1-R10 MET, AC1-AC12 MET), gates green (lint/test 2279 pass/build/strict-core), Shippable PASS for feature D; 0128 testing → done; feature D synced to done. (cbe69b3)
- **record 0128 re-verify verdict PARTIAL with shippable gate.** `/sp-dev-verify 0128 --fix all` re-run 2026-09-09: R1-R9 MET (incl. new protected-tree guard), R10/AC12 PARTIAL pending authorized Grok Bot host smoke; Shippable FAIL for feature D until the host evidence lands. (c13cf5b)

### Other

- **capture grok-bot update warning instead of leaking it to stderr.** The "no Sand root resolves" update test exercised the `echoError` path without spying `process.stderr`, so the warning leaked into the dots reporter stream. Capture stderr and assert the skip warning, turning the leak into message coverage. (4a02df3)
- **retire `config/corpus-baseline.json` ratchet (spur ≥0.3.78 advisory).** Delete `config/corpus-baseline.json` (3789 lines) — spur 0.3.78 retired the legacy corpus ratchet. Drop `bun run corpus-check` from `spur-check` / `spur-check:full` scripts; keep it as an explicit, unsuppressed audit under `bun run corpus-check`. Update `AGENTS.md` and `docs/99_PROJECT_CONSTITUTION.md` comments to reflect the retired ratchet and the advisory status of the audit. (04dc168)

## [0.3.21] - 2026-09-05

### Fixed

- **fail closed on missing status in replay and judge backends.** (7eff93a)
- **close apps CLI review findings F1-F9.** (25d0a30)
- **close R1–R10 force-reverify residuals.** (5cba868)
- **harden path safety, lock integrity, and content transforms (R1-R10).** (516eb26)

### Changed

- **consolidate cc-skills meta-skill to v3.2.0 thin wrappers.** (d74ea18)
- **honest skill rewrite and slim expert-magent wrapper.** (b255614)

### Documentation

- **clarify Claude import emission copies CLAUDE_PACKAGE_FILES only.** (d237f74)
- **tighten data-vs-authority boundary across expert and platforms.** (8e7b2a0)
- **refresh 0082 and 0127 evidence line refs.** (3281e54)
- **markdownlint reformat for task corpus files.** (3a03876)
- **enhance the main agents.** (cec7622)
- **enhance the main agents.** (de9b2b9)
- **refresh 0126 Solution/Verification to current evidence.** (fc87823)

### Other

- **allow thin-wrapper commands to forward $ARGUMENTS.** (20e4125)
- **assert staging dir is cleaned after target mapping.** (022d8bc)
- **feature G Package Core → done (task 0126 recorded PASS).** (1c45af3)

## [0.3.20] - 2026-09-02

### Added

- **Install wire-up: `executeInstall` records provenance, new `update` verb ships (task 0124, R2).** `apps/cli/src/commands/install.ts` extends `executeInstall` to record provenance and registers the `update` subcommand, which compares manifests against upstream and re-installs stale marketplace plugins or reports stale bundled plugins. (238cd49)
- **Install provenance manifest and update comparison (task 0124, R1).** `packages/core/src/operations/install.ts` adds per-target install manifests recording installed file hashes against upstream snapshots, plus a pure update-comparison operation that detects stale plugins. `computeContentHash` extends to accept raw bytes; `materializeRepoSubdir` returns the fetched tree so callers can record the resolved ref. (5dd66a0)

### Fixed

- **`skill add` install output shows the actual target agents.** The success line printed only the canonical path, implying a single-agent install when emission actually covers all targets (or the `-a` subset). (eb4c80d)

### Documentation

- **`team-stark-children` magent package — copy-edit follow-up to the SOTA refresh (task 0125, feature C).** Mirror phrasing polish in `AGENTS.md` and both platform overrides (cost / shadow reasons made explicit; gitignore rationale restated), and add the CRITICAL tool-permissions row to the safety table. No rule-module depth change. (f007769)
- **`team-stark-children` magent package refreshed to SOTA (task 0125, feature C).** `magents/team-stark-children/AGENTS.md` and both platform overrides tighten the tool-priority ladder; the file compresses from 17,480 → 9,184 chars with all 16 headings preserved. `plugins/cc/skills/cc-magents/` syncs to the new `superskill magent` runtime — dead `spur status` / `spur init` invocations replaced with `spur self status` / `spur self init`, live nouns (`message`, `projects`, `self`, `builder`) + `superskill script` documented, nine target IDs surfaced — across the agent, four commands, and the skill references (workflows, platform-compatibility, main-agents/\*). Displaced depth from the prior AGENTS.md lives in rule modules 01–02; `superskill magent evaluate` returns aggregate 0.9135 (gate 0.90), safety baseline 0.5714 unchanged. (fce808b)
- **Install manifest and update verb documented (task 0123, feature B).** ADR-035 captures the design and risk tradeoffs; `docs/04_DESIGN.md` and `docs/05_FEATURES.md` carry the surface and feature status; tasks 0123/0124 record the AC and implementation; roadmap, architecture, design, features, and release docs synced in the same commit. (ac03fe1)

### Other

- **Spur `.spur` cleaned for spur 1.2 (bundled workflows/templates).** Legacy `.spur/workflows/` copies removed (workflows now ship bundled with `@gobing-ai/spur`); legacy `.spur/templates/` removed where present; `.spur/config.yaml` comments the stale `workflows.paths` and fixes the name/schema header. Full backup at `~/.config/spur/spur-cleanup-backup-20260831-2151.tgz`. (e658917)
- **`@gobing-ai/ts-*` dependencies bumped `0.4.42` → `0.4.51`** across the root catalog, `apps/cli`, and `bun.lock`. (67c53ee)
- **Corpus baseline and wrap-up memory updated.** (eb30bce)
- **Wrap-up memory updated.** (827ded0)

## [0.3.19] - 2026-08-26

### Documentation

- **cc-skills absorbs skill-doctor's filing bar into the evolve loop.** `references/workflows.md` replaces the advisory evolve-review checklist with an explicit warrant test: file a proposal only when the failure traces to a missing/wrong instruction on a named owning surface, one reusable rule would have prevented it, and the gap recurs or is severe alone — with explicit do-not-file cases (model variance, ignored-but-present instructions, restating/hedging) and "file nothing and say why" as a success outcome. `SKILL.md` wires the same bar into the Skeptic step of the two-call seam: the mechanical gate decides whether a change is _safe_, never whether it should _exist_. (f32c6a4)
- **update-skill residuals absorbed into the authoring references.** `best-practices.md` gains the iteration rule (add only what real usage proved necessary; replace guidance in place), `skill-creation.md` points its common-improvements guidance at it, and `red-flags.md` adds the over-structured-simple-skill flag — inverse of the existing missing-sections flag. (02dc4d3)
- **Scorer contract and the usage plane recorded as unbuilt.** `evaluation-framework.md` corrects the stale trigger-accuracy wording (distinct trigger _branches_, synonym clusters collapse — not phrase counting), defines labeled score bands (`excellent` 1.0 / `adequate` 0.8 / `weak` 0.4 / `poor` 0.2) with mandatory cite-or-fail notes, and records `skill_coverage` plus transcript-grounded evolve as named paths blocked on a transcript source this repo owns (spur history lives in the spur product, not here). `glossary.md` adds the static-plane/usage-plane distinction and the filing-bar term. (ee0fbbe)
- **Brainstorm record added** — absorb skill-doctor / update-skill into `cc-skills`: staged two-plane approach (Wave A prose + Wave B scorer craft now, Wave C usage plane gated on a source spike), pending operator taste-gate. (9de30eb)

## [0.3.18] - 2026-08-25

### Added

- **Standardized plugin-skill script authoring — path contract, cc-skills recipe, validate layout gate (task 0122, feature H1).** Three gaps kept the ADR-023 dual contract from being the actual authoring path: the help guide still told authors to _prefer_ `script run` for engines like `cc/validate-response`; `cc-skills` mixed `scripts/<skill>/` with `scripts/<feature>/` and said "Add skill-specific scripts" after scaffold; and `scripts-and-install.md` claimed validate/evaluate flag per-skill `scripts/` dirs when `validate.ts` never inspected the skill folder. Now the standard contract is the default: the plugin-scripts help guide is rewritten with an authoring recipe (layout → `script convert` → `node "$(superskill script path …)"` path invocation → tests beside the engine), explicitly states there is no plugin-script class SDK, and drops the prefer-registry guidance; `cc-skills` create / validate / evaluate / refine walk the same recipe with `scripts/<feature>/` naming and path-first invocation. `superskill skill validate` now errors (`field: _layout`) when a plugin skill (`plugins/<plugin>/skills/<name>/SKILL.md`) contains a `scripts/` or retired `extensions/` directory, via `isPluginSkillPath` + `checkPluginSkillLayout` in `packages/core/src/operations/validate.ts` — standalone skills (not under `plugins/*/skills/`) keep the agentskills.io skill-local `scripts/` convention, with residual-proof negative tests in `packages/core/tests/operations/validate.test.ts` and path-first structure tests in `plugins/cc/tests/structure.test.ts`. `ScriptRunner` stays argv-less, synchronous, and first-party-only (R4; JSDoc-only). Same-commit surface sync in `docs/04_DESIGN.md` (v2.9.1) and the feature AC block. (6902f58)

### Documentation

- **Task 0122 record added** — standardized plugin-skill script authoring (path contract, cc-skills, validate layout gate), status done, linked to feature H1. (ea67efe)

### Other

- **`.spur/config.yaml` upgraded to 1.2.** (8fb2388)
- **`@gobing-ai/ts-*` dependencies bumped `0.4.31` → `0.4.42`** across the root catalog, `apps/cli`, and `bun.lock`. (1f36e73)
- **`config/corpus-baseline.json` re-baselined.** En-dash escapes normalized to literal characters and the resolved 0089 `L4.anchor-subject-mismatch` warning dropped from the ratchet. (ebdd3ec)

## [0.3.17] - 2026-08-18

### Added

- **`script convert` rejects sources whose bundle still references `Bun.*` (task 0121, R1+R3).** `apps/cli/src/commands/script-convert.ts` ships a `BUN_GLOBAL_NODE_EQUIVALENTS` table (10 Bun→Node mappings) and a pre-write `findBunGlobals` scan; any surviving `Bun.argv` / `Bun.file` / `Bun.spawn` / `Bun.spawnSync` throws a frozen error naming each offending global by prop + bundle-relative line + Node equivalent, and writes no `.mjs`. Previously, `Bun.build({ target: 'node' })` silently produced a broken `#!/usr/bin/env node` twin that died at runtime with `ReferenceError: Bun is not defined`. Regression coverage in `apps/cli/tests/commands/script-convert.test.ts` (Bun.argv + Bun.file fixture → rejects, no `.mjs` left behind). (3b848c5)

### Documentation

- **Script run contract limits documented (task 0121, R2).** `apps/cli/src/commands/script-run.ts` adds comment contracts on `ScriptRunner` (argv-less + synchronous; flag-driven/async → standard contract) and `SCRIPT_RUNNERS` (first-party-only registry, `<plugin>` is a namespace key, not an extension point; cites `sp` `hook-run.ts` precedent). `docs/04_DESIGN.md` invocation standard now names convert's Bun-global rejection; `docs/help/how_to_organize_scripts_for_plugin_development.md` adds a pre-rejection paragraph + Bun→Node cheat sheet. (aefe962)

### Other

- **`config/corpus-baseline.json` en-dash escape normalized.** JSON re-emit converted `–` → `\u2013` across the legacy ratchet entries. No semantic change to the ratchet. (a36d58b)
- **Agent model config refreshed.** `omp-xf` and `omp-deepseek` commented out (unused); `pi-k3` (kimi/k3, capable-1) added; `zai/glm-5.2` → `5.3` for `omp-zai` and `omp-zai-volc`. (9d95c20)

## [0.3.15] - 2026-08-12

### Added

- **Plugin-scoped `install --prune` and flattened-dest markdown link rewrite (task 0114, feature F7).** Two coupled install-destination-fidelity improvements for flattened rulesync dests (codex, pi, opencode, antigravity, hermes). `superskill install --prune` is a new opt-in flag that runs _before_ the rulesync write loop and removes only `<plugin>-*` orphan dirs under the dest skills tree, replacing remaining `<plugin>-*` dirs so intra-dir leftovers vanish; other plugins' dest dirs are untouched, native plugin-tree dests (claude, grok, omp) are structurally exempt via `FLATTENED_PRUNE_TARGETS`, and `assertSafePathSegment(plugin)` gates every `rmSync`; default install (no `--prune`) stays purely additive, dry-run reports intent without writing (5 integration tests in `apps/cli/tests/commands/install-prune.test.ts`). The companion `rewritePluginTreeMarkdownLinks` (`packages/core/src/pipeline/rewrite-plugin-tree-links.ts`) rewrites `../skills/<name>/...` and `plugins/<plugin>/skills/<name>/...` references inside adapted SKILL.md bodies to `../<plugin>-<name>/...` so markdown links resolve after commands/subagents are flattened into `skills/<plugin>-<name>/` dirs; wired into `adapt-command.ts` and `adapt-subagent.ts` after `rewriteSkillReferences` (16 unit tests, 100% coverage; 1 adapt-command flow test). Docs: `--prune` flag row, dest-fidelity subsection, and `--prune` example added to `docs/help/cmd_install.md`; feature `F7` and task `0114` recorded. Full gate green — 2031 tests, 0 fail. (459ae70)

### Fixed

- **`bun run corpus-check` no longer drops the `task` subcommand.** `bun run` parses script strings itself (not via `/bin/sh`) and, for a script beginning with a bun-installed global binary followed by `task`, re-dispatches through a fast path that strips `task` from argv — so `spur task check --corpus` failed with `unknown command 'task'` under `bun run` while the identical `spur rule ...` scripts passed. The `corpus-check` script now invokes the spur shim through bun explicitly (`bun "$HOME/.bun/bin/spur" task check --corpus`), which bypasses the argv-drop; `bun run spur-check` is now green end-to-end. (047a3ca)

## [0.3.14] - 2026-08-12

### Documentation

- **Anti-hallucination consumer docs restored to the ADR-023 invocation order (H1 closure, #0087).** `plugins/cc/skills/anti-hallucination/SKILL.md`, `references/non-hook-enforcement.md`, `references/guard-implementation.md`, and `plugins/cc/README.md` now teach the staged `node "$(superskill script path cc anti-hallucination/validate_response.mjs)"` invocation as the standard/primary non-hook form and `superskill script run cc validate-response` as the optional registry form, matching ADR-023, `docs/04_DESIGN.md`, and H1. Contradictory "registry is preferred / staged twin is secondary" prose removed; the pending Spur Phase 4 workflow note and the `superskill hook run` form are unchanged. A content-invariant structure-test regression (`plugins/cc/tests/structure.test.ts:242-258`) locks the standard/optional labels and rejects repo-relative `bun plugins/cc/scripts` recipes; runtime untouched (R1). (ea84b7a)
- **Numbered docs and feature statuses synced to the current surface.** Docs 00–05 + 99 refreshed (ADR-014 amendment, Phase 2 command table, quality-module tree, F2/F3/H2 marked done, constitution tool bindings + corpus ratchet note); `file://` absolute reference links normalized to repo-relative paths in `design-doc-phase3.md` and tasks 0073/0077. (3b9cd5b)
- **README.md updated.** (0c14190)

### Other

- **`@gobing-ai/ts-*` bumped to ^0.4.28; corpus ratchet wired into `spur-check`.** `ts-ai-runner`, `ts-db`, `ts-runtime`, and `ts-utils` raised from ^0.4.19 across the workspace catalog and `apps/cli` dependencies (lockfile synced). `corpus-check` (`spur task check --corpus`) added to `spur-check` and `spur-check:full` so the two-sided legacy corpus ratchet gates every full run; AGENTS.md gate docs updated. (f07da11)
- **Corpus baseline accepted for terminal legacy tasks.** `config/corpus-baseline.json` ratchets 144 pre-existing L2–L4 findings across 80 terminal legacy tasks; new errors and stale baseline entries now fail the corpus gate. (595c6c0)

## [0.3.13] - 2026-08-09

### Fixed

- **Distribution staging moved from `prepublishOnly` to `prepack`; publish manifest version drift now fails the gate.** `npm pack` never runs `prepublishOnly`, so packing shipped stale gitignored copies from `apps/cli` (measured 23 minutes behind the repo) or silently packed nothing when they were absent. Staging now lives on `prepack`, which runs for both `npm pack` and `npm publish`; `prepublishOnly` keeps the publish-only gate. `findMarketplaceVersionDrift` fails `check-publish-manifest` on drift, verified by injecting drift (publish exits 1, no tarball). Includes AC2 end-to-end coverage for remote marketplace locators, `docs/help/release.md` (task 0113 T4), ADR-034 clause 4 amended to prepack, and 0112/0113 evidence reconciliation. (3985f23)

### Other

- **System-design principles folded into `AGENTS.md`.** New "Design & scope" section adds nine principles (layered growth, reuse-before-create, evidence-before-optimization, config minimalism, deterministic-over-implicit, delete-don't-layer, earned maintainability, out-of-scope-findings-are-notes, staged rollout), dropping ~60% that duplicated existing mandatory rules and trading-domain content foreign to this repo. (a13023b)
- **README.md updated.** (b8ed4fd)
- **CI: added a `workflow_dispatch` trigger for manual reruns, nudged the push-trigger dispatch, and re-subscribed / re-triggered the Actions event after a delivery miss.** (8912f0a, 27d1238, 6fb56f9, c6bb263)

### Added

- **Pi native extension loading via `plugin.json` `extensions` field.** `superskill install` now reads a `plugin.json` `extensions.pi` array (e.g. `["./hooks/pi/guard-extension.ts"]`) and installs Pi extensions natively to `.pi/agent/plugins/<plugin>/` with a generated `package.json` and registration in `.pi/agent/settings.json` `packages` — no `@vahor/pi-hooks` dependency required. Plugins without `extensions.pi` fall back to the existing `emitPiStyleHooks` `@vahor/pi-hooks` path, so the change is backward-compatible. (`apps/cli/src/commands/install.ts`)

### Fixed

- **`emitMagents` and `emitPluginRules` covered to clear the 90/90 coverage gate.** Bun 1.3.14 applies `coverageThreshold` per-file; `install.ts` sat at 89.41% lines because its two rule/magent emit paths had zero test coverage, causing `bun test` to exit 1 silently (no message) despite all tests passing. Both functions are now exported and covered by 17 new unit tests (`apps/cli/tests/commands/install-magents-rules.test.ts`) exercising no-op, auto-select, suffix/exact match, ambiguous-skip, dry-run, empty-assembly, global-dest, and rules copy/skip/dry-run/global branches. `install.ts` line coverage rose to 93.86%.
- **Test output leak in install tests.** `echo()` (from `@gobing-ai/ts-utils`) writes to `process.stdout`; the `executeInstall - codex native agent dispatch` describe block ran `executeInstall` with `verbose: true` and no stdout spy, leaking "Resolving plugin…", "Mapping plugin…", "Running rulesync…", and "Installed …" into the dots reporter. Added a `beforeEach` stdout/stderr spy to that block and to the new magents-rules test file, matching the established `spyOn(process.stdout, 'write')` suppression pattern used across all other install tests.
- **Two biome `useTemplate` lint infos in `install.ts`.** Converted `JSON.stringify(...) + '\n'` string concatenations to template literals in the Pi extension `package.json` and `settings.json` writers.
- **Remaining install leak closed in `install-pi-extension-bundle.test.ts`.** The pi-extension bundling test ran `executeInstall('demo', ['pi'], { dryRun: false })` with no stdout spy, so the non-dry-run completion `echo("Installed 'demo' to 1 target(s).")` (`install.ts` end-of-`executeInstall`) leaked into the dots reporter. Added the established `spyOn(process.stdout, 'write')` suppression in `beforeEach`, restored in `afterEach`.

### Other

- **Upgrade `@gobing-ai/ts-*` family from 0.4.15 to 0.4.19.** `ts-ai-runner`, `ts-db`, `ts-runtime`, and `ts-utils` bumped across root `package.json` catalog, `apps/cli` dependencies, and `bun.lock`. Transitive `ts-infra` resolves to 0.4.19. (`package.json`, `apps/cli/package.json`, `bun.lock`)

## [0.3.11] - 2026-08-02

### Added

- **Dispatch native Codex agent TOML alongside skills floor (`4063ee2`).** `superskill install` now emits per-agent TOML files to `~/.codex/agents/<plugin>-<agent>.toml` for the codex target, mirroring the Pi dual-emit precedent. The new `adaptSubagentToCodex()` adapter reads a platform-neutral `model-tier:` frontmatter field (`judgment` | `execution`, default `execution`) and maps it to Codex per-agent `model` + `model_reasoning_effort` via `CODEX_MODEL_TIERS` (gpt-5.6-sol/medium, gpt-5.6-luna/max). Raw Claude `model:` is never forwarded. A model-tier classification rubric (`cc-agents/references/model-tiers.md`) provides 4-signal classification (authority, blast radius, invocation, consumer) for authoring/evolve-time LLM judgment; install stays deterministic. ADR-033 records the decision.

### Documentation

- **Sync architecture, design, and features docs for Codex dual-emit (`4063ee2`).** Architecture conversion rules + target taxonomy updated; design install surface paragraph added; features Phase 7 entry added; F3 feature scenario added; tasks 0073/0086 AC checkboxes ticked.
- **Close task 0111 and open follow-up 0112 (`4063ee2`).** Task 0111 (Codex native agent dual-emit) closed with verify evidence; task 0112 tracks live verification of Codex agent discovery + model-key honoring (blocked by account usage limit, reset Aug 7).

### Added

- **Prefilter `sp/task-write-guard` before the spur task resolve spawn (`8da9762`).** The write guard now short-circuits before spawning a `spur task` resolve, avoiding an unnecessary process when the path isn't task-corpus-owned.
- **Demo team agent definitions (`768b297`).** Adds demo agent definitions under the spur config.

### Fixed

- **Cancel malformed F1 and recreate install-command as F3 (`2640b6f`).** A malformed feature entry was cancelled and the install-command feature was re-created as F3.

### Changed

- **Route git/gh spawns through `ProcessExecutor` and harden `deepMerge` (`a60b90c`).** Core process spawning for git and gh now routes through the `ProcessExecutor` abstraction; `deepMerge` hardened against edge cases.
- **Route native install spawns through `ProcessExecutor` (`bf6c66e`).** The CLI's native install spawns now route through `ProcessExecutor` alongside the core git/gh path.
- **Migrate legacy F0xx corpus into area-root tree IDs (`3a4a76d`).** The legacy F0xx feature corpus is re-IDed into the area-root tree structure.

### Documentation

- **Record ADR-032 (ProcessExecutor) and sync architecture diagram (`da56e06`).**
- **Fill area-root Goal/Scope/AC and H1 contract scenarios (`be21ca5`).**
- **Close 0110 with verify evidence and advance wayfinder E1 (`78493fc`).**

### Other

- **Upgrade spur config to schema 1.1 (ADR-033 executor tiers + planning blocks) (`6cd0aea`).**
- **Adopt `@gobing-ai/ts-runtime` and bump `ts-*` to 0.4.15 (`b419abf`).**
- **Restructure feature tree into 5 module areas (`61e79ac`).**
- **Update spur config (`a583d86`).**

## [0.3.9] - 2026-07-26

### Added

- **`superskill skill add/list/remove/update` subcommands (`fed97fe`).** The CLI gains full skill-lifecycle management subcommands under `skill`.
- **Canonical installer and three-tier per-target emission (`66e9407`).** Core gains a canonical installer that emits artifacts through a three-tier per-target dispatch.
- **Skills-ecosystem fetch fast path, hardened clone, and `SKILL.md` discovery — task 0100 (`0c85e27`, `7a53f95`).** Faster fetch path, safer clone flow, and skill discovery via `SKILL.md`.
- **Agent registry, Target bridge, and dual lock read/writers (`83d3a26`).** Adds `agents.ts` (target bridge, tier assignment — direct/symlink/translate, env overrides) and `locks.ts` (project `skills-lock.json` v1 + global `.skill-lock.json` v3 read/write); preserves newer lock versions, enforces the canonical-folder-hash invariant, and raises Biome `useNodejsImportProtocol` to error.
- **Bounded non-blocking stdin reader for hook & script runners (`4b9d5fe`).** Hook and script stdin readers in the CLI hardened with a bounded non-blocking stream reader.
- **Source parser, sanitizer, and YAML frontmatter ported to skills-ecosystem (`fc791fb`).** Vendor-parity tests guard the port.

### Fixed

- **Command content drift across all 18 slash commands; `ah_guard` and `validate_response` tightened; structure tests expanded — task 0108 (`4a32719`).**
- **`ah_guard` coupler detection refined; hook examples hardened; structure/hook-examples coverage extended — task 0108 (`b5c6075`).** Tightens `requiresExternalVerification` coupler detection; aligns `validate_response.ts`/`.mjs` guard API contract.
- **Anti-hallucination guard hardened; hook example scripts fixed; commands/skills/tests synced — task 0108 (`7336c47`).** Defensive path handling and quoting in `load-context`, `validate-bash`, `validate-write` examples; shellcheck violations fixed; new fixture coverage.
- **Evolve proposal lifecycle and proposals store hardened; tests extended — task 0107 (`52f7102`).** Architecture doc synced.
- **SECUA and architecture review fixes for 0106 and 0107 (`4080c44`).** skills-ecosystem: hardened `emit.ts` tier dispatch, `installer.ts` path-safety gates, `locks.ts` version-mismatch handling, `operations.ts` error envelopes and update diffing; CLI: extracts `parseCommandArgv` (shell-safe argv split) into `command-argv.ts`, fixes hook-run/install arg handling, tightens config/hooks/omp-hooks/evolve/refine/evaluate; adds `install.test.ts` and `command-argv.test.ts`.
- **Skills-ecosystem `emit`/`installer`/`locks`/`operations` hardened; test suites extended — task 0106 (`6dfdb20`).**
- **CLI helper tightness (`2a15373`).** `runOperation`, `script-run` stderr handling, and `skill migrate` guard tightened.
- **Anti-hallucination lifecycle verb patterns updated (`bd85c5c`).** `ah_guard` patterns and tests updated for new lifecycle verbs.

### Changed

- **Spur config updated (`2308112`).**

### Documentation

- **Feature index and A/B feature docs synced with completed phase 6 status (`53f70ea`).**
- **`npx` skills round-trip interop verified; ADR-028 recorded (`a6d18bb`).**
- **Task status updates after implementation (`d60957c`, `e1bad30`, `974066c`).**

### Other

- **Test-only: `echoError` stderr leak suppressed in skill-verbs test helper (`de47876`).**

## [0.3.8] - 2026-07-22

### Changed

- **Upgrade the `@gobing-ai/ts-*` dependency family from 0.4.9 to 0.4.11.** Direct dependencies
  (`ts-ai-runner`, `ts-db`, and `ts-utils`) and transitive `ts-infra`/`ts-runtime` now resolve to
  0.4.11. The upstream 0.4.10 process registry and 0.4.11 workflow-persistence observability
  argument are additive optional seams; superskill does not implement either seam, and its used
  agent, database, slash-command, and output APIs are unchanged.

### Bug Fixes

- **Pi & OMP plugin hook reconciliation on install (`mergePiHooks`, `generateOmpHookModules`).** Reinstalling a plugin for Pi or OMP now reconciles generated hook artifacts by plugin ownership instead of appending or skipping. Previously, an event move (e.g. `sp/context-session-stop` moving from `Stop` to `SessionEnd`) or target policy exclusion (e.g. `cc/anti-hallucination` excluded on Pi/OMP) left stale generated hook entries/files active forever. Ownership is proven via the `superskill hook run <plugin> <hookId>` command grammar (`hookRunKey`). Stale owned entries under all events in Pi's `.pi/hooks.json` and generated module `.js` files under OMP's `hooks/pre/` and `hooks/post/` are pruned prior to merging current policy results, while foreign plugin artifacts and user scripts are preserved. Upstream `sp` plugin update: re-installing `sp` moves `context-session-stop` to `session_shutdown`. (#0096)

## [0.3.5] - 2026-07-18

### New Features

- **Per-target prevent-stop profiles (`StopProfile: block | deny`).** A single `cc/anti-hallucination` engine now drives every host that can prevent a stop — Claude Code, Codex, and Hermes (`decision:"block"` via `Stop`), Gemini CLI / Antigravity (`decision:"deny"` via `AfterAgent`) — and `superskill install` emits the hook only to those targets. OpenCode / omp / pi / Grok cannot prevent stop and are gated out (no false-security no-op + no per-stop spawn). Antigravity targets automatically append `--profile deny` to the emitted hook command. A new `HOOK_TARGET_POLICY` / `applyHookTargetPolicy` filter in `apps/cli/src/hooks.ts` is wired into the Pi, Hermes, omp, and rulesync emit paths.
- **`superskill script convert <plugin> <rel>` — build portable `.mjs` twins.** Bundles a plugin-script `.ts` into a single Node-runnable ESM `.mjs` (Bun.build `target:node`), then post-processes Bun's output: forces `#!/usr/bin/env node` (replacing, not prepending — a `#!` on line 2 is a `SyntaxError` under Node) and strips the `import.meta.main` guard that Bun rewrites into a `__require` shape undefined under Node. The twin runs under bare Node on any install target — no Bun, no `type:module`. Reusable across plugins; superskill dogfoods it for its own `cc` plugin.

### Improvements

- **Block signal moved off exit 2 onto the stdout JSON `decision` field at exit 0.** Claude Code honors stdout JSON only at exit 0; exit 2 discards that JSON and surfaces stderr as a "blocking error" instead of clean feedback. The `cc/anti-hallucination` Stop hook and the `sp/task-write-guard` PreToolUse deny path (when Claude Code is the host) now emit `decision:"block"` / `permissionDecision:"deny"` JSON at exit 0. PreToolUse keeps the exit-2 + stderr fallback for non-Claude-Code hosts (no `CLAUDE_PROJECT_DIR`) that key off the exit code.
- **Repo dogfoods the public `script convert` CLI in `build:scripts`.** `package.json`'s `build:scripts` now runs `bun run apps/cli/src/index.ts script convert cc anti-hallucination/validate_response.ts` directly, and the private `scripts/build-plugin-scripts.ts` wrapper is deleted. The generated `validate_response.mjs` twin is committed and covered by a node-execution test that spawns it under bare `node`; `validate_response.ts` reads `process.env.RESPONSE_TEXT` (not `Bun.env`) so it runs under Node.

### Documentation

- **Scripts-and-install contract rewritten.** New `plugins/cc/skills/cc-skills/references/scripts-and-install.md` is the canonical reference for where skill executables live (`plugins/<plugin>/scripts/<feature>/`, never inside the skill folder) and how they reach install targets (dual contract: staged `.mjs` path vs. `script run` / `hook run` binary registry). The `cc-skills` family (SKILL.md + best-practices, platform-compatibility, quick-reference, security, skill-categories, skill-creation, skill-patterns, troubleshooting, workflows) is rewritten to make skill folders prose-only — `extensions/` is retired. The anti-hallucination docs and `plugins/cc/README.md` promote `superskill script run cc validate-response` to the primary non-hook form, with the portable `.mjs` twin as the secondary staged-path form. `cc-hooks/platform-limits.md` marks Codex and Antigravity Stop continuation as supported and documents the pi gating rationale.
- **`docs/help/how_to_organize_scripts_for_plugin_development.md`** documents the `script convert` workflow and the entrypoint-contract notes.

## [0.3.4] - 2026-07-17

### New Features

- **Marketplace registration source: `--marketplace-source github`.** `superskill install` now supports registering marketplaces as GitHub repos (e.g. `claude plugin marketplace add gobing-ai/superskill`) instead of only local directory paths. Local directory mode remains the default for authoring/dogfood. Grok and OMP install helpers mirror the source-mode choice. Includes a migration runbook for operators moving from directory to github-backed registrations. (#0086)
- **`superskill script run <plugin> <script-id>` — portable non-hook plugin scripts.** Non-hook scripts under `plugins/<plugin>/scripts/` are now invocable on every install target through the CLI binary, mirroring `hook run` for hook scripts. First registered script: `cc/validate-response` (anti-hallucination answer validator, exit 0/1 validation semantics). The dispatcher deep-imports script engines at build time (ADR-022), so skill docs no longer depend on repo-relative `bun` paths that break on install targets. Unknown script ids fail open with a stderr warning (version-skew posture, same as `hook run`). (#0087)
- **Plugin-level scripts staged on install for rulesync targets.** `mapPluginToRulesync` now copies `plugins/<plugin>/scripts/` into `.rulesync/scripts/<plugin>/` (preserving tree shape, not flattening into skills). `superskill install` then dispatches these to `~/.agents/scripts/<plugin>/` (global) or `<cwd>/.agents/scripts/<plugin>/` (project) for rulesync+hermes targets — native targets (claude/omp/grok) already receive `scripts/` through their own plugin install CLIs. This is the staging half of the portable scripts redesign (feature A): downstream path-helper and guide tasks will resolve `$(superskill script path <p> <id>)` against these staged files. (#0090)
- **`superskill script path <plugin> <rel>` — resolve staged entrypoints.** Skill docs can now use `$(superskill script path cc validate-response)` to resolve staged plugin scripts to absolute filesystem paths, removing the last hard-coded-path anti-pattern. Resolution searches `.agents/scripts/<plugin>/<rel>` (project) then `~/.agents/scripts/<plugin>/<rel>` (global). `--json` outputs a machine-readable object. Missing files fail closed (exit 2) — unlike `script run`'s fail-open-on-skew posture, path resolution is not version-skew-tolerant. Path traversal (`..`) and absolute rels are rejected (exit 1). (#0091)
- **Multi-file magents with per-target assembly.** Plugins may now ship a magent as a directory of section files (`IDENTITY.md`, `SOUL.md`, `USER.md`, `AGENTS.md`) instead of a single concatenated blob, and `select-magent` assembles the final agent per target (target-specific `AGENTS.<target>.md` overrides still win). `superskill install --magent <name>` selects one magent when a plugin ships several. The `identity` package and `mapper` grew the per-file discovery + assembly path; `bundled_plugin.md` and `cmd_install.md` document the new shape. (#0080, #0081)
- **cc constraint rules: discipline, harness-first, safety, verification.** The cc plugin ships four constraint rules under `plugins/cc/rules/` (`01-discipline.md`, `02-harness-first.md`, `03-safety.md`, `04-verification.md`) plus a README index. The rules codify the operator's mandatory-rule discipline: think before coding, surgical changes, fail-loud verification, and harness-first tool routing. They install as part of the standard cc plugin tree.
- **team-stark-children persona.** A new reference magent under `magents/team-stark-children/` (IDENTITY / SOUL / USER / AGENTS / CLAUDE / README) with per-target overrides for codex and pi (`overrides/codexcli/AGENTS.md`, `overrides/pi/AGENTS.md`). Demonstrates the multi-file magent assembly + override-selection path end to end.
- **Quote-aware `SPUR_BIN` tokenizer and O(1) session totals.** `parseSpurBinSpec()` splits `SPUR_BIN` overrides with quote-awareness, so paths containing spaces work when single- or double-quoted (unquoted spaces still separate argv tokens). `spContextPostTool` now writes running totals (reads/writes/tokens) to `.session.json`, and `spContextSessionStop` reads them O(1) instead of scanning the full ledger — eliminating the per-session-end O(n) scan.

### Bug Fixes

- **Refuse path-escaping plugin names and destructive clean-before-write targets.** `pathsNestOrEqual()` in `content/paths` now guards recursive `rmSync` from wiping the source tree when `outputDir` nests with or equals `pluginPath` (same bug class as bug-038). `resolveForSafety()` in `mapper` resolves through `realpath` so a symlink to home/cwd/root can no longer bypass the protected-path check. `assertSafePathSegment()` is enforced at four `install.ts` sites (marketplace name, omp plugin, `stagePluginScripts` plugin name, `resolvePluginRoot`). Tests cover nest refusal, symlink bypass, and segment rejection across all helpers. (#0090)
- **Preserve CRLF terminators on injected frontmatter lines.** `walkFrontmatter` split on `\n`, leaving a trailing `\r` on CRLF content; the injected name line and closer-injection lines then carried no `\r`, mixing LF into an otherwise-CRLF frontmatter block. Injected lines now carry the preserved terminator. Regression test covers name + closer injection under CRLF input.
- **Close anti-hallucination TLD denylist gaps and short-external-claim smuggle.** The TLD denylist gains `.test`, `.xyz`, `.cloud`, `.ing` so non-file `host:port` strings stop passing as `file:line` citation anchors (code-extension anchors `.sh`/`.ts`/`.js` remain valid; the denylist is TLD-only by design). The `<50`-char length floor now applies only when `requiresExternalVerification` is false, so short external claims ("The API returns a list.") can no longer smuggle past without a citation. `guard-implementation.md` updated to reflect the floor semantics.
- **Harden script-path traversal check and require regular-file resolution.** Replaces the substring `..` check with segment-wise `isUnsafeRel()`: blocks `../x` and `a/../b` while still allowing filenames like `file..ts`; also rejects Windows drive-letter absolute paths and backslash paths. Candidates must be a regular file (`statSync().isFile()`) so a directory never wins resolution; stat races are treated as a miss. Tests: 22 pass / 0 fail (added `file..ts` substring + dir-vs-file cases). (#0091)
- **Gate plugin scripts staging on non-native targets.** Native-only installs (claude/omp/grok) no longer dual-write to `~/.agents/scripts/<plugin>/`; the host plugin CLI owns `scripts/` for native targets. Mixed native+rulesync installs still stage for the rulesync half. The `needsSharedScriptsRoot` gate in `executeInstall` emits a verbose note instead of staging when every target is native; `stagePluginScripts` now takes `mapResult.scripts` (removing an `install-local` `countFilesInDir()` duplicate). Four integration tests cover native-only skip, hermes stage, mixed native+rulesync, and re-install refresh. (#0090)
- **Restore test env by mutation to preserve the `Bun.env` alias.** `install-omp-helpers.test.ts` reassigned `process.env = {...originalEnv}` in `afterEach`, replacing the global binding. `Bun.env` keeps pointing at the original env object, so every later test file had a split `Bun.env`/`process.env` alias — writes via `process.env.X` were invisible to `Bun.env.X` (surfaced as order-dependent pollution in task 0087's AC3 parity test). Fix restores env by mutation (delete added keys, `Object.assign` original values) so the alias stays intact.
- **Prevent false-positive CLI-verb matches from YAML frontmatter.** The CLI-verb matcher was matching tokens inside YAML frontmatter, producing false-positive verb hits. Frontmatter is now excluded from the match scope.

### Documentation

- **Plugin-scripts guide rewritten for the dual contract.** `docs/help/how_to_organize_scripts_for_plugin_development.md` was rewritten to match the shipped install-staging + `script path` redesign (feature A): standard contract (staged path via `$(superskill script path <p> <rel>)` + portable Node/sh runner per Entrypoint Contract v1) vs optional contract (`script run` / `hook run` binary registry, ADR-022). Documents the install staging roots (native plugin tree for Claude/OMP/Grok; `~/.agents/scripts/<plugin>/` for rulesync/hermes), path-helper exit codes (0 found / 2 not-found fail-closed / 1 invalid), updated decision tree and anti-patterns (revised former "never copy scripts" row; bans hard-coded cache paths and assuming Bun on targets). Help index blu…
- **ADR chain syncs the plugin-scripts dual contract.** Added ADR-023 (plugin scripts dual contract — install staging + path invocation; optional CLI absorption; supersedes ADR-015's underspecified "copied on install" wording) and ADR-024 (amends ADR-022 to cover the **script dispatcher family** `hook-run.ts` + `script-run.ts` rather than the hook dispatcher alone). Surface docs aligned: `docs/04_DESIGN.md` plugin-scripts section, `AGENTS.md` ADR-022 exception note, `docs/help/bundled_plugin.md`. Grep drift gate clean for authoritative/surface docs. (#0095)
- **cc plugin README synced with current codebase.** `plugins/cc/README.md` had drifted from the shipped plugin: marketplace version bumped 0.3.0 → 0.3.3, three stray `</input>` corruption artifacts removed, Platform Compatibility rewritten to split native plugin installs (claude/omp/grok) from rulesync mapping (codex/gemini/pi/opencode/antigravity/hermes/openclaw), scripts row updated for the ADR-023 dual contract (`$(superskill script path …)` staging + `script run`/`hook run` binary registry), and a previously-undocumented `rules/` entity (four constraint rule files + README, emitted via `emitPluginRules`) added as section 6.

## [0.3.3] - 2026-07-15

### New Features

- **Harness-aware main agents (task 0080).** `cc-magents` promotes spur + superskill as first-class infrastructure: expanded platform-capability matrix and harness row (`references/platform-compatibility.md`), harness-usage workflow (`references/workflows.md`), SKILL.md rubric dimensions that reward harness positioning. Canonical magent template (`packages/core/src/templates/magent/default.md`) gains Harness & Infrastructure, Tool Discipline, Verification, and Platform Padding sections. Gold-master reference main agents for Claude Code, Codex, Pi, Omp, OpenClaw, Hermes, and Grok live under `plugins/cc/skills/cc-magents/references/main-agents/` and evaluate at Grade A under `superskill magent evaluate`.
- **First-class `magents/` install support (task 0081).** Plugins may now ship a top-level `magents/<kebab-name>/` directory with per-target variant files (`AGENTS.md`, `AGENTS.<target>.md`, `CLAUDE.md`, `CLAUDE.claude.md`). `superskill install` discovers and stages these during `.rulesync/` mapping, then for each target selects the best variant (target-specific override wins over the common `AGENTS.md` fallback; claude additionally accepts `CLAUDE.claude.md` / `CLAUDE.md`), shims plugin-scoped skill references via `rewriteSkillReferences`, and writes `AGENTS.md` (or `CLAUDE.md` for claude) to the project root or the target's per-user global config dir. A new `--magent <name>` CLI option selects a specific magent when a plugin ships several; a single magent auto-selects; an unknown name fails loudly. `MapResult` gains a `magents` count surfaced in `--verbose` output. New `selectMagentVariant` / `adaptMagentForTarget` / `magentOutputFilename` / `magentGlobalDir` exports in `@gobing-ai/superskill-core`. 18 unit tests + 9 integration tests cover all 8 acceptance scenarios. (`packages/core/src/mapper.ts`, `packages/core/src/pipeline/select-magent.ts`, `apps/cli/src/commands/install.ts`, `plugins/cc/skills/cc-magents/references/platform-compatibility.md`, `plugins/cc/skills/cc-magents/references/workflows.md`)

### Bug Fixes

- **Anti-hallucination guard no longer nags about your own code (0077 R1 residual).** `WEAK_KEYWORD_PATTERN` included `function` and `method`, and `CLAIM_COUPLER_PATTERN` cannot tell "the function returns early" (local code — needs nothing) from "the API returns a list" (external — needs a citation). Since the guard is live on every Stop, ordinary implementation talk — the most common sentence shape in a coding reply — demanded source citations plus a `Confidence:` line, costing one spurious block per stop. Task 0077 R1 added the coupler gate to stop _bare vocabulary_ triggering but left this residual, and certified R1 MET using a coupler-free fixture (`"Added a helper function… refactored the method"`) that never exercised the gap. `function`/`method` dropped from the weak set; `api|library|framework|sdk|package|endpoint|documentation` retained, so every previously-pinned positive still blocks. New regression test carries a coupler and asserts no trigger — the shape the old fixtures structurally could not catch. (`plugins/cc/scripts/anti-hallucination/ah_guard.ts`, `plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts`)
- **A hostname:port no longer passes as a `file:line` citation.** The 0079 anchor pattern `name.ext:digits` also matched `example.com:8080`, so mentioning a server address cleared the citation gate without any evidence. Now denylists common TLDs. Deliberately a TLD denylist rather than a code-extension allowlist: an unrecognized extension would _uncredit_ a real anchor and block an evidenced reply (the exact 0079 failure mode), whereas no source file ends in `.com`/`.io`/`.dev`. All 16 real anchor forms verified still credited. (`plugins/cc/scripts/anti-hallucination/ah_guard.ts`)
- **`validate_response.ts` no longer hangs when run manually.** With nothing piped, `readStdinText` read `/dev/stdin` unconditionally; an interactive terminal never sends EOF, so the CLI blocked forever with no prompt (confirmed under a pty: `timeout` exit 124). Now short-circuits on a TTY, mirroring the guard already at `ah_guard.ts`'s entry point. The check is injectable, so the reader tests pin it explicitly instead of depending on whether the test runner has a terminal. (`plugins/cc/scripts/anti-hallucination/validate_response.ts`, `plugins/cc/scripts/anti-hallucination/tests/validate_response.test.ts`)
- **Install no longer corrupts CRLF files or binaries; manifest errors are actionable.** `applyFrontmatterChange` now preserves CRLF endings (yaml emits LF, so echoing LF delimiters into a CRLF file produced mixed endings — the exact bug the module exists to prevent). `isTextFile` handles dotless names (e.g. `Makefile`) and round-trips UTF-8 for undeclared extensions — a NUL-free binary would otherwise be silently corrupted by the rewrite. `resolvePlugin` wraps ZodError with the manifest path and offending field(s) so a raw ZodError dump is no longer the user-facing CLI error. (`packages/core/src/content/frontmatter.ts`, `packages/core/src/content/backup.ts`, `packages/core/src/mapper.ts`)
- **Dry-run message clarifies staging; empty omp hook names fall back to `hook`.** The dry-run banner now states that `.rulesync/` staging is always refreshed — dry-run suppresses writes to install targets, not to staging. `deriveHookName` falls back to `'hook'` when the stripped token is empty, so a trailing glob/redirect no longer writes a hidden `.js` module that omp's loader wouldn't pick up. (`apps/cli/src/commands/install.ts`, `apps/cli/src/omp-hooks.ts`)

### Documentation

- **Guard docs realigned with the shipped hook wiring.** `docs/04_DESIGN.md`, `docs/help/bundled_plugin.md`, and the `anti-hallucination` skill's `guard-implementation.md` still documented the Stop hook as `bun ${CLAUDE_PLUGIN_ROOT}/scripts/anti-hallucination/ah_guard.ts` and described `main()` as reading `$ARGUMENTS`. The plugin actually ships a portable PATH command (`superskill hook run cc anti-hallucination`, dispatched by `apps/cli/src/commands/hook-run.ts`) and resolves payloads from stdin first (`transcript_path` / `agent_end`), with `$ARGUMENTS` as the legacy/test channel — `plugins/cc/README.md` documented the current design, but the design/help docs had drifted, so `guard-implementation.md` was instructing users to wire the path-based form that was rejected for portability. (`docs/04_DESIGN.md`, `docs/help/bundled_plugin.md`, `plugins/cc/skills/anti-hallucination/references/guard-implementation.md`)

## [0.3.2] - 2026-07-14

### New Features

- **Codex and Cursor plugin manifests added at the repo root.** The `cc` plugin now ships declarative manifests for the Codex and Cursor plugin marketplaces alongside the existing Claude Code marketplace config — `.codex-plugin/plugin.json` (metadata only) and `.cursor-plugin/plugin.json` (metadata + `skills` + `hooks`), mirroring the layout used by the Superpowers vendor sample. The Cursor manifest references a new `plugins/cc/hooks/hooks-cursor.json` that ports the anti-hallucination `stop` hook to Cursor's native hook schema (`version: 1`, lowercase event names), so the guard resolves on Cursor the same way `superskill hook run cc anti-hallucination` already resolves on Claude Code. (`.codex-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `plugins/cc/hooks/hooks-cursor.json`)

### Bug Fixes

- **Anti-hallucination guard recognizes `Confidence: **HIGH**` (bold-on-value).** The `SOURCE_PATTERNS` confidence regex only allowed markdown bold around the label (`**Confidence:** HIGH`), not around the value. A turn ending `Confidence: **HIGH** — verified via endpoint` was missed, so the Stop hook blocked despite a present confidence level. The regex now accepts optional bold on either side (`Confidence: \**(?:HIGH|MEDIUM|LOW)\**`), covering both bold-on-label and bold-on-value forms. 2 new test cases cover the bold-on-value shape. (`plugins/cc/scripts/anti-hallucination/ah_guard.ts`, `plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts`)

## [0.3.1] - 2026-07-13

### Bug Fixes

- **Anti-hallucination guard no longer false-positives on metrics and engineering citations (task 0079).** The guard's version-number regex `/\bv?\d+\.\d+(?:\.\d+)?\b/` treated every 2-part decimal as a software version, so coverage percentages (`94.87%`), ratios, durations, and pasted test output tripped `requiresExternalVerification` on exactly the most evidenced turns — a `/sp:dev-verify` verdict with `file:line` anchors and `1626 pass / 0 fail` was blocked. Replaced with cue-gated patterns: a decimal only counts as a version when a cue is present (`v2.0`, `version 2.0`, `release 1.4`, `semver 1.2.3`, or 3-part `1.2.3` not followed by `%`). `SOURCE_PATTERNS` now also recognizes `file:line` anchors, `exit 0`/`exit code 0` lines, and `N pass / M fail` test-result lines as valid source citations — coding agents cite via file anchors and pasted command output, not just `Source:` URLs. A bare fenced code block alone is intentionally not credited (too broad). The guard keeps its teeth: an uncited external claim that mentions a version is still blocked. 75 anti-hallucination tests pass (6 new). (`plugins/cc/scripts/anti-hallucination/ah_guard.ts`, `plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts`, `plugins/cc/skills/anti-hallucination/references/guard-implementation.md`)

## [0.3.0] - 2026-07-12

### New Features

- **`superskill install` supports Grok as a native Claude-format plugin target** (task 0078). Grok Build (xAI TUI ≥ 0.2.93) is a first-class target peer of Claude/OMP: `TARGETS` gains `'grok'` (no rulesync maps); `install.ts` registers the marketplace via `grok plugin marketplace add`, then installs the plugin directory with `grok plugin install <pluginRoot> --trust` (path form — Grok does not accept `plugin@marketplace`). Idempotent re-install best-effort uninstalls first; dual-path verbose warning when grok + rulesync skill targets share one install. No command→skill adapt and no slash-dialect rewrite (native `/plugin:command`). (`packages/core/src/targets.ts`, `apps/cli/src/commands/install.ts`)
- **Install hardening: marketplace-name path traversal blocked, spawn exit codes checked, OMP hook module generation hardened, evolve gate no longer ENOENTs on rejection** (task 0076). A bug-hunt found four attack/crash vectors in `superskill install`: (1) marketplace names flowed unchecked into a cache `rmSync` — a name like `../../etc` would delete the user's `$HOME` cache. Now `assertSafePathSegment` rejects anything that is not a single path segment before any filesystem operation. (2) `defaultRunClaudeInstall` / `defaultRunOmpInstall` discarded the spawned process exit code — a failed install silently reported success. New `runCheckedCommand()` wraps `Bun.spawn`, awaits `exited`, and throws on non-zero exit. (3) Generated OMP hook modules interpolated command tokens with template strings — a single quote or backtick in a hook command produced a syntax-error module. Now `JSON.stringify(p)` quote-escapes the token, and `oneLine()` scrubs newlines from comment interpolations so no command can break out of a `//` comment. (4) The interactive evolve gate rejected proposals by deleting their backup file, but a parallel rejection branch re-typed the consumed path and crashed with ENOENT. Extracted `finalizeApply()` shared tail so all 3 gate-rejection sites skip the consumed backup cleanly. (`apps/cli/src/commands/install.ts`, `apps/cli/src/omp-hooks.ts`, `apps/cli/src/operations/evolve.ts`)

### Bug Fixes

- **Core content parsing hardening: CRLF frontmatter, scoped name injection, source-delete guard in package, YAML scalar escaping** (tasks 0075 + residual review). Four classes of input-handling bugs in `packages/core`: (1) `parseFrontmatter` hardcoded the delimiter offset to `4`, but CRLF openers/closers are 5 chars — a Windows-edited SKILL.md had its body prefixed with a stray `-`. Now uses the matched delimiter's actual length. (2) `setSkillName` did a global string replace on the entire file — a fenced `name:` line inside a markdown example got rewritten to the canonical name. Now scopes the edit to the frontmatter block. (3) `packageSkill` computed `outputDir` from user input without checking it against the source skill dir — passing the parent of the skill dir (or `tmpDir` directly in the flat-`.md` layout) caused `rmSync` to delete the source before copying from it. Now refuses with an explicit error. (4) `quoteYaml` left `\n`, `\r`, `\t` raw inside quoted scalars — a multi-line agent description in a Claude Code `<example>` block broke the emitted YAML line and made the whole agent file unloadable. Now escapes all three. (`packages/core/src/content/frontmatter.ts`, `packages/core/src/mapper.ts`, `packages/core/src/operations/package.ts`, `packages/core/src/pipeline/yaml-utils.ts`)
- **Dev-review residuals: 18 findings across `packages/core` and `apps/cli` resolved** (tasks 0075 + 0076, full `/sp:dev-review --fix all`). Beyond the parsing/input bugs above, the full review surfaced and fixed: bare skill names now resolve to `skills/<name>/SKILL.md`; marketplace plugin roots anchored-validated against absolute paths; `checkBodyLinks` excludes fenced code blocks (`computeFencedLineSet`); `slashSyntax` regex anchored to line-start/whitespace (no path false-positives); canonical hook-event taxonomy consolidated into a single `content/hook-events.ts` module; templates moved from `apps/cli/src/templates` into `packages/core/src/templates` so core owns its assets natively (CLI `build:bundle` copies at build time); `findFrontmatterBounds()` extracted as a shared primitive consumed by `parseFrontmatter` + `extractBody` (CRLF-safe); dead `extractSkillsFromBody` deleted (zero prod callers); CLI residuals — `stepApply` frontmatter prepend guarded with try/catch, OMP install entry selection now matches `--global` scope, `--targets` parsing filters empty segments, `copyDirectory` uses `lstatSync` to skip symlinks, `hook-run` replaces inline `require('node:fs')` with the top-level import, empty evaluation history now echoes a message instead of silent output, `evalGate` context literal unified into `buildEvalGateContext()` across 3 duplicate sites, canonical-hooks walking collapsed into a single `flattenCanonicalHookEntries()` generator, `CANONICAL_TO_PI_EVENT` renamed to `CANONICAL_HOOK_EVENTS` and exported from `hooks.ts` as the single home for the event taxonomy. (`packages/core/src/*`, `apps/cli/src/*`)
- **Scaffold templates embedded directly in Bun bundles** (`scripts/builder.ts`, `apps/cli/build.ts`). Previously the Bun-bundled CLI required a `templates/` runtime asset on disk. Templates are now embedded as inline string imports during the build, so the standalone binary needs no asset sidecar.

## [0.2.19] - 2026-07-10

### Bug Fixes

- **Installing a second plugin no longer overwrites the first plugin's hooks** (pi + hermes targets). `emitPiStyleHooks` and `emitHermesHooks` previously wrote hooks.json with only the current plugin's entries, silently destroying hooks from any previously-installed plugin. Installing `sp` after `cc` wiped cc's `stop`/`agent_end` anti-hallucination hook from both `~/.pi/agent/hooks.json` and `~/.hermes/hooks.json`. Two new merge helpers — `mergePiHooks` (deduplicates by command string) and `mergeCanonicalHooks` (deduplicates by `(matcher, command)` signature) — read the existing file, concatenate per-event arrays, and skip duplicates so re-installing the same plugin is idempotent. Corrupt or unparseable hooks.json falls back to a fresh start instead of crashing. (`apps/cli/src/hooks.ts`)
- **OMP generated hook matcher guard now matches case-insensitively and supports regex semantics**. The generated `.js` hook modules used `event.toolName !== 'Write|Edit'` — a strict string comparison that never matched because OMP passes lowercase tool names (`"write"`, `"edit"`) while canonical matchers are PascalCase regex (`"Write|Edit"`). The alternation `|` was also treated as a literal character, not regex OR. Replaced with `!new RegExp("Write|Edit", 'i').test(event.toolName)` — case-insensitive regex test that correctly handles alternation, anchors, and the case gap. (`apps/cli/src/omp-hooks.ts`)
- **Hermes merge no longer drops existing entries for the same event key** (root cause of the hermes merge bug). `mergeCanonicalHooks`'s `signatureOf` function assumed the Claude Code nested format (`{ matcher, hooks: [...] }`) but the canonical format produced by the rulesync transform is flat (`{ type, command, matcher, timeout }` per entry). The signature function read `def.hooks` (undefined in flat format) → produced `*|` (empty) for every entry → all entries for the same event key deduped to the first one, dropping subsequent plugins' hooks. Fixed `signatureOf` to handle both formats: if `def.hooks` exists (nested), signature from inner hooks; otherwise signature from the flat entry's own `type`/`command`/`timeout` fields. (`apps/cli/src/hooks.ts`)

### Improvements

- **Merge test coverage added**: 8 new tests across `hooks.test.ts` covering pi-merge (overwrite→merge, idempotent re-install, same-event merge from different plugins, corrupt file recovery) and hermes-merge (flat canonical format dedup, nested format dedup, cross-plugin same-event merge, idempotency). OMP matcher guard tests updated for the new regex-based assertion format. Install-hooks and hook-emit test names updated from "copies" to "merges" to reflect the new behavior. 1321 tests pass, 0 fail. (`apps/cli/tests/hooks.test.ts`, `apps/cli/tests/omp-hooks.test.ts`, `apps/cli/tests/commands/install-hooks.test.ts`, `apps/cli/tests/commands/hook-emit.test.ts`)

## [0.2.15] - 2026-07-10

### New Features

- **`superskill install` supports OMP targets as native Claude Code plugins** (task 0073). OMP (`oh-my-pi`) was previously installed via a surrogate `pi-push` shim that copied skills into a static directory. OMP is now a first-class native target: a new `omp-hooks.ts` module (`generateOmpHookModules`) converts the canonical rulesync `hooks.json` into CommonJS `.js` hook modules under `hooks/pre` and `hooks/post`, mapping `preToolUse`→`tool_call`, `postToolUse`→`tool_result`, `stop`→`agent_end`, `sessionStart`→`session_start`, `sessionEnd`→`session_shutdown`, `preCompact`→`session_before_compact`. `install.ts` gains `runOmpInstall` dependency, `resolveOmpInstallPath`, and `postInstallOmp` helpers, wired into the omp dispatch branch so OMP installs as a real plugin while still skipping dry-run and echoing in verbose mode. (`47bff81`; `apps/cli/src/omp-hooks.ts`, `apps/cli/src/commands/install.ts`)

### Bug Fixes

- **Plugin/CLI hook version skew degrades gracefully instead of blocking** (ADR-020, task 0074). Unknown hook ids in `superskill hook run` previously returned the universal block signal (exit 2), causing blocked Stops and agent loops when a plugin shipped hooks the installed CLI didn't recognize. Unknown hooks now fail open: exit 0 + a stderr skew warning naming the installed CLI version. The 2026-07-10 incident — Claude Code sessions flooded `unknown hook` errors after a plugin added hooks ahead of the installed CLI — is resolved by this change. (`4e56334`; `apps/cli/src/commands/hook-run.ts`)
- **`minCliVersion` install gate prevents hook/skill mismatch** (ADR-021, task 0074). `superskill install` now honors an optional `minCliVersion` floor in the plugin's canonical `hooks.json`: below the floor it warns and skips all hook emission while skills, commands, and subagents still install normally. This prevents a plugin from emitting hooks that call command shapes the installed CLI doesn't understand. The CLI version itself is now compiled in via `src/version.ts` (JSON import, embedded by Bun into the compiled binary's virtual FS), replacing a runtime `readFileSync` probe that was broken in the compiled binary — `import.meta.dir` resolves to `/$bunfs/` which has no `package.json` on disk, making the version gate silently inert. The new approach works correctly across dev source, JS bundle, and compiled binary. (`4e56334`; `apps/cli/src/version.ts`, `apps/cli/src/commands/install.ts`, `apps/cli/src/commands/hook-run.ts`)
- **`hook-run` uses exit-code-based decisions for cross-agent compatibility**. Codex rejects Claude-canonical JSON with `unsupported permissionDecision: allow`. The hook runner now uses exit codes instead of JSON output: exit 0 + empty stdout = allow, exit 2 + stderr = deny (both Claude Code and Codex document exit 2 as block). Also registers the 3 sp context hooks (`session-start`, `post-tool`, `session-stop`) as inline runners so they resolve instead of producing `unknown hook`. (`418894e`; `apps/cli/src/commands/hook-run.ts`)
- **`install` honors `HOME_DIR` in per-target skill count and path resolution**. The per-target verbose echo computed the skills dir with `os.homedir()` (honors `HOME`), but rulesync resolves home with `process.env.HOME_DIR ?? os.homedir()`. In CI the runner's `~/.agents/skills/` was empty, so `countSkillsInDir` returned 0 and the regression test failed; locally it passed accidentally because the developer's real skills dir was populated. Added `resolveHomeDir()` helper mirroring rulesync's resolution; replaced three call sites. No behavior change for users who don't set `HOME_DIR`. (`c51c487`; `apps/cli/src/commands/install.ts`)

### Improvements

- **Workspace catalog centralizes `@gobing-ai/ts-*` versions** (following the spur-new pattern). Root `package.json` gains a Bun `catalog` block pinning `ts-ai-runner`, `ts-db`, and `ts-utils` at `^0.4.6`; `apps/cli` and `packages/core` dependencies reference `catalog:` instead of hardcoding versions. Adding/upgrading a shared package now means editing one line at the root instead of hunting across workspaces. (`acac4ee`; `package.json`, `apps/cli/package.json`, `packages/core/package.json`)
- **CLI `build` emits a compiled binary; npm bundle moves to `build:bundle`** (following the spur-new pattern). `bun run build` now produces `dist/superskill` — a standalone Mach-O 64-bit binary (64 MB, 804 modules, ~101 ms compile) via `bun build --compile`. The npm JS bundle (`dist/index.js` with embedded templates/rubrics) moves to `bun run build:bundle`, still run by `prepublishOnly` before npm publish. The compiled binary correctly reports its version in all three execution contexts (source, bundle, binary) thanks to the `version.ts` JSON-import fix. (`acac4ee`; `apps/cli/package.json`)
- **OMP install helpers covered to clear the 90/90 coverage gate**. Stubs `Bun.spawn` directly (env-PATH manipulation has no effect — Bun snapshots PATH at process start) and exercises `defaultRunOmpInstall`, `resolveOmpInstallPath`, and `postInstallOmp`. Each helper carries TSDoc to satisfy the `every-export-has-tsdoc` rule. `install.ts` coverage rose from 87.50% fn / 84.60% line to 96% fn / 98.93% line; full repo at 99.75% fn / 98.73% line. (`59195a8`; `apps/cli/tests/commands/install-omp-helpers.test.ts`)

### Documentation

- **ADR-020 (fail-open policy)** and **ADR-021 (`minCliVersion` compat contract)** recorded in `docs/00_ADR.md`; the canonical `hooks.json` `minCliVersion` config shape documented in `docs/04_DESIGN.md`. (`4e56334`; `docs/00_ADR.md`, `docs/04_DESIGN.md`)
- **Task 0073 refined** with R-numbered requirements, `file:line` Solution citations, and coverage claim to pass `spur task check`. (`758c708`; `docs/tasks/0073_*.md`)

## [0.2.12] - 2026-07-07

### Bug Fixes

- **`superskill install --verbose` reports actual on-disk skill count for each target** (regression test coverage added in `apps/cli/tests/commands/install.integration.test.ts:593-645`). The per-target verbose line previously printed `result.skillsCount` from rulesync — a diff count that decays to 0 on no-op re-installs. A user re-running `superskill install cc --verbose` against an already-populated `~/.gemini/antigravity-cli/skills/` saw `antigravity-cli: 0 skill(s) at /Users/robin/.gemini/antigravity-cli/skills` even though 65 skills were sitting there. The fix walks the target's skills dir after the rulesync run and reports the count of directories containing `SKILL.md` (the format every consumer reads); in dry-run mode the dir doesn't exist yet, so the code falls back to the diff count. The `packages/core/src/targets.ts` map gains a new `TARGET_GLOBAL_SKILLS_RELDIR` export (verified against rulesync 8.29.0 source and the task 0072 live smoke) so the install loop resolves each target's landing path consistently across global and project modes. The new helper `countSkillsInDir(skillsDir)` is added at the end of `apps/cli/src/commands/install.ts`. The same commit also fixes a separate double-echo bug: in `--verbose` mode the hook-emit line for each surrogate target (`pi` / `omp` / `hermes`) was printed twice — once at the dispatch site (`install.ts:290, 278, 246`) and once in the post-loop echo block. The post-loop echo at `install.ts:311-323` is now gated on `!options.verbose`; verbose mode already echoes each result at the dispatch site, non-verbose mode still surfaces the hook results for the user via the post-loop fallback (preserving the design §6 "no silent drop" invariant). The `apps/cli/tests/commands/install.integration.test.ts:490-547` regression tests were updated to distinguish the two semantically distinct `pi:` / `omp:` / `hermes:` lines (rulesync per-target vs hook-emit) so future regressions in either surface are caught independently. After fix, `superskill install cc --verbose` output shows e.g. `codex: 241 skill(s) at /Users/robin/.agents/skills`, `antigravity-cli: 65 skill(s) at /Users/robin/.gemini/antigravity-cli/skills`, `antigravity-ide: 219 skill(s) at /Users/robin/.config/skills` — each line now reflects the actual inventory the user can `ls` to verify, not a transient diff. (`c572efb`; `apps/cli/src/commands/install.ts`, `packages/core/src/targets.ts`, `apps/cli/tests/commands/install.integration.test.ts`)

## [0.2.11] - 2026-07-07

### Bug Fixes

- **`superskill install` routes Antigravity targets to their native rulesync generators** (task 0072, regression introduced in `eb183b4` 2026-06-23). `TARGET_TO_RULESYNC['antigravity-cli']` and `TARGET_TO_RULESYNC['antigravity-ide']` were mapped to `'codexcli'`, which writes global skills to `~/.agents/skills/` — a directory neither the Antigravity CLI (`agy`) nor the Antigravity IDE ever reads. After the rerouting, every `superskill install` against a plugin with more than a handful of entities silently dropped ~25 of ~60 skills from the agy `/skills` UI (e.g. `/sp-dev-brainstorm`, `/sp-super-coder`) and from the IDE's global skills picker. agy reads from `~/.gemini/antigravity-cli/skills/` and the IDE reads from `~/.gemini/config/skills/` — both confirmed by the rulesync source (`vendors/rulesync/src/features/skills/antigravity-{cli,ide}-skill.ts` + `constants/antigravity-paths.ts`) and the official Google Antigravity docs. The fix reverts the two Antigravity mappings to their native rulesync strings (`'antigravity-cli'` / `'antigravity-ide'`), so skills now land in the directory the consumer reads. The unification for `codex` / `pi` / `omp` (all reading `~/.agents/skills/` natively) is preserved; only the Antigravity rows are corrected. `TARGET_TO_RULESYNC_HOOKS` was already correct (per the 2026-06-23 amendment's own exception) and is unchanged. `TARGET_SKILLS_RELDIR` (project-mode path) was already correct and is unchanged. ADR-010 amendment 2026-07-07 added to `docs/00_ADR.md` superseding the 2026-06-23 amendment for the Antigravity targets only. Downstream docs and tests synced: `docs/03_ARCHITECTURE.md:297-298` (target table), `docs/help/cmd_install.md:48-49, 142-150` (output-location table + mermaid), `packages/core/tests/targets.test.ts:25-26` (assertion + comment), `apps/cli/src/commands/install.ts:248-249` (OMP dispatch comment), `apps/cli/tests/commands/install.integration.test.ts:299` (OMP test comment). Four new integration tests added in `apps/cli/tests/commands/install.integration.test.ts:397-488` (agy global, ide global, agy project, codex/pi regression guard) using `process.env.HOME_DIR` to isolate rulesync's `getHomeDirectory()` from the real `$HOME`. Bug logged as `bug-034` in `.wolf/buglog.json`. Affected users should re-run `superskill install <plugin> --targets antigravity-cli,antigravity-ide` after upgrading to populate the Antigravity dirs (their existing `~/.agents/skills/<plugin>-*` entries remain valid for Codex / Pi / OMP, unchanged behavior). (`superskill` working tree, pending commit; `packages/core/src/targets.ts:30-31` + 6 other files; cross-ref `docs/tasks/0072_*.md`)

## [0.2.10] - 2026-07-06

### New Features

- **Skill-engineering theory absorbed into the quality engine**: The `cc` meta-plugin now carries the absorbed theory as reference content, and the core engine turns it into deterministic proxies, rubric criteria, and scaffold/validate wiring. `references/skill-engineering-theory.md` codifies the root virtue (predictability), the two invocation loads (model- vs user-invoked), the information hierarchy, completion criteria, leading words, and the five failure modes (sprawl / sediment / duplication / no-op / premature completion); `references/glossary.md` gives the rubrics and scorers shared vocabulary. `packages/core/src/quality/heuristics.ts` adds `descriptionTriggerRichness` (branch delimiters, dispatch cues, length — distinguishes trigger-rich model-invoked descriptions from one-line human-facing ones), a `NO_OP_PHRASES` table + no-op density proxy (flags instructions that restate default model behavior), and completion-checkability + progressive-disclosure shape proxies. The per-type scorers (`quality/{skill,agent,command,magent}.ts`) consume them, with `skill.ts` gaining the largest surface (description budget, trigger-cluster, body/references shape). Rubrics bump: skill → v2, others v1→v2 where criteria moved; conciseness names description char budget / no-op density / duplication explicitly, completeness names progressive-disclosure shape, trigger-accuracy names the branch-collapse rule. (`4b32ff8`, `1be8376`; `plugins/cc/references/skill-engineering-theory.md`, `plugins/cc/references/glossary.md`, `packages/core/src/quality/heuristics.ts`, `packages/core/src/quality/{skill,agent,command,magent}.ts`, `packages/core/rubrics/*.yaml`)

### Improvements

- **`--invocation-mode` flag and failure-mode taxonomy on the CLI**: `commands/skill.ts` exposes `--invocation-mode {user|model}` with a strict `parseInvocationMode` validator (throws on any other value), plumbed through `skillScaffold` into the scaffold `invocationMode` option. `operations/evolve.ts` carries a `FAILURE_MODES` const `['sprawl','sediment','duplication','no-op','premature-completion']` and `ingestProposal` rejects an unknown `failure_mode`, keeping proposal history a clean failure-mode ledger. `operations/refine.ts` wires invocation-axis description guidance; skill templates prepend the three description rules (front-load identity phrase; one trigger per genuine branch; no identity restatement from body) so every scaffolded skill starts with the rule visible. (`fccb102`; `apps/cli/src/commands/skill.ts`, `apps/cli/src/operations/{evolve,refine}.ts`, `apps/cli/src/templates/skill/*.md`)
- **Lifecycle skills pruned for sprawl/sediment/duplication**: Applied the absorbed theory to the `cc` meta-plugin's own skill bodies — net `-271` lines with no information loss by moving duplicated content to its single home. `anti-hallucination` drops the citations table, benefits list, and prior-version sediment; the activation-triggers list collapses to a one-block decision tree. `cc-agents` / `cc-commands` / `cc-hooks` (`-329` combined) replace duplicated failure-mode and quality-dimension explanations with a "See `cc:cc-skills`" pointer and prune no-op imperative sentences; the canonical home is `cc-skills/references/skill-engineering-theory.md`. `cc-skills/SKILL.md` gains an Invocation Axis section (model- vs user-invoked, dispatch constraint, description-shape rule) and links to both reference files; `cc-skills/references/workflows.md` documents the invocation-axis scaffold/validate/evaluate/refine wiring. Progressive-disclosure targets: `cc-commands/references/command-examples.md`, `cc-hooks/references/{advanced,patterns}.md`. (`c113c1f`; `plugins/cc/skills/anti-hallucination/SKILL.md`, `plugins/cc/skills/cc-{agents,commands,hooks,skills}/**`)
- **Operation flow map and cc command docs synced**: The `cc` plugin README gains a "Which Operation When — the Flow Map" section listing every `commands/*.md` exactly once (structural-test enforced), so the human index for the 13 slash commands lives in one place. `commands/{skill,agent,command,magent}-{add,evolve,refine}.md` document the `--invocation-mode` flag on `add` and the `failure_mode` field on evolve/refine proposals, and point add commands at the grill-style discovery discipline. (`85efa3e`; `plugins/cc/README.md`, `plugins/cc/commands/*.md`)

### Documentation

- **Install example pointed at the `cc` plugin**: The root install example used a hypothetical `my-plugin`; switched to `cc` so the quickstart reflects the plugin actually shipped in this repo. (`afe071d`)
- **Task 0070/0071 records and dogfood findings captured**: Task 0070 (+201) records the implemented solution — heuristics, rubric v2, invocation-axis scaffold/validate, failure-mode taxonomy, cc skill-body pruning, structure test; task 0071 (+293) expands the followup from the 0070 dogfood run (AC boundary wording, `.spur` rule shadow, spur-new cross-repo handoff). A dogfood report for `/sp:dev-refine 0070 --auto --next` and the `.spur/run/0070-verdict.json` PASS record are committed alongside. (`4ed0484`; `docs/tasks/0070_*.md`, `docs/tasks/0071_*.md`, `docs/dogfood/2026-07-04-sp-dev-refine-0070-auto-next-dogfood.md`)

## [0.2.9] - 2026-06-30

### Bug Fixes

- **`resolveSpurTaskOwnership` hardened for custom binaries and the docs gate**: The task-write guard's ownership probe passed a possibly-`undefined` command to `spawnSync` under `noUncheckedIndexedAccess`, breaking the `typecheck` gate; and the exported function lacked a JSDoc, breaking the `every-export-has-tsdoc` post-check. The probe now honors a `SPUR_BIN` env override (space-separated, args allowed) with a `parts[0] ?? 'spur'` fallback, and carries a documenting JSDoc. `bun run autofix` and `bun run spur-check` now run clean end to end. (`e8a27c8`; `apps/cli/src/commands/hook-run.ts`)

## [0.2.6] - 2026-06-29

### New Features

- **Cross-agent hook runtime (`superskill hook run`)**: A new stable PATH-resolvable command lets installed hook configs invoke a portable dispatcher instead of a Claude-only plugin-root script path or a `${CLAUDE_PLUGIN_ROOT}/<script>` reference. `superskill hook run <plugin> <hook-id>` resolves a registered `HookRunner` from a registry, hands it stdin + the process env, writes the runner's Claude-canonical hook JSON (`permissionDecision` / `allowStop`) to stdout, and exits with the runner's code. The command resolves on every target that has `superskill` on PATH — not just Claude Code — and agents that cannot parse the canonical shape fail open (treat as allow), the intended cross-agent default. Unknown `<plugin>/<hook-id>` exits 2 and never fails open (a config bug, not a runtime payload). Two runners ship: `sp/task-write-guard` (PreToolUse) denies raw `Write`/`Edit` on paths owned by the Spur task corpus via `spur task resolve --strict`, failing open on every other condition and short-circuitable with `SPUR_WRITE_GUARD=off`; `cc/anti-hallucination` (Stop) blocks stop when the last assistant message claims external facts without source citations. (`bcb103e`, `d228516`; `apps/cli/src/commands/hook-run.ts`, `apps/cli/tests/commands/hook-run.test.ts`)
- **Two-pass hook routing in install (Antigravity native)**: `superskill install` no longer carries `hooks` in the main rulesync pass. The skills map (`TARGET_TO_RULESYNC`) collapses Antigravity onto `codexcli` so all `~/.agents/skills/` readers share one copy, but reusing that routing for hooks would make rulesync emit codex-style hook files at the wrong path. Hooks now ride a second hooks-only pass through `TARGET_TO_RULESYNC_HOOKS`, so Antigravity reaches its own native hook generator (`.agents/hooks.json` project for `antigravity-cli`, `.gemini/config/hooks.json` global for `antigravity-ide`). A hookless plugin makes a single skills-only pass; `pi`/`omp`/`hermes` are still handled by the surrogate shim. `RulesyncOptions` gains a `targetMap` override so callers can route a feature pass through a different Target→ToolTarget map. (`8f133ba`, `6abc9d7`; `packages/core/src/targets.ts`, `packages/core/src/rulesync.ts`, `apps/cli/src/commands/install.ts`)
- **Portable anti-hallucination Stop hook**: The `cc` plugin's Stop hook config now invokes `superskill hook run cc anti-hallucination` instead of `bun scripts/anti-hallucination/ah_guard.ts`, so the guard resolves on every target with `superskill` on PATH rather than failing silently everywhere except Claude Code. The `cc-hooks` skill documents the portable-runner pattern as the new cross-platform default (Safety Invariant #4), the `expert-hook` agent promotes Antigravity from "Tier 4 (docs only)" to a native-hook Tier 1 target, and `extractLastAssistantMessage` is now hardened against malformed `message.role` shapes so the Stop runner fails open on unexpected context. (`c302c13`; `plugins/cc/hooks/hooks.json`, `plugins/cc/scripts/anti-hallucination/ah_guard.ts`, `plugins/cc/skills/cc-hooks/SKILL.md`, `plugins/cc/skills/cc-hooks/references/cross-platform.md`, `plugins/cc/agents/expert-hook.md`)

### Improvements

- **Local rule override for happy-dom-teardown**: `superskill` is a CLI-only repo with no `apps/web` test tree, so the upstream rule's include set resolved to zero files and `rg` exited 2 — turning the pre-check into a misconfiguration. The local override anchors the evaluator on `package.json` so it stays empty-safe here while still catching direct `GlobalRegistrator.unregister()` calls if web tests are introduced later. (`78bb578`; `.spur/rules/typescript/happy-dom-teardown.yaml`)
- **Docs synced to the hook-run + two-pass reality**: The `cc` plugin README (marketplace version bumped to 0.2.5, new "Hook Runtime" section, relationship-diagram edge and anti-hallucination example routed through the dispatcher), `cmd_hook.md` (new `run` subcommand section with runner registry table), `cmd_install.md` (two-pass routing in Stage 4, split skills/hooks diagrams, design note), `entity_locations.md` (Antigravity native hook locations filled in), `index.md`, and `bundled_plugin.md` now match the code. (`faa9cf8`)

## [0.2.5] - 2026-06-25

### New Features

- **Empirical behavior gate for evolve (`--eval-gate`)**: The `evolve` operation now supports an opt-in empirical behavior gate that replays held-out eval cases against the candidate skill and accepts only when the candidate strictly outperforms the baseline. The gate is additive (layered on top of the existing form gate), skip-when-absent (no `eval/cases.yaml` → skipped, no flag → skipped), and uses only deterministic checkable references — exact-match + rule judge scorers — with no LLM judge in Phase 1. Eval cases are co-located with the skill as YAML (`skills/<name>/eval/cases.yaml`), separate from rubrics. (ADR-018; `packages/core/src/quality/eval-cases.ts`, `packages/core/src/quality/replay.ts`, `apps/cli/src/operations/replay-runner.ts`, `apps/cli/src/operations/evolve.ts`)
- **Pairwise rubric LLM judge for behavior gate (Phase 2)**: Extended the empirical gate with `reference_kind: "rubric"` for open-ended eval cases requiring LLM judgment. The judge scores candidate-vs-baseline pairwise in a single call per measured case (not two independent absolute scores), with seed-controlled output ordering across judge replays. A noise-floor estimation (N-replay signed-margin variance) ensures the gate rejects within-noise wins — the judge's non-determinism cannot be laundered as improvement. The judge runs as a spur-agent backed by `@gobing-ai/ts-ai-runner`, with a `ScriptedJudgeBackend` for deterministic CI testing at zero token cost. Budget guard fails loud on cap. (ADR-019; `apps/cli/src/operations/pairwise-judge.ts`, `apps/cli/src/operations/noise-floor.ts`, `apps/cli/src/operations/evolve.ts`)

### Bug Fixes

- **Destructive-delete guard in plugin mapping**: New `assertSafeOutputDir()` rejects `rmSync` on home directory, cwd, or filesystem root before the recursive delete in `mapPluginToRulesync`; `packageSkill` separately refuses an `--output` that overlaps the source skill directory, whose clean step would otherwise delete the source. A CLI bug or bad `--output` flag can no longer destroy user data irrecoverably. (`packages/core/src/mapper.ts`, `packages/core/src/operations/package.ts`)
- **Binary-safe directory copy**: `copyAndRewriteDirectory` now uses `lstatSync` to skip symlinks (preventing infinite recursion loops) and copies non-text files (images, fonts, archives) byte-for-byte instead of corrupting them through UTF-8 rewrite. A `isTextFile` heuristic detects text by extension or absence of NUL bytes in the first 8KB. (`packages/core/src/mapper.ts`)
- **Shared `quoteYaml` extracted to `pipeline/yaml-utils`**: Inline `quoteYaml` duplicates in `adapt-command.ts` and `adapt-subagent.ts` consolidated into a shared, tested utility. (`packages/core/src/pipeline/yaml-utils.ts`, `packages/core/src/pipeline/adapt-command.ts`, `packages/core/src/pipeline/adapt-subagent.ts`)
- **CRLF-tolerant frontmatter parsing**: Frontmatter parser now accepts `\r\n` line endings on both the opening `---` delimiter and the closing `---`. `hasFrontmatter` checks in `validate` and `magent` evaluators switched from `^---\s*$` regex to `startsWith('---\n')` for correctness. (`packages/core/src/content/frontmatter.ts`, `packages/core/src/operations/validate.ts`, `packages/core/src/quality/magent.ts`)
- **Insert missing `name:` field instead of no-op**: `setSkillName` in the mapper now inserts a `name:` field after the opening `---` when none exists, rather than silently returning content unchanged. (`packages/core/src/mapper.ts`)
- **Frontmatter walk fallback on missing closer**: When no closing `---` is found, `walkFrontmatter` falls back to the fallback block instead of absorbing the entire body as frontmatter and corrupting content. (`packages/core/src/pipeline/frontmatter-walk.ts`)
- **Path-segment safety extended to eval-cases and scaffold**: `assertSafePathSegment` now guards eval-cases skill name resolution and scaffold template tier names. Marketplace source validation handles backslash path separators (`\`) in addition to forward slashes. (`packages/core/src/quality/eval-cases.ts`, `packages/core/src/operations/scaffold.ts`, `packages/core/src/marketplace.ts`)
- **Validation strict checks refactored to single pass**: Deprecated-field detection, trailing-whitespace checking, and unknown-key warnings consolidated into one loop over frontmatter fields. `referenceChecker` is now injectable via options for testability. Hook event and model-alias membership checks use `readonly` array `.includes()` instead of type-cast indexing. (`packages/core/src/operations/validate.ts`)
- **Hook quality scorer accepts `prompt`-type entries**: The hook evaluator's validity counter now counts `prompt`-type hooks alongside `command`-type, fixing undercounting for plugins using prompt hooks. (`packages/core/src/quality/hook.ts`)
- **Quality scoring regex fixes**: `pi` platform detection uses `\bpi\b` word boundary (was matching inside other words); trigger-phrase detection now counts ordered lists (`1.` / `1)`); Claude model pattern accepts versioned model names (`claude-3-5-sonnet`). (`packages/core/src/quality/magent.ts`, `packages/core/src/quality/skill.ts`, `packages/core/src/quality/agent.ts`)
- **Backup collision fix**: `backupFile` now uses millisecond precision (was second precision) and appends a counter on collision, preventing same-minute backups from overwriting each other. `restoreFromBackup` throws an explicit error when the backup file is missing instead of a raw `ENOENT`. (`packages/core/src/content/backup.ts`)

## [0.2.4] - 2026-06-23

### New Features

- **Cross-Target Hook Installation**: Plugin hooks are now converted from Claude Code format to rulesync canonical format and distributed to all supported targets (codex, pi, opencode, omp, hermes, antigravity). Previously only pi/omp/hermes received hooks via a superskill shim. (`packages/core/src/mapper.ts`)
- **Skill Name Prefixing**: Native plugin skills now have their `name:` frontmatter prefixed with the plugin name (e.g., `spur-dev` → `sp-spur-dev`), matching adapted commands and subagents. Fixes skill lookup failures in agents that resolve skills by frontmatter name. (`packages/core/src/mapper.ts`)
- **Unified `~/.agents/skills/` Directory**: Pi, codex, and antigravity now all write skills to the shared `~/.agents/skills/` directory. Research confirmed Pi, OMP, and Antigravity 2.0 natively support this path. Eliminates duplicate skill copies when agents read from multiple directories. OMP's redundant copy step removed. (`packages/core/src/targets.ts`, `apps/cli/src/commands/install.ts`)

### Improvements

- **Clean `.rulesync/` Per Install**: The mapper now clears the `.rulesync/` staging directory before each mapping, preventing stale hooks and skills from previous plugin installs from polluting the current one. (`packages/core/src/mapper.ts`)
- **Structured Logger in Builder**: All `console.*` calls in `scripts/builder.ts` replaced with a `logger` seam (`logger.info/warn/error`), providing a single output surface for testing and integration. (`scripts/builder.ts`)

### Bug Fixes

- **CI False-Pass in Builder Tests**: A test calling `checkSkillCitations` without a safe glob would trigger `process.exit(1)` via `fail()`, silently killing `bun test` mid-run while the reporter showed all tests passing. Fixed with a file-level `process.exit` guard and a safe non-matching test glob. (`scripts/tests/builder.test.ts`)
- **Hooks Dead for Codex/OpenCode/Antigravity**: The mapper was writing hooks in Claude Code PascalCase format, which rulesync couldn't parse — hooks ended up empty for all rulesync-distributed targets. Fixed by converting to canonical format with `hooks` key, camelCase events, and flattened structure. (`packages/core/src/mapper.ts`)
- **Duplicate OMP Skills**: OMP received skills via a superskill copy step from Pi, creating duplicates since OMP also reads `~/.agents/skills/` natively. Removed the redundant copy. (`apps/cli/src/commands/install.ts`)

## [0.2.1] - 2026-06-23

### New Features

- **Citation-Resolution Gate**: A new Spur post-check rule (`skill-citations-resolve`) catches two documentation-drift defect classes that pure content heuristics miss — dead `path:line` and symbol citations in `SKILL.md` bodies, and rubric dimension-count claims that disagree with the actual rubric. Runs automatically in `spur-check`. (`.spur/rules/quality/skill-citations.yaml`, `scripts/builder.ts`)
- **Builder Script as Library**: The release builder script is now importable as a library with pure, testable exports (`bumpMarketplaceManifests`, `bumpPackageVersion`, `validateVersion`, `computeTag`, `checkSkillCitations`, `postbuild`) — enabling server-side and web application integration. (`scripts/builder.ts`)
- **Meta-Agent Skill Refresh**: All five meta-agent skills (cc-agents, cc-commands, cc-hooks, cc-magents, cc-skills) updated with improved content, platform compatibility references, higher evaluation scores, and a new Source-Grounding Discipline section in cc-skills. (`plugins/cc/skills/*/SKILL.md`)

### Improvements

- **Unified Script Surface**: The citation-resolution checker consolidated from a standalone `scripts/check-skill-citations.ts` into the `scripts/builder.ts` dispatcher, reducing the scripts directory to one entry point. (`93ae033`)
- **Builder Test Suite**: 524 new unit tests covering version bumping, marketplace manifest updates, and citation-resolution checking — both defect classes, across 10+ scenarios. (`scripts/tests/builder.test.ts`)

## [0.2.0] - 2026-06-22

### New Features

#### Scaffold Template Tiers — Agent, Command, and Skill

- **Agent template tiers**: `--template` flag now accepts `default`, `minimal`, `standard`, or `specialist` — each tier provides progressively richer system-prompt content and frontmatter. Agent scaffold also accepts `--skills <list>` and `--tools <list>` flags for direct frontmatter population. All four templates score PASS on `agent evaluate`. (`apps/cli/src/templates/agent/`)
- **Command template tiers**: `--template` flag now accepts `simple` (one-shot, no sub-steps), `workflow` (multi-step with gates), `plugin` (delegates to a plugin command), or `default`. (`apps/cli/src/templates/command/`)
- **Skill template tiers**: `--template` flag now accepts `technique` (narrow how-to), `pattern` (reusable design pattern), `reference` (canonical lookup), or `default`. (`apps/cli/src/templates/skill/`)
- **Directory-based skill scaffold**: `superskill skill scaffold <name>` now writes to `<name>/SKILL.md` (a skill directory) instead of a bare `<name>.md` file — matching the convention used by the rest of the ecosystem.

#### Evolve System Completion — Heuristic Proposals + Full Lifecycle Flags

- **Seeded heuristic proposals**: `evolve` no longer requires an external agent for basic improvements. The CLI now seeds proposals from evaluation history — suggesting concrete changes for low-scoring dimensions without any model call. The generation seam (`--propose-only --json` / `--ingest`) remains for model-driven refinement.
- **`--analyze` flag**: Compute trends and emit analysis without generating proposals — useful for reviewing quality history before committing to changes.
- **`--history` flag**: Display the evaluation timeline for a given entity — per-dimension scores over time with trend direction.
- **`--rollback` flag**: Revert the most recently accepted proposal, restoring the file from its pre-proposal backup.
- **`--confirm` flag**: Accept a `draft` proposal by ID without re-running the double-loop gate (for pre-vetted proposals).
- **Frontmatter-less magent support**: `magent evolve` now works on plain-markdown main-agent configs (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) — no YAML frontmatter required. Body-based anchor hashing and governance section detection handle the seed/validate/anchor paths.

#### Hook Command Surface — Settled Design

Three design decisions codified for the `hook` command, resolving the surface divergence from other types:

- **`hook scaffold` removed** (task 0066 decision B): Hooks are hand-authored JSON in `hooks.json` — a markdown scaffold template was the wrong artifact type and misleading.
- **`hook refine` locked to suggest-only** (task 0061 decision C): No `--auto` flag; `--dry-run` is the only mode. Hook `command` strings are security-critical shell code — automated mutation is too dangerous.
- **`hook evolve` locked to analyze-only** (task 0056 decision C): No `--history`/`--rollback`/`--confirm` or apply path. Hook quality trends can be analyzed but content changes remain manual.

`hook validate` and `hook evaluate` continue to work normally — scoring against correctness, event-coverage, safety, and pattern-match-quality dimensions.

### Improvements

#### Refine — Dry-Run and Structural-First Auto-Apply

- **`--dry-run` flag on all refine commands**: Agent, command, magent, and skill `refine` now support `--dry-run`, which classifies findings and projects the score delta in-memory without writing files or creating backups.
- **Structural auto-apply before validation exit**: `refine --auto` now applies structural fixes (missing required frontmatter fields, wrong model aliases) before the validation step — a missing-`description` agent is fixed in one pass instead of being refused with "validation failed." Missing-field defaults are schema-aware (`model`→`inherit`, `tools`→`[]`), never `TODO` placeholders.

#### CC Plugin Command Wrappers — Realigned

All 17 plugin slash commands (`plugins/cc/commands/*.md`) re-aligned to match the CLI's actual capabilities after v0.2.0 changes:

- `agent-add`: updated to reflect template tiers, `--skills`, `--tools` flags
- `agent-evolve` / `command-evolve` / `magent-evolve` / `skill-evolve`: updated to reflect `--analyze`/`--history`/`--rollback`/`--confirm` flags
- `agent-refine` / `command-refine` / `magent-refine` / `skill-refine`: updated to reflect `--dry-run` support
- `skill-add`: updated to reflect template tiers and directory-based output
- Fixed missing header row in `agent-evolve` Arguments table

#### Meta-Agent Skills Refreshed

All six `cc-*` skills (`anti-hallucination`, `cc-agents`, `cc-commands`, `cc-hooks`, `cc-magents`, `cc-skills`) and the `expert-hook` agent refreshed to reflect the settled hook command surface and current CLI capabilities.

### Bug Fixes

- **Six correctness defects across core + CLI (F1-F6)**: Fixed issues including `resolveContentPath` doubling `.md` on bare names, command evaluator scoring wrong schema fields, `dedupeLines` content corruption across heading blocks, backtick token score inflation, slash-command colon swallowed before translation, and parity test normalization. Each fix has a dedicated regression test.
- **`handleCommandRefine` dryRun type contract**: Command refine's handler was missing the `dryRun` field in its type contract, causing a type error on the `--dry-run` path. Fixed and covered.
- **Pi subagent parser hardened**: Replaced hand-rolled `parseFrontmatter` with the canonical parser from `content/frontmatter.ts` (ADR-012), fixing block-style YAML array and nested-value matching in the pipeline.

## [0.1.8] - 2026-06-21

### New Features

#### Hook Evaluation — Safety-First Scoring for hooks.json

- **New `/cc:hook-evaluate` command**: Evaluates `hooks.json` directly against 4 quality dimensions: correctness (command/type/matcher validity), event-coverage (lifecycle event breadth across 9 canonical events), safety (dangerous-command pattern scan), and pattern-match-quality (matcher specificity, timeout presence, path portability). Safety is weighted highest (0.35) — hooks run arbitrary shell commands and deserve the most scrutiny. (`plugins/cc/commands/hook-evaluate.md`)
- **Dangerous command detection**: The safety dimension scans for `rm -rf`, `curl | sh`, `--no-verify` bypasses, `eval`, `sudo`, `chmod 777`, unquoted command substitution, and backtick execution. Each dangerous pattern is named in findings with the hook event and truncated command string.

### Improvements

#### Evaluate — Parity Polish Across All Content Types

- **Skill evaluator findings/recommendations** (task 0047): Low-scoring dimensions now emit specific, actionable `findings` and `recommendations` — not just a one-line note. The shared formatter renders them as `Findings:` and `Recommendations:` blocks in human output. Same enrichment applies to agent, command, magent, and hook evaluators.
- **Agent evaluator readiness** (task 0048): All 5 agent dimensions (completeness, role-clarity, tool-selection, skill-linkage, model-fit) emit findings and recommendations for sub-perfect scores. Command wrapper aligned (D1 flag boundary, `--save` description). Weighted-aggregate test added — agent rubric weights (role-clarity 0.25 dominant) confirmed to produce different aggregates from equal-weight mean.
- **Magent evaluator — plain-markdown configs supported** (task 0050): AGENTS.md / CLAUDE.md / GEMINI.md are plain markdown by design. The magent evaluator now detects governance sections (project, commands, verification, conventions, safety, docs) via flexible regex matching rather than requiring YAML frontmatter. Body-based platform detection fallback for frontmatter-less configs. No more "Frontmatter parse error" on valid main-agent configs.

### Bug Fixes

- **Command evaluator scored wrong schema** (P1, task 0049): The command evaluator required a fictional `name` frontmatter field and an `arguments[]` array that don't exist in Claude Code commands. Every valid command (16 `plugins/cc/commands/*.md`) scored 0.43 FAIL/Grade F. Fixed `REQUIRED_FIELDS.command` to `['description']`, rewrote `scoreArgumentHints` for the real `argument-hint` string convention, and made `scoreToolReferences` read `allowed-tools` from frontmatter. All 16 commands now score 0.88 PASS/Grade B.
- **Magent bare-name resolution doubled `.md` extension** (P1, task 0050): `magent evaluate AGENTS.md` looked for `AGENTS.md.md` and returned "File not found." Fixed `resolveContentPath` to check the name as-is before appending `.md`. Extension-less names (e.g. `my-config`) still fall through to the `.md` append.

### Security

- **Hook safety scanning in evaluate**: The new `hook evaluate` command scans every `command` string in `hooks.json` for dangerous shell patterns before hooks are deployed. This is defense-in-depth: `hook validate` already checks schema, but `hook evaluate` catches what the commands actually do.

## [0.1.7] - 2026-06-21

### Bug Fixes

- **Pi/omp hooks silently dropped on install**: Two issues in the canonical-to-Pi hook converter prevented hooks from being emitted for `pi` and `omp` targets. (1) Claude Code uses PascalCase event names (`Stop`, `PreToolUse`) while the canonical mapping expected camelCase (`stop`, `preToolUse`) — fixed by normalizing the first character to lowercase before lookup. (2) Claude Code wraps hooks in a nested matcher structure (`{matcher: "*", hooks: [{type, command, timeout}]}`) that the converter didn't flatten — fixed by walking `def.hooks[]` when present. Pi and omp now correctly receive hook configuration.

### Improvements

- **`bun run bump-ver` now keeps marketplace and plugin manifests in sync**: The version bump script previously only updated `apps/cli/package.json`, leaving `.claude-plugin/marketplace.json` and `plugins/cc/plugin.json` stale. This caused Claude Code to skip installs because the plugin version appeared unchanged. The script now iterates all marketplace plugin entries, updates their `version` field, then updates each plugin's own `plugin.json` via the `source` path. All files are committed together.

---

## [0.1.4] - 2026-06-20

### New Features

#### Quality System — Rubric-Driven Evaluation & Evolution

- **Rubric config format**: Define quality criteria in YAML with weights, anchors, and versioning. Ships with 5 package-default rubrics (`agent`, `skill`, `command`, `hook`, `magent`). Load-time validation catches weight-sum and naming errors early. (`evaluate --rubric <path>`)
- **Scorer seam**: `evaluate --rubric --json` emits a scoring brief for an external model; `evaluate --ingest <file> --save` ingests the scored result and persists it. Enables model-driven quality scoring without the CLI making any model calls.
- **Generation seam**: `evolve --propose-only --json` emits a generation brief (with verbatim goal anchor, rubric criteria, and constraints); `evolve --ingest <file>` ingests authored proposed changes and applies them through the verify loop.
- **Double-loop gate**: Four-gate quality control for `evolve --ingest` — (1) deterministic `validate` (0 errors), (2) Δ-margin (score must improve by ≥ `--margin`, default 0.05), (3) anchor hash (goal anchor unchanged), (4) skeptic review (regressive merge rejected and restored). Configurable via `--margin`.
- **Version-aware quality trends**: `evolve` trends partition by `rubric_version`, preventing false regression signals when rubrics are updated.

#### Skill Operations

- **`skill package`**: Bundle a skill and its companion files (references, templates) into a distributable archive.
- **`skill migrate`**: Merge one or more source skills into a destination skill. Deterministic merge core (frontmatter union, body concat+dedupe) works standalone; `--refine` routes through the generation seam for model-assisted refinement.

#### Install Pipeline

- **Hook counts in install summary**: The `install` command now reports the number of hooks emitted to each target in its summary output.
- **Hook enablement shim for pi/omp/hermes**: Canonical hook events map to `@vahor/pi-hooks` format for `pi` and `omp`; `hermes` reuses the `opencode` surrogate output. Hook command strings are written as JSON data, never evaluated by the CLI.

#### Plugin Content

- **5 meta-agent skills migrated**: `cc-agents`, `cc-commands`, `cc-hooks`, `cc-magents`, `cc-skills` — each with SKILL.md, references, and platform compatibility docs.
- **5 expert personas**: `expert-agent`, `expert-command`, `expert-hook`, `expert-magent`, `expert-skill` — define Scorer/Author/Skeptic/Judge roles with exact I/O contracts for the two-call seam pattern.
- **Anti-hallucination skill + guard engine**: Migrated from Spur. Prose-only skill in `plugins/cc/skills/anti-hallucination/`, guard engine in `plugins/cc/scripts/anti-hallucination/`, Claude Code Stop-hook wired in `hooks.json`.
- **`validate` hidden**: The standalone `validate` command is now hidden behind the `evaluate`/`refine`/`evolve` gate. CLI surface is 16 commands.

#### CLI & Architecture

- **Binary on PATH verification**: Build output path fixed to `dist/index.js` (matching the `bin` target). `scripts/builder.ts` postbuild is now idempotent. Phase 3 exit gate passes all 7 blocks.
- **Core package extraction**: Reusable domain logic (content, quality, pipeline, rubrics, targets, marketplace, mapper, rulesync) moved from `apps/cli` to a new `@gobing-ai/superskill-core` workspace package at `packages/core`. CLI imports switched to the workspace alias. Package-boundary test enforces core never imports from app, never calls `process.exit`, and never writes to stdout/stderr. Enables independent reuse of the domain logic.
- **ts-libs 0.3.21**: Upgraded `@gobing-ai/ts-*` dependencies from 0.3.19 to 0.3.21. `omp`, `hermes`, and `antigravity-cli` are now canonical `AgentName` values — slash-command dialect translation maps 1:1 instead of proxying through `pi`/`opencode`. Only `antigravity-ide` still bridges through `opencode`.

### Improvements

- **Adapt gap audit closed**: Verified that the 4-stage install conversion pipeline (`rewriteColonRefs`, `translateSlashCommands`, `normalizeFrontmatter`, `convertToPiSubagent`) covers all transforms previously handled by the deleted `adapt.ts`/`adapters/` code. 15-test parity regression test (`adapt-parity.test.ts`) locks this in.
- **Pi-subagent parser hardened**: Replaced hand-rolled `parseFrontmatter` with the canonical parser from `content/frontmatter.ts` (ADR-012), fixing block-style YAML array and nested-value matching bugs.
- **Hook event dedup**: `KNOWN_HOOK_EVENTS` is now exported once from `quality/hook.ts` and imported by `operations/validate.ts` instead of being defined in both.
- **Plugin resolution dedup**: Extracted `resolvePluginRoot()` helper shared by `install` and `hook emit`, replacing duplicate 18-line blocks.
- **`refine --auto` mode fixed**: Was skipping all findings instead of applying auto-apply fixes. Now applies auto-classified findings via `applyAutoFixes()`, with trailing-whitespace handling and strict validation enabled.

### Bug Fixes

- **fix(skill)**: Use `echo()` over `stdout.write` in skill package handler to satisfy spur violations; renamed test file to `package.test.ts` for clarity.

---

## [0.1.6] - 2026-06-21

### New Features

#### Skills 2.0 — Unified Entity Distribution

- **Commands and subagents adapted as skills for non-Claude targets**: `superskill install` now converts Claude Code plugin commands and subagents into Skills 2.0 skill directories via `pipeline/adapt-command.ts` and `pipeline/adapt-subagent.ts`. Commands become non-invocable skill entries (`disable-model-invocation: true`); subagents remain model-invocable with preserved trigger examples, tools, skills, and color. Pi additionally receives native agent format via `pipeline/pi-subagent.ts`. Every target now receives a uniform skill-based layout — omp and hermes no longer receive zero commands/subagents.
- **Plugin-scoped colon reference rewriting**: Replaced the hardcoded `/(rd3|wt):/` allowlist with plugin-prefix-scoped `pluginPrefix:name` → `pluginPrefix-name` rewriting (`pipeline/rewrite-references.ts`). The rewriter threads the plugin name through the install pipeline, correctly handling `cc:`, `sp:`, and any other plugin prefix while preserving non-plugin colons (`node:fs`, `bun:test`, etc.).
- **Pi subagent discovery filtered to existing skills**: `convertToPiSubagent` now verifies the skill directory exists before emitting `skill:` entries, matching the old shell-script behavior. Eliminates phantom skill references.

#### Claude Code Native Plugin Install

- Claude Code targets now use the native `claude plugin marketplace add` + `claude plugin install` flow. Cache clearing is defensive and marketplace-name-scoped. Replaces the broken `--path` flag approach.

#### Meta Agent Skills

- All five meta-agent skills (`cc-agents`, `cc-commands`, `cc-hooks`, `cc-magents`, `cc-skills`) now ship with full `references/` documentation (workflows, platform compatibility, evaluation frameworks, troubleshooting), `metadata.openclaw` platform metadata, and `agents/openai.yaml` Codex platform config. Each skill is a self-contained knowledge module ready for multi-platform distribution.

### Improvements

#### Quality System

- **Shared keyword lists**: Imperative verb and vague-term lists extracted into shared constants — no more 4× duplication across command/skill evaluators.
- **Unified clarity scoring**: Command and skill evaluators now share one `scoreClarityFromDensities` formula, making quality scores comparable across entity types.
- **Tightened tool-reference heuristic**: Backtick token regex no longer matches arbitrary inline-code spans (`json`, `true`). Now matches actual tool names and `tool(s):` frontmatter.
- **Split `dimensions.ts`**: Registry (`types.ts`) separated from heuristics (`heuristics.ts`). Single `evaluate(type, ...)` dispatch replaces duplicated `evaluate<Agent>`, `evaluate<Command>`, etc. functions.
- **Documented `computeAggregate`**: Explicit doc-comment notes the unweighted-mean design for heuristic path (rubric weights apply only on `--ingest`).

#### Pipeline

- **Shared frontmatter walker**: `walkFrontmatter` extracted as a single implementation shared by `adapt-command` and `adapt-subagent`. Replaces two near-identical inline walkers.
- **Removed dead `ConversionPipeline`**: Unused class deleted; `docs/03` aligned.

#### Install Robustness

- **`outputRoot` threaded through rulesync**: Global-mode skills now land in correct directories. Project-mode parent directories pre-created to prevent ENOENT on fresh workspaces.
- **`..` traversal guard tightened**: Replaced substring `.includes('..')` check with path-segment regex matching actual `../` traversal patterns, fixing false rejections for legitimate paths like `./a..b/plugin`.

#### Documentation

- **Entity location tables**: Added verified global and project-level entity paths for all 9 target agents (Claude Code, Codex, Pi, omp, OpenCode, Antigravity IDE/CLI, Hermes, OpenClaw). Each path verified against the agent's source code in `vendors/`.
- **Help docs refreshed**: `cmd_install.md` updated with current pipeline modules and workspace-refactored source paths. Plugin README updated with Skills 2.0 adaptation design notes.

### Bug Fixes

- **`dedupeLines` content corruption** (P2): Merging two skills that shared a heading, list item, or code fence silently deleted later occurrences. Fixed to scope deduplication to heading blocks — content preservation confirmed across 843 tests.
- **Backtick token score inflation** (P3): Any inline-code span with ≥2 backtick tokens saturated the tool-reference score to 1.0. Now matches only known tool names.
- **Slash-command colon swallowed before translation** (P2, bug-081): `rewriteSkillReferences` was stripping the slash-command colon before the per-target slash translator ran, causing codex/pi dialect translation to silently no-op in real installs. Fixed: slash-command lines are now preserved for the translator. Integration assertion tightened to require the `$` prefix.
- **Parity test normalization bug**: Deleted dead `normalizeFrontmatter` function that was silently swallowing block-style YAML arrays. Reworked parity test to use the canonical frontmatter parser (ADR-012).

---

## [0.1.3] - 2026-06-17

_Initial tagged release. See git history for details._
