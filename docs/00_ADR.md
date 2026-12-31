---
doc: 00_ADR
owns: WHY — which cross-cutting decision was made, and the one-line reason
authority: authoritative
version: 1.24.0
owner: Robin Min
updated_at: 2026-12-31
read_before: any structural change; add a dated entry before diverging from a decision
edit_rules: 99 §6.1
sync: [T1, T2]
---

# Architecture Decision Record

Confidence: MEDIUM — every claim here carries an in-repo line anchor; upstream sources were not re-verified in this pass.

Append-only. Never renumber, never delete. Corrections = dated `**Amendment (YYYY-MM-DD)**` blocks.
Reversals = new entries naming what they supersede. Burned numbers get a `Skipped` stub.

---

## ADR-001: Bun + TypeScript + Biome stack

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** Use Bun 1.3 as runtime, package manager, and test runner; TypeScript for all source; Biome for lint and format. No ESLint, no Prettier, no Node-only tooling.

**Why.** Single-tool stack reduces configuration surface and dependency churn.

**Detail:** see 03 §Stack.

---

## ADR-002: Turborepo + Bun-workspaces monorepo layout

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** Monorepo with `apps/` (CLI binary) and `packages/` (shared libraries). Workspaces reference each other via `@<scope>/<pkg>` aliases.

**Why.** Enforces module boundaries at the package level while keeping a single build/test/lint pipeline.

**Detail:** see 03 §Module boundaries.

**Realization (2026-06-19, task 0043).** `packages/core` (`@gobing-ai/superskill-core`) extracted as the first concrete shared library: content, quality, pipeline, targets, marketplace, mapper, rulesync, built-in rubrics, evaluator engines, and reusable operation APIs for validate/scaffold/package/migrate. `apps/cli` imports it via the workspace alias; core never imports from the app, calls `process.exit`, or writes to stdout/stderr. `store/` remains app-owned because persisted evaluations/proposals still have no second consumer and depend on the CLI-local data-root/store seam. No behavior change — the CLI bundle inlines core source via `bun build`. Detail: see 03 §Module boundaries.

---

## ADR-003: Commander as CLI framework

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** Use Commander.js for CLI argument parsing and subcommand dispatch.

**Why.** Mature, zero-config, and already the convention in sibling projects.

**Detail:** see 04 §Commands.

---

## ADR-004: vendor/ directory is reference-only

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** Files under `vendors/` are read-only reference copies of upstream source. Never modify them in-tree.

**Why.** Keeps vendor diffs auditable and makes upstream rebase a clean copy operation.

**Detail:** see 03 §Module boundaries.

---

## ADR-005: rulesync as multi-agent format conversion engine

**Status:** Superseded by ADR-048 · **Date:** 2026-06-16

**Decision.** Use `rulesync` (npm package) as the format conversion engine for dispatching skills, commands, subagents, hooks, MCP config, and ignore rules to target coding agents.

**Why.** rulesync already maintains 30+ target backends; superskill adds format adaptation and distribution, not backend maintenance.

**Detail:** see 03 §Conversion pipeline; plans for full design.

---

## ADR-006: Claude Code plugin format as initial SSOT

**Status:** Accepted (design) · **Date:** 2026-06-16

**Decision.** Start with Claude Code plugin format (skills, commands, subagents, hooks) as the single source of truth. Design the mapping layer to accept imports from other agent formats later.

**Why.** The existing plugin corpus is in this format; converting it is the immediate deliverable.

**Detail:** see 03 §Source of truth; 04 §Plugin format.

---

## ADR-007: @gobing-ai/ts-* as preferred library source

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** Prefer `@gobing-ai/ts-*` packages from `~/xprojects/ts-libs` for shared utilities, runtime abstractions, AI-runner integration, and infrastructure. Add external npm dependencies only when ts-libs has no equivalent.

**Why.** Single owner, consistent patterns across sibling projects, local modifiability via `bun link` for enhancements during development.

**Detail:** see 03 §Stack. When a ts-libs package needs enhancement during superskill development, use `bun link` to connect the local ts-libs checkout and iterate directly — the workflow is bidirectional: superskill drives ts-libs improvements and consumes them immediately.

---

## ADR-008: Vendor source references for design input

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** `vendors/rulesync` and `vendors/skills` are the canonical reference copies consulted during design and planning, in addition to the read-only rule (ADR-004). Design decisions about format conversion or distribution MUST be checked against their source code.

**Why.** These upstream projects are the foundation of the conversion and distribution pipeline. Decisions that contradict their architecture or miss features they already provide create integration debt and rework.

**Detail:** see 03 §Module boundaries. Extends ADR-004 with the active vendor inventory and their design role. Additional vendor copies may be added to this entry as the project evolves.

---

## ADR-009: @gobing-ai/ts-ai-runner AgentShim as agent abstraction layer

**Status:** Accepted · **Date:** 2026-06-16

**Decision.** superskill uses `@gobing-ai/ts-ai-runner`'s `AgentShim` interface (see `shims.ts`) as the single abstraction for per-agent differences: CLI invocation, slash-command dialect translation, output mode handling, and agent detection. No superskill module hardcodes agent-specific behavior outside this layer.

**Why.** The `AgentShim` contract already handles a multi-agent matrix. Enriching it for new targets (`antigravity-cli`, `antigravity-ide`, `hermes`, `omp`) in ts-libs benefits all consumers; reimplementing agent knowledge in superskill duplicates it.

**Detail:** see `~/xprojects/ts-libs/packages/ai-runner/src/agents/shims.ts`. New coding agents and enhanced shim capabilities (e.g., new aspect types) are added to ts-libs via `bun link` during superskill development and flow back to the published package. superskill imports `AgentName`, `AgentShim`, `getAgentShim`, `translateSlashCommand`, and `AgentDetector` — never reimplements them.

**Amendment (2026-06-16, ADR-009).** The original entry stated the shim "already handles the 7-agent matrix (Claude, Codex, Gemini, Pi, OpenCode, Antigravity, OpenClaw)." Verified against `@gobing-ai/ts-ai-runner@0.3.19`: `AgentName = 'claude' | 'codex' | 'gemini' | 'pi' | 'opencode' | 'antigravity' | 'openclaw'`. This matrix **includes** `gemini`/`openclaw` (which superskill does not target) and **excludes** all four Phase 1 additions (`antigravity-cli`, `antigravity-ide`, `hermes`, `omp`). The decision (delegate agent knowledge to the shim) stands; the coverage claim was overstated. Until the shim's `AgentName` is enriched in ts-libs, superskill bridges its own `Target` to the shim via a `TARGET_TO_AGENT_NAME` map (`omp→pi`; `antigravity-cli`/`antigravity-ide`→default dialect; `hermes` handled outside the shim). `translateSlashCommand`'s `default` branch already yields the correct `/plugin-command` form for unmapped agents, so the bridge is sufficient for Phase 1. See 03 §Conversion pipeline, 04 §Target taxonomy.

**Amendment (2026-06-20, ADR-009).** Upgraded `@gobing-ai/ts-ai-runner` from 0.3.19 to 0.3.21 (catalog pin now `^0.5.24` at `package.json:12`). `AgentName` is now `'claude' | 'codex' | 'gemini' | 'pi' | 'opencode' | 'antigravity-cli' | 'openclaw' | 'hermes' | 'omp'` — `'antigravity'` was renamed to `'antigravity-cli'`, and `'omp'`/`'hermes'` were added as canonical ids. `TARGET_TO_AGENT_NAME` updated: `omp→'omp'`, `hermes→'hermes'`, `antigravity-cli→'antigravity-cli'` (all now map 1:1 to canonical `AgentName` values). Only `antigravity-ide` (not in `AgentName`) still bridges to `'opencode'`. Slash-command output is unchanged: `translateSlashCommand` handles `'omp'` with the same `/skill:` dialect as `'pi'`, and `'hermes'`/`'antigravity-cli'` fall to the `default` branch (same as `'opencode'`). The 0.3.19-era bridge workaround described in the previous amendment is now retired for all targets except `antigravity-ide`.

---

## ADR-010: superskill owns the output root; rulesync owns relative paths

**Status:** Accepted (design) · **Date:** 2026-06-16

**Decision.** `superskill install` sets `rulesync.generate({ outputRoots })` explicitly — `[os.homedir()]` for `--global`, `[process.cwd()]` otherwise — and lets rulesync resolve every per-target relative path. superskill does **not** maintain its own per-target install-path table for any target rulesync supports. Only the two targets rulesync lacks (`hermes`, `omp`) get a superskill-owned copy step.

**Why.** rulesync writes to `<outputRoot>/<relativeDirPath>` and never resolves `~` itself; the `global` flag only swaps the *relative* subdir. Duplicating its path table in superskill would violate "rulesync owns format knowledge" (03 invariant 4) and drift the moment upstream paths change.

**Detail:** see 03 §Target taxonomy and §Data flow; 04 §Target taxonomy. Verified against `rulesync@8.28.1`: `Config.getOutputRoots()` defaults to `process.cwd()`; zero `os.homedir()` references in `src/`; `PiSkill`/`AntigravitySharedSkill`/`CodexCliSkill` `getSettablePaths({ global })` return relative subdirs only (e.g. Pi global → `.pi/agent/skills`, antigravity-cli global → `.gemini/antigravity-cli/skills`). Supersedes the hand-authored global-path tables previously in design-doc-phase1 and 04.

**Amendment (2026-06-21, task 0045 R1).** `RulesyncOptions` gains an optional `outputRoot?: string` that overrides the root rulesync writes into. When omitted, the original ADR-010 derivation holds (`global ? homedir() : process.cwd()`). This widens — does not replace — the original decision: production install never sets `outputRoot` (global → `$HOME` is correct), but tests and a future `--output <dir>` flag can isolate writes to a temp root. The override is threaded uniformly into `runRulesync`, surrogate copies (hermes/omp), and Pi native-agent dispatch, closing the gap where the rulesync skill payload silently ignored `outputRoot` and leaked to `$HOME`/`cwd`. Additionally, `executeInstall` pre-creates per-target skills parent dirs (via `TARGET_SKILLS_RELDIR`, project mode) before rulesync writes, preventing an `ENOENT mkdir` crash on `install --no-global` from a clean cwd (task 0045 R2).

**Target-specific exception (2026-09-08, task 0128 / ADR-036).** The install-only target `grok-bot` derives its per-target scope root from the resolved Sand data root (`SAND_DATA` / home fallbacks), not from `homedir()`/`cwd`; it is outside the rulesync paths this ADR governs and never uses `outputRoot` derivation.

