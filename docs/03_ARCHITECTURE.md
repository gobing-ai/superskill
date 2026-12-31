---
doc: 03_ARCHITECTURE
owns: HOW — module boundaries, data flow, runtime model, invariants, rationale-in-depth
authority: derived
version: 2.30.0
derived_from: [00_ADR, 01_PRD]
owner: Robin Min
updated_at: 2026-12-31
read_before: cross-module, seam, or schema work
edit_rules: 99 §6.4
sync: [T1]
---

# Architecture

Confidence: MEDIUM — every claim here carries an in-repo line anchor; upstream sources were not re-verified in this pass.

## Codex plugin archive build (ADR-038)

Root `bun run build` cleans `dist/`, builds the standalone CLI, then runs
`scripts/build-plugin-zip.ts`. The archive builder reads the `cc` manifest version, rejects drift
from the CLI package version, and invokes the system `zip` utility from `plugins/` with an explicit
skills-only file list: `cc/plugin.json`, `cc/assets`, `cc/skills`, and `cc/README.md`. It removes an
existing archive before writing the same version again, so removed source files cannot survive in
the ZIP. The result is `dist/superskill-codex-plugin-<version>.zip`; npm `prepack` still stages its
own CLI package separately.

## Target post-install actions (ADR-037; task 0130 — implemented)

Plugin installation has a small shared action runner in core (`runPostInstallActions`,
`createPostInstallRegistry` in `packages/core/src/operations/post-install.ts`) and target-keyed
action registration at the CLI install dispatch (Grok Bot's registration handoff is the first
consumer, built in `apps/cli/src/commands/install-post-actions.ts`). Target actions own
customization logic; the runner owns deterministic selection, preview/apply dispatch and
result/error propagation. Target-specific data stays in typed action factories/closures, not
Bot-specific fields or branches in the runner. Future agents add an action and registry entry
without modifying the runner — a second-target synthetic action test proves the common contract
through the same dispatcher.

Post-install means after the target payload is materialized, before that target's receipt and final
success (`emitGrokBotInstall` runs actions after catalog/prune writes, before the receipt snapshot,
inside its `FilesystemTransaction`; messages are echoed only after commit). Each registered action
runs once per target/plugin invocation, in registration order. Dry-run calls only preview. Unselected
targets and failed base installations never run apply. Results identify written files for provenance
and messages emitted after successful completion. Mapping staging remains alive through action
execution (`stagingRoot`); update uses the same install path, so reinstall/update regenerate the
handoff.

Grok bridge drift checks reconstruct the derived pointer from the current canonical recipe
and compare pointer/resource bytes alongside canonical hashes. Install, mode switch, prune and
doctor therefore surface host serialization changes without resetting ownership hashes; root
aliases are resolved before comparing the relative pointer. Full mode retains its marker hash check.

The target adapter retains ownership of its transaction: Grok Bot hands its action factory a
transaction-scoped `TransactionalWrite` so action writes share the emission rollback boundary —
action, catalog, or receipt failures restore prior artifacts, and rollback failures are reported.
The runner does not claim a transaction spanning targets or external native installers. Action
errors propagate with target/action identity, suppress success, and report any already-completed
target work honestly. Preview cannot promise host registration and apply has no implicit remote
transport or deployment authorization — handoff messages say **prepared**, never registered.

