# `superskill install`

Confidence: HIGH — Pi version claims cite `@earendil-works/pi-coding-agent@…` package anchors verified by end-to-end RPC/print runs.

Distribute a Claude Code plugin's skills, commands, subagents, **magents** (main-agent configs), hooks, and MCP config to any supported target coding agent. Each target gets its hooks from superskill's own emitter for that host.

## How to use it

### Synopsis

```
superskill install [options] <plugin>
```

### Arguments and options

| Argument / Option | Description | Default |
| ------------------- | ------------- | --------- |
| `<plugin>` | Plugin name to install (required) — a bare segment, never a URL/path. Resolved via marketplace manifest, installed package root, or `plugins/<name>/`. | — |
| `--marketplace <locator>` | Marketplace locator (ADR-034). A local path (probed as direct `marketplace.json` file → `<X>/marketplace.json` → `<X>/.claude-plugin/marketplace.json`), a GitHub URL (`https://github.com/owner/repo[/tree/<ref>[/subpath]]`), or `owner/repo` shorthand. **Local-first:** an existing path is local; only a non-existent `owner/repo` is GitHub shorthand; `https://`/`git@` are always remote. Remote content caches at `~/.cache/superskill/marketplaces/<owner>/<repo>/<ref>/` (warm cache resolves offline). | CWD's `.claude-plugin/`, then installed package root |
| `--targets <list>` | Comma-separated target agents, or `all`. | all configured |
| `--no-global` | Install to project-level instead of user-level global directories. | `false` (global) |
| `--magent <name>` | Select which main-agent package under `<pluginRoot>/magents/` to emit. Required when the plugin ships more than one; auto-selects when exactly one exists. | auto when unique |
| `--list-magents` | List the main-agent packages the plugin ships, one `<name>\t<description>` line each (description = first non-heading line of the package `README.md`), and exit without staging or writing. | `false` |
| `--marketplace-source <mode>` | **Deprecated** (ADR-034): warns to stderr, keeps behavior, removal planned. Prefer `--marketplace <locator>`. | `directory` |
| `--dry-run` | Preview the install without writing files. | `false` |
| `--verbose` | Print each pipeline step and file copy. | `false` |
| `--prune` | Remove leftover dest skill dirs matching `<plugin>-*` on flattened skills dests (`~/.agents/skills/`, `~/.config/opencode/skills/`, `~/.gemini/*/skills/`, `~/.hermes/skills/`) and replace remaining `<plugin>-*` dirs so intra-dir leftovers disappear. Shared skills roots stay multi-plugin — only the installing plugin's dirs are touched; other plugins' `cc-*`/`wt-*` dirs are never deleted. Native plugin-tree dests (`claude`, `grok`, `omp`) own their own trees and are pruned by their host plugin CLIs, not by this flag. Default install (no `--prune`) stays additive. | `false` |
| `--scan` | Opt-in SkillSpector scan of the marketplace plugin source before any target write. Requires `skillspector` on PATH (`uv tool install --python 3.13 skillspector`). Always passes `--no-llm` unless `--scan-llm` is set. | `false` |
| `--scan-llm` | Enable SkillSpector semantic mode. Sends plugin file contents to a model. | `false` |
| `--scan-policy <warn\|block>` | `warn` continues after scanner failures or new findings; `block` exits 3 and writes no targets. | `warn` |
| `--scan-fail-on <critical\|high>` | Count only findings SkillSpector's native baseline did not suppress. The 0–100 score is recorded, never gated. | `critical` |
| `--scan-timeout <seconds>` | Scan deadline. Timeout records the plugin as unscanned (`warn` continues, `block` exits 3). | `300` |
| `--scan-baseline-dir <path>` | Local reviewed per-plugin baselines. `--scan-update-baseline` writes here. | `<home>/.superskill/scan-baselines` |
| `--scan-update-baseline` | Refresh the local baseline for this plugin, then scan. Implies `--scan`. | `false` |