**Amendment (2026-06-23).** Pi, codex, and antigravity (cli + ide) now all route to the `codexcli` rulesync target, which writes skills to `~/.agents/skills/` (global) / `.agents/skills/` (project). Research confirms Pi, OMP, and Antigravity 2.0 all natively support `~/.agents/skills/`. This eliminates duplicate skill copies when an agent reads from both its own directory and `~/.agents/skills/`. OMP's superskill-owned copy step is removed — it reads from `~/.agents/skills/` natively. Only hermes retains a superskill copy (from opencode). `TARGET_TO_RULESYNC` updated: `pi` and `antigravity-*` now map to `'codexcli'`. `TARGET_SKILLS_RELDIR` updated to match.

**Amendment (2026-07-07, task 0072).** Supersedes the 2026-06-23 amendment for the Antigravity targets only. The 2026-06-23 unification claim was wrong for `antigravity-cli` / `antigravity-ide`: the Antigravity CLI (`agy`) reads global skills from `~/.gemini/antigravity-cli/skills/` and the Antigravity IDE reads from `~/.gemini/config/skills/` — neither reads `~/.agents/skills/`. The unification still holds for `codex` / `pi` / `omp`, which all natively read `~/.agents/skills/`. `TARGET_TO_RULESYNC['antigravity-cli']` and `TARGET_TO_RULESYNC['antigravity-ide']` revert to their native rulesync strings (`'antigravity-cli'` / `'antigravity-ide'`), and rulesync's native Antigravity generators (verified against `vendors/rulesync/src/features/skills/antigravity-{cli,ide}-skill.ts`) write to the correct global dirs. `TARGET_TO_RULESYNC_HOOKS` was already correct (per the 2026-06-23 amendment's own exception for hooks). Re-verified empirically: `bun run install cc --targets antigravity-cli,antigravity-ide --global` against an isolated `$HOME` lands skills at the expected paths; `codex` / `pi` / `omp` paths unchanged. Downstream docs (`docs/03_ARCHITECTURE.md`, `docs/help/cmd_install.md`) and tests (`packages/core/tests/targets.test.ts`, `apps/cli/tests/commands/install.integration.test.ts`) updated to match.

**Amendment (2026-12-29, ADR-048).** Superskill still owns the output root and the `outputRoot` rules above. The clause that forbids a superskill-owned path table is retired: each feature's relative paths move to superskill when that feature leaves rulesync.

## ADR-011: plugin resolution via Claude Code marketplace manifest

**Status:** Accepted (design) · **Date:** 2026-06-16

**Decision.** `superskill install <plugin>` resolves the plugin root through a Claude Code `.claude-plugin/marketplace.json` manifest. Resolution order: (1) `--marketplace <path>` if given; (2) `.claude-plugin/marketplace.json` in CWD; (3) fall back to the `plugins/<name>/` directory scan. The plugin root is `plugins[].source` (matched on `name`), prefixed by `metadata.pluginRoot` when present, resolved relative to the **marketplace root** (the directory containing `.claude-plugin/`, not `.claude-plugin/` itself). Phase 1 supports **local relative-path `source`** only; object sources (`github`, `url`, `git-subdir`, `npm`) are rejected with a "remote sources not yet supported" error (deferred, see 01).

**Why.** The marketplace manifest is Claude Code's own plugin-root locator; resolving through it makes superskill consistent with upstream instead of inventing a parallel `plugins/<name>/` convention.

**Detail:** see 03 §Source of truth and §Plugin resolution; 04 via design-doc-phase1 §0. Schema verified against Claude Code docs (code.claude.com/docs/en/plugin-marketplaces) and `/Users/robin/projects/cc-agents/.claude-plugin/marketplace.json`: top-level `{ name, owner:{name,email?}, metadata?:{pluginRoot?}, plugins:[{name, source, …}] }`; relative `source` must start `./` and resolves from the marketplace root.

---

## ADR-012: `yaml` as the frontmatter parse/edit engine (Phase 2)

**Status:** Accepted (design) · **Date:** 2026-06-16

**Decision.** Phase 2 quality operations (`validate`, `evaluate`, `refine`, `evolve`) parse and edit YAML frontmatter through the `yaml@^2.9.0` package, declared as a direct dependency of `apps/cli` (`apps/cli/package.json:53`). A single shared module `apps/cli/src/content/frontmatter.ts` exports `parseFrontmatter(content): { data, body, raw }` and `applyFrontmatterChange(...)`; no Phase 2 module parses `---` blocks by hand. The existing regex injector `pipeline/frontmatter.ts` (`normalizeFrontmatter`) is Phase 1 distribution-only and is **not** reused for structured parsing.

**Why.** Phase 1's `normalizeFrontmatter` only injects a `name` line via regex — it cannot read frontmatter as a typed object, which `validate` (field-type checks) and `refine`/`evolve` (parse → mutate → serialize) require. `yaml` is the only round-tripping parser (`parseDocument` preserves comments and key order on re-serialize), satisfying G25's comment-preservation requirement; `js-yaml` and `gray-matter` discard comments. `yaml@2.9.0` is already present transitively (via `rulesync`), so declaring it directly adds **no new package** to the resolved tree — it only fixes the design-doc §7 "no new external packages" claim, which was wrong for Phase 2.

**Detail:** see design-doc-phase2 §7 and §9 (Shared foundation); 04 Phase 2. Round-trip editing uses `parseDocument` + `Document.set`/`toString`; plain reads use `parse`. Supersedes the design-doc-phase2 §7 claim that Phase 2 needs no external packages.

---

## ADR-013: Phase 2 evaluation store location + identity conventions

**Status:** Accepted (design) · **Date:** 2026-06-16

**Decision.** The Phase 2 SQLite store and evolution proposals live under a single `.superskill/` data root resolved by one rule: **use `<cwd>/.superskill/` when that directory already exists, otherwise `~/.superskill/`** (an explicit `--project`/`projectRoot` overrides to force project-local; `getDataRoot()` owns this). Within it: DB at `<root>/.superskill/evaluations.db`, proposals at `<root>/.superskill/proposals/<type>/<name>/YYYY-MM-DD-<seq>.md`. Content identity is canonical: `resolveContentName(path)` strips directory and the `.md` extension (and treats `SKILL.md` as its parent dir name), and every store row, query, and proposal path uses that exact string. `target_agent` is **never null** — it defaults to `'claude'` when `--target` is omitted. `file_hash` is SHA-256 of the file bytes at evaluation time, computed by one shared `hashContent()`.

**Why.** `evaluate --save` and `evolve` must read/write the same DB and agree on `content_name`, or the longitudinal join silently returns zero rows. Centralizing data-root resolution, name derivation, the default target, and the hash algorithm in named utilities (not per-operation footnotes) removes the four-way drift risk of implementing G22–G26 in parallel.

**Detail:** see design-doc-phase2 §4, §9; 04 Phase 2. The data-root rule mirrors the global-vs-local precedence common to dev CLIs (project config shadows home). Proposal path always carries the `<type>/` segment (reconciles the design-doc-phase2 §2.5 path with the G26 acceptance example, which had dropped it).

---

## ADR-014: `@gobing-ai/ts-db` as the Phase 2 data-access layer

**Status:** Accepted (design) · **Date:** 2026-06-16

**Decision.** The Phase 2 evaluation store accesses SQLite **only** through the `@gobing-ai/ts-db` facade — never `bun:sqlite` directly. `store/db.ts` creates a `DbAdapter` via `createDbAdapter({ driver: 'bun-sqlite', url })` and runs `applyMigrations`. Tables are authored once with `defineTable` (single source of truth for the drizzle table, zod insert/select schemas, and `CREATE TABLE` DDL): `evaluations` (append-only — `appendOnlyColumns`, `created_at` only) and `proposals` (`standardColumns` — `created_at` + `updated_at`, since status transitions mutate it). `store/evaluations.ts` and `store/proposals.ts` are thin `EntityDao` subclasses; ordered reads use `EntityListSpec.orderBy` + the predicate query spec, not hand-written SQL. No superskill file writes raw `CREATE TABLE` DDL or `INSERT`/`SELECT` strings.

**Why.** ADR-007 mandates preferring `@gobing-ai/ts-*` over external/raw approaches when a ts-lib equivalent exists; ts-db is exactly that equivalent (typed DAOs, predicate spec, migrations, drizzle-internal). The original Phase 2 plan (F4) hand-rolled `bun:sqlite` with literal DDL and string SQL — a direct ADR-007 violation that also forfeits boundary validation (drizzle-zod), the migration tracking table, and the D1 portability the facade already provides. `@gobing-ai/ts-db@0.3.19`, `drizzle-orm@0.45.2`, and `zod@3.25.76` are already resolved in the tree (via the `@gobing-ai/ts-*` chain), so adoption adds no new top-level package surface — only direct declarations.

**Detail:** see design-doc-phase2 §4 and §6; 04 Phase 2. ts-db peer deps: `drizzle-orm` (required), `drizzle-zod`/`zod` (optional — required here because `defineTable` derives DDL + validation). `apps/cli/package.json` declares `@gobing-ai/ts-db`, `drizzle-orm`, `drizzle-zod`, and `zod` directly. This **supersedes** the design-doc-phase2 §4/§7 and F4 statements that the store uses `bun:sqlite` directly; `bun:sqlite` remains an internal detail of the ts-db `bun-sqlite` adapter only. The `yaml` decision (ADR-012) is unaffected.

**Amendment (2026-08-12).** `evaluations` uses `standardColumns` because `EntityDao` requires both
`created_at` and `updated_at`. Append-only behavior is enforced at the production DAO API boundary:
`EvaluationDao` exposes insert and read operations, but no update or delete operation. `updated_at`
is therefore a compatibility column, not mutation permission. This retires only the original
`appendOnlyColumns` / `created_at`-only clause; the rest of ADR-014 remains unchanged.

**Amendment (2026-12-15, ADR-043).** One narrow exception: the read-only project-history reader
(`apps/cli/src/store/project-history.ts`) opens the atomically published
`<projectRoot>/.superskill/evaluations.snapshot.db` with `bun:sqlite` through a `pathToFileURL`
immutable read-only URI. The live store and snapshot publication (`VACUUM INTO` through the writer
adapter) still go through the ts-db facade.

---

## ADR-015: anti-hallucination skill migrated from Spur; engine single-sourced in `plugins/cc/scripts/`

**Status:** Accepted · **Date:** 2026-06-19