Existing `postInstallOmp` (`apps/cli/src/commands/install.ts`) is preserved unchanged; migrating it
is separate work. There is no runtime plugin discovery, user-configured shell hook system or new
CLI command. Contract and handoff shape: [04](04_DESIGN.md#internal-post-install-action-contract-adr-037--task-0130-implemented).

## Stack

| Layer | Choice | ADR |
| ------- | -------- | ----- |
| Runtime | Bun 1.3 | 001 |
| Language | TypeScript 5.x | 001 |
| Lint / format | Biome | 001 |
| CLI framework | Commander.js | 003 |
| Test runner | bun:test | 001 |
| Format conversion | superskill native writers (`skill-writer.ts`, `hooks.ts`, `mcp/`) — rulesync retired by ADR-048 | 048 |
| Data store (Phase 2) | bun:sqlite (via @gobing-ai/ts-db) | 014 |

## High-Level Architecture

The superskill CLI is structured around clear separation between the CLI app (`apps/cli`) and reusable domain logic (`packages/core`). The CLI owns command handling, operation adapters, output formatting, persistence, and store-backed workflows; core owns content editing, quality scoring, conversion pipeline, target taxonomy, marketplace resolution, plugin mapping, the native skill writer, and reusable operation APIs that have no app dependency. `apps/cli` imports `@gobing-ai/superskill-core`; core never depends on the app.

```mermaid
graph TD
    CLI["superskill CLI (apps/cli)"]
    CMDS["Command Handlers (commands/)"]
    OPS["Operation Adapters (operations/)"]
    STORE["Data Store & DAOs (store/)"]

    CORE["@gobing-ai/superskill-core (packages/core)"]
    CORE_OPS["Reusable Operation APIs (operations/)"]
    QUAL["Quality Evaluators (quality/)"]
    PIPE["Conversion Pipeline (pipeline/)"]
    CONTENT["Content Primitives (content/)"]
    MAPPER["Mapper & Skill writer (mapper.ts, skill-writer.ts)"]
    TARGETS["Targets & Marketplace (targets.ts, marketplace.ts)"]

    CLI --> CMDS
    CMDS --> OPS
    CMDS --> STORE
    OPS --> STORE

    CMDS --> CORE
    OPS --> CORE
    STORE --> CORE
    CORE --> CORE_OPS
    CORE --> QUAL
    CORE --> PIPE
    CORE --> CONTENT
    CORE --> MAPPER
    CORE --> TARGETS
    MAPPER --> YAML["yaml (npm package)"]
    STORE --> SQLite["SQLite DB (.superskill/evaluations.db)"]
```

## Module boundaries

```
packages/core/src/                # ── Reusable domain logic (@gobing-ai/superskill-core) ──
├── content/                      # ── Common content-IO primitives ──
│   ├── backup.ts                 # .bak copy/restore helpers
│   ├── edit.ts                   # Apply structured text & frontmatter modifications
│   ├── frontmatter.ts            # Comment-preserving YAML frontmatter parser (ADR-012)
│   ├── hash.ts                   # Content hashing helper
│   ├── hook-events.ts            # Claude hook-event taxonomy + canonical mapping
│   ├── identity.ts               # Content name/path identity resolver (ADR-013)
│   ├── paths.ts                  # Data-root / DB / proposals path resolution
│   └── types.ts                  # ContentType canonical definition
│
├── quality/                      # ── Quality evaluation heuristics ──
│   ├── agent.ts                  # Subagent quality evaluation heuristics
│   ├── command.ts                # Slash command quality evaluation heuristics
│   ├── eval-cases.ts             # Behavior-evaluation case loading and validation
│   ├── evaluate.ts               # Shared quality-report composition
│   ├── heuristics.ts             # Cross-type scoring helpers
│   ├── hook.ts                   # Hook quality evaluation heuristics
│   ├── magent.ts                 # Main agent quality evaluation heuristics (harness-aware scoring signals via template + cc-magents)
│   ├── replay.ts                 # Deterministic behavior replay primitives
│   ├── rubric.ts                 # Rubric loader & validator (feature G32)
│   ├── skill.ts                  # Skill quality evaluation heuristics
│   └── types.ts                  # Quality report and rubric types
│
├── rubrics/                      # ── Built-in rubric YAML data ──
│   ├── agent.yaml
│   ├── command.yaml
│   ├── hook.yaml
│   ├── magent.yaml
│   └── skill.yaml
│
├── templates/                    # ── Built-in scaffold templates, bundled as text imports ──
│   ├── agent/                    # Default/minimal/specialist/standard subagent templates
│   ├── command/                  # Default/plugin/simple/workflow command templates
│   ├── magent/                   # Harness-aware main-agent template
│   └── skill/                    # Default/pattern/reference/technique skill templates
│
├── pipeline/                     # ── Conversion transformations (pure stage functions) ──
│   ├── adapt-command.ts          # Adapt Claude command .md → Skills 2.0 skill entry
│   ├── adapt-subagent.ts         # Adapt Claude subagent .md -> skill entry / Pi native agent / Codex native agent TOML
│   ├── frontmatter-walk.ts       # Shared frontmatter-block walker for the adapt-* stages
│   ├── marketplace-registration.ts # Native marketplace registration adapters
│   ├── pi-tools.ts               # Claude → Pi tool-name normalization + skill-ref extraction
│   ├── rewrite-references.ts     # Rewrite scoped plugin:name colon references
│   ├── select-magent.ts          # Main-agent config selection and target placement
│   ├── slash-command.ts          # Slash-dialect translation mappings
│   └── yaml-utils.ts             # YAML transform helpers
│
├── mcp/                          # ── Portable MCP configuration and lifecycle (ADR-047, G6) ──
│   ├── definition.ts             # Normalizer, transport/secret/reference validation, reason codes (task 0185)
│   ├── install.ts                # install/uninstall/list orchestration, journal hooks, plan-drift checks (tasks 0186, 0189)
│   ├── ownership.ts              # Ownership store (<scopeRoot>/.superskill/mcp/ownership.json) + decision order (task 0186)
│   ├── probe.ts                  # Bounded HTTP MCP probe, redirect/size/timeout guards, name sanitizing (task 0187)
│   ├── receipt.ts                # Redacted McpReceiptV1 store, 24 h expiry, history cap (task 0187)
│   ├── recovery.ts               # Pending ownership intent + per-file retry/rollback recovery (task 0189)
│   ├── targets.ts                # MCP_TARGET_MATRIX, HOSTED_MCP_PLATFORMS, offline planMcp (tasks 0185, 0188)
│   └── writers.ts                # Entry-level JSONC/TOML splicer + per-target rendering (task 0186)
│
├── operations/                   # ── Reusable operation APIs with no app dependency ──
│   ├── dsh-mcp-patch.ts          # DSH profile YAML patch planner (insert, update, remove) (task 0186)
│   ├── install-manifest.ts       # Install provenance DTO, path, snapshot, atomic write (ADR-035)
│   ├── grok-bot.ts               # Grok Bot Sand root resolution + bridge/full/plugin emission (ADR-036)
│   ├── grok-bot-probe.ts         # Bot-written probe receipt schema v1 + never-throwing reader (task 0160)
│   ├── migrate.ts                # Deterministic skill merge/migration core
│   ├── package.ts                # Package content for distribution
│   ├── post-install.ts           # Shared target post-install action runner + registry (ADR-037)
│   ├── scaffold.ts               # Scaffold content files from templates
│   ├── update.ts                 # Pure marketplace/bundled comparison + aggregate exit (ADR-035)
│   └── validate.ts               # Syntax and layout verification engine
│
├── skills-ecosystem/             # Loose SKILL.md discovery, fetch, install, emit, and lock interop
│   ├── fetch.ts                  # Hardened local/GitHub source acquisition
│   ├── installer.ts              # Canonical install and per-target emission
│   ├── locks.ts                  # Project/global skills lock interop
│   ├── operations.ts             # Add/list/remove/update domain operations
│   └── source-parser.ts          # Local path, URL, and GitHub shorthand parsing
│
├── targets.ts                    # Target mapping registries and conversions
├── marketplace.ts                # Marketplace manifest resolution + locator probe (ADR-011, ADR-034)
├── mapper.ts                     # Mappings from plugin structure to the .superskill-stage/ canonical layout
├── skill-writer.ts               # Native skill/command writer: one plan function, golden-parity output (task 0193, ADR-048)
└── index.ts                      # Public API barrel (structured results, typed errors; no process/stdout)

apps/cli/src/                     # ── CLI app (@gobing-ai/superskill) ──
├── skillspector-scan.ts          # opt-in SkillSpector pre-install scan, baseline, cache (ADR-049)
├── commands/                     # ── Command CLI entry handlers ──
│   ├── agent.ts                  # superskill agent subcommands
│   ├── command.ts                # superskill command subcommands
│   ├── doctor.ts                 # grok-bot Sand inspection + SkillSpector scan health (task 0128, ADR-049)
│   ├── helpers.ts                # common options, target resolution, and operation runners
│   ├── hook-run.ts               # hook runtime: built-in runner, else the plugin's hooks/<id> script
│   ├── hook.ts                   # superskill hook subcommands
│   ├── install-post-actions.ts   # target post-install action factories (grok-bot handoff, ADR-037)
│   ├── install.ts                # superskill install command
│   ├── magent.ts                 # superskill magent subcommands
│   ├── mcp-project-scope.ts      # MCP project-root allowlist + SKILL.md scope resolution (ADR-043)
│   ├── mcp.ts                    # superskill mcp subcommands (validate, plan, install, uninstall, list, verify) (G6)
│   ├── script-convert.ts         # portable .mjs build command
│   ├── script-path.ts            # staged plugin entrypoint resolver
│   ├── script-run.ts             # registered plugin script dispatcher
│   ├── script-verify.ts          # staged script-root stamp verifier (task 0149)
│   ├── skill.ts                  # superskill skill subcommands
│   └── update.ts                 # superskill update: plugin manifests + lock-tracked skills (ADR-035)
│
├── operations/                   # ── CLI adapters and store-backed workflows ──
│   ├── evaluate.ts               # App-owned scoring workflow: CLI envelope output + store persistence
│   ├── evolve.ts                 # Self-evolution loop using historical evaluations
│   ├── migrate.ts                # CLI migration adapter; delegates deterministic merge to core
│   ├── noise-floor.ts            # Pairwise-judge noise-floor calibration
│   ├── package.ts                # Thin re-export adapter over core package API
│   ├── pairwise-judge.ts         # Candidate-vs-baseline judgment adapter
│   ├── refine.ts                 # Evaluate-and-fix automation pipeline
│   ├── replay-runner.ts          # Held-out behavior replay orchestration
│   ├── scaffold.ts               # Thin re-export adapter over core scaffold API
│   └── validate.ts               # Thin re-export adapter over core validate API
│
├── store/                        # ── Persistence database layer (app-owned; ADR-014) ──
│   ├── db.ts                     # Database connection initialization and migrations (re-exports getDBPath from core)
│   ├── evaluations.ts            # Append-only evaluations record DAO
│   ├── project-history.ts        # Immutable snapshot reader + atomic project snapshot publication (ADR-043)
│   ├── proposals.ts              # Evolution proposal lifecycle DAO
│   └── schema.ts                 # Database table schema definition
│
├── config.ts                     # Configuration schema definition
├── hook-host.ts                  # Hook host adapters: Pi/omp/Antigravity payload in, neutral result out
├── hooks.ts                      # Hook emission: codex/antigravity ownership merge, hermes canonical merge, policy
├── omp-hooks.ts                  # OMP hook-module reconciliation
├── opencode-hooks.ts             # OpenCode 2.x per-plugin hook modules + legacy rulesync-hooks.js retirement (task 0191)
├── stdin.ts                      # Non-blocking bounded stdin payload reader
├── cli.ts                        # Program registration entrypoint
└── index.ts                      # Executable entrypoint
```

**Package boundary rules:** `apps/cli` imports `@gobing-ai/superskill-core`; `packages/core` never imports from `apps/cli`, never calls `process.exit`, and never writes to stdout/stderr. Cross-package access uses the `@gobing-ai/superskill-core` alias only — no deep relative imports across sibling packages. `store/` remains app-owned because persisted evaluations/proposals still have no second consumer and require the CLI-local data-root/store seam.

### Workspace packages

- [apps/cli/](../apps/cli/): Commander CLI binary — command registration, option parsing, output formatting, exit-code mapping, operation adapters, and the persistence layer.
- [packages/core/](../packages/core/): Reusable domain logic — content editing, quality scoring, conversion pipeline, target taxonomy, marketplace resolution, plugin mapping, native skill writer, and no-app operation APIs. Consumed by the CLI via `@gobing-ai/superskill-core`.

## Data flow

### Phase 1: Distribution

```
CLI flags + superskill.jsonc
          │
          ▼
Plugin source                    Canonical              Target output
─────────────                    ─────────              ─────────────
plugins/<name>/                  .superskill-stage/     ~/.agents/skills/
  skills/*/SKILL.md ─mapper──►     skills/<name>-*/       ~/.pi/agent/agents/
  commands/*.md   ──mapper──►     commands/<name>-*.md   ~/.gemini/antigravity-cli/skills/
  agents/*.md     ──mapper──►     skills/<name>-*/       ~/.hermes/skills/
  hooks.json      ──mapper──►     hooks.json             ...
  mcp.json        ──mapper──►     mcp.json
                        │
                  Per-target stage chain (pure functions, applied in order):
                  translateSlashCommands ─► rewriteSkillReferences
                  (frontmatter adaptation already applied by the mapper)
                        │
                  skill writer (planSkillWrites → writeSkillWrites)
                        │   writes <outputRoot>/<relativeDirPath> per target
                        │
                  Native host dispatch (Claude / OMP / Grok) or Hermes copy fallback
```

**OpenCode hooks leave rulesync (G7, task 0191).** OpenCode 2.x does not load rulesync's shared `rulesync-hooks.js`, and one shared file let each plugin's install replace the previous plugin's hooks: `apps/cli/src/opencode-hooks.ts` writes one generated module per declared hook into `~/.config/opencode/plugins/` / `.opencode/plugins/`, keyed to the plugin by banner + `// Plugin:` header.

**Codex and Antigravity hooks leave rulesync (G7, task 0192).** A plugin's hooks are merged by owner into the client's own hook file — Codex `.codex/hooks.json` (entries owned by their `superskill hook run <plugin> …` command) and Antigravity `.agents/hooks.json` / `.gemini/config/hooks.json` (named group `superskill-<plugin>`, legacy `rulesync` group pruned per plugin) — by `apps/cli/src/hooks.ts`'s `emitCodexHooks` / `emitAntigravityHooks`. `TARGET_TO_RULESYNC_HOOKS` and `rulesyncHooksRelPaths` are deleted; install, planning, receipts, `update` and `hook emit` agree on these files, install never writes `.codex/config.toml`, and an unreadable/unexpected hook file is left byte-identical and reported. Antigravity matchers translate through the tool table (`hooks.ts`), and `hook-host.ts` adds the `antigravity` host: payload normalization, `{"decision":"deny|ask"}`/`{"decision":"continue"}` output at exit 0.

`outputRoot = global ? [os.homedir()] : [process.cwd()]` (ADR-010). Skills and OpenCode commands are written by `packages/core/src/skill-writer.ts`; hooks by `apps/cli/src/hooks.ts`, `pi-hooks.ts`, `omp-hooks.ts` and `opencode-hooks.ts`; MCP entries by `packages/core/src/mcp/`. Claude, OMP, and Grok use their native host-plugin installers; Hermes receives the explicit copy fallback. OMP skills also read the shared `.agents/skills/` output natively.

**Skills and commands leave rulesync (G7, task 0193).** `packages/core/src/skill-writer.ts` replaces `rulesync.ts`: `planSkillWrites` computes every output file (paths, filtered frontmatter bytes via `yaml`, copied sidecars) and `runSkillWriter` writes exactly that plan, so dry-run touches nothing and equals a real install. Output parity with `rulesync@8.29.0` is pinned by golden fixtures (`packages/core/tests/fixtures/skill-writer-golden.json`) for Codex/Pi, OpenCode and both Antigravity targets in both scopes. Two intended differences: a binary file is copied verbatim (rulesync read/wrote non-UTF-8 bytes as UTF-8 and corrupted them) and an executable file keeps its exec bit. Codex/Pi skills exclude a source skill's own `agents/` sidecars and get the generated `agents/openai.yaml` policy only for `disable-model-invocation: true` skills. The `rulesync` dependency is removed from both manifests and `bun.lock` (`TARGET_TO_RULESYNC` is deleted too).

**MCP interrupted-update recovery (G6, task 0189).** Each MCP config-file write runs under its own `FilesystemTransaction` journal (`source.plugin = mcp:<source>`) plus a pending ownership intent; `packages/core/src/mcp/recovery.ts` (`recoverMcpTransactions`) reconciles pending MCP journals on `retry` (finish read-back/ownership when the live entry matches what we wrote, clear a journal whose file still equals the before-hash) and on `rollback` (restore the previous bytes, or splice the previous entry back when the user edited elsewhere), refusing to overwrite a file whose owned entry the user also changed.

**MCP entries leave rulesync (G6, task 0186).** rulesync replaces the whole MCP table, deleting servers it did not generate (reproduced 2026-12-29 for codex, pi, opencode and antigravity). `mcp.json` therefore never enters a rulesync `mcp` feature: `packages/core/src/mcp/writers.ts` (`spliceMcpEntry`) edits one named entry in place after proving the parse before/after deep-equals the original with only that entry changed, and `packages/core/src/mcp/ownership.ts` records ownership at `<scopeRoot>/.superskill/mcp/ownership.json` keyed by real config path plus server name. `superskill install` and `superskill mcp install|uninstall` share `packages/core/src/mcp/install.ts`; dsh stays on `planDshMcpPatch` behind the same ownership check, and Claude/OMP/Grok plugin installs stay with their native installers.

**OMP native plugin receipt resolution.** OMP installs Claude Code marketplace plugins into its native cache tree. Receipt discovery for provenance manifests follows a two-stage probe across ordered candidate roots (`[process.cwd(), resolveHomeDir()]` for project scope, `[resolveHomeDir()]` for global scope; task 0141): Stage A checks `installed_plugins.json` (keyed `plugin@marketplace`, scope-preferred entry) and wins whenever any root carries the key; Stage B runs only when Stage A misses in every root — no registry, or none carrying the key (omp 18.1.19 writes the payload without the registry — recorded at `docs/tasks/0140_fix-project-scope-provenance-inventory-for-native-targets-wh.md:57`) — and resolves the on-disk cache tree (`<root>/.omp/plugins/cache/plugins/<plugin>___<marketplace>___*`, first root with a hit, greatest tail by lexicographic sort, not semver). The `<plugin>___<marketplace>___` prefix is a full anchor, so another plugin's or marketplace's cache directory is never adopted. If both stages miss, one unconditional diagnostic line names every consulted root with what was found there, and — when `os.homedir()` diverges from the resolved `HOME_DIR` and receipts exist under it — reports that omp resolved its home independently of `$HOME`; foreign-root receipts are named for diagnosis and never adopted into the manifest (0140's snapshot contract is unchanged, and a both-empty inventory still fails the install).

The install action loads `superskill.jsonc` before resolving the plugin. Explicit
`--marketplace`/`--targets` values win over configured defaults; a configured plugin path is used
before ambient marketplace discovery when `--marketplace` is absent. The configured `features`
filter is applied by the mapper, so excluded artifact classes never enter `.superskill-stage/`. Native
targets whose installers cannot honor a partial feature set fail before mutation instead of
silently installing the full plugin.

> [!IMPORTANT]
> **Invariant:** `.superskill-stage/` is the canonical intermediate representation. No feature module writes directly from plugin source to target output. Each install, update plan and hook emission owns a unique temporary parent (OS tempdir) containing its own `.superskill-stage/` — never the working directory's `.superskill-stage/` — so concurrent installs cannot read, transform, or emit from each other's staging. The tree is removed in a `finally` block after success and after a thrown dependency/dispatch error; the canonical intermediate is internal and never left refreshed on disk. Dry-run suppresses target writes while still mapping through isolated staging.

### Phase 2: Authoring + quality

```
User input                     Operations                   Data store
──────────                     ──────────                   ──────────
superskill skill scaffold      scaffold.ts ──► ./my-skill.md
superskill skill validate      validate.ts ──► findings JSON
superskill skill evaluate      evaluate.ts ──► scores ────► evaluations table
superskill skill refine        refine.ts   ──► fixed file + delta
superskill skill evolve        evolve.ts   ──► proposal ──► proposals table
                                         └──► applied changes ──► file updated
                                         └──► post-verify eval ──► evaluations table
```

> [!IMPORTANT]
> **Invariant:** The evolve loop is closed — every accepted proposal triggers a verification evaluation, creating a feedback trace in the data store.

### Read-only MCP analysis (ADR-043)

```
skill evaluate --save --publish-project-history   ──► VACUUM INTO (writer adapter) ──► <root>/.superskill/evaluations.snapshot.db
skill evolve --analyze --mcp-project-history      ──► immutable bun:sqlite read ──────► attributable trends JSON
```

Both MCP modes resolve scope through `resolveMcpSkillScope` (`apps/cli/src/commands/mcp-project-scope.ts`) against `SUPERSKILL_MCP_PROJECT_ROOTS`. The analysis path branches before legacy store initialization and never opens the live database; shapes in [04 §Project history snapshot](04_DESIGN.md#project-history-snapshot-and-attributable-skill-trends-adr-043-h23).

## Database Schema & ER Diagram

The database runs on SQLite and is accessed through drizzle-orm using the `@gobing-ai/ts-db` wrapper. It contains two tables tracking evaluations and proposal lifecycles:

```mermaid
erDiagram
    evaluations {
        int id PK
        string content_type
        string content_name
        string target_agent
        string operation
        real aggregate
        string dimensions
        string file_hash
        string scorer
        int rubric_version
        string source_path
        int created_at
        int updated_at
    }
    proposals {
        int id PK
        string content_type
        string content_name
        int baseline_id FK
        string proposal_json
        string status
        string applied_at
        int verify_id FK
        int created_at
        int updated_at
    }
    proposals }o--|| evaluations : "baseline_id (references id)"
    proposals }o--|| evaluations : "verify_id (references id)"
```

### Table Specifications

1. **`evaluations`** (DAO: [EvaluationDao](../apps/cli/src/store/evaluations.ts)): Stores append-only metrics generated by evaluations, auto-refinements, or post-evolution verifications.
2. **`proposals`** (DAO: [ProposalDao](../apps/cli/src/store/proposals.ts)): Manages the mutable lifecycle (`draft` → `accepted` | `rejected`) of self-evolution proposals.

## Source of truth

Claude Code plugin format (ADR-006):

```
plugins/<name>/
├── skills/<skill>.md        # YAML frontmatter + Markdown body
├── commands/<command>.md    # YAML frontmatter (argument-hint, allowed-tools)
├── agents/<agent>.md        # YAML frontmatter (tools, skill, model)
├── hooks.json               # Hook definitions
├── mcp.json                 # MCP server definitions
└── plugin.json              # Plugin manifest
```

## Plugin resolution

`superskill install <plugin>` resolves the plugin root from explicit CLI input, validated config, or
a Claude Code marketplace manifest (ADR-011, extended by ADR-034). Resolution order, first match wins:

1. `--marketplace <locator>` — a **marketplace locator** (ADR-034): local path
   (probed direct-file → `<X>/marketplace.json` → `<X>/.claude-plugin/marketplace.json`),
   GitHub URL, or `owner/repo` shorthand. Remote locators are materialized into
   `~/.cache/superskill/marketplaces/<owner>/<repo>/<ref>/` first; the cache root feeds the
   unchanged local resolve flow.
2. Matching `plugins[].path` in project-local `superskill.jsonc`.
3. `.claude-plugin/marketplace.json` in CWD.
4. **Installed package root** self-location (ADR-034): probe the CLI's own bundled
   `.claude-plugin/marketplace.json` then `plugins/<name>`, so a registry install works from any
   CWD. Falls through silently for `--compile` binaries (virtual `/$bunfs/root`) and dev-repo runs.
5. Fallback: the `plugins/<name>/` directory scan (legacy convention).

`marketplaceRoot` is derived **per matched probe branch** (`dirname(manifest)`, raised one level
only when that dirname is `.claude-plugin`) — the root-level `<X>/marketplace.json` branch resolves
under `<X>`, not its parent (ADR-034).

**Remote materialization bounds.** A remote locator's subtree materializes byte-exact and bounded
(`packages/core/src/skills-ecosystem/fetch.ts`, task 0139): each blob streams to disk under
`MAX_MATERIALIZED_BLOB_BYTES` (64 MiB) and is never decoded through the 2 MiB `MAX_RAW_FILE_BYTES`
text cap, so binary assets land unmodified. A tree over `MAX_MATERIALIZED_FILES` (4096), or a blob
over its cap, fails with `AcquisitionLimitError` — a tree-declared `size` is rejected before any
download; an undeclared-size stream is rejected mid-write and its partial file removed.

**Remote cache freshness (invariant 13; task 0145).** Every remote marketplace resolution first
probes the requested ref's current commit SHA through `fetchRepoCommitSha` — a warm cache whose
manifest merely exists is never trusted on age. The probe (and any default-ref fallback) is bounded
by one 10-second `AbortSignal.timeout`; an explicit ref tries only itself, an undefined ref walks
HEAD → main → master continuing on 404 only. After the probe, `resolveRemoteMarketplace`
(`apps/cli/src/commands/install.ts`; marker schema in [04](04_DESIGN.md)) branches:

- **Warm hit:** a parseable identity marker whose owner/repo/ref/normalized-subdir identity
  matches the parsed locator and whose `commitSha` equals the probe reuses the cache byte-for-byte
  with zero tree/blob requests and no writes. Marker fields are compared against the locator only
  and never build filesystem destinations.
- **Refresh:** cold, stale, legacy (markerless), corrupt-marker, and identity-mismatched caches
  materialize the probed immutable commit into sibling staging — the tree request and raw
  downloads are pinned to the commit SHA, so a symbolic ref advancing mid-acquisition cannot mix
  snapshots. Staging must contain a readable `marketplace.json` before promotion; the marker
  publishes beside its snapshot, so a completed promotion is always marker-valid. Promotion
  replaces the cache root through a `FilesystemTransaction` (rollback on failure; a failed
  rollback retains its backup and names both failures), so a failed refresh never destroys the
  previous snapshot.
- **Probe failure:** an existing manifest-bearing cache without a known identity mismatch reuses
  its bytes after one stderr warning (freshness unverified, marker never rewritten, `resolvedRef`
  returned only from a valid marker); cold caches and known identity mismatches fail with
  locator/cache context.

`resolvedRef` remains the materialized **tree** SHA on cold and valid-marker warm returns
(receipt semantics, ADR-035); the probed commit SHA lives only in the marker. Both
`executeInstall` and `update`'s marketplace lookup consume this one resolver, so an update check
observes the same refreshed snapshot installs see before ADR-035's same-version hash comparison
decides staleness.

**Manifest shape** (verified against Claude Code docs + `cc-agents/.claude-plugin/marketplace.json`):

```json
{
  "name": "cc-agents",
  "owner": { "name": "…", "email": "…" },
  "metadata": { "pluginRoot": "./plugins" },
  "plugins": [ { "name": "rd3", "source": "./plugins/rd3", "version": "…" } ]
}
```

> [!IMPORTANT]
> **Resolution rule (invariant 7):** match `<plugin>` against `plugins[].name`; the plugin root is `source` (prefixed by `metadata.pluginRoot` if `source` is bare) resolved relative to the **marketplace root** — derived per probe branch as `dirname(manifest)`, raised one level only when that dirname is `.claude-plugin` (ADR-034). Only **string relative-path** `source` values are accepted (must start `./`); object sources (`github`, `url`, `git-subdir`, `npm`) are rejected — remote marketplaces are reached via `--marketplace <locator>`, never via in-manifest object `source`.

## Conversion rules

Carried from cc-agents/scripts. Pipeline stages are pure functions per invariant 5.

| Stage | Applies to | Effect |
| ------- | ----------- | -------- |
| `rewriteColonRefs` | all prose | `plugin:command` → `plugin-command` |
| `translateSlashCommand` | commands | `/plugin:cmd` → per-agent dialect (delegates to `@gobing-ai/ts-ai-runner`); superskill `Target` is bridged to `AgentName` via `TARGET_TO_AGENT_NAME` (ADR-009 amendment) |
| `normalizeFrontmatter` | commands, subagents | Inject `name:`, normalize `allowed-tools:` |
| `adaptSubagentToPi` | Pi subagents | Skills 2.0 → Pi native agent YAML (skill refs filtered to existing skills) |
| `adaptSubagentToCodex` | Codex subagents | Skills 2.0 -> Codex native agent TOML (model-tier -> model/model_reasoning_effort via `CODEX_MODEL_TIERS`, skill refs rewritten, pinned key order) |

`translateSlashCommand` accepts a ts-ai-runner `AgentName`, not a superskill `Target`. `TARGET_TO_AGENT_NAME` (in [targets.ts](../packages/core/src/targets.ts), consumed by [config.ts](../apps/cli/src/config.ts)) maps Claude, Codex, Pi, OMP, OpenCode, antigravity-cli, Hermes, and Grok 1:1; only `antigravity-ide` bridges to `opencode`. Grok's native-plugin path bypasses slash translation because its command dialect remains Claude-compatible.

## Target taxonomy

superskill maps each `Target` to a ts-ai-runner `AgentName` for slash-dialect translation (`TARGET_TO_AGENT_NAME`, ADR-009 amendment) and owns every target's output paths itself (ADR-048): the skill reldir tables live in `packages/core/src/targets.ts` (`TARGET_SKILLS_RELDIR`, `TARGET_GLOBAL_SKILLS_RELDIR`) and are resolved by `packages/core/src/skill-writer.ts` (`skillBaseRel`, `commandBaseRel`), hooks in `apps/cli/src/hooks.ts` and `*-hooks.ts`, MCP paths in `packages/core/src/mcp/targets.ts`, relative to `<outputRoot>` (ADR-010).

| Target | AgentName (slash) | Global skill path | Note |
| -------- | ------------------- | ------------------ | ------ |
| `claude` | `claude` | native plugin cache | Native host-plugin install |
| `codex` | `codex` | `~/.agents/skills/` | Dual-emit - subagents -> Codex native agent TOML at `~/.codex/agents/` (ADR-033) |
| `pi` | `pi` | `~/.agents/skills/` | Unified — subagents → Pi native agent format |
| `omp` | `omp` | `~/.agents/skills/` | Native plugin install; reads shared skills output |
| `opencode` | `opencode` | `~/.config/opencode/skills/` | Also gets OpenCode commands and per-plugin hook modules |
| `antigravity-cli` | `antigravity-cli` | `~/.gemini/antigravity-cli/skills/` | Native — agy reads this dir |
| `antigravity-ide` | `opencode` | `~/.gemini/config/skills/` | Native — IDE reads this dir |
| `hermes` | `hermes` | `~/.hermes/skills/` | Copied by superskill |
| `grok` | `grok` | native plugin cache | Native host-plugin install; slash conversion bypassed |
| `grok-bot` | — | Sand `workflows/` or a Cursor bundle root (see below) | Install-only opt-in (ADR-036); never in `TARGETS` defaults |
| `dsh` | — | — | Install-only opt-in. Writes MCP loaders to the headless profile patch (see [04_DESIGN.md](04_DESIGN.md)). |

**Grok Bot mechanism (ADR-036).** `grok-bot` is an `InstallTarget`, not a `Target`: it never joins
`TARGETS` default expansion or `TARGET_TO_AGENT_NAME` — no skill-writer dispatch,
no ts-ai-runner executor. Root resolution (`resolveSandRoot`, `operations/grok-bot.ts`):
`SAND_DATA` env → existing `<home>/sand-data` → qualifying `<home>/agent-data`; host-global only,
fails loudly on invalid explicit roots, never creates fallback alias roots. Mapped flat entities
get Bot dialect (`/skill:<id>` → `/<id>`); bridge mode (default) writes the canonical copy under
`<sandRoot>/.superskill/grok-bot/skills/<id>/` plus a thin `workflows/<id>/SKILL.md` pointer,
`--materialize full` writes everything under `workflows/`. Per-workflow `.superskill-origin.json`
markers (schema v1) gate reinstall/prune ownership; locally edited owned files or unowned extras
are a preflight conflict, never silently overwritten. Emission (workflows, canonicals, prune,
receipt, optional extra files) runs in one `FilesystemTransaction` with rollback on failure; `update` threads the
receipt's recorded `grokBot.materialize` into Bot reinstalls and emits explicit reinstall
guidance when the field is absent or records `plugin` (never a guessed bundle directory). Receipt lives at
`<sandRoot>/.superskill/manifests/grok-bot/<plugin>/` with optional
`grokBot.materialize` / `grokBot.provides` / `grokBot.unmet` in `InstallManifestV1`.

Task 0162 filter step: `parseBotSkillEntry` carries each entry's `requires:` (closed token set from
`operations/runtime-requires.ts`; an invalid token is a preflight failure naming id and token).
`filterGrokBotEntries` then runs on the collected set — before planning, before the plugin lint,
and identically for bridge, full and plugin modes — keeping or labelling entries whose declared
requirements the operator did not declare with `--bot-provides`; `--bot-unmet degrade` labels
instead of dropping, `exclude` is the default. Non-grok-bot targets never touch the filter, so
`requires` reaches them as an ordinary pass-through key.

Task 0161 third mode: `--materialize plugin --plugin-dir <dir>` reuses the full emitter with
`workflowsDir = <dir>/skills` (`pluginBundleResolution`) and adds `.cursor-plugin/plugin.json`
(+ `mcp.json` with `${PLUGIN_ROOT}` → `${CURSOR_PLUGIN_ROOT}`) through `emitGrokBotInstall`'s
`extraFiles`, so the bundle root needs no Sand resolution and gets no register handoff. A pre-write
budget (200 entries) and description/name lint gate the same `BotSkillEntry[]` the bridge/full
catalogs publish (task 0162 filters that set before lint).

`superskill doctor --targets grok-bot` is a read-only filesystem check.
Task 0160: the bundled `cc-grok-bot-probe` skill has a Bot write one capability receipt at
`<dataRoot>/.superskill/grok-bot/probe/receipt.json`; doctor reads it through the pure,
never-throwing reader `operations/grok-bot-probe.ts` (schema version 1, untrusted-input posture:
strip/cap/validate) and reports it additively — receipt state never influences `available` or
exit codes.
Post-0130/0132: the emission also writes the deterministic registration handoff
(`<dataRoot>/.superskill/grok-bot/register/<plugin>.json`) inside the same transaction
(`grok-bot/register-handoff` action, task 0130), and — task 0132 — the cc plugin's
recovery skill (`grok-bot-register` → installed id `cc-grok-bot-register`) ships in the normal
mapping/handoff, with bootstrap guidance emitted after commit (recovery recipe path when selected,
self-contained handoff prompt otherwise; no automatic CLI host registration exists — the recovery
skill consumes handoffs from inside a Bot conversation).

**Output root (ADR-010).** Every writer resolves its output against `<outputRoot>`: the skill writer (`runSkillWriter`) uses `[os.homedir()]` for `--global` and `[process.cwd()]` otherwise (or an explicit `outputRoot`), and the relative layout swaps with the scope (`global` → `.config/opencode/...`, `.gemini/.../skills`). Claude, OMP, and Grok use native host-plugin dispatch; Hermes copies opencode's skill output to `~/.hermes/skills/`, and OMP also reads the shared `~/.agents/skills/` output natively (ADR-010 amendment 2026-06-23).

## CLI routing

Commander registers ten root commands and families. Exact signatures and flags are transcribed in [04_DESIGN.md](04_DESIGN.md).

| Family | Registered subcommands |
| -------- | ------------------------ |
| `install` | root command |
| `update` | root command (pull-model staleness check/reconcile; ADR-035) |
| `agent` | `scaffold`, `validate`, `evaluate`, `refine`, `evolve` |
| `skill` | `add`, `list`, `remove`/`rm`, `update`, `scaffold`, `validate`, `evaluate`, `refine`, `evolve`, `package`, `migrate` |
| `command` | `scaffold`, `validate`, `evaluate`, `refine`, `evolve` |
| `hook` | `validate`, `evaluate`, `refine`, `evolve`, `emit`, `run` |
| `magent` | `scaffold`, `validate`, `evaluate`, `refine`, `evolve` |
| `script` | `run`, `path`, `verify`, `convert` |
| `doctor` | root command (grok-bot target only; task 0128) |
| `mcp` | `validate`, `plan`, `install`, `uninstall`, `list`, `verify` |

## Command Sequence Diagrams & Briefings

---

### 1. `superskill install <plugin>`

#### Briefing

Resolves the plugin root from the workspace directory or an optional marketplace locator. Maps source files into canonical `.superskill-stage/` layouts, applies targeted markdown conversions, runs the native skill writer for supported target agents, invokes native host-plugin installers for Claude/OMP/Grok, and copy-dispatches the Hermes fallback.

#### Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Command Handler (install.ts)
    participant Marketplace as Marketplace Resolver (marketplace.ts)
    participant Mapper as Mapper (mapper.ts)
    participant Pipe as Per-target stage chain (install.ts)
    participant Writer as Skill Writer (skill-writer.ts)
    participant Upstream as Target Agents / Local Paths

    User->>CLI: superskill install <plugin>
    CLI->>Marketplace: resolvePlugin(plugin)
    Marketplace-->>CLI: pluginRoot path
    CLI->>Mapper: mapPluginToCanonical(pluginRoot)
    Note over Mapper: Adapts commands/subagents into skill entries<br/>(frontmatter injection) before writing .superskill-stage/
    Mapper-->>CLI: Mapped .superskill-stage/ files
    loop Each Target
        CLI->>Pipe: transformCanonicalMarkdown(root, target)
        Note over Pipe: translateSlashCommands → rewriteSkillReferences<br/>(pure stage functions, applied in order)
        Pipe-->>CLI: Transformed files in target directories
    end
    CLI->>Writer: runSkillWriter(targets)
    Writer->>Upstream: Write files to output roots
    alt Claude Code installation
        CLI->>Upstream: ProcessExecutor.run "claude plugin install" (ts-runtime, ADR-032)
    else OMP / Grok native plugin installation
        CLI->>Upstream: register or install native plugin
    else Hermes installation
        CLI->>Upstream: copy generated artifacts to ~/.hermes
    end
    CLI-->>User: Success with installed file counts
```

---

### 2. `superskill <type> scaffold <name>`

#### Briefing

Loads built-in templates embedded from `packages/core/src/templates/` or user overrides from `~/.superskill/templates/<type>/`, substitutes template variables (`<!-- NAME -->`, `<!-- DESCRIPTION -->`, `<!-- TARGET -->`, `<!-- BODY -->`), and writes the initial structured draft to disk. Overwriting existing files is disabled unless `--force` is provided.

#### Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Command Handler (skill.ts/etc.)
    participant Scaffold as scaffold() (scaffold.ts)
    participant FS as File System

    User->>CLI: superskill <type> scaffold <name> --description "..." --target "..."
    CLI->>Scaffold: scaffold(type, name, options)
    Scaffold->>Scaffold: resolveTemplate(type)
    Note over Scaffold: Checks user override ~/.superskill/templates/<type>/default.md<br/>falls back to core-owned template text embedded by Bun
    Scaffold->>Scaffold: substituteVars(template, vars)
    Note over Scaffold: Substitutes <!-- NAME -->, <!-- DESCRIPTION -->, <!-- TARGET -->, <!-- BODY -->
    Scaffold->>FS: writeFileSync([outDir]/[name].md)
    FS-->>Scaffold: File written successfully
    Scaffold-->>CLI: Absolute path of created file
    CLI-->>User: Print "Created: [filePath]"
```

---

### 3. `superskill <type> validate <nameOrPath>`

#### Briefing

Performs multi-category syntax and configuration checks on a definition file. Parses the frontmatter safely to review required fields, data types, and target platform conventions (e.g., Pi singular `tool:` naming or Codex command naming). Verifies all internal reference links (`skill:`, `agent:`, `command:`) point to valid files on disk. Strict mode checks additional recommendations, such as character limits and deprecated fields.

#### Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Command Handler (skill.ts/etc.)
    participant Validate as validate() (validate.ts)
    participant Frontmatter as Frontmatter Parser (frontmatter.ts)
    participant FS as File System

    User->>CLI: superskill <type> validate <nameOrPath> --strict --target "..."
    CLI->>Validate: validate(type, nameOrPath, options)
    Validate->>FS: resolveContentPath & read file
    FS-->>Validate: file contents
    Validate->>Frontmatter: parseFrontmatter(contents)
    Frontmatter-->>Validate: parsed YAML data + body text
    Validate->>Validate: Run check suite
    Note over Validate: Categories: 1. File Access, 2. Frontmatter syntax,<br/>3. Required fields, 4. Field types, 5. Target compliance,<br/>6. Reference link validity, 7. Strict styling rules
    Validate-->>CLI: ValidationResult (valid flag & findings)
    CLI-->>User: Print findings and return exit code (0, 1, or 2)
```

---

### 4. `superskill <type> evaluate <nameOrPath>`

#### Briefing

Analyzes resource quality across a type-specific registry of dimensions (e.g., completeness, clarity, trigger accuracy). Outputs a breakdown of scores (from 0.0 to 1.0) along with detailed notes suggesting areas of improvement, together with a consolidated aggregate score. If `--save` is active, it hashes the file content and records the results under the `.superskill/evaluations.db` database.

Evaluators take an optional `basePath`. It is the directory that relative markdown links in the evaluated content resolve against, which lets a dimension credit a governance area satisfied by a link to a file that exists on disk rather than only by an inline section — the disclosure-aware path in `magent`'s `completeness`. A link whose target does not resolve earns nothing, so the same mechanism detects stale links. At the core API level omitting `basePath` disables link resolution (`resolvesOnDisk` returns false) and leaves scores byte-identical to the pre-`basePath` behavior; only `magent`'s evaluator consumes it. The CLI operation (`apps/cli/src/operations/evaluate.ts`) always supplies one, defaulting to the evaluated file's own directory (`dirname(resolvedPath)`) — a plain `superskill <type> evaluate <file>` therefore resolves links. `magent evaluate` exposes the override as `--base-path <dir>` for content authored to live elsewhere (e.g. a scaffold template scored as if already at a project root). Defaulting on is safe because link credit is additive: `scoreCompleteness` short-circuits on a heading match and only *adds* on a link match, so no re-evaluation can regress a stored score.

#### Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Command Handler (skill.ts/etc.)
    participant Evaluate as evaluate() (evaluate.ts)
    participant Evaluator as Type Evaluator (quality/*)
    participant DB as SQLite DB (store/*)
    participant FS as File System

    User->>CLI: superskill <type> evaluate <nameOrPath> --save --target "..."
    CLI->>Evaluate: evaluate(type, nameOrPath, options)
    Evaluate->>FS: resolveContentPath & read file
    FS-->>Evaluate: file contents
    Evaluate->>Evaluator: evaluate[Type](content, target, basePath?)
    Evaluator-->>Evaluate: QualityReport (dimensions & aggregate)
    alt Save is true
        Evaluate->>Evaluate: hashContent(filePath)
        Evaluate->>DB: insertEvaluation(record)
        DB-->>Evaluate: record persisted
    end
    Evaluate-->>CLI: QualityReport
    CLI-->>User: Print formatted evaluation report table
```

---

### 5. `superskill <type> refine <nameOrPath>`

#### Briefing

Implements a validator-evaluator repair loop. Identifies issues via the validation engine and assigns fix strategies (`auto-apply`, `suggest`, or `flag`). Backs up the target file, applies low-risk syntax changes (e.g., correcting frontmatter array nesting or generating missing keys), prompts the user interactively to approve suggestions, and updates the file on disk. A post-verify evaluation is then triggered to calculate and display the quality score improvement delta.

#### Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Command Handler (skill.ts/etc.)
    participant Refine as refine() (refine.ts)
    participant Validate as validate() (validate.ts)
    participant Evaluate as evaluate() (evaluate.ts)
    participant Edit as Edit Helper (edit.ts)
    participant FS as File System

    User->>CLI: superskill <type> refine <nameOrPath> --auto --save
    CLI->>Refine: refine(type, nameOrPath, options)
    Refine->>Validate: validate(type, path)
    Validate-->>Refine: ValidationResult
    Note over Refine: Classify validation findings; structural auto-fixes remain reachable
    Refine->>Evaluate: evaluate(type, path)
    Evaluate-->>Refine: Baseline QualityReport
    Refine->>FS: Backup file to [path].bak
    loop Interactive Fix loop (unless --auto is set)
        Refine->>User: Prompt to apply/reject/skip/quit for each finding
        User-->>Refine: Choice (accept / reject / skip / quit)
        alt User accepts
            Refine->>Edit: generateAutoChange & applyChange(content, change)
            Edit-->>Refine: Updated content
        else User quits
            Refine->>FS: Restore from backup file
            Refine-->>User: Terminate refining workflow
        end
    end
    Refine->>FS: writeFileSync(path, updatedContent)
    alt Initial validation had errors
        Refine->>Validate: revalidate(type, path)
        alt Errors remain
            Refine->>FS: Restore from backup and abort
        end
    end
    Refine->>Evaluate: evaluate(type, path)
    Evaluate-->>Refine: Post-refinement QualityReport
    alt Save is true
        Refine->>Evaluate: evaluate(type, path, {save: true, operation: 'refine'})
    end
    Refine-->>CLI: RefineResult (pre/post scores, delta, fixes)
    CLI-->>User: Print score delta and applied fixes
```

---

### 6. `superskill <type> evolve <name>`

#### Briefing

Executes the self-evolution lifecycle. Gathers the historical evaluations of a specific resource to analyze multi-run score trends. If any quality metrics are declining or remain flat below threshold levels, it compiles structural recommendations, writes a markdown proposal draft, and logs it under the proposals store. Through interactive review (or direct `--accept`/`--reject`), the changes are applied to the file, and a verification evaluation is run to ensure performance has improved.

#### Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Command Handler (skill.ts/etc.)
    participant Evolve as evolve() (evolve.ts)
    participant DB as SQLite DB (store/*)
    participant Evaluate as evaluate() (evaluate.ts)
    participant Edit as Edit Helper (edit.ts)
    participant FS as File System

    User->>CLI: superskill <type> evolve <name>
    CLI->>Evolve: evolve(type, name, options)
    
    %% Accept/Reject sub-flows
    alt Accept proposal flag (--accept <id>)
        Evolve->>DB: getProposals(type, name)
        DB-->>Evolve: proposals list
        Evolve->>Evolve: find proposal
        Evolve->>FS: Read original file
        FS-->>Evolve: file contents
        Evolve->>Edit: applyChange(content, proposal changes)
        Edit-->>Evolve: Updated content
        Evolve->>FS: Write updated file (transaction candidate)
        Evolve->>Evaluate: evaluate(type, path, {save: false})
        Evaluate-->>Evolve: Post-evolution report (in memory)
        Evolve->>Evolve: run enabled gates on the in-memory report
        Evolve->>DB: insertEvaluation(verification row) after all gates pass
        Evolve->>DB: updateProposalStatus(id, 'accepted', {verify_id: insertedId})
        Evolve-->>CLI: EvolveResult
    else Reject proposal flag (--reject <id>)
        Evolve->>DB: updateProposalStatus(id, 'rejected')
        Evolve-->>CLI: EvolveResult
    else Standard flow / --propose-only
        Evolve->>DB: getEvaluations(type, name)
        DB-->>Evolve: evaluations history
        Evolve->>Evolve: computeTrends(evaluations)
        Evolve->>Evaluate: evaluate(type, path)
        Evaluate-->>Evolve: Baseline QualityReport
        Evolve->>Evolve: generateChanges(report, trends)
        Evolve->>DB: insertProposal(draft status)
        Evolve->>FS: Write proposal markdown to .superskill/proposals/...
        alt proposeOnly is true
            Evolve-->>CLI: EvolveResult (stop here)
        else Interactive review
            loop Each proposed change
                Evolve->>User: Display trend + change details. Prompt accept/reject/edit/quit
                User-->>Evolve: Choice
                alt Accept or Edit
                    Evolve->>Evolve: Add to accepted changes list
                end
            end
            Evolve->>FS: Read original file
            FS-->>Evolve: file contents
            Evolve->>Edit: applyChange(content, accepted changes)
            Edit-->>Evolve: Updated content
            Evolve->>FS: Write updated file (transaction candidate)
            Evolve->>Evaluate: evaluate(type, path, {save: false})
            Evaluate-->>Evolve: Post-evolution report (in memory)
            Evolve->>Evolve: run enabled gates on the in-memory report
            Evolve->>DB: insertEvaluation(verification row) after all gates pass
            Evolve->>DB: updateProposalStatus(id, 'accepted', {verify_id: insertedId})
            Evolve-->>CLI: EvolveResult
        end
    end
    CLI-->>User: Output evolution summary & score delta
```

All accept paths use the same proposal transaction. Changes are rendered and evaluated/gated in
memory against the original logical path (preserving link/layout/eval-case resolution without
exposing unaccepted candidate bytes on the live path). At commit, cooperating writers serialize
under `withSkillMutationGuard` on the canonical file path, recheck `base_hash` and candidate
identity, write the `.version-<proposalId>` snapshot and `.commits/` recovery record, atomically
replace the live file via same-parent rename after an immediate pre-rename hash check, and persist
verification rows + `verify_id` linkage in a single `DbAdapter.batch` transaction. Drift or gate
rejection preserves concurrent edits and keeps the proposal `draft`. Interrupted commits reconcile
under the guard before retry and preserve independent external edits when the live file diverges
from the committed candidate or the snapshot fails its recorded base hash. File symlink aliases
resolve to the canonical content file, and replacement and snapshots preserve its permission mode.
Once the database batch
commits, a final recovery marker failure preserves the accepted proposal, candidate and snapshot.
Only draft proposals may enter the transaction, so re-acceptance cannot overwrite an
existing rollback snapshot. Ingested proposal IDs and CLI proposal IDs are validated as safe path
segments, and ingest acceptance must name the proposal contained in the payload.

---

## Skills-ecosystem operation boundary

`operations.ts` resolves a source once through `parseSource` (ADR-029). Local paths are anchored to
the operation's `cwd`; the resulting `ParsedSource` supplies repository URL, ref, subpath, skill
filter, and source type to both the GitHub blob fast path and clone fallback. Global local locks
persist that anchored absolute path, so later updates do not depend on the caller's directory.

Add/remove treat canonical paths, target paths, and the scoped lock as one logical transaction
(ADR-030). A version-compatible lock is loaded before mutation. Existing filesystem entries move
to same-parent backups; new copies, symlinks, translations, and removals remain reversible until
the lock is atomically replaced from a same-parent temporary file. Failure rolls paths back in
reverse order; success discards backups. Source copies reject symlinks and special files, and
regular files are opened with `O_NOFOLLOW`.

Canonical and blob-snapshot hashes share the ADR-031 encoding: sorted path/content pairs, each
field prefixed by its unsigned 64-bit byte length. This preserves deterministic SHA-256 identity
without concatenation ambiguity.

`checkSkills` is the read-only half of update (ADR-035 amendment 2026-09-13). It hashes each
lock entry's resolved source without installing and returns one row per skill. A source type with
no read-only hash gets an `unchecked` row. A failed fetch, or a skill missing from its source,
gets an `unavailable` row that carries its reason. `updateSkills` consumes those rows and
reinstalls every row that is not `current`, so an undecidable source never becomes a false no-op.
`apps/cli/src/commands/update.ts` is the only other consumer: it maps skill rows into the ADR-035
result alongside plugin-manifest rows and never writes a lock directly.

## Invariants

1. **Single plugin per install.** `superskill install <plugin>` installs exactly one plugin at a time.
2. **Idempotent output.** Running install twice with unchanged input produces identical output files.
3. **No silent data loss.** If a target path is unwritable, the command fails before touching any target.
4. **Superskill owns every target output format (ADR-048).** Skills and commands (`packages/core/src/skill-writer.ts`), MCP entries (`packages/core/src/mcp/`) and hooks (`hooks.ts`, `*‑hooks.ts`) each have one superskill writer; `rulesync` is no longer a dependency and has no fallback. `yaml` is the only parsing/serialisation helper the skill writer uses for frontmatter.
5. **Pipeline stages are pure functions.** Each transform is a pure `(content: string, …) => string` function (e.g. `translateSlashCommands(content, target)`, `rewriteSkillReferences(content, pluginPrefix)`) — no side effects, no filesystem access. install.ts composes them in order per target.
6. **Transactional closed evolve loop.** A proposal becomes `accepted` only after its candidate
   passes every gate, the verification evaluation is persisted, and that exact inserted evaluation
   ID is linked as `verify_id`; failure restores the file and leaves the proposal `draft`.
   The candidate evaluation is computed before the gates but persisted only after they pass, so
   the append-only evaluation history never contains rows for rejected or rolled-back attempts
   and future baselines describe only surviving content.
7. **Marketplace-relative resolution.** A relative plugin `source` resolves against the marketplace root (the dir containing `.claude-plugin/`), never against `.claude-plugin/` or CWD. A `source` escaping the marketplace root (`../`) or using an object form is rejected, not silently resolved.
8. **Owned hook reconciliation.** Pi and Hermes remove stale entries owned by the plugin across all
   events before adding the desired set. User hooks and hooks owned by other plugins are preserved;
   reinstalling unchanged input is byte-idempotent, including the zero-hook case.
9. **`hook run` is plugin-agnostic (ADR-039).** The dispatcher knows no plugin's hook ids. It runs a
   first-party compiled runner when one exists (only `cc/anti-hallucination`), else the script the
   plugin ships under its installed root, found by file convention, not by a registry or a
   `hooks.json` field. Hosts that read `hooks.json` verbatim never see an unknown key. Host
   differences live in one adapter layer (`apps/cli/src/hook-host.ts`): Pi/omp payloads are
   normalized to the canonical Claude-style shape before the script reads stdin, and a host-neutral
   result is rendered per host and event afterwards. Scripts that print Claude-native JSON keep
   working. An `ask` on `PreToolUse` becomes a deny carrying the reason on any host that cannot
   show a confirmation (Codex, omp, Hermes, …), so a safety guard cannot silently pass; only Claude
   Code and a native Pi `ctx.ui.confirm` honor ask as ask. Every failure to resolve, spawn or finish
   still fails open, with the deadline taken from the plugin's own declared `timeout` so `hook run`
   exits before the host kills it. Pi consumes hooks through generated native extension modules
   (one per declared hook, `apps/cli/src/pi-hooks.ts`) that apply the neutral decision with Pi
   primitives: block, `ctx.ui.confirm` for `ask` (blocked when Pi has no UI), a follow-up message
   for Stop continuation. See 04 §Plugin hook scripts.
10. **Config precedence is explicit.** CLI marketplace and target flags override JSONC defaults;
    configured plugin paths precede ambient discovery. Feature filters are applied during mapping,
    and native installers reject unsupported partial filters before mutation.
11. **Invocation-local install staging.** Every `executeInstall` maps into a unique temporary
    parent (OS tempdir) holding its own `.superskill-stage/`, removed in `finally` after success and after
    thrown dependency/dispatch errors. Concurrent installs in the same working directory never
    share, delete, or read each other's staging, and no persistent cwd `.superskill-stage/` is produced.
12. **Cross-host placement vs marketplace discovery boundary.** Marketplaces discover the installer; writers place skills; host registration and per-Bot enablement remain host responsibilities. Superskill CLI converts and places capabilities across target filesystems; native host marketplace discovery (`claude plugin marketplace add`) and installation are host-managed. Filesystem placement does not grant chat slash-menu visibility. An MCP gateway (`@gobing-ai/superskill-mcp`) is deferred until trigger conditions are met (ADR-034, task 0131; detail: `docs/help/native_cc_marketplace_pilot.md`). Read-only CLI checks reach MCP hosts through Spur's own gateway instead: `plugins/cc/mcp-tools.yaml` declares them under Spur's downstream manifest contract, so no superskill-owned server or transport is shipped (ADR-042).

    Project-scoped skill analysis shipped under ADR-043 (detail: [04 §Project history snapshot](04_DESIGN.md#project-history-snapshot-and-attributable-skill-trends-adr-043-h23)). Structured check reports remain proposed under ADR-044 ([H24 design](design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor)).
13. **Warm marketplace caches are freshness-checked, never age-trusted.** Every remote marketplace resolution probes the requested ref's current commit before reusing a matching cache; reuse additionally requires a parseable identity marker matching the locator and the probed commit. A probe failure may fall back only to a manifest-bearing cache of matching-or-unknown identity, with one stderr warning, an untouched marker, and no claimed freshness; refresh failures preserve the previous snapshot via transaction rollback.

## Anti-hallucination v2 (ADR-045)

Shipped 2026-12-18 (feature H25, tasks 0181–0184). An optional, environment-selected verification policy layered on the v1 guard. `basic` — the v1 behavior byte-for-byte — remains the default because the frozen-fixture replay failed the promotion gates (ADR-045 amendment). Shapes, limits and the env contract: [04 §Plugin-level scripts directory](04_DESIGN.md#plugin-level-scripts-directory); evidence contracts and runtime bounds: [H25 design](design/anti-hallucination-v2.md).

**Boundaries.** Three modules under `plugins/cc/scripts/anti-hallucination/`, each with one owner:

| Module | Owns |
| --- | --- |
| `ah_guard.ts` | Mode resolution from `SUPERSKILL_AH_MODE`, the response-text verdict, Stop-context extraction, and the v1 block reason and feedback tag |
| `evidence.ts` | Claim classification, claim-scoped deterministic evidence evaluation under a deadline, and the process-local evidence cache |
| `spur-verification.ts` | Explicit `--verify-evidence` requests: bounded JSON, one read-only Spur child query, deadline, output caps and the redacted evidence file |

Every host entry point — `superskill hook run cc anti-hallucination`, Pi `agent_before_settle`, `validate_response`, and the compiled `hook run` / `script run` adapters — resolves the mode from the same env key and calls the same engine; no entry point carries its own policy.

**Data flow.** Two paths only. *Stop/settlement path* (`runStopGuard`): `off` short-circuits before payload parsing or transcript reads; `basic` runs v1 unchanged; `shadow` emits the v1 verdict and computes only an in-memory sanitized comparison; `standard`/`strict` evaluate local evidence under the local budget and fall back to v1 when it is exhausted. *Explicit path* (`validate_response --verify-evidence`): bounded JSON request → optional read-only Spur status/check query → one redacted evidence file per call; the semantic-decision and strict-research routes emit structured capability skips until Spur attests per-call token bounds and a read-only contract. Nothing on either path is inferred: unsupported grammar or missing provenance yields `insufficient`.

**Invariants.**

14. **v1 is preserved byte-for-byte.** With the env unset, `basic` produces the v1 verdict with `BLOCK_REASON_V1` opened by `[anti-hallucination/v1]`; the tracked `validate_response.mjs` twin is generated from the same source by `build:scripts` and its v1 behavior is test-pinned.
15. **Mode resolution is total and silent on the value.** Absent, empty or invalid → `basic`; an invalid value emits one stderr diagnostic that never echoes the value.
16. **Evidence is exact-matched and bounded.** Only the frozen supported forms (matched test/receipt counts, matched `--version`/help output, exact quoted local/ADR source facts from a confined reread) can yield `supported`; every claim-scoped evaluation runs under a deadline, and the cache revalidates by digest, scope and version.
17. **Stop never spawns.** Subprocesses exist only on the explicit `--verify-evidence` path: argv-only with `shell:false`, a minimal env carrying `SUPERSKILL_AH_MODE=off`, and an owned-tree kill when the deadline expires.
18. **Promotion is measured, not toggled.** `scripts/ah-replay.ts --v2` replays the frozen sanitized manifest across every mode and is the only promotion evidence; with any gate failed or unavailable the report records `defaultMode:'basic'`, `promotedMode:null` and the reasons — the state on the current fixture set.

## Portable MCP configuration and verified connector lifecycle (ADR-047)

Both input forms feed the same normalizer and capability lookup. Writers compare the planned revision, apply only owned changes and read back the target. Guided and bundle modes issue partial receipts. Probe results record their origin and never grant runtime authority.

See [Portable MCP configuration and verified connector lifecycle](design/mcp-configuration-portability.md).