Project-local `superskill.jsonc` may provide plugin paths, targets, and feature defaults. The parser
accepts JSONC comments and trailing commas. Explicit `--marketplace` and `--targets` flags win;
otherwise the matching configured plugin path is preferred over ambient marketplace discovery and
configured targets are used (an empty list means all). `features` filters
`skills|commands|subagents|hooks|mcp`; native Claude/OMP/Grok targets reject partial filters because
their host installers install the complete package.

### Examples

```bash
# Install a plugin to every supported target (global, user-level)
superskill install cc --targets all

# Install to specific targets only
superskill install cc --targets codex,pi,antigravity-cli

# Install skills/hooks + emit the team-stark-children main agent
superskill install cc --magent team-stark-children --verbose

# Project-local main-agent files (CLAUDE.md / AGENTS.md at cwd)
superskill install cc --magent team-stark-children --no-global --targets claude,codex

# Preview what would be written, no filesystem changes
superskill install cc --targets all --dry-run --verbose

# Zero-clone install from a registry install (no --marketplace needed):
#   bun add -g @gobing-ai/superskill
#   superskill install cc --magent team-stark-children
# The CLI self-locates its own bundled plugin content from any directory.

# Install from a GitHub marketplace (URL or owner/repo shorthand):
superskill install cc --marketplace gobing-ai/superskill --verbose
superskill install cc --marketplace https://github.com/gobing-ai/superskill --verbose

# Remove leftover dest skill dirs for this plugin only (renamed/deleted skills)
superskill install cc --targets codex,pi --prune

# Opt-in SkillSpector scan before writing targets (static mode; score is recorded, not gated)
superskill install cc --scan
superskill install cc --scan --scan-policy block --scan-fail-on high
superskill install cc --scan --scan-update-baseline
```

`--scan` looks up `skillspector` on PATH and never bundles Python. Static mode sends dependency names and versions to OSV.dev; set `SKILLSPECTOR_OSV_DB_PATH` to a local snapshot directory for offline use. `--scan-llm` sends plugin file contents to a model. A `.skillspector-baseline.yaml` shipped inside a plugin is applied only for trusted gobing-ai marketplaces; third-party shipped baselines are ignored. Local reviewed baselines live in `--scan-baseline-dir`. JSON and SARIF reports write to `<scope>/.superskill/scans/<plugin>/`. `superskill doctor` (no `--targets`) lists installed plugins that are unscanned, scanned against an older content hash, or have new CRITICAL/HIGH findings vs the baseline.

### Exit codes

| Code | Meaning |
| ------ | --------- |
| 0 | Success |
| 1 | The install failed |
| 2 | Invalid flag combination, or an MCP server conflicted with an entry superskill does not own. On a conflict the rest of the plugin is installed and your entry is left as it was; `--dry-run` reports it too |
| 3 | `--scan-policy block` refused the plugin (missing scanner, timeout, scanner error, or new CRITICAL/HIGH findings not in the baseline) |

To clear a conflict, rename or remove the existing entry in the config file named in the output, then install again.

### Supported targets

| Target | Engine | Output location (global) |
| -------- | -------- | -------------------------- |
| `claude` | `claude plugin install` CLI | Claude Code marketplace |
| `codex` | superskill skill writer + hook merge | `~/.agents/skills/` |
| `pi` | superskill skill writer + native hook modules | `~/.agents/skills/` (+ `~/.pi/agent/agents/` for agents) |
| `omp` | native (`omp plugin install` via claude-plugins provider) + hook shim | `~/.omp/plugins/cache/plugins/<marketplace>___<plugin>___<version>/` |
| `grok` | native (`grok plugin install` CLI, Claude-format package) | `~/.grok/installed-plugins/<plugin>-<hash>/` |
| `opencode` | superskill skill writer + native hook modules | `~/.config/opencode/skills/` |
| `antigravity-cli` | superskill skill writer + hook merge | `~/.gemini/antigravity-cli/skills/` |
| `antigravity-ide` | superskill skill writer + hook merge | `~/.gemini/config/skills/` |
| `hermes` | superskill copy (via `opencode` surrogate) | `~/.hermes/skills/` |
| `openclaw` | implicit (reads `~/.agents/skills/`) | Shared skills root — no dedicated dispatch |
| `grok-bot` | native Sand workflow writer (opt-in) | `<sandRoot>/workflows/<plugin>-<name>/SKILL.md` (bridge / full) |