**Decision.** The `anti-hallucination` skill (zero-trust verification-before-generation protocol) migrated from the Spur repo (`plugins/sp/skills/anti-hallucination/`) to superskill. Skill folders are **prose-only** (`SKILL.md`, `references/*.md`, `agents/openai.yaml`, `metadata.openclaw`); install-time executable logic lives in a **plugin-level `plugins/<plugin>/scripts/`** directory (shared across the plugin's skills, copied on install, deduped — NOT per-skill `scripts/`, which reintroduces the `cc-agents` duplication; NOT `packages/*`, which is not part of the plugin install payload). The guard engine (`ah_guard.ts`, `validate_response.ts`, `logger.ts`) is **single-sourced** in `plugins/cc/scripts/anti-hallucination/` and consumed by both the Claude Code Stop-hook and (pending Phase 4) the Spur workflow validate step.

**Why.** The protocol governs how any agent should respond — it is epistemic discipline, not a software-development workflow. That is superskill's charter (home for agentic assets). Keeping it in Spur (a dev-workflow harness) was a misfiling from when `cc-agents` was the single source repo. Plugin-level `scripts/` dedupes the engine across skills and avoids per-skill copies (the `cc-agents` anti-pattern where `logger.ts` was duplicated).

**Detail.** Phases 1–2 landed (engine + prose relocation, Stop-hook re-homed in `plugins/cc/hooks/hooks.json`). Phase 3 (delete from Spur) and Phase 4 (re-develop cross-agent launchers as `spur workflow` + `spur agent`) are blocked: the Spur-side companion task (0087, Done) delivered `agent.run` answer capture and `response.validate`, but a data-threading gap remains — the engine's template resolver only supports `${vars.*}`/`${env.*}`/`${builtins}`, not the `{{ steps.* }}` Mustache syntax the spike fixture uses, so the captured answer never reaches the validate action. Phase 5 (full single-source seam) depends on Phase 4. See task 0041.

**Amendment (2026-12-18, task 0178).** ADR-015's prose-only skill folder rule (`plugins/<plugin>/scripts/` instead of per-skill `scripts/`) governs **first-party plugin-owned authoring conventions** (`layoutPolicy: 'plugin'`, the path-based default for `plugins/<plugin>/skills/<name>/SKILL.md`). Third-party and portable Agent Skills packages (`layoutPolicy: 'portable'`, CLI `--layout portable`) may carry skill-local `scripts/`, `playbooks/`, `worker.md`, and other safe in-tree resources without failing the first-party layout gate, while frontmatter, link-containment, and symlink/special-file security checks remain enforced.

---

## ADR-016: `runCliApplication` available but deferred for CLI entry point

**Status:** Accepted · **Date:** 2026-06-20

**Decision.** A `runCliApplication` convenience bootstrap was added to `@gobing-ai/ts-infra` (subpath `@gobing-ai/ts-infra/application-cli`, ts-libs commit `6a36621`). It wraps `runNodeApplication` with exit-code mapping and `process.exit`. superskill's CLI entry point (`apps/cli/src/index.ts`) does **not** adopt it yet. The CLI continues to use the direct `createProgram().parse()` pattern with per-command `process.exit` via `runOperation`.

**Why.** The current CLI is a 6-line fire-and-forget Commander dispatcher with no diagnostic logging, no startup DB, no telemetry, and no config file. `runCliApplication` provides exit-code normalization and service lifecycle (logger, telemetry, DB cleanup) — none of which the CLI uses today. Commander's action callbacks call `process.exit` directly inside `runOperation`, so the exit-code mapping in `runCliApplication`'s `start` would never be reached without refactoring all 6 command actions to return codes instead of exiting. That refactor is real work touching the command layer for zero functional gain. `runCliApplication` earns its keep when superskill grows a service that needs lifecycle management (diagnostic logging in evaluate/evolve ops, a persistent store opened at startup, or telemetry/audit logging).

**Detail.** ts-libs: `packages/infra/src/application-cli.ts` (100% coverage, 10 tests). When superskill adopts it, the prerequisite is removing `process.exit` from `runOperation` (`apps/cli/src/commands/helpers.ts:72-82`) and the 6 command action callbacks, letting each return an exit code that Commander's action propagates up to `runCliApplication`'s `start`. This decision may be revisited when Phase 2+ adds diagnostic logging or a startup-opened store.

**Amendment (2026-07-26, task 0107).** `superskill install` now loads and validates the project-local
`superskill.jsonc` for plugin-path, target, and feature defaults. This does not reverse the deferred
`runCliApplication` decision: config loading remains command-scoped, and command actions still own
their exit behavior.

---

## ADR-017: repo-local script utilities are builder subcommands

**Status:** Accepted · **Date:** 2026-06-22

**Decision.** Repo-local build/release/guard utilities live as subcommands of `scripts/builder.ts`; do not add sibling `scripts/*.ts` utility wrappers unless a separate runtime boundary is required.

**Why.** One script with multiple command patterns keeps release/test seams discoverable and avoids tiny helper files that exist only to support one command.

**Detail:** `scripts/builder.ts` owns `bump-ver`, `drop-tags`, `postbuild`, and `check-skill-citations`; tests inject seams through exported builder functions/subcommand dispatch.

**Amendment (2026-10-12).** `bump-ver` and `drop-tags` migrated off the in-process builder to the Spur harness noun `spur builder` (commit 6bc510a, 2026-09-13); the in-process cases are disabled in place with a re-enable pointer, and `check-publish-manifest`'s drift remedy names `spur builder bump-ver`. `scripts/builder.ts` retains `postbuild`, `check-skill-citations`, `check-publish-manifest`, and `resolve`/`restore-publish-deps`; the no-sibling-wrapper rule is unchanged.

---

## ADR-018: Empirical behavior gate for evolve (opt-in, additive, no LLM judge)

**Status:** Accepted · **Date:** 2026-06-23

**Decision.** Add an opt-in empirical behavior gate to the evolve pipeline that replays held-out eval cases against the candidate skill and accepts only when the candidate strictly outperforms the baseline. The gate is additive (layered on top of the existing form gate), uses only deterministic checkable references (exact-match + rule judge), and requires no LLM judge (Phase 1 scope). It is skip-when-absent: no cases.yaml = gate skipped, no flag = gate skipped. YAML eval cases are co-located with the skill (`skills/<name>/eval/cases.yaml`), separate from rubrics. No Python dependency — the strict-improve comparison and rule judge are re-implemented in TypeScript.

**Why.** The current evolve gate closes the loop on FORM (heuristic + rubric scores), not BEHAVIOR. A higher heuristic score does not imply the agent behaves better. SkillOpt (arXiv 2605.23904) demonstrates the mechanism: accept an edit only when replaying held-out tasks scores strictly higher. Phase 1 imports the loop-on-behavior mechanism with checkable references only.

**Detail.** See task 0068. Components: `packages/core/src/quality/eval-cases.ts` (Zod schema + YAML loader), `packages/core/src/quality/replay.ts` (pure exact/rule scorers), `apps/cli/src/operations/replay-runner.ts` (mock + real ts-ai-runner backends), `apps/cli/src/operations/evolve.ts` (empirical gate stage in runGate, persistence). CLI flag: `--eval-gate` on `addEvolveOptions`.

**Amendment (2026-12-09, prune mode).** Strict improvement cannot accept a deletion: form heuristics reward length (removing one sentence from a fixture costs Δ−0.30), and behavior-equal pruning never "strictly outperforms". `--prune` adds a non-inferiority mode borrowed from pstack `no-prose` ablation: accept a strictly smaller candidate whose replayed holdout behavior is ≥ baseline − tolerance (rubric noise floor; 0 for exact/rule). The Δ-margin gate is skipped in this mode, and the mode fails closed without `--eval-gate` + holdout cases, because a deletion without behavior evidence is unproven. Deterministic, anchor and skeptic gates still apply.

**Amendment (2026-12-18, deterministic veto & pre-set non-inferiority margin, task 0177).** Required deterministic holdout cases (`exact`/`rule`) act as independent pass→fail vetoes in both `--prune` and normal `evolve`, rejecting before any rubric model calls and never offset by rubric scores or judge noise. Prune non-inferiority uses a pre-set margin (`0`, never widened by `noise_floor`); inconclusive rubric evidence or confirmed rubric loss rejects pruning, while stable ties may pass.

**Amendment (2026-12-18, explicit `--eval-gate` missing-evidence & trace qualification, task 0179).** When `--eval-gate` is explicitly requested on the promotion/accept path, missing `cases.yaml`, zero holdout cases, or `tool_called` assertions on a text-only backend (`toolsCalled === undefined`) fail qualification with named missing evidence (`evidence_status: 'missing_cases' | 'missing_holdout' | 'unsupported_trace'`) rather than silently skipping or spending rubric judge budget. Default `evolve` without `--eval-gate` remains unchanged. `exact` retains normalized substring compatibility while `RuleCheck` `equals` provides strict normalized equality.

---

## ADR-019: Pairwise rubric judge for behavior gate (Phase 2, LLM-as-judge for open-ended cases)

**Status:** Accepted · **Date:** 2026-06-23

**Decision.** Extend the empirical behavior gate (ADR-018) with a `reference_kind: 'rubric'` for open-ended eval cases that require LLM judgment. The judge scores candidate-vs-baseline PAIRWISE in a single call per measured case (not two independent absolute scores), with seed-controlled output ordering across judge replays. A noise-floor estimation (N-replay signed-margin variance) ensures the gate rejects within-noise wins — the judge's non-determinism must not be laundered as improvement. The judge is implemented as a spur-agent (backed by `@gobing-ai/ts-ai-runner`), with a `ScriptedJudgeBackend` for deterministic CI testing at zero token cost.

**Why.** Phase 1's exact-match + rule judge cannot handle open-ended skills where no exact string or rule defines "the agent behaved well." Pairwise comparison is materially more stable than differencing two absolute scores (SkillOpt's contrastive-reflect insight). The noise floor is the credibility core: without it, a noisy judge accepts random variation as improvement — strictly worse than no gate.

**Detail.** See task 0069. Components: `packages/core/src/quality/eval-cases.ts` (rubric reference_kind + RubricRef), `apps/cli/src/operations/pairwise-judge.ts` (pairwise judge + `TsAiRunnerJudgeBackend` + `ScriptedJudgeBackend`), `apps/cli/src/operations/noise-floor.ts` (signed-margin noise-floor estimation + reject-within-noise), `apps/cli/src/operations/evolve.ts` (rubric integration into empirical gate, budget fail-loud, empirical persistence of noise_floor/rubric_delta). Seed/temperature are passed through the local judge seam for runners that support them; noise-floor rejection remains the required protection when the underlying runner ignores those fields.