*Note: `grok-bot` is an opt-in, install-only target (ADR-036), excluded from `--targets all`. See [entity locations](entity_locations.md) and the [Native cc Marketplace Pilot](native_cc_marketplace_pilot.md) for details.*

## How it's implemented

The install command is a five-stage pipeline: **resolve → map → transform → generate → dispatch**. The entry point is `executeInstall()` in `apps/cli/src/commands/install.ts`.

### Architecture

```mermaid
flowchart TD
    subgraph Input
        P["Plugin name + marketplace"]
    end

    subgraph "Stage 1: Resolve"
        R["resolvePlugin<br/>(marketplace.ts)"]
        RF["Fallback: plugins/&lt;name&gt;/"]
    end

    subgraph "Stage 2: Map"
        M["mapPluginToCanonical<br/>(mapper.ts)"]
        RR[".superskill-stage/ canonical layout"]
    end

    subgraph "Stage 3: Transform"
        T["prepareTargetInput<br/>per-target copy + markdown transforms"]
        TT["pipeline/<br/>adapt-command · adapt-subagent ·<br/>slash-command · rewrite-references · pi-subagent"]
    end

    subgraph "Stage 4: Generate"
        G["runSkillWriter<br/>(skill-writer.ts)"]
    CL["claude / omp / grok<br/>plugin install (direct CLI)"]
    end

    subgraph "Stage 5: Dispatch"
        D["copy + hook emit<br/>for surrogate targets"]
        H["emitPiStyleHooks<br/>emitHermesHooks<br/>(hooks.ts)"]
    end

    P --> R
    R -->|found| M
    R -->|not found| RF
    RF --> M
    M --> RR
    RR --> T
    T --> TT
    TT --> G
    G --> D
    CL --> D
    D --> H
```

### Stage 1 — Resolve the plugin

`resolvePlugin()` (in `marketplace.ts`) probes the `--marketplace` locator with a uniform three-way rule (direct `marketplace.json` file → `<X>/marketplace.json` → `<X>/.claude-plugin/marketplace.json`), parses the manifest with a Zod schema, and returns the plugin root directory plus the derived `marketplaceRoot`. A remote locator (GitHub URL / `owner/repo`) is materialized into `~/.cache/superskill/marketplaces/<owner>/<repo>/<ref>/` first via the shared skills-ecosystem fetch layer, so the local resolve flow runs unchanged (ADR-034). When no `--marketplace` is given, the install probes the CWD `.claude-plugin/`, then its own installed package root (self-location, so a registry install works from any directory), then falls back to scanning `plugins/<name>/plugin.json`. If none resolves, it throws with the list of available plugin names.

### Stage 2 — Map to the canonical `.superskill-stage/` layout

`mapPluginToCanonical()` (in `mapper.ts`) translates the Claude Code plugin directory into the `.superskill-stage/` canonical layout the skill writer and hook emitters read:

| Plugin source | Canonical target |
| --------------- | ------------------ |
| `skills/<name>/SKILL.md` | `.superskill-stage/skills/<plugin>-<name>/SKILL.md` |
| `commands/*.md` | `.superskill-stage/skills/<plugin>-<name>/SKILL.md` and `.superskill-stage/commands/<plugin>-<name>.md` |
| `agents/*.md` | `.superskill-stage/skills/<plugin>-<name>/SKILL.md` |
| `magents/<name>/` | `.superskill-stage/magents/<plugin>-<name>/` (tree preserved; not downgraded to skills) |
| `hooks.json` | converted to `.superskill-stage/hooks.json` |
| `mcp.json` | deep-merged into `.superskill-stage/mcp.json` |