**Amendment (2026-12-18, counterbalanced pairwise order & per-case outcomes, task 0177).** Each rubric case runs both `candidate-first` and `baseline-first` ordered judge calls (both accounted in `judgeBudget.maxModelCalls` before dispatch). `deBias` and `classifyBalancedVerdicts` require concordant direction for a decisive winner: order flips, tie/win disagreements, within-noise preferences, and insufficient noise-floor samples (`< 2`) classify as `inconclusive` (not a tie) and block promotion/prune. Per-case baseline/candidate outcomes and reasons persist in `empirical.cases` and are surfaced on `EvolveResult.empirical` and `rejectionReason`.

---

## ADR-020: Unknown hook ids fail open (warn + exit 0), not closed (exit 2)

**Status:** Accepted · **Date:** 2026-07-10

**Decision.** `superskill hook run <plugin> <hookId>` returns exit 0 with a one-line stderr warning when the hook id is not in the `HOOK_RUNNERS` registry — it no longer returns exit 2 (the universal block signal). Only *recognized* hooks keep their own exit-code contracts (e.g. `task-write-guard` still blocks on violation). A future fail-closed-when-unknown class, if needed, must be encoded by registry metadata or id convention (e.g. ids ending `-guard` refuse to no-op), never by reinstating a blanket exit 2.

**Why.** "This CLI is too old to know the hook" is a deployment/version-skew condition, not a policy violation — returning the block signal on an unrecognized id amplified a plugin/CLI version gap into blocked Stop events and an agent loop (incident 2026-07-10).

**Detail.** See task 0074; implementation at `apps/cli/src/commands/hook-run.ts` (unknown-id branch). The fail-open is the load-bearing fix; ADR-021 is the early-warning layer that cannot be enforced on Claude Code's own marketplace sync path.

---

## ADR-021: Plugin↔CLI compatibility contract — `minCliVersion` + CLI-before-plugin release ordering

**Status:** Accepted · **Date:** 2026-07-10

**Decision.** A plugin's canonical `hooks.json` may declare `"minCliVersion": "X.Y.Z"`; `superskill install` reads it and, when the installed CLI is below the floor, warns and skips emitting that plugin's hooks (skills still install). This is warn-and-skip, never refuse — and it is early-warning only, because Claude Code's marketplace sync does not pass through `superskill install`. The cross-repo release-ordering rule is binding: **the CLI capability publishes before or with the plugin that calls it** — any commit touching the `HOOK_RUNNERS` registry ships with a version bump before the plugin relying on it ships.

**Why.** The sp plugin (spur-new) and the CLI (this repo) evolve independently with no compat contract; `minCliVersion` makes the floor declarable and the install path self-describing, while the release-ordering rule prevents the recurrence root cause (a plugin shipping `hooks.json` entries calling CLI runners that exist in no published CLI).

**Detail.** See task 0074; `minCliVersion` field shape at `apps/cli/src/hooks.ts` (`CanonicalHooksConfig`), gate logic at `apps/cli/src/commands/install.ts` (`compareSemver` + `hooksBlockedByCliVersion`), mapper preservation at `packages/core/src/mapper.ts`. Rejected: hard version pinning (install refuses) — too brittle for single-operator multi-machine; auto-publish on registry change — heavier release automation, out of scope.

---

## ADR-022: `apps/cli` may deep-import bundled-plugin guard engines (blessed exception)

**Status:** Accepted · **Date:** 2026-07-11

**Decision.** `apps/cli/src/commands/hook-run.ts` importing the cc plugin's guard engine via the relative path `../../../../plugins/cc/scripts/anti-hallucination/ah_guard` is the **blessed exception** to the workspace-alias import rule — scoped to `plugins/cc/scripts/**` consumed by the hook dispatcher only. Promoting the guard engine to a workspace package is rejected.

**Why.** Ownership runs plugin→CLI, not CLI→plugin: the guard engine is plugin content that ships verbatim into every target's plugin cache (Claude, omp, hermes), and the plugin must stay self-contained for distribution. A workspace package would invert that ownership and require package-time machinery to copy the library back INTO the plugin — more moving parts to solve a compile-time-only coupling (Bun bundles the import into the binary; there is no runtime path dependency). Single source of truth stays in the plugin; the CLI's dispatcher is just its second compile-time consumer.

**Detail.** See task 0077 R2. Constraint: the exception covers `apps/cli/src/commands/hook-run.ts` → `plugins/cc/scripts/**` only; any third consumer or any `packages/*` → `plugins/*` import re-opens the packaging decision. `AGENTS.md` § Conventions notes the exception inline.

---

## ADR-023: Plugin scripts dual contract — install staging + path invocation; optional CLI absorption

**Status:** Accepted · **Date:** 2026-07-17

**Decision.** Plugin-level source layout remains `plugins/<plugin>/scripts/<feature>/` (prose-only skills, per ADR-015's layout intent). **Delivery** is install-time **staging** for the rulesync/hermes class (target root: `~/.agents/scripts/<plugin>/<feature>/`, tree shape preserved, fail-closed if absent) and native tree delivery for Claude/OMP/Grok (the full `scripts/` ships in the plugin cache). **Invocation standard** for skill docs and other non-hook callers is the **Entrypoint Contract v1** form `node "$(superskill script path <plugin> <feature>/<file>.js)" [args]` — portable Node `.js`/`.mjs` + POSIX `.sh`, no Bun-on-target assumption. **Optional invocation** is compile-time registry absorption via `superskill script run <plugin> <id>` / `superskill hook run <plugin> <id>` for engines the CLI deep-imports — CLI release coupling is intentional (ADR-021 floor guarantees registry id resolution).

This **supersedes the underspecified "copied on install, deduped" wording in ADR-015** with an explicit delivery destination and contract. ADR-015's layout rationale (`plugins/<plugin>/scripts/`, not per-skill, not `packages/*`) is unchanged.

**Why.** ADR-015 said scripts are "copied on install" without naming where or how; the 0087-era guide briefly claimed "never stage, absorb only." Both cannot stay. The dual contract reflects shipped code (tasks 0089–0093): staging lands at a discoverable agents scripts root for non-hook callers; the registry path remains for engines the CLI already deep-imports (ADR-022). Skill docs need a portable, host-shell-independent command — the Entrypoint Contract v1 form via `script path` is that command. Fail-closed on a missing staged path (`script path` exits 2) is intentional: silently inventing a path would mask skew.

**Detail.** See tasks 0089 (entrypoint contract), 0090 (install mapper staging), 0091 (`superskill script path`), 0092 (guide rewrite), 0093 (skill-doc migration), 0094 (hook-path design — R6-B narrowed to "unify delivery, not runtime form"). Hooks keep `superskill hook run <plugin> <id>` (Option 1 of the hook-path design); they do **not** rewrite to staged FS paths. Staging implementation: `stagePluginScripts` in `apps/cli/src/commands/install.ts`; native-class skip gate: `needsSharedScriptsRoot` (`targets.some((t) => t !== 'claude' && t !== 'omp' && t !== 'grok')`). Path helper: `apps/cli/src/commands/script-path.ts`.

---

## ADR-024: Deep-import consumer scope — script dispatcher family (amends ADR-022)

**Status:** Accepted · **Date:** 2026-07-17

**Decision.** ADR-022's blessed deep-import exception is **amended** to cover the **script dispatcher family** under `apps/cli/src/commands/`, not the hook dispatcher alone. As of this date the family is `hook-run.ts` and `script-run.ts`, both deep-importing `plugins/cc/scripts/anti-hallucination/**` (and any future engine added under the same `plugins/<plugin>/scripts/**` layout via the registry pattern). The prior "hook dispatcher only" wording in ADR-022's Constraint is **revised**; the original Decision and Why still hold (plugin→CLI ownership, Bun bundling, single source of truth in the plugin).

This **does not expand** the exception to `packages/*` → `plugins/*` imports (still rejected) or to unbounded third-party consumers (still require a new ADR).

**Why.** `script-run.ts` was added as a sibling dispatcher to `hook-run.ts` under task 0090 to expose the same compiled engines as a registry subcommand (`superskill script run <plugin> <id>`) for skill-doc callers that prefer the registry form over the staged-path form. It deep-imports the same `plugins/cc/scripts/**` tree. Treating it as a second compile-time consumer of the same blessed tree is consistent with ADR-022's rationale — there is no new packaging concern; both are compiled into the CLI binary by Bun and resolved by the same registry pattern. Forbidding it would force either a workspace-package promotion (already rejected in ADR-022) or a duplicate engine (the anti-pattern ADR-015 closed).

**Detail.** See tasks 0090 (script-run dispatcher), 0094 (consumer-scope analysis). Constraint (revised from ADR-022): the exception covers the **script dispatcher family** in `apps/cli/src/commands/` deep-importing `plugins/<plugin>/scripts/**`. A new dispatcher joining the family is in-scope without a new ADR as long as it (a) lives in `apps/cli/src/commands/`, (b) resolves engines through the registry pattern, and (c) is bundled into the CLI by `bun build --compile`. Any consumer outside `apps/cli` (e.g. `packages/*`) or any engine outside `plugins/<plugin>/scripts/**` re-opens the packaging decision. `AGENTS.md` § Conventions notes the family scope.

---

## ADR-025: Skipped

**Status:** Skipped · **Date:** 2026-07-25

Number burned — the skills-ecosystem entry was drafted off-sequence as ADR-028 before the gap was caught. Never assigned a decision; stubbed per the append-only rule (§15).

## ADR-026: Skipped

**Status:** Skipped · **Date:** 2026-07-25

Number burned — same off-sequence jump as ADR-025. Never assigned a decision; stubbed per the append-only rule (§15).

## ADR-027: Skipped

**Status:** Skipped · **Date:** 2026-07-25

Number burned — same off-sequence jump as ADR-025. Never assigned a decision; stubbed per the append-only rule (§15).

---

## ADR-028: Skills-ecosystem architecture — core port, lock-schema parity, noun-group CLI verbs, three-tier emission, and canonical hash invariant

**Status:** Accepted · **Date:** 2026-07-25

**Decision.** Standalone, zero-dependency port of `vercel-labs/skills` into `packages/core/src/skills-ecosystem/` to enable `superskill skill add/list/remove/update` with full `npx skills` lock and layout compatibility:

1. **Port vs depend:** Native TypeScript port in core rather than an npm runtime dependency, keeping `superskill` self-contained and auditable.
2. **Lock-schema parity:** Dual-schema lock system maintaining project-scoped `./skills-lock.json` (Local v1) and user-scoped `~/.agents/.skill-lock.json` (Global v3). Version-mismatch reads preserve and warn; silent overwrites/wipes are strictly prohibited.
3. **Noun-group verb placement:** Subcommands registered under the existing `superskill skill` group (`add`, `list`, `remove`, `update`), keeping `superskill install` untouched.
4. **Three-tier emission:** Skill emission dispatches across Tier 1 (`direct`), Tier 2 (`symlink`), and Tier 3 (`translate` reusing the existing install emission pipeline's `translateSlashCommands` and `rewriteSkillReferences` primitives).
5. **Canonical hash invariant:** SHA-256 folder hashes (`computedHash` / `skillFolderHash`) are computed strictly over the sorted relative paths and contents of the **canonical** skill directory (`.agents/skills/<name>`), never over translated target directories.

**Why.** `npx skills` is an emerging cross-agent ecosystem standard for skill installation and lock tracking. Porting its discovery, fetch, lock, and installer logic into `packages/core` provides native multi-agent compatibility for superskill users while maintaining superskill's security, emission, and verification invariants.

**Detail.** See tasks 0097–0103; implementation at `packages/core/src/skills-ecosystem/` (`source-parser.ts`, `github-host.ts`, `sanitize.ts`, `frontmatter.ts`, `agents.ts`, `locks.ts`, `fetch.ts`, `discovery.ts`, `installer.ts`, `emit.ts`, `operations.ts`) and `apps/cli/src/commands/skill.ts`.

---

## ADR-029: ParsedSource is the sole skills-source resolution seam

**Status:** Accepted · **Date:** 2026-07-25

**Decision.** `addSkills` and `updateSkills` parse every local, shorthand, GitHub, GitLab, and git source through `parseSource`; downstream blob and clone paths consume only the resulting `ParsedSource`.

**Why.** Parallel ad hoc parsing corrupted `@skill`, `#ref`, and subpath semantics and made add/update disagree.

**Detail:** see 03 §Skills-ecosystem operation boundary and task 0106.

---

## ADR-030: Skills mutations commit only with their compatible lock write

**Status:** Accepted · **Date:** 2026-07-25

**Decision.** Skill add/remove mutations use same-parent reversible filesystem staging across the canonical and target paths; incompatible locks fail before staging, successful atomic lock replacement commits the staged tree, and every earlier failure rolls it back.

**Why.** Canonical, target, and lock state form one logical operation; partial success leaves an untrackable or falsely tracked installation.

**Detail:** see 03 §Skills-ecosystem operation boundary and task 0106.

---

## ADR-031: Canonical skill hashes use length-framed path/content fields

**Status:** Accepted · **Date:** 2026-07-25

**Decision.** ADR-028's canonical hash invariant is amended: each sorted relative path and file content is SHA-256 hashed with an unsigned 64-bit byte-length prefix, and blob snapshot hashes use the identical framing.

**Why.** Unframed `path || content` concatenation permits distinct directory trees to produce the same hash input.

**Detail:** see 04 §Skills-ecosystem module surface and task 0106.

---

## ADR-032: Process execution routes through ts-runtime ProcessExecutor

**Status:** Accepted · **Date:** 2026-07-31

**Decision.** All subprocess spawning in `apps/cli` and `packages/core` goes through
`@gobing-ai/ts-runtime`'s `ProcessExecutor` (added as a direct dependency of both
workspaces); direct `node:child_process` imports and `Bun.spawn` call sites are removed.
ts-runtime offers no sanctioned sync spawn path (`BunSyncProcessExecutor` is deprecated),
so the hook dispatcher chain (`hookRun` / `HookRunner`) is async. Generated host
artifacts are exempt by construction: the OMP hook module template lives in an embedded
text asset (`apps/cli/src/templates/omp-hook-module.txt`) outside app-source rule scope.

**Why.** The spur strict-preset `no-direct-process-spawn` rule mandates the port so
timeout, cancellation, output capture, and observability semantics converge in one
audited implementation instead of per-call-site spawn plumbing.

**Detail:** see 04 §Skills-ecosystem module surface; test seam is an injected
`ProcessExecutor` fake (replaces `Bun.spawn` monkey-patching).

---

## ADR-033: Codex native agent dual-emit with model-tier classification rubric

**Status:** Accepted · **Date:** 2026-08-02

**Decision.** `superskill install` emits native Codex subagent TOML files to
`~/.codex/agents/<plugin>-<agent>.toml` alongside the existing skill-downgrade
dispatch, mirroring the Pi precedent (`adaptSubagentToPi`). The adapter
(`adaptSubagentToCodex` in `packages/core/src/pipeline/adapt-subagent.ts`) reads
a platform-neutral `model-tier:` frontmatter field (`judgment` | `execution`,
default `execution`) and maps it to Codex per-agent TOML keys (`model`,
`model_reasoning_effort`) via `CODEX_MODEL_TIERS`. The raw Claude `model:` value
is never forwarded. Unknown tier values throw at install time (fail loud on
typos).

The tier classification is governed by a **rule, not a registry**
(`plugins/cc/skills/cc-agents/references/model-tiers.md`): four
characteristics-based signals (decision authority, error blast radius,
invocation pattern, output consumer) derive the tier. The agent rubric's
`model-fit` dimension (weight 0.15) references this rubric and asks the
Scorer judge to classify and verify the declared tier. Classification is an
**authoring-time decision** - install is a deterministic photocopier (no LLM,
no network, no re-classification). The `superskill agent evolve` proposal flow
can stamp `model-tier:` into frontmatter after human acceptance.

**Why.** The `~/.codex/agents/*.toml` convention follows the real-world agent files
observed on disk and the agent-role machinery confirmed in codex-cli 0.146.0 (https://developers.openai.com/codex/subagents)
(`AgentRoleToml`, `default_subagent_model`, spawn-time `model`/`reasoning_effort`
tool parameters). The emission shape is safe under either outcome: if the keys are
ignored, Codex falls back to its inherit-default per agent; if directory registration
turns out to be needed, dispatch adds `[agents]` entries additively. Dual-emit
(skill downgrade + native agent) mirrors the Pi precedent. The rule-not-registry
design ensures the classification mechanism survives model-slug churn: when Codex
ships a new model, only `CODEX_MODEL_TIERS` changes - the rubric and all agent files
stay valid. Authoring-time-only classification keeps `superskill install`
deterministic: the same plugin bytes always produce the same TOML.

**Amendment (2026-08-09, task 0112).** The two unverified premises in the `Why`
above (directory discovery, model-key honoring) are now verified against
codex-cli 0.147.0 (https://developers.openai.com/codex/subagents) and the current official OpenAI subagents contract:
custom agents are standalone TOML under
`~/.codex/agents/` (personal) or `.codex/agents/` (project-scoped) with **no**
per-agent `[agents.<name>]` registration, and file-level `model` /
`model_reasoning_effort` take precedence (both are documented optional keys). A
scratch-`CODEX_HOME` probe agent in `agents/` spawned and returned `PONG`. This
retires the `Why`'s "if directory registration turns out to be needed" contingency:
the contract rules out that registration. The first contingency (Codex may fall
back to inherit-default if the optional keys are absent) still holds — the keys are
optional. No production code changed; evidence reconciliation only.
Test counts: `adapt-subagent.test.ts` now 37 cases, `install.test.ts` 61 dispatch
cases.

**Detail.** See 03 §Conversion rules and §Target taxonomy; 04 §Phase 1 install
surface. Adapter: `packages/core/src/pipeline/adapt-subagent.ts` (lines 206+).
Dispatch: `apps/cli/src/commands/install.ts` (codex branch after Pi block).
Rubric: `plugins/cc/skills/cc-agents/references/model-tiers.md`. Rubric wiring:
`packages/core/tests/pipeline/adapt-subagent.test.ts`,
`apps/cli/tests/commands/install.test.ts` (counts as of the latest amendment).

---

## ADR-034: `--marketplace` as a locator; bundled plugin distribution via npm

**Status:** Accepted · **Date:** 2026-08-09

**Decision.** `superskill install --marketplace <X>` becomes a **marketplace
locator**, superseding the "remote in-manifest plugin `source` deferred" wording
and the `--marketplace-source` flag's role as the remote knob:

1. **Local probe (uniform three-way).** `<X>` resolves via direct file
   (ends in `marketplace.json`) → `<X>/marketplace.json` →
   `<X>/.claude-plugin/marketplace.json`; error only after all three, naming every
   probed path. `marketplaceRoot` is derived per matched branch
   (`dirname(manifest)`, raised one level only when that dirname is
   `.claude-plugin`) — fixing the latent bug where the root-level branch
   resolved to the parent of `<X>`.
2. **Remote (GitHub) locators.** `--marketplace` accepts a GitHub URL
   (`https://github.com/owner/repo[/tree/<ref>[/subpath]]`) and `owner/repo`
   shorthand. **Local-first disambiguation:** an existing local path is local;
   only a non-existent `^[\w.-]+/[\w.-]+$` is shorthand; `https://`/`git@` are
   always remote. Remote content materializes into
   `~/.cache/superskill/marketplaces/<owner>/<repo>/<ref>/`, keyed on the
   **locator** (known before any network call), never `manifest.name`. Every
   locator-derived segment passes `assertSafePathSegment` before the first
   mkdir. GitHub is reached via `--marketplace`, never via `<plugin>` —
   `assertSafePathSegment(plugin)` is unchanged.
3. **Shared fetch layer.** Remote materialization reuses the skills-ecosystem
   GitHub primitives (`materializeRepoSubdir` on
   `fetchRepoTree`/`getGitHubToken`/`parseGitHubRepoUrl`); no parallel client.
4. **Bundled distribution.** `build:bundle` (invoked from **`prepack`**) copies
   `plugins/`, `.claude-plugin/`, `magents/` into the `apps/cli` package root
   (mirroring the `rubrics`/`README.md` copies); npm `files` lists them. The
   published tarball is itself a valid marketplace root for both Claude Code
   (`claude plugin marketplace add <pkg-root>`) and superskill. Staging lives in
   `prepack`, not `prepublishOnly`, because npm runs `prepublishOnly` only on
   `npm publish` — see the 2026-08-09 amendment below.
5. **Self-location.** `resolvePluginRoot` adds an installed-package-root step
   (between the CWD probe and the CWD `plugins/<name>` fallback) so
   `bun add -g @gobing-ai/superskill && superskill install cc` works from any
   CWD with zero flags. A `--compile` binary's virtual `/$bunfs/root` and a
   dev-repo run fall through silently (guard, never throw ENOENT).
6. **`--marketplace-source` deprecated.** Prints a one-line stderr warning,
   keeps behavior, removal planned in a later release (T6).

**Why.** The intuitive user forms
(`https://github.com/gobing-ai/superskill`, `gobing-ai/superskill`, a package
root path) all failed because `--marketplace` only probed `<X>/marketplace.json`
and the tarball shipped no plugin content. Making `--marketplace` the single
locator escape hatch — while keeping `<plugin>` a bare segment — restores the
zero-clone, zero-flag install path for end users and keeps the security
invariants (`assertSafePathSegment`, path-escape guards on materialized trees).

**Detail:** see 03 §Plugin resolution (locator sequence, cache, self-location);
04 §Phase 1 install surface (`--marketplace` shapes, disambiguation rule, cache
path, deprecation); 05 feature `F3` / `F006`. Implementation:
`packages/core/src/marketplace.ts` (probe + root derivation),
`packages/core/src/skills-ecosystem/fetch.ts` (`materializeRepoSubdir`),
`apps/cli/src/commands/install.ts` (remote resolution, self-location,
deprecation), `apps/cli/package.json` + `.gitignore` (bundled distribution).

**Amendment (2026-08-09, task 0113 verify re-audit).** Two build/publish
corrections to clause 4, both measured against a real tarball:

1. **Staging moved `prepublishOnly` → `prepack`.** npm runs `prepublishOnly`
   only on `npm publish`, never on `npm pack`. With staging there, `npm pack`
   packed whatever stale gitignored copies sat in `apps/cli/` — or nothing at
   all, silently, when they were absent. `prepack` runs for both, so the packed
   artifact now always reflects the repo. `prepublishOnly` retains the
   publish-only gate (`check-publish-manifest`). Consequence: verify a release
   with `npm publish --dry-run`, not `npm pack` alone — only the publish path
   runs the gate.
2. **Marketplace version drift is now a publish-blocking error.**
   `.claude-plugin/marketplace.json` is a build-time copy, so a plugin version
   lagging `apps/cli/package.json` shipped silently (measured: tarball `0.3.11`
   against package `0.3.12`). `findMarketplaceVersionDrift`
   (`scripts/builder.ts`) is wired into `check-publish-manifest` and fails the
   publish, naming the drift and the `bump-ver` remedy.

Also recorded: `plugins/` and `magents/` became **published content** under this
ADR, so their contents reach every consumer. The release checklist
(`docs/help/release.md`) makes the publish-surface content review — personal
data, repo-foreign content, credentials — an explicit pre-publish step.

**Amendment (2026-09-10, task 0131).** The native Claude Code marketplace route (`claude plugin marketplace add gobing-ai/superskill` / `claude plugin install cc@superskill`) was verified end-to-end against the published bundled marketplace manifest. Proposed MCP gateway (`@gobing-ai/superskill-mcp`) is deferred with trigger conditions; CLI remains the cross-host conversion and placement mechanism. Detail: `docs/help/native_cc_marketplace_pilot.md`.

**Amendment (2026-09-24, local npm package precedence).** A plain `owner/repo`
shorthand locator gains a resolution rung **ahead of the cache and the remote
flow**: a globally installed bun/npm package matching the locator name (scoped
`@owner/repo`, then the bare repo name) whose root carries a marketplace
manifest (`marketplace.json` or `.claude-plugin/marketplace.json`) is served
directly — no cache write, no marker, no commit probe, no network;
`resolvedRef` stays unset. Explicit GitHub URLs (even without `/tree/`) and
ref/subdir locators always go remote. bun's global root only
(`$BUN_INSTALL/install/global`, default `~/.bun`); npm/pnpm roots need a
subprocess probe and stay deferred. Safety: `executeInstall`'s poisoned-cache
self-heal now wipes only cache-owned roots (under
`~/.cache/superskill/marketplaces/`) — a locally installed package that lacks
the plugin is a real resolution error, never deleted. Accepted tradeoff: the
npm tarball's embedded manifest can lag the repo (observed: a tarball whose
embedded manifest trailed the repo by one release); freshness is owned by the package
manager upgrade, and `update` reconciles through the same local-first
resolution.

---

## ADR-035: Pull-model update visibility via install-time provenance manifest

**Status:** Accepted (design) · **Date:** 2026-08-31

**Decision.** `superskill install` writes a per-target-scope provenance manifest
(plugin id, install channel, upstream version, marketplace locator, install
timestamp, per-file content hashes) next to the installed capabilities, and a
new `superskill update [plugin] [--check]` verb reports/reconciles staleness —
hybrid compare, version-first, hash-authoritative: bundled-channel installs
compare against the published npm version; marketplace installs compare the
recorded `plugin.json`/`marketplace.json` version first, falling back to the
ADR-031 canonical hash when versions tie (local dev marketplaces iterate
without bumps). Push-style notification (release feeds, in-agent banners,
auto-update) is explicitly deferred.

**Why.** Installed copies carry no provenance today, so upstream churn (several
versions in a day — real user feedback) is invisible; the repo already
versionizes plugins with a machine-guarded single-version invariant
(`check-publish-manifest` on the publish path, `bump-ver` atomic write), so the
version is a trustworthy compare signal that only needs to cross the install
boundary.

**Why these primitives:** staleness compares `upstreamVersion` (guarded
trustworthy) with the ADR-031 length-framed canonical hash as tie-breaker and
per-file hash map to name changed files; upstream re-resolution reuses
ADR-034's `--marketplace` locator recorded at install time. No new transport,
no new workspace package, and no change to the build/release/publish pipeline —
only additive scope: a release-smoke `update --check` step in the release
checklist and bundled-channel `update` printing the package-manager upgrade
command (the bundle is version-locked to the CLI).

**Target-specific exception (2026-09-08, task 0128 / ADR-036).** For the
install-only `grok-bot` target, the manifest scope root is the resolved Sand
data root (receipt at
`<sandRoot>/.superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json`),
and schema v1 gains a backward-compatible optional `grokBot: { materialize:
'bridge' | 'full' }` field emitted only for Bot; existing targets and legacy
receipts without the field remain readable.

**Target-specific exception (2026-09-13, task 0140).** For the native host
targets (`claude`, `omp`, `grok`), a project-scope install whose receipts all
live outside the scope root writes the same project receipt at the same path
with the backward-compatible optional schema-v1 field `installedRoot: 'home'`;
`installed.files` keys are then relative to the user home instead of
`scopeRoot`, and scope membership is decided on realpath-normalized paths. A
receipt without the field keeps its existing meaning (keys relative to
`scopeRoot`), the home-rooted snapshot is used only when the scope-root
inventory is empty, and an inventory that is empty under both roots still fails
the install (0123 R5 unchanged).

**Membership-rule clarification (2026-09-14, task 0140 review).** Scope
membership for provenance receipts is the canonical-descendant test
(`realpathSync` on both sides, then `relative()`), not the earlier lexical
`relative()` spelling check: a destination behind a symlinked ancestor resolves
to its real path, and a receipt that only *spells* as inside the scope root
does not count as in-scope. For non-native targets this narrows behavior — a
project-scope install behind a symlinked ancestor can fail the inventory check
where the lexical test wrote a manifest — and the narrowing is accepted: the
canonical test is what makes a host-reported realpath agree with a symlinked
`HOME_DIR`/`outputRoot` (0140 R3), and the home-rooted fallback covers the
native targets where the case actually occurs. Revisit with a
lexical-OR-canonical rule only if a real non-native install behind a symlinked
ancestor surfaces.

**Amendment (2026-09-13, F8) — lock-tracked skills and actionable output.**
`superskill update` also reports on and updates skills installed with
`superskill skill add`. It reads them from the ADR-028 locks: `~/.agents/.skill-lock.json`
by default, `./skills-lock.json` with `--no-global`. The locks remain the only
record for those skills, and no install manifest is written for them. A skill is
compared by its lock hash against a read-only source hash (`checkSkills`, taken
from `updateSkills`' no-op pre-check). Skill rows share the stale / current /
unavailable vocabulary and the 0/1/2 exit contract. They also add an exit-neutral
`unchecked` status for source types with no read-only hash (git, gitlab,
well-known), so those users do not get a permanent exit 2. Bare `update`
reinstalls stale and unchecked skills through `updateSkills`. Marketplace rows
name content drift at an unchanged version as such, and they note when a
plugin's `marketplace.json` entry and `plugin.json` declare different versions
(the compare version keeps marketplace-first precedence). Unavailable rows carry
their cause. `--json` is check-only, because install writes progress to stdout.
Status for this amendment: Accepted (design).

**Erratum (2026-09-13):** bare `update` reinstalls stale rows only — plugins filtered to stale
plus skills whose precheck row is stale; unchecked (e.g. git/well-known sources) and unavailable
rows are reported, never reinstalled.

**Detail:** see `docs/design/skill-update-notification.md` (surface + schema +
diff algorithm); `docs/04_DESIGN.md` updates land in the same commit as the
verb (T3).

## ADR-036: `grok-bot` is an explicit opt-in, install-only target scoped to a Sand root

**Status:** Accepted · **Date:** 2026-09-08 · **Task:** 0128

**Decision.** Plugin `install`/`update` gain a tenth, install-only target id
`grok-bot` that publishes a flat skill catalog into Grok Bot's Sand data root
(`SAND_DATA`, default `$HOME/sand-data`, alias `$HOME/agent-data`):
`workflows/<id>/SKILL.md` with Bot-dialect frontmatter (`name` = directory id,
nonempty string `description`). `grok-bot` is deliberately outside the existing
`TARGETS` execution/authoring union: it expands no executor mapping, joins no
rulesync/native/magent/rule/script path, and appears only in
`INSTALL_TARGETS = [...TARGETS, 'grok-bot']` used by plugin install/update and
the new `superskill doctor --targets grok-bot` diagnostic. Bot is opt-in only:
omitted/empty configured targets and bare `--targets all` expand to the existing
nine regardless of any Sand detection on the machine; only an explicit target
list naming `grok-bot` (or an equivalent programmatic selection) enables it.
Bot installs are host-global only (`--no-global` + explicit Bot fails
preflight).

Materialization has two modes, default `bridge`: bridge writes the adapted
canonical tree under `<sandRoot>/.superskill/grok-bot/skills/<id>/` and a thin
`workflows/<id>/SKILL.md` pointing at it; `full` publishes the whole adapted
tree under `workflows/<id>/`. Ownership is marker-based
(`.superskill-origin.json`, schemaVersion 1, per-workflow hashes; private
canonical dirs carry equivalent evidence) — a directory prefix never grants
ownership, and unmarked/foreign/malformed markers fail replacement instead of
overwriting. Provenance reuses the ADR-031/035 manifest `InstallManifestV1`
with a backward-compatible optional `grokBot: { materialize }` field, scoped
per target at the Sand root: `<sandRoot>/.superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json`.

**Why a Sand-owned canonical copy instead of pointing at laptop output.**
Mapping is invocation-local staging; commands/agents have no durable SKILL.md
until adapted; shared `~/.agents/skills` can be stale or use a foreign dialect
(Pi colon prefix), and the Bot runtime may outlive the laptop that produced a
bridge. One stable, Bot-host-owned canonical location makes standalone Bot
installs, reinstall, update, and prune deterministic without touching another
target's files — canonical selection resolves to exactly one location rather
than a fall-through list of unrelated installs.

**Why marker-gated ownership instead of prefix prune.** The existing flattened
prune is prefix-scoped over a single output root; Sand `workflows/` is a shared
host tree where a name prefix proves nothing. Per-file hashes make idempotent
reinstall, drift detection, and plugin+source-scoped `--prune` honest, and keep
no-prune obsolete IDs intact.

**Target-specific root exception (amends ADR-010/ADR-035 scope).** ADR-010's
output-root derivation (`global ? homedir() : process.cwd()`) and ADR-035's
receipt scope gain one documented exception: for `grok-bot`, the per-target
scope root is the resolved Sand data root, resolved from `SAND_DATA` or the
documented home fallbacks, never created implicitly, and shared by install,
update, and doctor. Existing targets keep their HOME/project roots unchanged.

**Doctor scope.** Only `superskill doctor --targets grok-bot [--json]` exists;
it is a read-only filesystem readiness check (resolution, frontmatter, marker,
canonical/resource presence, owned-file drift) with a fixed JSON contract and
exit codes (0 valid/creatable, 1 unavailable/broken, 2 usage). It is explicitly
not a GUI discovery or connection test; other targets have no doctor surface.

**Consequences.** No new dependency, runtime, transport, or auto-deployment;
operators run superskill on the Bot VPS (a mounted path is just an explicit
filesystem destination). Failure modes preserve prior output via the existing
filesystem transaction rollback; installs to the same Bot/plugin must be
serialized by the operator.

**Amendment 2026-11-04 (task 0160 / feature D1).** `superskill doctor
--targets grok-bot` gains an optional `--receipt <path>` and a `capabilities`
section that reads one Bot-written probe receipt
(`<dataRoot>/.superskill/grok-bot/probe/receipt.json`, schema version 1,
produced by the bundled `cc-grok-bot-probe` skill). The decision stands: the
CLI still never probes a host — reading an operator-supplied file is neither a
GUI discovery nor a connection test — and receipt state (missing/invalid/stale/valid)
never changes `available` or the doctor exit codes.

**Amendment 2026-11-05 (tasks 0161/0162 / feature D1).** Materialization gains a third mode and the
catalog gains a runtime-requirement filter. The original text above stays as written; these three
points extend it.

- **`plugin` mode (task 0161).** `--materialize plugin --plugin-dir <path>` writes a Cursor-plugin
  bundle into the operator-chosen directory itself: `skills/<id>/` plus `.cursor-plugin/plugin.json`
  and, when the mapper staged one, `mcp.json` with `${PLUGIN_ROOT}` rewritten to
  `${CURSOR_PLUGIN_ROOT}`. It is full-mode emission with `workflowsDir = <pluginDir>/skills`, so no
  Sand root is resolved or created and no `workflows/` tree is written. Its receipt lives under the
  bundle root (`<pluginDir>/.superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json`) and
  `update` does not refresh it — a bundle directory is not derivable from the receipt, so `update`
  prints explicit reinstall guidance instead.
- **`requires:` contract and the pre-plan filter (task 0162).** A skill, command or subagent may
  declare a closed runtime token set — `hooks`, `subagents`, `local-fs`, `cli:<name>`. For `grok-bot`
  only, the operator declares what the host provides (`--bot-provides`, repeatable, default nothing)
  and `--bot-unmet exclude|degrade` (default `exclude`) drops or labels every entry with an unmet
  requirement. The filter runs on the collected entry set before planning, before the plugin lint and
  identically in all three modes; other targets never filter, so `requires` is an ordinary
  pass-through key there. The probe receipt is never read here: the operator declares capability, so
  untrusted host evidence cannot change what superskill writes.
- **Manifest growth.** `InstallManifestV1.grokBot` widens additively to
  `{ materialize: 'bridge' | 'full' | 'plugin', provides?: string[], unmet?: 'exclude' | 'degrade' }`.
  The 0162 fields are written only when non-default, so pre-0162 receipts stay valid.

Flags, bundle layout, lint and budget limits, and the receipt contract are owned by `04_DESIGN.md`
§Phase 1 install surface, §Frontmatter contract: `requires:` (task 0162), §Probe receipt (task 0160)
and §Cursor plugin bundle (task 0161). Emitting a Cursor-plugin-shaped bundle is superskill behaviour
verified by tests; that a Bot host *installs* it by its plugin route stays **unverified** until a
real-Bot probe receipt records `plugin-install` as `observed`.

**Default mode (2026-11-05, task 0164).** The default materialization stays `bridge`. `plugin` becomes
primary only when both conditions hold: a real-Bot probe receipt (0160 schema version 1) records
`plugin-install` as `observed`, and an explicit operator decision flipping the default is filed as its
own task. Install never reads the receipt to choose a mode — `--materialize` is the operator's stated
intent. No code change accompanies this entry.

## ADR-037: Target customizations share an internal post-install action mechanism

**Status:** Accepted · **Date:** 2026-09-09 · **Task:** 0130

**Decision.** Implement a reusable target post-install action mechanism within plugin install/update before applying it to Grok Bot; subsequent coding-agent customizations use the same extension contract. This extends ADR-036 without adding a public command or changing target opt-in rules.

**Why.** Target-specific customization needs one consistent lifecycle and extension point rather than accumulating independent installer branches.

**Detail:** `03_ARCHITECTURE.md` §Target post-install actions; `04_DESIGN.md` §Internal post-install action contract; task 0130.

**Amendment 2026-11-05 (tasks 0161/0162 / feature D1).** Two deliberate exceptions to "post-install
actions are the single customization seam"; the mechanism itself is unchanged. (1) `plugin`
materialization runs no `grok-bot/register-handoff` action: the bundle reaches the host through its own
plugin loader, which owns registration, so a Sand-shaped handoff written next to a bundle root would
describe a tree the loader never wrote (task 0161). (2) The `requires:` filter is a pre-plan catalog
transform, not an action: it runs before planning, lint or any write, in every mode (task 0162), while
a post-install action runs after the catalog is already planned and written and therefore cannot drop
an entry at all.

## ADR-038: Build a versioned Codex plugin ZIP with the CLI

**Status:** Accepted · **Date:** 2026-09-29

**Decision.** Root `bun run build` also produces a skills-only `cc` plugin ZIP in `dist/`, named from the plugin manifest version and replacing any existing archive at that path. The npm `prepack` distribution remains separate.

**Why.** One build should yield the reviewed plugin upload from the same source and version as the CLI.

**Detail:** see 03 §Codex plugin archive build.

---

## ADR-039: `hook run` is a generic runner for the hook scripts a plugin ships; superskill holds no plugin-specific hook code

**Status:** Accepted · **Date:** 2026-10-15

**Decision.** `superskill hook run <plugin> <id>` resolves `<id>` to the script the plugin itself ships (`hooks/<id>.{ts,mjs,js}`, then `scripts/hooks/<id>.*`, under the installed plugin root) and runs it under Bun with the host payload on stdin. A host adapter layer normalizes Pi/omp payloads in and renders a host-neutral `{"decision","reason"}` result out for Claude Code, Codex, omp and Pi. The compiled `HOOK_RUNNERS` registry (ADR-022/024) stays for this repo's own first-party engines only; no other plugin's ids, logic or CLI appear in superskill. Resolution and spawn failures fail open per ADR-020. Supersedes the in-CLI `sp/*` runners and the plugin-file import of spur task 1166, and amends ADR-024's "hooks use registry absorption" to "registry, else the plugin's own script".

**Why.** Adding a hook to any plugin must be one script file plus one `hooks.json` line, with no superskill change or release; a registry of external ids and their logic drifts from the owning plugin and couples its fixes to superskill releases.

**Amendment (2026-10-15).** An `ask` decision on `PreToolUse` is a confirmation request. Only Claude Code (native `permissionDecision:"ask"`) and a native Pi extension that calls `ctx.ui.confirm` can honor it. On every other host the ask is rendered as a deny carrying the reason (exit 2 + stderr, or the Claude-native ask projected through `preToolUseByExitCode`), so a safety guard cannot silently pass when no one can confirm. Hook errors, timeouts and missing scripts still fail open (ADR-020) — that is a different path.

**Pi (implemented 2026-10-15).** The Pi target no longer uses the `@vahor/pi-hooks` shim. Install generates one native Pi extension module per declared hook (`pi.on` → `superskill hook run` with `SUPERSKILL_HOOK_HOST=pi`), and `hook run` hands host `pi` the neutral decision as JSON. The module applies it with Pi's own primitives: `{block}` for deny, `ctx.ui.confirm` for `ask`, a follow-up message for Stop continuation (with `stop_hook_active` on the next Stop), and a result annotation for PostToolUse. Where Pi has no surface, the adapter degrades explicitly: `ask` without a UI (print/JSON mode) blocks, consistent with the fail-closed ask above; Claude-only events are skipped. Verified on `@earendil-works/pi-coding-agent@1.2.0` (`dist/core/extensions/types.d.ts`); the same extension surface still works on `@earendil-works/pi-coding-agent@0.85.1`.

**Detail:** see 03 §Invariants 9; 04 §Plugin hook scripts (`hook run`), "Pi native adapter".

## ADR-040: The anti-hallucination Stop guard blocks only evidence-free external claims; guard feedback uses a tagged protocol

**Status:** Accepted (2026-10-21, task 0157) · **Date:** 2026-10-21

**Decision.** `ah_guard.ts` blocks a Stop only when the final message makes an external claim and has no text evidence (citation, `file:line`, URL, command result) and the current turn, read from the bounded transcript tail, shows no verification-tool call. A missing confidence label or an uncertainty phrase never blocks by itself. Block reasons begin with the versioned tag `[anti-hallucination/v1]`. An always-loaded cc rule (inlined in the magent for targets without rule modules) tells the model that tagged feedback is machine-generated, never user authority, and must be answered with only the missing evidence or an `UNVERIFIED` label, in three lines or fewer and without acknowledgement. Supersedes the label-enforcement half of the ADR-015 protocol as applied by the hook. ADR-020 fail-open and ADR-022/024/039 dispatch are unchanged.

**Why.** Every block injects a user-visible extra model turn. In local transcripts sampled 2026-10-21, 68% of 117 block reasons were only a missing confidence label on replies that often already cited a source. That is ceremony rather than hallucination detection. It violates least astonishment and costs tokens on most substantive replies.

**Detail:** [design/quiet-guard-and-plugin-magents.md](design/quiet-guard-and-plugin-magents.md) Track A.

## ADR-041: Main-agent packages are plugin-owned under `plugins/<plugin>/magents/`

**Status:** Accepted (2026-10-21, task 0156) · **Date:** 2026-10-21

**Decision.** `magents/team-stark-children` moves to `plugins/cc/magents/team-stark-children`. Marketplace-root `magents/` discovery, bundling (`build:bundle`, npm `files`) and documentation are removed, which supersedes that clause of ADR-034 clause 4. Additional personas are sibling packages under a plugin's `magents/`. When more than one ships, install requires `--magent` and otherwise lists the available names without writing. `superskill install <plugin> --list-magents` lists them. Personas coexist by install scope (global and project). Switching within a scope overwrites `CLAUDE.md`, which alone decides which layers load; the previous persona's leftover layer files are inert and are not deleted.

**Why.** A persona outside the plugin cannot travel with the plugin's native install route and has no home for a second or third persona. Plugin-prefixed staging (`packages/core/src/mapper.ts:271`) already supports the plugin-owned form, so a second root path is redundant.

**Detail:** [design/quiet-guard-and-plugin-magents.md](design/quiet-guard-and-plugin-magents.md) Track B.

## ADR-042: Read-only CLI checks are exposed as `cc_*` MCP tools through spur's manifest contract

**Status:** Accepted (2026-12-14, feature H22) · **Date:** 2026-12-14

**Decision.** superskill exposes a curated set of CLI verbs as MCP tools by shipping `plugins/cc/mcp-tools.yaml` in spur's downstream manifest contract (spur-new task 1447). It writes no MCP server code and no workflow wrappers. The first release has 12 tools: `skill_list`, `script_verify`, and `<noun>_validate`/`<noun>_evaluate` for skill, agent, command, hook and magent. All are `readOnlyHint: true` and idempotent. The rules:
- Each tool runs the installed `superskill` binary with `--json`.
- Any tool that takes a path requires an absolute `path`. Manifest tools run with cwd set to the superskill repo, so a relative path would resolve inside superskill rather than in the calling project.
- Verbs that write files, mutate the score store, or run plugin code are never exposed.
- Tools that read installed state (`skill_list`, `script_verify`) pin `--global`. Project scope would resolve against the superskill repo's cwd.
- Verbs that report through a non-zero exit (`update --check`, `doctor`) wait until spur keeps stdout on a non-zero exit (follow-up H24).

`<noun> validate` sends any exit-0 result to stdout (valid, including valid with warnings) and leaves invalid (exit 1) and missing-file (exit 2) results on stderr. Rendered text and exit codes are unchanged.

**Why.** The Spur gateway already routes manifest tools from any registered project, so one YAML file makes superskill's quality checks callable from every project with typed schemas. A workflow wrapper would create a run row on every call, and workflow tools can't be marked read-only (1447 correction 3). The installed binary keeps the tools working while this repo is mid-edit. The repo-local drift test still runs each argv against the CLI.

**Detail:** [04_DESIGN.md § MCP tool manifest](04_DESIGN.md#mcp-tool-manifest-plugins-cc-mcp-tools-yaml).

## ADR-043: Project roots bound MCP skill work orders and history

**Status:** Accepted (2026-12-15, feature H23, task 0168) · **Date:** 2026-12-14

**Decision.** Require operator-permitted project roots for the skill work-order and trend tools. Use the installed rubric for both the scoring work order and its baseline. Read attributable trends from an atomically published, immutable project history snapshot. Amend ADR-014 only to permit a `bun:sqlite` reader for that snapshot. The live store and snapshot publication use the existing ts-db facade.

**Why.** A work order includes source text, names alone cannot attribute scores to an artifact, and opening the live WAL database read-only can still modify its shared-memory sidecar.

**Detail:** [Design for H23 and H24](design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends).

## ADR-044: Explicit report mode for read-only MCP checks

**Status:** Accepted (2026-12-15, feature H24, task 0171) · **Date:** 2026-12-14

**Decision.** Amend ADR-042's deferral for update check and Grok Bot doctor. An explicit JSON report mode returns process success for a complete domain report and carries the check outcome in the report.

**Why.** The manifest executor can deliver full reports through its current JSON success path while existing CLI callers keep their exit-code contract.

**Detail:** [Design for H23 and H24](design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor).

## ADR-045: Optional evidence-driven anti-hallucination remains Superskill-owned

**Status:** Accepted (2026-12-18, feature H25, tasks 0181–0184) · **Date:** 2026-12-18

**Decision.** H25 introduces an optional environment-selected verification policy with the existing v1 guard as default. Superskill owns evidence policy and execution limits; existing Spur CLI capabilities may be consumed as optional external tools. No downstream changes or new configuration file are authorized. This amends ADR-015's pending workflow-launcher direction while retaining ADR-040's quiet default.

**Amendment (2026-12-18, H25).** Built and verified (tasks 0181–0184; mechanism [03 §Anti-hallucination v2](03_ARCHITECTURE.md#anti-hallucination-v2-adr-045), shapes [04 §Plugin-level scripts directory](04_DESIGN.md#plugin-level-scripts-directory)). The decision is unchanged: `basic` — the v1 guard byte-for-byte — remains the default because the frozen-fixture replay failed the promotion gates (`v1-fixture-regression`, `false-positive-rate-regression`, token evidence unavailable). The optional semantic-decision and strict-research routes ship as structured capability skips until Spur attests per-call token bounds and a read-only contract; no downstream change or configuration file was added.

**Why.** Claim-scoped verification and reusable proof can reduce unsupported claims and redundant model turns while preserving standalone operation and upstream ownership.

**Detail.** [Anti-hallucination v2](design/anti-hallucination-v2.md).

## ADR-046: Each host loads the persona exactly once, from one self-contained file

**Status:** Accepted · **Date:** 2026-12-22

**Decision.** Install writes one assembled main-agent file per target, to the location that host documents, and never to the home directory itself. Claude receives a flattened `CLAUDE.md` instead of an `@`-import entry plus layer files. Hermes' global file is `SOUL.md`, and one this plugin did not write is never overwritten. Grok gets its own global file only when Claude's, which it also loads, is absent. The cc plugin ships no separate rule modules; the persona carries those instructions, so they are not installed without a persona. Install removes instruction files an earlier install recorded and no longer writes, only while their bytes still match the receipt. This supersedes ADR-040's "always-loaded cc rule" clause and ADR-041's clause that leftover layer files are not deleted. The generic `plugins/<plugin>/rules/` install surface stays for other plugins.

**Why.** Several hosts loaded the persona twice, through `~/AGENTS.md` or persona plus rules, while Hermes, OMP and Antigravity CLI were sent files at paths they do not document reading. Duplicated instructions cost tokens every session and drift apart.

**Detail:** [04 §Main-agent destinations](04_DESIGN.md#main-agent-destinations-adr-046).

## ADR-047: Share server ownership across plugin and standalone MCP installs

**Status:** Accepted · **Date:** 2026-12-29

**Decision.** Use a single Superskill planner and owner record per target resource and server. Report configuration, consent, discovery and verified action separately.

**Why.** Independent installers could overwrite each other. Shared ownership requires revision checks and explicit conflict recovery for legacy files.

**Amendment (2026-12-29, G6 shipped).** Implemented across tasks 0185–0189: offline normalizer, target matrix and `mcp validate|plan` (0185); entry-level JSONC/TOML splicer, ownership record at `<scopeRoot>/.superskill/mcp/ownership.json` and `mcp install|uninstall|list` (0186); bounded HTTP probe and redacted `McpReceiptV1` via `mcp verify` (0187); planning-only hosted classification for `muse`/`rakazo` and `generated`-only Grok Bot bundle receipts (0188); per-file `FilesystemTransaction` journaling, `--plan` revision checks and `recoverMcpTransactions` / `--rollback` (0189).

**Detail:** [Portable MCP configuration and verified connector lifecycle](design/mcp-configuration-portability.md).

---

## ADR-048: Superskill owns target output formats; rulesync is retired in stages

**Status:** Accepted · **Date:** 2026-12-29

**Decision.** Superskill writes MCP configuration, hooks, skills and commands for Codex, OpenCode and Antigravity itself. Each feature leaves `rulesync` separately, and the package is removed after the last one. Until then it is pinned to exactly `rulesync@8.29.0` and not upgraded. Supersedes ADR-005 and amends ADR-010.

**Why.** Installs must preserve entries owned by the user and by other plugins, and rulesync replaces them in both `rulesync@8.29.0` and `rulesync@58.0.0`.

**Amendment (2026-12-29, G7 shipped).** Implemented across tasks 0190–0193 (following MCP departure in 0186): pinned `rulesync@8.29.0` during transition (0190); native per-plugin OpenCode 2.x hook modules and legacy `rulesync-hooks.js` retirement (0191); owner-keyed Codex and Antigravity hook merge, `antigravity` host adapter, and fail-closed unreadable-file handling including Hermes (0192 — live `agy` 1.6.5 run unverified due to interactive OAuth); native `packages/core/src/skill-writer.ts` with golden-fixture parity, deleting `packages/core/src/rulesync.ts` and removing `rulesync` from manifests and `bun.lock` (0193). `vendors/rulesync` remains read-only reference.

**Detail:** 03 §Conversion pipeline; [G7](features/G7_own-target-output-and-retire-rulesync.md) (tasks 0190–0193); MCP under ADR-047 (task 0186).

---

## ADR-049: Optional SkillSpector pre-install scan; never gate on the aggregate score

**Status:** Accepted · **Date:** 2026-12-31

**Decision.** `superskill install --scan` is opt-in and off by default. SkillSpector is a soft PATH dependency; superskill never bundles Python. The scan runs on the marketplace plugin source before any target write, always with `--no-llm` unless `--scan-llm` is explicit. Gate only on CRITICAL/HIGH findings that SkillSpector's native baseline did not suppress. Record the 0–100 score; never act on it. Shipped `.skillspector-baseline.yaml` files apply only for trusted gobing-ai marketplaces. Scan-blocked installs exit 3.

**Why.** SkillSpector `skillspector@2.14.0` scores first-party plugins 100/100, so the aggregate score cannot gate installs. A plugin-supplied baseline can hide findings, so third-party shipped baselines stay ignored.

**Detail:** 04 § Phase 1 install surface; `apps/cli/src/skillspector-scan.ts`.