When hooks are absent or disabled, the mapper writes an empty hook set so emitters can remove hooks owned by an earlier install.

#### Dest fidelity: flattened path rewrite + native exemption

Command and subagent bodies often link to companion skill files with repo-relative paths (`../skills/<name>/references/…`, or `plugins/<plugin>/skills/<name>/…` from top-level docs). After install, these links must resolve in the dest — but the dest layout differs by target class:

- **Flattened skills dests** (`codex`, `pi`, `opencode`, `antigravity-cli`, `antigravity-ide`, `hermes`) downgrade commands/subagents to `~/.<root>/skills/<plugin>-<name>/SKILL.md` under a shared skills root. The companion is a sibling dest skill, so `adaptCommandToSkill` / `adaptSubagentToSkill` rewrite those links to `../<plugin>-<name>/…` at map time (`rewritePluginTreeMarkdownLinks` in `pipeline/rewrite-plugin-tree-links.ts`). Command-as-skill and subagent-as-skill dest dirs receive `SKILL.md` only — a wrapped skill's `references/` (and other companions) are **not** copied next to them.
- **Native plugin-tree dests** (`claude`, `grok`, `omp`) install the full Claude-format plugin tree via their own host CLIs and keep resolving `../skills/<name>/…` against it. The rewriter is **never** applied to them — the seam is structural: the mapper output (`.superskill-stage/`) only feeds flattened dests, while native installs read the raw `pluginRoot` directly, so their command/agent files keep source repo-relative paths byte-identical for those links.

`plugin:name` colon references are owned by a separate rewriter (`rewriteSkillReferences`) and are not affected by the path rewrite.

### Magents (main-agent configs)

**One discovery root** (ADR-041): `plugins/<plugin>/magents/` — plugin-shipped packages, staged
into `.superskill-stage/magents/` as `<plugin>-<name>`. The prefix keeps two plugins' personas from
colliding; `--magent <name>` still matches the bare name through the `endsWith('-<name>')` rule.

**Selection (must stay correct for plugins with zero magents):**

| Situation | Behavior |
| --- | --- |
| No magents staged | Silent no-op (skills/hooks/rules still install). Verbose: “none staged”. |
| Exactly one package staged | Auto-select. |
| Multiple packages, no `--magent` | Write nothing and print one stdout line naming the bare choices (`  Magents: <a>, <b> available — pass --magent <name> to install one`). |
| `--magent <name>` | Require a match or fail loudly. |

After selection, emission:

1. **One file per target:** `assembleMagentContent` concatenates `IDENTITY → SOUL → AGENTS → USER` (overrides win) or uses a single-file `AGENTS.<target>.md`. No `@` imports are emitted. Destinations are listed in [04 §Main-agent destinations](../04_DESIGN.md#main-agent-destinations-adr-046).
2. **Skips:** a Hermes `SOUL.md` you wrote or edited is left alone, and Grok gets no file of its own while Claude's is installed, because it loads that one too. Each skip prints a note.
3. **Cleanup:** files an earlier install wrote and this one no longer does (such as `~/AGENTS.md`) are removed if unmodified. Edited ones stay, with a note. `--dry-run` lists removals.
4. **Plugin rules:** copy `plugins/<plugin>/rules/*.md`, when the plugin ships any, into each target’s rules directory. Project: claude → `.claude/rules/`; antigravity → `.agents/rules/`. Global: claude → `~/.claude/rules/`; antigravity → `~/.gemini/config/rules/`. Independent of `--magent`. Skip with a verbose note when the target has no rules folder. A skipped target (host CLI absent) gets no rules and no magent write.

Examples:

```bash
# Plugin with no magents (e.g. spur's sp): skills/hooks only — never fails on missing magent
superskill install sp --targets all

# Persona from monorepo magents/ (explicit)
superskill install cc --magent team-stark-children --verbose
```

### Stage 3 — Target-specific transforms

`prepareTargetInput()` copies the canonical `.superskill-stage/` into a per-target root (`$sourceRoot/.targets/$target/.superskill-stage`) and applies target-specific markdown transforms via the `pipeline/` modules:

| Pipeline module | Transform | Applies to |
| ----------------- | ----------- | ------------ |
| `frontmatter-walk.ts` | Walk frontmatter blocks for adaptation stages | adapt-command, adapt-subagent |
| `adapt-command.ts` | Adapt command `.md` → Skills 2.0 skill entry (`disable-model-invocation: true`) | all non-Claude targets |
| `adapt-subagent.ts` | Adapt subagent `.md` → Skills 2.0 skill entry (model-invocable) | all non-Claude targets |
| `slash-command.ts` | Translate `/plugin-command` ↔ `/skill:` dialects | pi, omp, opencode, antigravity, hermes |
| `rewrite-references.ts` | Rewrite `<pluginPrefix>:name` → `<pluginPrefix>-name` (plugin-prefix-scoped) | all non-Claude targets |
| `pi-subagent.ts` | Convert subagent frontmatter to Pi native agent format | pi, omp |
Target-to-agent-name mappings live in `targets.ts`, and `skill-writer.ts` owns the skill/command base path table (`TARGET_SKILLS_RELDIR`, `TARGET_GLOBAL_SKILLS_RELDIR`, `commandBaseRel`). `codex`/`pi` share `.agents/skills/`; `antigravity-cli` and `antigravity-ide` use `.agents/skills/` in project scope and their own `.gemini/.../skills/` paths globally; `opencode` uses `.opencode/skills/` (project) or `.config/opencode/skills/` (global) and also gets OpenCode commands.

```mermaid
flowchart LR
    subgraph "skill targets (superskill skill writer)"
        CL[claude] -.->|"native plugin"| DIRECT[direct CLI]
        CX[codex] --> S1[.agents/skills]
        PI[pi] --> S1
        OC[opencode] --> S2[.opencode/skills]
        AGCLI[antigravity-cli] --> S1
        AGIDE[antigravity-ide] --> S1
        OMP[omp] -.->|"native plugin"| OMPDIRECT[direct CLI]
        GRK[grok] -.->|"native plugin"| GRKDIRECT[direct CLI]
        HE[hermes] -.->|"copy"| S2
    end
```

`omp` and `grok` install natively via their own plugin CLIs; `hermes` copies `opencode`'s skill output (ADR-010). Skills and commands come from the native skill writer; hooks never route through it: `pi`/`omp`/`opencode` get generated native hook modules, `codex`/`antigravity-*` merge by owner into their own hook files, and `hermes` merges the canonical `hooks.json`.

### Stage 4 — Generate target outputs

Two generation paths:

1. **Native skill writer** (`runSkillWriter` in `skill-writer.ts`) — plans every output file with `planSkillWrites` and writes exactly that plan into `homedir()` (global) or `process.cwd()` (project): skills for `codex`/`pi`/`opencode`/`antigravity-*` (frontmatter filtered to the target's keys and re-serialised with `yaml`, sidecars copied byte-for-byte) and OpenCode commands. Dry-run writes nothing. Byte parity with `rulesync@8.29.0` is pinned by `packages/core/tests/fixtures/skill-writer-golden.json`; binary files are copied verbatim and executable bits preserved as intended differences. MCP entries are written by `packages/core/src/mcp/`; hooks by the native emitters (`hooks.ts`, `pi-hooks.ts`, `omp-hooks.ts`, `opencode-hooks.ts`).

2. **Native plugin paths** — `claude`, `omp`, and `grok` each install via their own plugin CLIs (`claude plugin install`, `omp plugin install`, `grok plugin install`), receiving the full Claude-format plugin tree. These three targets all receive plugin-level `scripts/` natively.

### Stage 5 — Dispatch surrogate targets + emit hooks

For targets the skill writer does not cover directly, superskill either installs natively (omp, grok) or copies the surrogate's generated output and emits hooks:

- **`hermes`** — copies `opencode` skill output to `~/.hermes/skills/`, then `emitHermesHooks()` merges the canonical `hooks.json`.
- **`omp`** — installs natively via `omp plugin install` (full plugin tree at `~/.omp/plugins/cache/`); `generateOmpHookModules()` reconciles plugin-owned native modules under `hooks/pre/` and `hooks/post/`. The separate `hook emit` operation uses Pi-style `@vahor/pi-hooks` config at `~/.omp/agent/hooks.json`.
- **`pi`** — the skill writer emits skills to `~/.agents/skills/`; `emitPiNativeHooks()` (`pi-hooks.ts`) generates one native Pi extension module per hook in `~/.pi/agent/extensions/` (project: `.pi/extensions/`). It replaces the installing plugin's previous modules and prunes its legacy `@vahor/pi-hooks` entries, preserving user and foreign-plugin files. Verified on `@earendil-works/pi-coding-agent@1.2.0` (also `@earendil-works/pi-coding-agent@0.85.1`). A plugin with `plugin.json` `extensions.pi` installs its own extensions instead.
- **`grok`** — installs natively via `grok plugin install <path> --trust` (full plugin tree at `~/.grok/installed-plugins/<plugin>-<hash>/`); no hook shim, direct Claude-format plugin.

Hook emission results are always surfaced (no silent drop) — each `EmitHooksResult.message` is printed to stdout.

### Sequence diagram

```mermaid
sequenceDiagram
    participant User
    participant CLI as install.ts
    participant MP as marketplace.ts
    participant Map as mapper.ts
    participant Pipe as pipeline/
    participant RS as skill-writer.ts
    participant H as hooks.ts
    participant FS as Filesystem

    User->>CLI: superskill install cc --targets codex,pi
    CLI->>MP: resolvePlugin(marketplace, "cc")
    MP-->>CLI: pluginRoot
    CLI->>Map: mapPluginToCanonical(pluginRoot, "cc", ".superskill-stage")
    Map->>FS: write .superskill-stage/{skills,commands,hooks.json,mcp.json}
    Map-->>CLI: MapResult counts

    loop each target
        CLI->>Pipe: prepareTargetInput(".superskill-stage", target)
        Pipe->>FS: copy to .targets/<target>/.superskill-stage
        Pipe->>Pipe: apply frontmatter + slash + colon + pi-subagent
    end

    CLI->>RS: runSkillWriter([codex,pi], features, input, opts)
    RS->>RS: planSkillWrites (frontmatter filter, copies)
    RS->>FS: write skills/commands to ~/.agents, Pi dirs
    RS-->>CLI: SkillWriterResult counts

    CLI->>H: emitPiNativeHooks(pi writer dir, ~, options, plugin)
    H->>FS: write ~/.pi/agent/extensions/superskill-<plugin>-<hook>.ts
    H-->>CLI: EmitHooksResult

    CLI-->>User: "Installed 'cc' to 2 target(s)."
```

### Key source files

| File | Role |
| ------ | ------ |
| `apps/cli/src/commands/install.ts` | Command registration, `executeInstall()` orchestration, target dispatch |
| `apps/cli/src/hooks.ts` | Codex/Antigravity ownership merge + tool matcher table; `emitPiStyleHooks` / `emitHermesHooks` |
| `apps/cli/src/pi-hooks.ts` | Native Pi hook extension modules; `emitPiNativeHooks` |
| `packages/core/src/marketplace.ts` | Plugin resolution from marketplace manifest (Zod-validated) |
| `packages/core/src/mapper.ts` | Plugin → `.superskill-stage/` canonical layout mapping |
| `packages/core/src/skill-writer.ts` | Native skill/command writer: `planSkillWrites`, `runSkillWriter`, frontmatter filtering (task 0193, ADR-048) |
| `packages/core/src/targets.ts` | Target enum + `TARGET_SKILLS_RELDIR` / `TARGET_GLOBAL_SKILLS_RELDIR` / `TARGET_TO_AGENT_NAME` maps |
| `packages/core/src/pipeline/adapt-command.ts` | Adapt Claude Code command `.md` → Skills 2.0 skill entry |
| `packages/core/src/pipeline/adapt-subagent.ts` | Adapt Claude Code subagent `.md` → Skills 2.0 skill entry |
| `packages/core/src/pipeline/slash-command.ts` | Slash-dialect translation per target |
| `packages/core/src/pipeline/rewrite-references.ts` | Plugin-prefix-scoped `plugin:name` → `plugin-name` rewriting |
| `packages/core/src/pipeline/frontmatter-walk.ts` | Shared frontmatter-block walker for adapt-* stages |
| `packages/core/src/pipeline/pi-subagent.ts` | Subagent → Pi native agent frontmatter conversion |
| `packages/core/src/pipeline/pi-tools.ts` | Claude → Pi tool-name normalization |

### Design notes

- **ADR-010 (surrogate targets)** — `hermes` has no skill writer of its own; it copies `opencode`'s skill output, then superskill merges the plugin's hooks into Hermes' `hooks.json`. `omp` and `grok` install natively via their own plugin CLIs, so they receive the full Claude-format plugin tree. `pi` shares the `.agents/skills/` skill output and uses `emitPiNativeHooks()` to turn hooks into native Pi extension modules.
- **One output root** — `runSkillWriter()` writes under `homedir()` (global) or `process.cwd()` (project); an explicit `outputRoot` switches to the project layout.
- **Hooks are never silently dropped** — every `EmitHooksResult.message` is echoed, even in non-verbose mode, so the user knows what hook shims were installed.
- **`--dry-run`** plans through the skill writer without writing (`dryRun: true`), skips filesystem copies and the `claude plugin install` spawn.
- **Hooks merge by owner (tasks 0191, 0192)** — each target has its own hook emitter, separate from the skill writer: Codex `.codex/hooks.json` entries are owned by the `superskill hook run <plugin> …` command, Antigravity hooks live in the named group `superskill-<plugin>` of `.agents/hooks.json` / `.gemini/config/hooks.json`, OpenCode gets per-plugin generated modules, and Pi/OMP/Hermes keep their own emitters. Unreadable or unexpected hook files are left byte-identical and the install fails naming the target and path.

## Migration runbook: directory → github marketplace

Operators who registered `spur`/`superskill` as directory marketplaces before
`--marketplace-source github` existed can migrate with these steps:

```bash
# 1) Add GitHub-backed marketplaces (Claude)
claude plugin marketplace add gobing-ai/spur
claude plugin marketplace add gobing-ai/superskill

# 2) Verify clones materialized
ls ~/.claude/plugins/marketplaces/spur
ls ~/.claude/plugins/marketplaces/superskill
claude plugin marketplace list

# 3) Reinstall plugins so cache tracks the github checkout
claude plugin install sp@spur
claude plugin install cc@superskill

# 4) Remove directory registration if still present as a separate entry
#    Prefer `claude plugin marketplace remove` over hand-editing JSON.
claude plugin marketplace remove <old-directory-name>
#    If names collided and `add` converted in-place, `list` should show github source.

# 5) Align `~/.claude/settings.json` → `extraKnownMarketplaces` to github form
#    (or delete the directory keys and rely on `known_marketplaces.json`).

# 6) Grok: re-add marketplace per its live CLI contract,
#    then run `superskill install --marketplace-source github --targets grok`.

# 7) Restart agents; spot-check `/` commands and `plugin list`.
```

**Do not** hand-delete `known_marketplaces.json` keys without steps 1–3 above.
Removing directory entries before adding github sources breaks cache resolution
and `plugin@marketplace` IDs (see task 0086 R1).
