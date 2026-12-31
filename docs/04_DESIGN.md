---
doc: 04_DESIGN
owns: "SURFACE — concrete shapes: every CLI command, flag, config key, env var, table, DTO"
authority: derived
version: 2.31.0
derived_from: [00_ADR, 01_PRD, 02_ROADMAP]
owner: Robin Min
updated_at: 2026-12-31
read_before: changing a command, flag, env var, or schema
edit_rules: 99 §6.5
sync: [T3]
---

# Design — Surface Reference

Confidence: MEDIUM — every claim here carries an in-repo line anchor; upstream sources were not re-verified in this pass.

## OpenAI listing metadata

`plugins/cc/plugin.json` → `extensions.com.openai`: `interface.developerName` is `Gobing AI`; public contact email is `support@gobing.ai`; `interface.privacyPolicyURL` is `https://gobing.ai/privacy`; `interface.termsOfServiceURL` is `https://gobing.ai/terms`; `review.commerce` is `false`; `publication.countries` is `[]` (all supported countries). Legal pages must be deployed and accessible before re-uploading the ZIP for review.

- Phase 1 — Distribution: [design-doc-phase1.md](design/design-doc-phase1.md) — `superskill install` and supporting commands.
- Phase 2 — Authoring + quality: [design-doc-phase2.md](design/design-doc-phase2.md) — artifact-specific `superskill agent|skill|command|hook|magent` lifecycles.
- Canonical landing & native marketplace pilot: [README.md](../README.md), [installation.md](help/installation.md), and [native_cc_marketplace_pilot.md](help/native_cc_marketplace_pilot.md).

- [Portable MCP configuration and verified connector lifecycle](design/mcp-configuration-portability.md) (G6, ADR-047).

## Internal post-install action contract (ADR-037; task 0130 — implemented)

`PostInstallContext`, `PostInstallAction`, `PostInstallResult`, `TransactionalWrite`,
`runPostInstallActions` and `createPostInstallRegistry` live in
`packages/core/src/operations/post-install.ts` (re-exported from the core barrel). No public
command, flag, environment variable or configuration key is added.

| Contract | Shape |
| --- | --- |
| Context | Readonly `target: InstallTarget`, `plugin: string`, `installRoot: string`, `stagingRoot: string`, `dryRun: boolean` |
| Action | Stable `id: string`; `preview(context)` and `apply(context)` returning `PostInstallResult` synchronously or asynchronously |
| Result | `writtenFiles: string[]`, `messages: string[]`; preview reports no written files and describes intended effects in messages |
| Runner | `runPostInstallActions(context, actions)` returns ordered results; invokes preview for dry-run and apply otherwise; rejects duplicate ids; propagates failure with target/action identity |
| Registration | Per-invocation target-keyed registry (`createPostInstallRegistry()`); absent target entry is a no-op; duplicate action ids per target rejected at registration and run time |
| Writer | `TransactionalWrite = (absPath, content) => Promise<void>` — the emission hands its transaction-scoped writer to the action factory so action writes share the target's rollback boundary |

Factories capture validated target-specific data and target-owned write/transaction capabilities.
The common context does not grow a field for each target's metadata. Call sites supply the actual
target root; Grok Bot uses its resolved Sand root. A second target's action and registration suffice
to extend behavior; the runner needs no target-specific branch. Lifecycle and failure boundaries
are owned by [03](03_ARCHITECTURE.md#target-post-install-actions-adr-037--task-0130-implemented).

### Grok Bot registration handoff (ADR-036/037; task 0130)

On every `grok-bot` install/update (apply path), after catalog/prune writes and before the receipt
snapshot — inside the emission's `FilesystemTransaction` rollback boundary — one action
(`grok-bot/register-handoff`, defined in `apps/cli/src/commands/install-post-actions.ts`) writes
`<dataRoot>/.superskill/grok-bot/register/<plugin>.json`: a deterministic (byte-stable across
reinstall; no timestamps, realpath-normalized) `schemaVersion: 1` handoff with one record per
installed entry: `id`, `name`, `description`, `mode`, `recipePath` (canonical SKILL.md for bridge,
workflow SKILL.md for full), `body` (bridge: instructions that explicitly read and follow the
distinct absolute canonical SKILL.md, preserve user arguments and resolve resources beside it;
full: the real SKILL.md content — self-referential replacement bodies are rejected),
`frontmatter` (original metadata) and `resources` (relative path → UTF-8 text content; the
schemaVersion-1 handoff is text-only, so binary support files are omitted — they are still
materialized on disk under their hashed paths). Dry-run previews the
handoff path and slash caveat without writing. Success messages report the handoff as
**prepared**, never registered. A new skill id may stay pending when the host skill-save API only
updates existing ids and refuses to create them; messages say that, and they do not claim the id
was registered. `doctor` reports `slashRegistry.status: 'unknown'` with the handoff
directory and next steps (verified host method, per-Bot enablement, new-id pending) without affecting exit semantics.

The cc plugin ships the recovery skill `grok-bot-register` (installed id `cc-grok-bot-register`
via the existing plugin-prefix mapper; task 0132 normalized the source directory so the installed
ID is not double-prefixed). Its workflow recipe lives at
`<dataRoot>/workflows/cc-grok-bot-register/SKILL.md` when the cc plugin is installed with skills
selected. Install/update/preview then emit first-run **bootstrap** guidance: with the recovery
skill present, the resolved recovery path is reported with the authorized-Shell note for bridge
hidden-path Read denial and `--plugin <installed-plugin>` to keep recovery scoped to that install.
Preview labels bootstrap paths as prospective. Without recovery, a self-contained prompt validates
handoff identity, containment, ownership/drift and preserving host upsert capability, with an optional
explicit `superskill install cc --targets grok-bot` instruction — no implicit cc install, no
registry-side writes, and registration/evidence remains host-side (automatic CLI registration is
unavailable in the verified installing context; the public docs do not establish a callable tool schema).
The recovery procedure and its conditional host requirements are owned by
[the recovery skill](../plugins/cc/skills/grok-bot-register/SKILL.md). Missing-root doctor guidance
names the root repair step without a workflow path. Acknowledged writes, enablement, picker
visibility and invocation are distinct evidence states.

## Phase 1 install surface

```text
superskill install <plugin> [--marketplace <locator>] [--targets <list>] [--no-global] [--materialize <mode>]
    [--plugin-dir <path>] [--bot-provides <requirement>] [--bot-unmet <exclude|degrade>] [--magent <name>] [--list-magents]
    [--marketplace-source <directory|github>] [--dry-run] [--verbose]
    [--scan] [--scan-llm] [--scan-policy <warn|block>] [--scan-fail-on <critical|high>]
    [--scan-timeout <seconds>] [--scan-baseline-dir <path>] [--scan-update-baseline]

superskill update [name] [--check] [--json] [--report-only] [--targets <list>] [--marketplace <locator>] [--no-global]
```

Every install prints `Always-on descriptions: <chars> chars across <n> entries (<k> user-invoked excluded)`
when the plugin has model-invocable skills, agents or commands — the description text agents list on
every turn. Entries with `disable-model-invocation: true` are excluded (`measureAlwaysOnDescriptions`).

`superskill install` exits 0 on success, 1 on failure, 2 on an invalid flag combination or an MCP
conflict, and 3 when `--scan-policy block` refuses the plugin. On a conflict everything else is installed and recorded, the conflicting entry is left as it
was, and `--dry-run` exits 2 as well. `superskill update` prints the conflict but keeps its own exit contract.

`--scan` is off by default. A dry run skips scanning and baseline updates. When set, superskill resolves `skillspector` on PATH (then `<home>/.local/bin`) and scans the marketplace plugin source **before** any target write. The scan always passes `--no-llm` unless `--scan-llm` is set; semantic mode sends plugin file contents to a model. Static mode sends dependency names and versions to OSV.dev; `SKILLSPECTOR_OSV_DB_PATH` is passed through for offline snapshots. Missing `skillspector` prints `uv tool install --python 3.13 skillspector` and continues in warn mode or exits 3 in block mode. `--scan-timeout` defaults to 300 seconds; a timeout records the plugin as unscanned (warn continues, block exits 3). `--scan-policy` defaults to `warn`; `--scan-fail-on` defaults to `critical` and counts only findings SkillSpector's native baseline did not suppress. The 0–100 score is printed and stored, never gated. JSON + SARIF reports write to `<scopeRoot>/.superskill/scans/<plugin>/`. Unchanged plugin content hashes reuse `~/.cache/superskill/scans/`. Local baselines live in `--scan-baseline-dir` (default `<home>/.superskill/scan-baselines/<plugin>.skillspector-baseline.yaml`); `--scan-update-baseline` refreshes that file and implies `--scan`. A shipped `<pluginRoot>/.skillspector-baseline.yaml` is applied only for trusted gobing-ai sources (bundled package, resolved `gobing-ai/*` GitHub snapshot with commit provenance, or the installed package root). Third-party shipped baselines are ignored.

| Input | Shape and precedence |
| ------- | ---------------------- |
| `<plugin>` | Required plugin name — a **bare segment** (`assertSafePathSegment`); never a URL/path |
| `--marketplace <locator>` | Marketplace locator (ADR-034). **Local-first disambiguation:** an existing local path is local; only a non-existent `^[\w.-]+/[\w.-]+$` is GitHub shorthand; `https://`/`git@` are always remote. Local probe: direct file (`.../marketplace.json`) → `<X>/marketplace.json` → `<X>/.claude-plugin/marketplace.json`. **Local-npm rung (ADR-034 amendment 2026-09-24):** a plain `owner/repo` shorthand first resolves from a globally installed bun/npm package (`@owner/repo`, then bare `<repo>` under `$BUN_INSTALL/install/global/node_modules`) that ships a marketplace manifest — served directly, no cache, no marker, no network; explicit GitHub URLs and ref/subdir forms always go remote. Remote content caches at `~/.cache/superskill/marketplaces/<owner>/<repo>/<ref>/`. Overrides configured plugin path and ambient discovery |
| `--marketplace-source <mode>` | **Deprecated** (ADR-034): warns to stderr, keeps behavior, removal planned. Prefer `--marketplace <locator>` |
| `--targets <list>` | Comma-separated target names or `all`. Overrides configured targets. The install-only `dsh` and `grok-bot` targets require explicit selection (ADR-036). |
| `--materialize <mode>` | `bridge` (default) \| `full` \| `plugin` — grok-bot only (ADR-036). `bridge` writes the canonical copy under `<sandRoot>/.superskill/grok-bot/skills/<id>/` plus a thin `workflows/<id>/SKILL.md` pointer; `full` writes everything under `workflows/<id>/`; `plugin` writes a Cursor-plugin bundle under `--plugin-dir` (task 0161, layout below). Other targets reject the flag; `plugin` without `--plugin-dir` (or the reverse) exits 2 before staging |
| `--plugin-dir <path>` | `--materialize plugin` only: the Cursor-plugin bundle root itself, resolved against the invocation directory (one plugin per directory). No Sand root is resolved or created and no registration handoff is written |
| `--bot-provides <requirement>` | Repeatable, grok-bot only (task 0162): declares a runtime requirement this Bot provides — `hooks`, `subagents`, `local-fs` or `cli:<name>`. Default is nothing provided. An invalid token, or the flag on any other target set, exits 2 before staging |
| `--bot-unmet <exclude\|degrade>` | grok-bot only (task 0162), default `exclude`: drop entries needing an unprovided runtime, or `degrade` — keep them with a description suffix and a body notice. Invalid value or a non-grok-bot target exits 2 |
| `--scan` | Opt-in SkillSpector scan of the plugin source before target writes. Default off; without it install behavior is unchanged |
| `--scan-llm` | Enable SkillSpector semantic mode. Sends plugin file contents to a model. Requires `--scan` |
| `--scan-policy <warn\|block>` | Default `warn`. `block` exits 3 on scanner failure, timeout, missing binary, or new findings at `--scan-fail-on` |
| `--scan-fail-on <critical\|high>` | Default `critical`. Counts only findings not suppressed by the active baseline |
| `--scan-timeout <seconds>` | Default `300`. Positive integer |
| `--scan-baseline-dir <path>` | Local reviewed baseline directory. Default `<home>/.superskill/scan-baselines` |
| `--scan-update-baseline` | Write/refresh the local baseline for this plugin, then scan. Implies `--scan` |
| `superskill.jsonc` | Project-local JSONC; supports line/block comments and trailing commas |
| `version` | Literal `1` |
| `plugins` | `{ name: string, path: string }[]`; matching path is used when `--marketplace` is absent |
| `targets` | `Target[]`; an empty array means all targets |
| `features` | Any of `skills`, `commands`, `subagents`, `hooks`, `mcp`; defaults to all five |

The `dsh` target merges the plugin's MCP servers into `~/.dsh/profiles/headless/cordis.patch.yml` as native `insert` operations. Each loader is matched by package name and `config.serverName`. A reinstall migrates older flat declarations for owned servers and preserves other entries. `--dry-run` prints the planned changes without writing the patch.

### Host CLI resolution + preflight (native targets)

`install.ts` `resolveHostCli` / `requireHostCli` / `runCheckedCommand`.

| Aspect | Behavior |
| --- | --- |
| Resolution order | `Bun.which` on the ambient `PATH`, then `~/.local/bin`, `~/.claude/local`, `~/.bun/bin`, `/usr/local/bin` (`HOME_DIR` when set). A candidate must be executable (mode `& 0o111`), matching `Bun.which`. The resolved **absolute path** is spawned, never the bare name — but only for a launch this process owns: an injected `ProcessExecutor` (recorder, container, remote runner) resolves the CLI in its own environment, so it gets the bare name |
| Why | Claude Code's native installer writes `~/.local/bin/claude` and does not edit `PATH`, so a bare `claude` spawn ENOENTs on a correctly installed host |
| Preflight | Before step 1 resolves the plugin, every requested native target (`claude`/`omp`/`grok`) whose installer was **not** injected through `InstallDependencies` is resolved. Since all three are in the default `TARGETS` expansion, a missing CLI **skips that target** with a stderr `Warning: skipping target '<t>': '<cli>' CLI not found …` — never a fatal error, so a box without omp still installs the skill writer targets. Only when *nothing* is installable does the run throw (`No installable targets: …`). The per-target dispatch is step 4 — after the skill writes — so a fatal late ENOENT used to leave a manifest-less half-install that `update` then reported as `legacy`. Two gates bypass the probe: `--dry-run` (nothing is spawned, so the plan keeps every target) and an injected `ProcessExecutor` (the caller's launch decides, not this machine's FS) |
| Skip accounting | A skipped target gets no writes (no skill-writer dispatch, no native installer, no magent, no plugin rules) and no receipt or provenance entry (`writeInstallProvenance` receives the installable subset). The closing line names them and does not count them: `Installed '<plugin>' to <n> target(s) (skipped: omp, grok).` `n` includes `grok-bot` when that install-only target was installed. The verbose Grok/skill writer dual-path warning is printed only when grok and a skill writer target are both in the installable set. A skip is always announced, never silent (design §6 exit #2) |
| Failure text | ``'<cli>' CLI not found: not on PATH and not in <dirs>. Install <cli>, add its directory to PATH, or install without it: --targets <list> (drop '<target>')`` |
| Spawn-failure text | A signal-less null exit code means the process never started (`ts-runtime` drops the execa `ENOENT` cause), so `runCheckedCommand` says `command not found or not executable (spawn failed before start) — check PATH`; a signaled exit says `signal <name>`, a plain failure `exit code <n>` |
| Coverage | `claude` and `omp` installers, `grok` install/list. `resolveGrokInstallPath` returns `undefined` (no spawn) when `grok` is absent — same owned-launch gate, so an injected executor still gets its `plugin list --json` call |

**Plugin rules** (`plugins/<plugin>/rules/*.md`, independent of `--magent`). Project mode: claude → `<root>/.claude/rules/`; antigravity-cli and antigravity-ide → `<root>/.agents/rules/`. Global mode is relative to the target's magent config directory, not that project-relative path joined onto it: claude → `~/.claude/rules/`; antigravity-cli and antigravity-ide → `~/.gemini/config/rules/`. Other targets have no modular rules directory and are skipped. A global reinstall removes a previous doubled copy (`~/.claude/.claude/rules/`, `~/.gemini/antigravity-cli/.agents/rules/`, `~/.gemini/config/.agents/rules/`) only when the file is a regular file whose basename is a rule this plugin is installing and whose bytes match the plugin source. A differing file, a non-file, or any other name is left in place with a one-line note. An emptied doubled directory is removed. The cc plugin ships no rules (ADR-046).

#### Main-agent destinations (ADR-046)

Every target receives one self-contained file (layers concatenated, never `@` imports). Project scope writes `<root>/CLAUDE.md` for claude and `<root>/AGENTS.md` for the rest. Global scope:

| Target | Global file | Condition |
| --- | --- | --- |
| claude | `~/.claude/CLAUDE.md` | |
| codex | `~/.codex/AGENTS.md` | |
| pi | `~/.pi/agent/AGENTS.md` | |
| omp | `~/.omp/agent/AGENTS.md` | |
| opencode | `~/.config/opencode/AGENTS.md` | |
| antigravity-cli, antigravity-ide | `~/.gemini/config/AGENTS.md` | |
| hermes | `~/.hermes/SOUL.md` | Skipped with a note when the file exists and is not an unmodified copy recorded in this plugin's hermes receipt |
| grok | `~/.grok/AGENTS.md` | Skipped with a note when claude is in the same run, or this plugin's claude receipt records an existing `~/.claude/CLAUDE.md` |

**Retirement.** Install and update remove a main-agent, layer or rule file that this plugin's receipt records and the run no longer writes, when its SHA-256 still equals the receipt. Edited files stay, with a note. A file another target's receipt still claims stays until that target is installed. Main-agent and layer files retire only when a persona is selected. `--dry-run` lists the removals; it now also runs the path-safety checks, so it fails where the real install would.

**Explicit-only skills.** Command wrappers carry `disable-model-invocation: true`. The skill writer filters frontmatter to the keys a target reads and re-adds `disable-model-invocation: true` in each generated `SKILL.md`; for `.agents/skills` (codex, pi) it also writes `agents/openai.yaml` with `policy.allow_implicit_invocation: false`, which is the form Codex reads. A source skill's own `agents/` sidecars are never copied for codex/pi.

**Native skill and command writer (task 0193, ADR-048).** `packages/core/src/skill-writer.ts` replaces the removed `rulesync.ts`. `planSkillWrites` computes every output file — skill files under `.agents/skills/` (codex/pi/antigravity project), `.opencode/skills/`, `.gemini/antigravity-cli/skills/` and `.gemini/config/skills/` (global), plus OpenCode commands under `.opencode/commands/` or `.config/opencode/commands/` — and `runSkillWriter` writes exactly that plan, so dry-run touches nothing. Frontmatter is filtered to the target's keys (`name`/`description`; plus `license`/`metadata` for OpenCode skills; `description` for commands) and re-serialised with `yaml`; sidecars are copied byte-for-byte and keep their exec bit. Byte parity with `rulesync@8.29.0` is pinned by `packages/core/tests/fixtures/skill-writer-golden.json`; binary files are copied verbatim (rulesync corrupted them) and executable bits are preserved as intended differences.

### Remote marketplace cache freshness (task 0145)

Mechanism and invariants: [03 §Plugin resolution](03_ARCHITECTURE.md#plugin-resolution). No new
flags — this surface is the cache marker DTO, the core probe helper, and the observable
resolver/update behavior.

**Precedence (ADR-034 amendment 2026-09-24):** a plain `owner/repo` locator first resolves from a
globally installed bun/npm package carrying a marketplace manifest — no cache, no marker, no
network; the cache/probe flow below runs only when no such package exists or the locator is an
explicit GitHub URL or ref/subdir form. `update` reconciles through the same local-first
resolution.

**Cache-freshness marker DTO** — `<cacheRoot>/.superskill-ref.json` (zod, `.passthrough()`; unknown
fields tolerated). Missing, unreadable, or schema-invalid files mean **absent marker** (legacy
caches keep the manifest-presence fallback); a well-formed marker whose identity disagrees with the
parsed locator is a **known identity mismatch**, never an offline fallback:

```ts
interface RemoteMarketplaceMarker {
    owner: string;          // locator identity; compared, never used as a filesystem destination
    repo: string;
    ref: string;
    subdir: string;         // normalized: trailing slashes stripped, absent = ''
    commitSha: string;      // 40-hex; immutable commit the snapshot was materialized from
    treeSha: string;        // 40-hex; tree SHA returned as receipt `resolvedRef`
    materializedAt: string; // ISO-8601; rewritten only on a completed materialization
}
```

**Core probe helper** (`packages/core/src/skills-ecosystem/fetch.ts`, re-exported from the core
barrel):

```ts
fetchRepoCommitSha(
    ownerRepo: string,
    ref?: string,
    getToken?: () => string | null,
    fetchFn: typeof fetch = fetch,
): Promise<string>
```

Observable contract: `GET https://api.github.com/repos/{ownerRepo}/commits/{encodedRef}` with
`Accept: application/vnd.github.sha`, `User-Agent: superskill-core`, and `Authorization: Bearer`
only when the getter yields a token; explicit `ref` tries only itself, `undefined` tries
HEAD → main → master continuing on 404 only; the whole sequence is bounded by one
`AbortSignal.timeout(10000)`; the body must be a trimmed 40-character hexadecimal SHA — non-success
HTTP, oversized bodies, and malformed SHAs reject with contextual errors.

**Observable install behavior** (`resolveRemoteMarketplace`): every remote resolution emits exactly
one commit probe before reuse. Warm hit (manifest + matching valid marker + equal `commitSha`) →
existing bytes returned unchanged (no writes, `resolvedRef` = marker `treeSha`). Otherwise the
probed commit materializes into sibling staging (tree/raw requests use the commit SHA), a readable
`marketplace.json` is required, the marker is written into staging, and promotion runs through
`FilesystemTransaction.replace` + `commit` with rollback — a failed promotion/rollback names both
failures and preserves the previous cache. Probe failure with a manifest-bearing, non-mismatched
cache → old bytes + one stderr warning (`could not verify freshness … using the cached copy`),
marker untouched, `resolvedRef` only from a valid marker; cold or known-mismatched → rejection
naming locator and cache path.

**Observable update behavior** (`apps/cli/src/commands/update.ts`): the run's `fetchFn` reaches the
remote marketplace resolver (`resolveMarketplaceUpstream` → `resolveRemoteMarketplace`) and the
apply path passes it as `executeInstall`'s dependencies argument. `--check` may refresh the
acquisition cache but never writes installed outputs or receipts; `--check --json` stdout remains
one parseable envelope; same-version drift is detected from the refreshed snapshot via the
existing hash compare (ADR-035).

### Update verb + provenance manifest

`superskill update` is the pull-model check/reconcile surface (ADR-035, task 0124).

| Input | Shape |
| --- | --- |
| `[name]` | Optional bare segment matching a plugin or a lock-tracked skill. Omitted → all known candidates (plugin-keyed manifests, configured plugins, bundled marketplace names) plus every skill in the scope lock. An explicit name must match exactly one kind — plugins and skills share one namespace, so a match on both or neither is a usage error naming the value and the scopes searched (task 0135 R2) |
| `--check` | Report only; never writes manifests or dest files. Exit 1 if any stale row and no unavailable row; `--help` states the 0/1/2 exit contract (0 nothing stale, 1 stale under `--check` or an apply failure, 2 an unavailable upstream) (task 0136 R17) |
| `--json` | With `--check` only: stdout is exactly one JSON envelope `{ scope, check, rows: UpdateRow[], summary, exitCode }` whose `exitCode` mirrors the process exit code; the cause of a failed lock read goes to stderr. Without `--check` it exits 1 as a usage error (the apply path writes progress to stdout) (task 0135 R4) |
| `--targets` / `--marketplace` | Same semantics as install; **plugins only** — skill rows ignore both. `--marketplace` overrides the recorded locator |
| `--no-global` | Selects the project scope for **both kinds**: project manifests plus `./skills-lock.json` (default reads user-level manifests plus `~/.agents/.skill-lock.json`) (task 0135 R4) |

Manifest path: `<scopeRoot>/.superskill/manifests/<target>/<plugin>/.superskill-manifest.json` (`scopeRoot` = `outputRoot`, else the resolved home (`resolveHomeDir()`: `HOME_DIR` when set, otherwise the OS home) for global / cwd for project). Schema v1 records plugin, target, channel (`bundled` \| `marketplace`), `upstreamVersion`, optional locator/tree SHA, `installedAt`, `superskillVersion`, two snapshots (`installed` + `upstream`) of per-file SHA-256 maps plus ADR-031 `canonicalHash`, and optional `installProfile: { features: MapFeature[], magent: string | null, prune: boolean }` (task 0175) recording the effective per-target selection (`magent: null` means no magent was selected, not unspecified). A receipt whose host install tree lives under the user home at project scope carries the optional `installedRoot: 'home'` field (native host targets `claude` / `omp` / `grok`, task 0140) instead of the `scopeRoot`-relative meaning: `installed.files` keys are then relative to the user home, and a receipt without the field keeps its existing meaning.

Install transaction journal (task 0174): `<scopeRoot>/.superskill/transactions/<runId>.json` (schema version 1) records `source`, `targets`, `roots` (`scopeRoot` and optional `homeRoot`), `plannedPaths` (rooted normalized paths, `priorHash`, `intendedHash`, `backupPath`), `nativeDispatches` (`attempted` \| `completed` \| `failed` \| `unknown` + observable receipt hashes), `phase` (`prepared` \| `applied` \| `committed` \| `recovery-required`), and optional `rollbackErrors`. Targets sharing local paths commit in one unit serialized by `<root>/.superskill/install.guard.mutation-lock`. Dry-run creates no journal, guard, or output files. Recovery validates the journal root and run identity, rooted destination paths and the transaction's own backup directory before any restore or removal. Backups and journal clean up only after `committed` is persisted. Failed or uncertain rollbacks retain backups and journal, and retries recover or reconcile known completed native effects while refusing automatic re-run on `unknown` native state.

| Result row | Meaning | Exit |
| --- | --- | --- |
| `up to date` | Version and (marketplace) upstream hash match; a disagreeing `marketplace.json`/`plugin.json` declaration appends `(note: marketplace.json declares <a>, plugin.json declares <b>)` — the compare keeps marketplace-first precedence (task 0136 R9) | 0 if all current/legacy |
| `stale: …` | Version or hash differs; one row per plugin (current upstream, no history). Equal installed/upstream versions are content drift: `content changed, version <v> unchanged (…)`; a bump keeps `<old> → <new>`. Text caps the changed-path list at 5 entries + `+N more` rendered as indented continuation lines under the row head (with `stale on: <targets>` and `note: …` following; the `--json` always carries every path); single-line rows (no changed paths) keep inline `[stale on: <targets>]` (task 0136 R8/R11/R12). `--check` text output ends with `Summary: <s> stale, <c> up to date[, <u> not checked][, <l> legacy][, <x> unavailable]` and `Run: superskill update` only when something is stale (task 0136 R10) | `--check` → 1 |
| `installed before manifest support - run \`superskill install <name>\` to adopt` | Known candidate, missing/corrupt/unsupported manifest; the row names the adopt command (task 0136 R15) | 0 (guidance) |
| `upstream unavailable (<locator>)`, `(<locator>): <reason>` or `<plugin>: unavailable: <reason>` (with indented `conflict:` / `local change:` / `missing:` lines) | Upstream lookup failure, unresolved three-way/unowned/shared-path conflict, or ambiguous legacy receipt without `installProfile`; never enqueues apply (tasks 0136 R21, 0175 R1–R3) | 2 (wins over 1) |
| `<plugin>: unchecked: <reason>` (with indented `local change:` / `missing:` lines when live owned files drifted) | Native host target (`claude`/`omp`/`grok`) where no safe planned emitted output can be obtained without invoking the external CLI; names the explicit reinstall command and never auto-applies (task 0175 R1) | 0 (exit-neutral) |
| `<skill>: stale: changed` (byte-identical with plugin stale rows) / `<skill>: unavailable: <reason>` / `<skill>: unchecked: <reason>` | Skill rows (task 0135 R1/R20) print under a `Skills:` group after `Plugins:`; unchecked stays exit-neutral; text drops the skill stale reason (the row and `--json` keep it) | same 0/1/2 contract |

Rows share the unified `UpdateRow` model (`packages/core/src/operations/update.ts`, tasks 0133/0175): `kind` (`plugin` \| `skill`), `name`, `status` (`stale` \| `current` \| `unchecked` \| `legacy` \| `unavailable`), plus optional `channel`, `target`, `installedVersion`/`upstreamVersion`, `changedPaths`, `localChangedPaths`, `missingPaths`, `conflictingPaths`, `staleTargets` (contributing stale targets on a merged stale row), `versionMismatch` (`marketplace` vs `pluginJson`), `locator`, and `reason`.

Plugin update safety and profile replay (task 0175): for local non-native targets, `update` plans emitted target bytes `N` under the target's recorded `installProfile` (replaying `features`, `magent`, and `prune`; legacy receipts without `installProfile` proceed only when choices are provably unambiguous and otherwise fail as `unavailable` with path-specific explicit-reinstall guidance) and runs a three-way B/L/N comparison against last installed hash `B` (under `installedRoot: 'home'` → `resolveHomeDir()`, else scope root) and live bytes `L`. `L = B` applies `N` (or removes owned paths when scheduled by `--prune`/scripts/Pi reconcile); `N = B` preserves `L` untouched and keeps `B` as the receipt baseline (never adopting local edits as pristine); `L = N` is a no-op; overlapping edits, missing-and-changed owned files, unowned collisions with differing bytes (including unowned rules with the same basename), unsafe symlink/special destinations, and diverged shared merge/config files with upstream config changes report `unavailable` with `conflictingPaths` and refuse apply. Local drift or missing owned files are reported even when upstream is unchanged (including bundled plugins, which still print upgrade guidance only on version mismatch). Actions group targets only when plugin, locator, scope, literal `installProfile`, source identity, and shared write plans are compatible; cross-target shared-path conflicts refuse affected writes. Differing writes to one shared path are compatible when the targets share one install action: the last target wins, as in `install` (Codex and Pi render `.agents/skills` invocations differently). Before mutating, `executeInstall` re-verifies the reviewed source identity (version, canonical upstream hash, and remote tree/commit SHAs) and live preimages under the 0174 mutation guard.

Bare `update` re-runs `executeInstall` for stale **marketplace** plugins (0123 refreshes the manifest), prints `To upgrade superskill and its bundled plugins, run: npm i -g @gobing-ai/superskill@latest` once for stale **bundled** plugins, and then applies stale skills via `updateSkills(precheck)` built from this run's `checkSkills` rows (the apply set is this run's stale rows only; `updateSkills` re-hashes each applied row in its no-op pre-check before reinstalling rather than reusing the check hash; a failed skill reinstall exits 1) (task 0135 R3). Each applied item prints `Updating <name>…` before its reinstall and a completed run ends with `Updated <n> of <m>.` counting successes over attempted items (stale plugins + stale skills); a failed skill reinstall is named on its own line without blocking the rest, and a thrown plugin reinstall failure still aborts the run with exit 1 (task 0137 R13). `--check` is read-only, and `--check --json` stdout stays the single envelope — no progress, count, or remedy lines (task 0137 R16).

`--report-only` (ADR-044, H24) is the MCP report mode: it requires `--check --json` and global scope (any other combination exits 1 with an `Error:` diagnostic on stderr). It always prints one complete JSON envelope and exits **0**, so the report's `exitCode` field (0/1/2) carries the domain outcome; the report never dispatches plugin or skill apply work. When the scope-level skills inventory is unavailable, the envelope adds `diagnostics: string[]` naming the lock path and reason (per-row diagnostics stay on their rows). Invalid flags, thrown operational failures and serialization failures exit 1 with stderr diagnostics; invocations without `--report-only` keep the ordinary 0/1/2 process exit contract and envelope shape.

Skills: `checkSkills` (skills-ecosystem, task 0134) produces read-only skill rows (`stale` \| `current` \| `unchecked` \| `unavailable`) from the skills locks; a source with no read-only hash (`git`/`gitlab`/`well-known`) is `unchecked`, never `current`, and `updateSkills(precheck)` consumes those rows without recomputing them or reclassifying unchecked/unavailable rows as up to date. Task 0135 maps those rows 1:1 onto `kind: 'skill'` update rows for the same scope: one exit contract across kinds (unavailable → 2, `--check` stale → 1, unchecked exit-neutral), and `UpdatedSkillItem.status` (`updated` \| `current` \| `unchecked` \| `unavailable` \| `failed`) drives renderers and aggregation — only `failed`/`unavailable` rows count as failures in `updateSkills` errors (unchecked rows are never named as failures).

Feature selection filters canonical mapper output. Native Claude/OMP/Grok installation rejects a
partial feature set because those host installers operate on the full plugin package.
Pi and Codex additionally receive native agent files at install time: Pi agents
at `~/.pi/agent/agents/<plugin>-<agent>.md` (YAML) and Codex agents at
`~/.codex/agents/<plugin>-<agent>.toml` (TOML). The Codex adapter reads a
platform-neutral `model-tier:` frontmatter field (`judgment` | `execution`,
default `execution`) and maps it to Codex per-agent `model` and
`model_reasoning_effort` keys via `CODEX_MODEL_TIERS` (ADR-033). Unknown tier
values throw at install time. The tier classification rubric lives at
`plugins/cc/skills/cc-agents/references/model-tiers.md`; the agent quality
rubric's `model-fit` dimension verifies the declared tier at authoring time.

For the `grok-bot` target the mapped staging `skills/` catalog (flat, one directory per skill with
`SKILL.md` YAML frontmatter `name`/`description`) is published as-is (ADR-036):

- **Sand root resolution** (host-global only, never creates alias roots): `SAND_DATA` env (absolute,
  existing or creatable) → existing `<home>/sand-data` → existing `<home>/agent-data` containing
  `workflows/` or `managed-skills/`. Set-but-blank `SAND_DATA` and dangling alias symlinks fail.
- **Dialect**: skill prose has `/skill:<id>` rewritten to `/<id>` (Grok Bot's `/cc-skill-add` runtime
  registers slash commands by skill name).
- **Ownership**: each emitted `workflows/<id>/` gets a `.superskill-origin.json` marker (schema v1,
  content hashes, `mode: bridge\|full`, `canonicalPath` for bridge). Reinstall/prune only touch
  marker-gated entries; unmarked or foreign-owned entries fail instead of being overwritten.
  Locally edited owned files or unowned extras that a replace/prune would destroy are a clear
  preflight conflict (no force/adopt flag in v1). An explicit bridge→full reinstall also removes
  the obsolete canonical tree for that workflow.
- **Emission**: all workflow/canonical writes and prunes run inside one `FilesystemTransaction`;
  the receipt write is part of the rollback scope, so an emission or receipt failure restores
  prior Bot files and reports rollback errors.
- **Runtime requirements** (task 0162): `parseBotSkillEntry` carries `requires` on the entry and an
  invalid token fails the install with `GrokBotPreflightError` naming the id and the token, before any
  write. `filterGrokBotEntries` then runs on the collected entry set — before planning, before the
  0161 plugin lint, and in every mode (bridge, full, plugin). An entry is unmet when any declared
  requirement is absent from `--bot-provides`; `--bot-unmet exclude` (default) drops it and
  `degrade` keeps it with ` [degraded on Grok Bot: needs <r1>, <r2>]` appended to the description and
  `> **Grok Bot:** degraded — expects <r1>, <r2>, not declared as provided on this Bot.` as the first
  body line. Every decision prints `grok-bot: excluded|degraded <id> (needs …)`, sorted by id, in
  dry-run too. Filtering to zero entries exits 1 naming the filter. The probe receipt is never read
  here: the operator declares what the Bot provides.
- **Receipt**: recorded at `<sandRoot>/.superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json`;
  the schema gains optional `grokBot: { materialize: 'bridge' \| 'full' \| 'plugin', provides?: string[], unmet?: 'exclude' \| 'degrade' }`
  (task 0162 fields are written only when non-default, so pre-0162 receipts stay valid). `superskill update`
  reinstalls with the recorded `provides`/`unmet`.
- **Summary**: `Installed '<plugin>' to <n> target(s)` counts `grok-bot` when it was requested and the emit succeeded.
- **Doctor**: omitting `--targets` lists installed plugins whose SkillSpector scan is missing, mismatched with any installed target’s upstream content hash, or has new CRITICAL/HIGH findings vs the baseline (ADR-049). Discovery covers HOME, CWD, and a resolved Grok Bot Sand root when one exists. Exit 0 when none of those rows exist, otherwise 1. `superskill doctor --targets grok-bot [--json]` remains a read-only health check of the
  Sand root + catalog (per-workflow marker/canonical/drift issues). `--report-only` (ADR-044, H24) requires `--targets grok-bot --json` and no `--receipt`; it prints one complete JSON report (the report's `available` field and `issues` carry the health outcome) and exits **0**, while invalid report flag combinations exit 1 with stderr diagnostics. Exit 0 healthy/creatable, 1
  broken, 2 usage. No Sand root resolving is `available` for first install. Other install targets
  have no grok-bot-style doctor (ADR-036). Passing `--targets` with anything other than `grok-bot` prints
  `Error: superskill doctor --targets only inspects the grok-bot target. Pass --targets grok-bot, or omit --targets to list SkillSpector scan health. Other install targets have no doctor.`
  and exits 2. Probe receipts (task 0160): the optional
  `--receipt <path>` flag points at a Bot-written probe receipt (default
  `<dataRoot>/.superskill/grok-bot/probe/receipt.json`, relative to the invocation dir); receipt
  state never affects `available` or exit codes, it is reported additively (schema version 1 below).

### Frontmatter contract: `requires:` (task 0162)

A skill, command or subagent may declare the runtime its instructions need. Hooks and magents
cannot. The token set is closed so annotations in consuming repos (cc 0163, spur 1291, kk 0342)
stay checkable:

| Aspect | Contract |
| ------- | --------- |
| Key | `requires`, optional |
| Value | YAML list of strings; a single string is accepted as a one-item list |
| Tokens | `hooks` (lifecycle hooks must fire), `subagents` (dispatches a subagent), `local-fs` (reads/writes the operator's project tree), `cli:<name>` (shells out to `<name>`, `^[a-z0-9][a-z0-9._-]*$`) |
| Normalization | duplicates collapse, order is sorted — two spellings of one set produce identical output |
| Validator | `superskill <skill\|command\|agent> validate` recognizes the key (no unknown-key warning) and raises one `error` finding per invalid token or non-string/non-list value |
| Mapper | the key is carried through unchanged for all three entity kinds |
| Non-Bot targets | no filtering, no rewriting: `requires` is handled exactly like any other pass-through frontmatter key |

Shared implementation: `parseRuntimeRequires` (`packages/core/src/operations/runtime-requires.ts`),
used by both the validator and the grok-bot path. The grok-bot target consumes it through
`BotSkillEntry.requires` and the pre-plan filter described below.

### Probe receipt (task 0160)

A Grok Bot following `cc-grok-bot-probe` writes one read-only receipt of eight host capabilities.
Doctor reads it, never probes a host itself (ADR-036 amendment 2026-11-04).

- File: `<dataRoot>/.superskill/grok-bot/probe/receipt.json` (schema version 1):
  `schemaVersion: 1`, `kind: superskill.grok-bot.probe`, `generatedAt` (ISO-8601 UTC),
  `capabilities[]` of `{id, status: observed\|absent\|unverified, value, evidence}` over the eight
  capability ids `host-os-arch, host-home, sand-env, sand-roots, skill-save, plugin-install,
  runtime-persistence, mcp-command`.
- Human lines (appended after the slash-registry section): `grok-bot: probe receipt: <state> — <path>`
  (with `(<generatedAt>, stale)` on stale and `— <problem>` on invalid), one
  `grok-bot: probe <id>: <status>` per reported entry, a `probe not reported` line when ids are
  missing, and a guidance line naming `<dataRoot>/workflows/cc-grok-bot-probe/SKILL.md`.
- States: `missing` (no path resolves / file absent), `invalid` (size > 64 KiB, non-JSON, schema
  mismatch, duplicate id, >200-char value, non-regular path), `stale` (`generatedAt` older than
  30 days), `valid`.

`superskill update` scans the Bot manifest as an extra candidate root when a Sand root resolves;
without one it warns on stderr and skips `grok-bot`. A stale Bot marketplace install is
reinstalled with the receipt's recorded `grokBot.materialize` mode (never silently switched); a
Bot receipt without the field skips the Bot reinstall and prints explicit reinstall guidance, and
a receipt recording `plugin` does the same with `--materialize plugin --plugin-dir <dir>` guidance
(`update` never guesses a bundle directory).

### Cursor plugin bundle (task 0161)

`--materialize plugin` is full-mode emission against the operator-chosen bundle root
(`workflowsDir = <pluginDir>/skills`), plus two owned metadata files, so a Grok Bot (or any
Cursor-compatible host) can install the catalog through its plugin route instead of the Sand
`workflows/` tree. No new command, no new dependency. That a Grok Bot host actually installs the
bundle through a plugin route stays **unverified** until a real-Bot probe receipt records
`plugin-install` as `observed` (ADR-036 amendment 2026-11-05); the bundle shape itself is test-verified.

```text
<pluginDir>/
  .cursor-plugin/plugin.json                       # name, description, version? — no other keys
  skills/<id>/SKILL.md                             # Bot dialect rewrite, for every staged entry
  skills/<id>/.superskill-origin.json              # marker: mode "plugin", canonicalPath null
  skills/<id>/<support files>
  mcp.json                                         # only when the mapper staged one
  .superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json
```

| Aspect | Behavior |
| --- | --- |
| Entry set | The same `collectBotSkillEntries` output bridge/full publish (commands/subagents already folded into `skills/`), so the three catalogs cannot drift. hooks/magents/scripts stay unsupported and are reported; `mcp.json` *is* emitted |
| `plugin.json` | `name` = plugin id, `description` = the plugin's `plugin.json` description else `superskill bundle of <plugin>`, `version` = upstream version only when semver. Stable key order, 2-space JSON, trailing newline |
| `mcp.json` | Byte copy of the staged mapper output with `${PLUGIN_ROOT}` rewritten to `${CURSOR_PLUGIN_ROOT}` (Cursor's documented root variable, https://cursor.com/docs/reference/plugins; whether a Grok Bot host expands it is **unverified** until a probe receipt records MCP support) |
| Ownership | Full-mode rules with `workflowsDir = <pluginDir>/skills`: unmarked skill dirs are foreign (skipped by prune, never overwritten), drifted owned dirs and unowned extras fail before writes, `--prune` removes only owned undrifted dirs |
| Foreign bundle | A pre-existing `.cursor-plugin/plugin.json` with no install manifest beneath the bundle root fails before any write |
| Rollback | Skills, `plugin.json`, `mcp.json` and the manifest share one `FilesystemTransaction`; any failure restores the prior bundle bytes |
| Budget | More than `GROK_BOT_PLUGIN_SKILL_CAP` (200) entries fails the install (exit 1) naming the count and the cap — a guard, not a current blocker (≈136 entities today) |
| Lint | Printed before any write (and in `--dry-run`) as `grok-bot: lint <error\|warning> <id>: <reason>`, sorted by id. Error: description over `GROK_BOT_DESCRIPTION_MAX_CHARS` (1024) or an id/plugin name violating `CURSOR_PLUGIN_NAME_RE` (exit 1, nothing written). Warning: description under `GROK_BOT_DESCRIPTION_MIN_CHARS` (40) — install proceeds |
| Flags | `--materialize plugin` requires `--plugin-dir <path>`; `--plugin-dir` requires `--materialize plugin`; either mistake exits 2 before staging |
| Echo | `grok-bot (dry-run): skill skills/<id> (plugin)` + one line per manifest file; real run ends with `grok-bot: <n> skills in Cursor plugin bundle at <pluginDir>` |

## Command surface

| Command family | Registered subcommands / signature | Detail |
| ---------------- | ------------------------------------ | -------- |
| `superskill agent` | `scaffold`, `validate`, `evaluate`, `refine`, `evolve` | [design-doc-phase2.md §2.1](design/design-doc-phase2.md#21-scaffold--generate-from-template), [§2.4](design/design-doc-phase2.md#24-refine--evaluate-then-fix) |
| `superskill skill` | `add <source>`, `list`, `remove\|rm <names...>`, `update [names...]`, `scaffold`, `validate`, `evaluate`, `refine`, `evolve`, `package <name>`, `migrate <sources...>` | Skills-ecosystem and authoring/distribution surface |
| `superskill command` | `scaffold`, `validate`, `evaluate`, `refine`, `evolve` | Slash-command authoring lifecycle |
| `superskill hook` | `validate`, `evaluate`, `refine`, `evolve`, `emit <name>`, `run <plugin> <hook-id>` | No scaffold; refine is suggest-only and evolve is analyze-only |
| `superskill magent` | `scaffold`, `validate`, `evaluate`, `refine`, `evolve` | Main-agent config authoring lifecycle |
| `superskill script` | `run <plugin> <script-id>`, `path <plugin> <rel>`, `verify <plugin>`, `convert <plugin> <rel>` | Registered runtime dispatch, installed-path resolution, shared-root stamp verification, and portable `.mjs` conversion |
| `superskill mcp` | `validate <source>`, `plan <source>`, `install <source>`, `uninstall <source>`, `list`, `verify <source>` | Offline MCP definition validation and target planning through `packages/core/src/mcp/definition.ts` + `packages/core/src/mcp/targets.ts` (MCP_TARGET_MATRIX, `planMcp`); ownership-aware entry writer `packages/core/src/mcp/writers.ts` (`spliceMcpEntry`) + `ownership.ts` (record at `<scopeRoot>/.superskill/mcp/ownership.json`, keyed by real config path plus name) + `install.ts` (`installMcpSource`/`uninstallMcpSource`/`listMcpOwned`); frozen `McpServerDefinition`/`McpPlanEntry` shapes and reason codes `ambiguous-transport`, `missing-transport`, `unsupported-transport`, `embedded-secret`, `unsupported-reference`, `ambiguous-source`, `invalid-name`, `no-verified-adapter`, `host-plugin-owned`, `unowned-entry`, `externally-edited`, `different-definition`, `stale-revision`, `unsafe-splice`, `inbound-endpoint`, `guided-only`, `account-dependent`, `requires-https`; planning-only hosted platforms `HOSTED_MCP_PLATFORMS = ['muse','rakazo']` accepted only by `mcp plan --targets` (`mcp install` refuses them with `guided-only`) with `McpGuidance { direction, steps, evidence: { source, checkedAt }, rationale }` on `guided`/`unsupported` entries (G6 tasks 0185, 0186, 0188) |

| Additional signature | Flags |
| ---------------------- | ------- |
| `superskill doctor` | omit `--targets` to list SkillSpector scan health for installed plugins (ADR-049); `--targets grok-bot` inspects the grok-bot Sand target; `--json`, `--receipt <path>` (Bot-written probe receipt; default `<dataRoot>/.superskill/grok-bot/probe/receipt.json`), `--report-only` (requires `--targets grok-bot --json` and default receipt; prints one complete JSON report and exits 0, negative report-flag misuse exits 1 on stderr) — otherwise exit 0 healthy/creatable, 1 broken/unavailable or scan issues, 2 usage. Usage error: `Error: superskill doctor --targets only inspects the grok-bot target. Pass --targets grok-bot, or omit --targets to list SkillSpector scan health. Other install targets have no doctor.` (ADR-036, task 0128; receipt, task 0160; scan listing ADR-049) |
| `skill package <name>` | `-o, --output <dir>`, `--include-companions` |
| `skill migrate <sources...>` | `--refine`, `--ingest <file>`, `-t, --target <agent>`, `--margin <n>` |
| `skill update [names...]` | `-g, --global`, `-y, --yes`, `--json`, `--check` (read-only; exit 0 current/unchecked, 1 stale, 2 unavailable) |
| `hook emit <name>` | `-t, --target <agent>`, `--global`, `--dry-run` |
| `hook run <plugin> <hook-id>` | `--profile <block\|deny>` |
| `magent evaluate <nameOrPath>` | `--target <agent>`, `--json`, `--save`, `--rubric <file>`, `--ingest <file>`, `--base-path <dir>` |
| `script path <plugin> <rel>` | `--json`, `--global`, `--project`; the global root is `resolveHomeDir()` (`HOME_DIR` when set, otherwise the OS home — the same home `superskill install` uses), and only a non-symlink regular file counts as a hit. `--json` adds `stamp: {upstreamVersion, resolvedRef?, installedAt} | null`, read from the root that supplied the file; `.superskill-stamp.json` is rejected as a usage error (exit 1) |
| `script verify <plugin>` | `--json`, `--global`, `--project` (mutually exclusive); exit 0 clean, 2 drift/`missing_root`/`missing_stamp`/`invalid_stamp`/`unreadable`, 1 usage error (`{error:'invalid_args', message}` on `--json`) |
| `script convert <plugin> <rel>` | `--out <path>`, `--dry-run`, `--json` |
| `mcp validate <source>` | `<source>` is a standalone JSON file or a plugin root (`mcp.json` wins over `mcp/mcp.json`; same-name differences reject `ambiguous-source`); `--json`; exit 0 valid, 2 rejected entry (stable reason code, rejected values never printed), 1 usage/source error |
| `mcp plan <source>` | `--targets <list>` (comma-separated install targets or hosted platform names, required), `--no-global` (project scope instead of user-level global), `--json`; one `McpPlanEntry` per server × target (`action` add\|update\|unchanged\|conflict\|guided\|bundle\|unsupported, `revision` SHA-256 of the live config or null, `guidance` on guided/unsupported entries); hosted rules: `muse` HTTPS → `guided: account-dependent`, stdio → `unsupported: requires-https`; `rakazo` HTTPS → `guided`, stdio → `guided` (operator must enable stdio and allow the command), `https://app.rakazo.com/api/mcp` → `unsupported: inbound-endpoint`; `grok-bot` → `bundle` only from a plugin source, standalone HTTPS → `guided`, standalone stdio → `unsupported`; offline — no writes, process launch or network. Each writable entry carries the decision a dry-run `mcp install` reaches on the live config and ownership record, with its reason; exit 0 valid, 2 rejected entry, 1 usage/source error |
| `mcp install <source>` | `--targets <list>` (required), `--no-global`, `--dry-run`, `--plan <file>` (a saved `mcp plan --json` result; any revision or resolved-path drift on a target that would be written reports `stale-revision`, writes nothing to that target, and exits 2), `--rollback` (restore pending MCP journals in the scope; mutually exclusive with `--plan`), `--json`; entry-level splice into each writable target's native config (codex/grok TOML, opencode JSONC, pi/antigravity/claude project JSON, dsh YAML patch); ownership decision order (absent → add; unowned live → `conflict: unowned-entry`; digest mismatch → `conflict: externally-edited`; same definition → `unchanged` + gains owner; different definition as sole owner → `update`, else `conflict: different-definition`); re-reads revision, temp file with original mode, rename, read-back, then writes ownership. A config that does not parse, or a path that resolves through a link, reports `unsafe-splice` and stays untouched; a failed write restores the previous entry and ownership. `grok-bot` from a standalone file reports the same guidance as `mcp plan`. A damaged ownership or journal file exits 1 with `{error:'invalid_state', message}` and names the file; `superskill install` uses the same writer, prints each rejected server's reason code on stderr and installs the rest, fails with the install unit rolled back when that writer throws, and exits 2 after completing the rest when a server conflicts; exit 0 ok, 2 rejected entry |
| `mcp uninstall <source>` | shares the `mcp install` option definitions (`--plan` and `--rollback` are registered on both verbs; either exits 1 with `invalid_args` on `uninstall`); recovers pending MCP journals first (`retry`), then removes the requester's ownership and the entry only when no owner remains. The requester is the plugin's manifest name for a plugin root, the owner `superskill install` also records, and the absolute path for a standalone file; exit 0 ok, 2 rejected entry or unresolved conflict |
| `mcp install --adopt` | Explicitly register matching external Codex and OpenCode servers. Requires existing entries and cannot be combined with rollback. Checks the native launch definition while leaving Codex tool policy and OpenCode `enabled: true` under user control. Reapply reports drift on changed launch settings. Uninstall drops the registration even after launch settings change and keeps the external entry. An identical reinstall also preserves host policy added to managed entries. Changes that would overwrite or remove customized managed entries still conflict. |
| MCP rendering per client | A server is written in the form its client reads (probe versions and rules: `packages/core/src/mcp/writers.ts:476`). Codex forwards legacy stdio `envVars` names via `env_vars`. Codex expands nothing, so `NAME: "${NAME}"` becomes `env_vars`, headers become `http_headers`/`env_http_headers` and a bearer reference `bearer_token_env_var`; OpenCode gets `{env:NAME}`; Grok gets a `headers` table. A field the client cannot carry (`mcpClientExpresses`, e.g. `${NAME}` in Codex or Pi args, `cwd` on Grok) reports `unsupported-reference` instead of writing an entry that fails at run time |
| MCP write journal & recovery | One `FilesystemTransaction` journal per config file under `<scopeRoot>/.superskill/transactions/` with source plugin `mcp:<source>` (plugin installs never claim them), plus a pending ownership intent at `<scopeRoot>/.superskill/mcp/pending.json` (owners, definition/rendered digests, format, container) written before the config mutation and removed after ownership commits; backups stay 0700 dir / 0600 files; `recoverMcpTransactions({ scopeRoot }, 'retry' \| 'rollback')` returns `{ target, path, outcome: converged\|restored\|conflict, reason?, instruction? }[]`; a conflict keeps the journal and prints a per-target recovery instruction; stdout exit 2 when any target is unresolved (G6 task 0189) |
| `mcp list` | `--no-global`, `--json`; lists owned servers for the scope (`server`, `path`, `owners`, digests, `verification`) without secrets; when targets share the file, `verification` is `ready` only if every owning target is, else the first non-ready one; exit 0 |
| `mcp verify <source>` | `--targets <list>` (required), `--no-global`, `--probe`, `--bearer-env <NAME>`, `--expect-tool <name>` (repeatable), `--call-tool <name>` (repeatable), `--observed <generated\|installed\|authenticated\|discovered\|action-verified>`, `--json`; read-back proves at most `installed` without `--probe`; the probe runs `initialize` → `notifications/initialized` → `tools/list` (paginated, 10 pages) → each operator-named `--call-tool` with `{}`, under `redirect: 'manual'` (same-origin redirects are followed at most 3 times, then `protocol-error`; cross-origin `Location` = `cross-origin-redirect`, nothing sent to the new origin). 401/403 is `auth-required` without a credential and `auth-failed` with one; a tool list that never ends is `response-too-large`; a later failure keeps the stage and tools already proven. Limits: 10 s total, 1 MiB per response, HTTPS except loopback; only tool NAMES are stored; exit 0 ok, 2 verification failure, 1 usage/source error |
| MCP verification receipt | `McpReceiptV1` at `<scopeRoot>/.superskill/mcp/receipts/<target>/<server>.json` (`schemaVersion: 1`, `server`, `source`, `target`, `scope`, `mode`, `current`, `history` (latest 20)); entries `{ stage, origin, at, expiresAt, reason?, tools? }`; `McpStage` = `generated \| installed \| authenticated \| discovered \| action-verified`; `origin` = `config-readback \| superskill-probe \| operator-observed`; readiness valid 24 h (`mcpExpiresAt`), ends at once on `auth-required`/`auth-failed` (current drops to `installed`), any other failure reason marks current failed; probe reason codes `auth-required`, `auth-failed`, `cross-origin-redirect`, `timeout`, `response-too-large`, `missing-tool`, `protocol-error`, `stdio-probe-unsupported`, `not-installed`; `mcp list` shows the receipt readiness and age (G6 task 0187) |

`agent|skill|command|hook|magent evaluate <nameOrPath>` share `--target <agent>`, `--json`, `--save`,
`--rubric <file>`, `--ingest <file>` (the scorer seam, G32). `skill evaluate` alone also registers
`--mcp-work-order` and `--project-root <root>` for the read-only MCP work-order mode (ADR-043, see
[the MCP tool manifest](#mcp-tool-manifest-plugins-cc-mcp-toolsyaml)). `magent evaluate` alone also registers
`--base-path <dir>` (task 0120): the directory relative markdown links resolve against, defaulting to
the evaluated file's own directory — plain evaluate credits a governance area satisfied by a link to
an existing file; override when the content is authored to live elsewhere (e.g. a scaffold template
scored as if already at a project root).

For `agent|skill|command|magent`, scaffold shares `--description`, `--target`, `--output`,
`--template`, `--tools`, and `--force`; refine shares `--target`, `--auto`, `--save`, and
`--dry-run`. `--dry-run` previews classified refine fixes and projected score delta without writing
files or creating backups.
Only `skill scaffold` exposes `--invocation-mode <user|model>`; the other scaffold families do not
accept it because their output contracts have no invocation-mode field.
`skill scaffold --target codex` writes `<output>/<name>/SKILL.md` and
`<output>/<name>/agents/openai.yaml` with `interface.display_name` and
`interface.short_description`. Other targets write only `SKILL.md`; `--force` replaces both Codex
files, while an existing companion blocks an unforced scaffold before `SKILL.md` is written.

`agent|command|magent|skill evolve` share the evolve surface from phase 2, including `--eval-gate`.
`skill evolve` alone also registers `--mcp-project-history` and `--project-root <root>` for the
read-only MCP project-history mode (see [H23 design](design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends)
and the project-history section below).
`--margin` must be a finite number in `[0, 1]`; invalid `--from` dates and unsafe proposal IDs are
rejected. A saved evaluation result carries its exact `evaluationId`, which the evolve transaction
uses as the proposal's `verify_id`. Proposal documents and `--propose-only --json` envelopes carry
an optional `base_hash` (64-char SHA-256 hex digest of source bytes); drafts without `base_hash`
are accepted only after establishing the current base and verifying all stored snippets are unique
and present (rejecting absent or ambiguous legacy snippets with a rebase requirement).
When `--eval-gate` is explicitly set on the evolve accept path, it runs the empirical behavior gate after
the form Δ-margin gate and before anchor/skeptic checks, and fails qualification with named missing
evidence (`evidence_status`: `missing_cases` | `missing_holdout`) if `cases.yaml` or holdout cases
are absent. Without `--eval-gate`, no replay backend is constructed and evolve behavior remains
unchanged.
`--prune` switches the accept path to ablation (non-inferiority) mode: the candidate must be strictly
smaller in bytes than the baseline, the form Δ-margin gate is skipped (form heuristics reward length),
deterministic (`exact`/`rule`) holdout pass→fail regressions veto immediately before rubric calls, and
the empirical gate accepts when candidate behavior ≥ baseline − `non_inferiority_margin` (`0`, never
widened by judge noise) with no confirmed rubric loss or `inconclusive` rubric evidence (stable ties
may pass). Without `--eval-gate` or without holdout cases it fails closed with `Prune gate failed`.

`magent evaluate` reports each body line that restates a mechanically enforceable rule as a
conciseness finding `L<n> enforceable_as=<lint|type|hook>: <line>` (fenced code ignored; the
`--no-verify` guardrail is never flagged). Each costs 5% of the conciseness score, capped at 30%. The
finding format is the handoff for a harness (e.g. spur) to turn the line into a rule or check.

The `cases.yaml` artifact shape is:

```yaml
version: 1
cases:
  - id: unique-case-id
    split: train | holdout
    prompt: "case prompt"
    reference_kind: exact | rule | rubric
    reference: "exact reference text"
```

For `reference_kind: rule`, `reference` is `{ checks: [{ op: contains | regex | equals | not_contains | tool_called, arg: string }] }`; `equals` enforces strict normalized equality (whereas `reference_kind: exact` retains normalized substring compatibility), and `tool_called` requires an observed `toolsCalled` array on `ReplayOutput` (text-only backends such as `TsAiRunnerBackend` where `toolsCalled` is `undefined` fail closed with `outcome: 'unsupported'` and `evidence_status: 'unsupported_trace'` before spending rubric judge budget).
For `reference_kind: rubric`, `reference` is `{ criterion: string, excellent?: string, poor?: string }`; the gate replays candidate and baseline outputs, judges them pairwise in both `candidate-first` and `baseline-first` orders through `@gobing-ai/ts-ai-runner` (both accounted in `judgeBudget.maxModelCalls` before dispatch), estimates a signed-margin noise floor from N judge replays (`>= 2` required to characterize disagreement), classifies order flips, tie/win disagreements, and within-noise preferences as `inconclusive`, and persists `empirical.{hard,holdout_n,train_n,noise_floor,rubric_delta,non_inferiority_margin,evidence_status,evidence_scope,missing_evidence,cases}` in the evaluation dimensions JSON (and returns per-case outcomes and rejected case IDs in `EvolveResult` even when rejected).
Without `--eval-gate`, no replay backend is constructed and evolve behavior remains unchanged. If `--eval-gate` is requested without `cases.yaml` or holdout cases, or if the configured model-call budget is exceeded during replay/judging, the empirical gate fails loud and restores the candidate file.

**Hook divergence (tasks 0061, 0066):** `hook` does NOT share the full surface above. Hooks are hand-authored in `hooks.json` (JSON, security-critical), so: (1) `hook scaffold` is removed — scaffold emits markdown, which is the wrong artifact type for JSON config; (2) `hook refine` is **suggest-only** — it registers only `--target`/`--dry-run` (no `--auto`/`--save`), and the engine forces the dry-run path so no fix is ever applied; (3) `hook evolve` is **analyze-only** (task 0056) — no `--history`/`--rollback`/`--confirm`. `hook evaluate` works normally; `hook validate` checks the `hooks.json` structure (event → matcher blocks → hooks) and reports each error by its path, such as `hooks.Stop[0].hooks[0].command`; an unknown event is a warning. A file that starts with frontmatter still gets the legacy markdown checks. `--strict` and `--target` add no checks for `hooks.json`. `ContentType` retains `'hook'` for all lifecycle operations; only scaffold/refine/evolve diverge.

Pi and Hermes hook emitters share owner-aware reconciliation: entries bearing the current plugin's
ownership marker are pruned across every event before desired hooks are added; unowned and
foreign-owned entries are retained. Empty desired hooks therefore remove stale owned entries.
A plugin that ships no `hooks.json` counts as empty on every target, Codex, Antigravity and OpenCode
included, so dropping the file removes the hooks an earlier install wrote. A shared hook file that names
no hook of such a plugin is neither parsed nor written.

Context hook sessions use `.session-<sha256-prefix>.json`, keyed by payload `session_id` or
`transcript_path`. Identity-free payloads reuse a session only when exactly one candidate exists.

## Plugin-level scripts directory

Executable logic a skill invokes at the user's install site lives in `plugins/<plugin>/scripts/<feature>/` (shared across the plugin's skills). NOT per-skill `scripts/` (reintroduces duplication); NOT `packages/*` (not part of the plugin install payload). Per ADR-023, delivery follows a **dual contract**:

- **Native marketplace installs** (Claude/OMP/Grok): full plugin tree ships in the cache, including `scripts/`.
- **Skill writer and Hermes targets**: install stages scripts to `~/.agents/scripts/<plugin>/<feature>/` (tree shape preserved; fail-closed if absent) and writes the reserved root stamp beside them (see [Shared script-root stamp](#shared-script-root-stamp-task-0149--implemented) below). Staging entrypoint: `stagePluginScripts` in `apps/cli/src/commands/install.ts`; native-class skip gate: `needsSharedScriptsRoot`.

**Invocation standard** for skill docs and other non-hook callers is the Entrypoint Contract v1 form `node "$(superskill script path <plugin> <feature>/<file>.mjs)" [args]` (portable Node `.js`/`.mjs` + POSIX `.sh`, no Bun-on-target; `script convert` emits `.mjs`). **Optional invocation** for engines the CLI deep-imports: `superskill script run <plugin> <id>` / `superskill hook run <plugin> <id>` (ADR-022, amended by ADR-024). Build-time conversion uses `superskill script convert <plugin> <relative.ts> [--out <path>]` to produce the portable `.mjs` twin consumed by installed targets (convert rejects sources whose bundle still references `Bun.*`, writing nothing). Convert also refuses a source/output collision — identical or normalized path, symlink alias, hard link, or the `.mjs`-to-itself default — exiting 1 with the source and output paths on stderr and writing nothing, including under `--dry-run` and `--json`. See the [plugin-scripts author guide](help/how_to_organize_scripts_for_plugin_development.md) for the dual contract.

| Surface | Path | Purpose |
| --------- | ------ | --------- |
| Guard engine | `plugins/cc/scripts/anti-hallucination/ah_guard.ts` | Pure `verifyAntiHallucinationProtocol(text, turnTools?)` — blocks iff the text makes an external claim that neither a text citation nor a verification tool in the current turn backs — plus direct-invocation `main()`. Mode seam: `resolveAhMode(raw)` / `evaluateResponse(text, mode, turnTools?, options?)` under `SUPERSKILL_AH_MODE` (exact lowercase `off|basic|shadow|standard|strict`; missing/empty/invalid → `basic`, invalid adds one stderr diagnostic that does not echo the value; `off` short-circuits before payload parsing/transcript reads; `shadow` emits the v1 verdict and attaches only an in-memory sanitized `comparison`; `standard`/`strict` decide via the local evidence evaluator and fall back to v1 when the 100 ms budget is exhausted). `resolveStopContext` prefers legacy `$ARGUMENTS`, then stdin: loop guard → nonblank Claude/Codex `last_assistant_message` → legacy `messages`/`last_message` → Claude `transcript_path` (whose tail also yields `turnTools` via `extractTurnToolNames` and paired same-turn successful `turnEvidence` via `extractTurnToolEvidence`). Basic/shadow blocks and budget fallback carry `BLOCK_REASON_V1` (`[anti-hallucination/v1]`); standard/strict evidence blocks carry `HOOK_FEEDBACK_TAG_V2` (`[anti-hallucination/v2]`) and a reason code; `block` emits `{}` or top-level `decision:"block"` + `reason`; `deny` retains the `AfterAgent` envelope. |
| Evidence evaluator | `plugins/cc/scripts/anti-hallucination/evidence.ts` | Claim-scoped deterministic evaluator (H25 0182): `classifyClaims`, `claimIdFor`, `evaluateEvidence(input, scope, deadline)`, `createEvidenceCache`. Frozen supported forms: matched test/receipt pass/fail counts or structured receipts (`0 exit` alone is not proof), matched `<tool> --version` output, matched CLI help output containing every claimed `--flag`, and exact quoted local/ADR source facts from a confined bounded reread. Everything else stays `insufficient` (`missing-proof` / `unsupported-shape`); rejected evidence uses `invalid-proof` / `stale-proof` / `budget`. Limits: 20 claims, 32 records, 64 KiB per source read, 24h mutable-fact freshness, process-local cache revalidated by digest/scope/version. |
| Spur verification adapter | `plugins/cc/scripts/anti-hallucination/spur-verification.ts` | Optional explicit `--verify-evidence` route (H25 0183), imported only by `validate_response.ts`: bounded JSON request (64 KiB cap, schemaVersion 1, validated `taskWbs`/`featureId`), shared 30s monotonic deadline, argv-only children (`shell:false`, `SUPERSKILL_AH_MODE=off`, minimal env, 64 KiB combined output cap, owned-tree kill), single 8 KiB redacted evidence file (0600, removed after call). Supports one read-only `spur task|feature show|check` status/check query with validated identifiers; semantic `decision run task-evidence-support` and strict research are skipped with structured capability skips when token bounds/read-only contract are not attested. Never spawns from Stop or ordinary text validation. |
| v2 replay harness | `scripts/ah-v2-replay.ts`, `scripts/ah-replay.ts --v2 <manifest> --out <report>` | Fixed labeled manifest replay (H25 0184): compares off/v1/basic/shadow/standard/strict over identical sanitized fixtures and frozen clock/scope; emits schemaVersion 1 report `{fixtureDigest,revision,toolVersions,provenance,frozenAt,sampleCounts,failures,modes[],explicit,promotion}` with confusion matrices, unsupported/fabricated recall, false-positive rate, p50/p95 latency, cache reuse, null tokens (`source:'unavailable'`), completions, capability skips and sanitized IDs/counters only. Promotion applies H25 thresholds; when any fails or data is unavailable it records reasons, keeps `defaultMode:'basic'` and `promotedMode:null`. Legacy positional invocation (`bun scripts/ah-replay.ts [root]`) and its output keys are unchanged. Fixtures: `scripts/tests/fixtures/ah-v2-replay/manifest.json`. |
| Validate adapter | `plugins/cc/scripts/anti-hallucination/validate_response.ts` | Thin wrapper: `RESPONSE_TEXT`/stdin → `evaluateResponse` → exit 0/1 (CLI semantics, **not** the hook block signal); follows `SUPERSKILL_AH_MODE`, keeping the empty-input reason and emitting an invalid-mode diagnostic on stderr only; `--verify-evidence` selects the explicit JSON-request route described in the Spur verification adapter row above |
| Shared logger | `plugins/cc/scripts/anti-hallucination/logger.ts` | Single shared copy (dedup'd from per-skill copies) |
| Stop-hook config | `plugins/cc/hooks/hooks.json` | `Stop` command hook → `superskill hook run cc anti-hallucination` (portable PATH command; the dispatcher `apps/cli/src/commands/hook-run.ts` routes to the guard engine). Declares `minCliVersion` so an older CLI cannot install a contract it does not implement. |
| Engine tests | `plugins/cc/scripts/anti-hallucination/tests/` | Guard, validate adapter and Pi native guard; counted in coverage gate |
| Pi native guard | `plugins/cc/scripts/anti-hallucination/pi-stop.ts:14` | Pi **0.99.1+**; installed through `extensions.pi`. `agent_before_settle` checks projected assistant text and paired same-turn tool results through the shared engine; failed verification appends a visible `custom_message` to existing drafts and requests `continue:true`, at most once per user input. Aborted/error outcomes and pending messages skip the guard. `session_start` and non-extension `input` reset the cap. Pi's declarative command hook remains excluded. |
| Layout gate | `packages/core/src/operations/validate.ts` (`checkPluginSkillLayout`) | `skill validate` errors (`field: _layout`) when a plugin skill (`plugins/<plugin>/skills/<name>/SKILL.md`) contains `scripts/` or `extensions/`. `--layout <plugin\|portable>` (`ValidateOptions.layoutPolicy`) selects the policy explicitly: default preserves path-based plugin detection; `portable` bypasses only the first-party prose-only `scripts/`/`extensions/` rule while keeping frontmatter, link-containment, and security checks; `plugin` enforces prose-only regardless of path. When `--target <t>` is passed, `skill validate` also reports unsupported `disable-model-invocation` preservation and unsupported/unverified `requires:` capabilities as warnings rather than silently assuming host support. |
| Stdin reader | `apps/cli/src/stdin.ts` | `readStdinNonBlocking(firstByteMs, idleMs)` — the payload channel for `script run` / `hook run`. See the stdin contract below. |

### Optional anti-hallucination v2 (mode surface — ADR-045)

The `SUPERSKILL_AH_MODE` environment contract, evidence shapes and optional external verification are specified in [the H25 design](design/anti-hallucination-v2.md). Shipped by 0181: mode resolution across the Stop hook, Pi settlement, direct validator, compiled `hook run`/`script run` adapters and the staged `validate_response.mjs` twin (exact lowercase `off|basic|shadow|standard|strict`; absent/empty/invalid → `basic`, invalid emits one stderr diagnostic). Manual host opt-in is the env var alone — no config file, no mandatory dependency. Shipped by 0182: local claim-scoped deterministic evaluation (`evidence.ts`) for `standard`/`strict`; `shadow` keeps v1 outward and computes only an in-memory sanitized comparison; paired Claude transcript tool results and normalized same-turn Pi tool calls/results are evidence candidates; other payloads stay text-only. Unsupported grammar or missing provenance falls back to `insufficient` (never inferred evidence). Shipped by 0183: the explicit `validate_response --verify-evidence` entrypoint accepts a bounded JSON request and may perform one read-only Spur task/feature query for exact recorded status/check claims; semantic decision and strict research routes skip with structured capability skips until Spur exposes per-call token bounds and a read-only contract (recorded gap: `spur@0.4.70`). Shipped by 0184: `scripts/ah-replay.ts --v2 <manifest> --out <report>` replays the frozen sanitized labeled manifest (`scripts/tests/fixtures/ah-v2-replay/manifest.json`) across off/v1/basic/shadow/standard/strict and emits a reproducible sanitized JSON report with measured recall/FPR/latency/reuse/completions and null-with-reason unavailable tokens; the measured gates fail (`v1-fixture-regression`, `false-positive-rate-regression`, tokens/provider evidence unavailable) so promotion stays ineligible and `basic` remains the default.

### Shared script-root stamp (task 0149 — implemented)

The filename `<scopeRoot>/.agents/scripts/<plugin>/.superskill-stamp.json` is **reserved**: it is install metadata, never script content. `script path` cannot resolve it in any normalized spelling, install rejects a source script that would occupy it (before the destructive plugin-dir replace), and neither the stamp nor the mapper-reported script count includes it.

Schema version 1 (written by `stagePluginScripts` in `apps/cli/src/commands/install.ts`; reader/writer/compare in `apps/cli/src/script-stamp.ts`):

| Field | Shape |
| --- | --- |
| `schemaVersion` | `1` |
| `plugin` | Plugin id, one path segment |
| `upstreamVersion` | Resolved plugin/marketplace version |
| `marketplaceLocator`, `resolvedRef` | Optional strings; same resolution metadata as the target receipts |
| `superskillVersion` | Installing CLI version |
| `installedAt` | ISO-8601 UTC; the install's single instant, shared with every target receipt of that install |
| `files` | Slash-normalized script path → lowercase SHA-256 hex of the staged bytes; sorted; never contains the stamp itself |

Written after the copy (atomic temp + rename), only when at least one regular file was staged: `--dry-run`, native-only target sets, and zero-script plugins leave the shared root unstamped. Per-target receipts under `.superskill/manifests/` still include the finished stamp — the stamp is an adjacent shared-root receipt, not a replacement for them.

`script verify <plugin>` selects **one** scripts root — project first by directory existence, else global; explicit `--project`/`--global` never falls back — reads that root's stamp, and compares it with a fresh regular-file snapshot excluding the stamp. Every result is `{plugin, source, status, added, removed, changed}` with `source` ∈ `project | global | null` and `status` ∈ `ok | drift | missing_root | missing_stamp | invalid_stamp | unreadable`; the arrays are sorted and empty unless a valid baseline was read. `unreadable` means the baseline is valid but a staged file could not be read (the snapshot is wrapped, so a filesystem failure is a verification outcome, never an escaping error) and adds `error: <filesystem message naming the file>`. Failure diagnostics name each differing path and give reinstall guidance; stdout keeps the JSON result in `--json` mode and stderr carries the diagnostics.

### Plugin hook scripts (`hook run`, ADR-039)

`hook run <plugin> <id>` runs, in order: a first-party compiled runner (`HOOK_RUNNERS`, only `cc/anti-hallucination`); else the plugin's own script; else a fail-open warning (exit 0, stderr names the id, the searched layout and the CLI version).

**Script resolution** (`resolveHookScript`, `apps/cli/src/commands/hook-run.ts`). The first regular file `hooks/<id>.ts|.mjs|.js`, then `scripts/hooks/<id>.ts|.mjs|.js`, under the first plugin root that has one. `<plugin>` and `<id>` must be single path segments. A root is skipped when a manifest in it (`plugin.json`, `.claude-plugin/plugin.json`) names a different plugin.

| # | Root | Source |
| --- | --- | --- |
| 1 | `$SUPERSKILL_PLUGIN_ROOT` | explicit override (dev checkout, tests) |
| 2 | `$CLAUDE_PLUGIN_ROOT` | Claude Code plugin hook env |
| 3 | `<$CLAUDE_CONFIG_DIR\|~/.claude>/plugins/cache/<mkt>/<plugin>/<version>/`, newest version first | Claude Code cache |
| 4 | `<project\|home>/.omp/plugins/cache/plugins/<plugin>___<mkt>___<version>/` | omp cache |
| 5 | `~/.grok/installed-plugins/<plugin>-<hash>/` (manifest must name `<plugin>`) | Grok |
| 6 | `<project\|home>/.agents/scripts/<plugin>/` — only its `hooks/` subdir | staged scripts root (codex/opencode/antigravity/hermes targets) |

Project = `CLAUDE_PROJECT_DIR`, else cwd. Home = `HOME_DIR`, else the OS home.

**Execution** (`runHookScript`). `bun <script>` runs in the host's cwd. superskill under Bun reuses its own executable; the standalone binary prefers `bun` on `PATH`, else re-enters itself with `BUN_BE_BUN=1`. Stdin carries the normalized payload. The env adds:

| Env var | Value |
| --- | --- |
| `SUPERSKILL_PLUGIN_ROOT` | the root the script resolved under |
| `SUPERSKILL_HOOK_ID` | `<id>` |
| `SUPERSKILL_HOOK_HOST` | `claude` \| `omp` \| `pi` \| `antigravity` \| `generic` (an inbound value wins; an Antigravity payload shape — `hookEventName` with `conversationId` or `toolCall` — is detected before `CLAUDE_PROJECT_DIR` wins; else `claude` when `CLAUDE_PROJECT_DIR` is set; generated omp modules set `omp`, generated Pi extensions set `pi`) |
| `SUPERSKILL_HOOK_EVENT` | canonical event (`PreToolUse`, `Stop`, …): payload `hook_event_name`, else the inbound value (generated omp modules set it) |
| `SUPERSKILL_HOOK_PROFILE` | `--profile` value (`block` default) |

Deadline: `SUPERSKILL_HOOK_TIMEOUT_MS` (positive integer), else the smallest `timeout` (s) the root's `hooks/hooks.json` or `hooks.json` declares for `superskill hook run <plugin> <id>`, minus 500 ms (floor 1 s), else 10 s.

Flattened installs copy the mapped canonical registry into `.agents/scripts/<plugin>/hooks/hooks.json` beside staged hook entrypoints. The script-root stamp and target receipt hash this metadata, so declared deadlines survive staging. Reinstall existing flattened targets to pick up the registry.

**Payload in** (`normalizeHookPayload`, `apps/cli/src/hook-host.ts`). A payload carrying `hook_event_name` or `tool_name` passes through. A Pi/omp event becomes `{hook_event_name, tool_name, tool_input, tool_response?, session_id?, cwd, host_event}`. An Antigravity payload (`hookEventName`, `conversationId`, `toolCall`) becomes the same canonical shape through the tool table (`run_command`→`Bash`, `read_file`/`view_file`→`Read`, `write_file`/`write_to_file`→`Write`, `edit_file`/`replace_file_content`→`Edit`): `hookEventName`→`hook_event_name`, `toolCall.name`→`tool_name`, `toolCall.args`→`tool_input` (`CommandLine`→`command`, `AbsolutePath`/`Path`→`file_path`, `TargetFile`/`Path`+`CodeContent`/`Content`→`file_path`+`content`, `TargetContent`/`Target`+`ReplacementContent`/`Replacement`→`old_string`+`new_string`), `transcriptPath`→`transcript_path`, `conversationId`→`session_id`, `continuationActive`→`stop_hook_active`, and the payload's own `cwd`. Tools map `read/write/edit/bash/grep/find|glob` → `Read/Write/Edit/Bash/Grep/Glob`, `path` → `file_path`, `edits[].oldText/newText` → `old_string/new_string`, and `content` text parts → `tool_response.content`. Events map `tool_call/tool_result/agent_end/session_start/session_shutdown/session_before_compact/input` → `PreToolUse/PostToolUse/Stop/SessionStart/SessionEnd/PreCompact/UserPromptSubmit`; a Pi `input` event's `text` becomes `prompt`, and a boolean `stop_hook_active` (set by the generated Pi Stop module) is carried through.

**Result out.** Script exit 0 with stdout `{"decision":"allow"|"deny"|"ask"|"block","reason"?}` (`deny` ≡ `block`) is rendered by `translateHookResult`:

| Event | `deny`/`block` | `ask` | `allow` / no output |
| --- | --- | --- | --- |
| `PreToolUse`, host `claude` | `permissionDecision:"deny"` JSON + reason, exit 0 | `permissionDecision:"ask"` JSON, exit 0 | nothing, exit 0 |
| `PreToolUse`, host `antigravity` | `{"decision":"deny","reason"}` on stdout, exit 0 | `{"decision":"ask","reason"}` on stdout, exit 0 | nothing, exit 0 |
| `Stop`, host `antigravity` | `{"decision":"continue","reason"}` on stdout, exit 0 | as allow | nothing, exit 0 |
| `PostToolUse` and other events, host `antigravity` | cannot block on agy — nothing, exit 0 | as allow | nothing, exit 0 |
| `PreToolUse`, other hosts | exit 2, reason on stderr | exit 2, reason on stderr (cannot confirm; fails closed) | nothing, exit 0 |
| `Stop`/`SubagentStop`/`UserPromptSubmit`/`PostToolUse`, host `claude`/`generic` | `{"decision":"block","reason"}` (`"deny"` under `--profile deny`, except `PostToolUse`), exit 0 | as allow | nothing, exit 0 |
| same events, host `omp`; any other or unknown event (non-Pi) | exit 2, reason on stderr | as allow | nothing, exit 0 |
| any event, host `pi` | `{"decision":"deny","reason"}` on stdout, exit 0 | `PreToolUse`: `{"decision":"ask","reason"}`, exit 0; else as allow | nothing, exit 0 |

An `ask` is a confirmation request. Only Claude Code, Pi and Antigravity (whose `{"decision":"ask","reason"}` the client honors) can show one. On every other host an unconfirmable ask is rendered as a deny carrying the reason, so a safety guard cannot silently pass. Antigravity blocks only on exit 0 with a decision JSON on stdout — a non-zero exit counts as a failed hook and the call proceeds — so the adapter never uses exit 2 for agy. Hook errors, timeouts and missing scripts still fail open (ADR-020).

Other script outcomes:

| Script outcome | `hook run` result |
| --- | --- |
| exit 0, Claude-native JSON (`hookSpecificOutput…`) | host `claude`: verbatim, except a bare PreToolUse `permissionDecision:"allow"` (no `updatedInput`), which is dropped because it would auto-approve the call. Host `pi`: a PreToolUse `permissionDecision` is read as the neutral result (`neutralFromClaudePreToolUse`) and rendered as above, so a legacy `ask` still reaches the confirm. Host `antigravity`: a PreToolUse `permissionDecision` becomes `{"decision":"deny|ask","reason"}` at exit 0 (`preToolUseByExitCode`), allow → nothing. Elsewhere a PreToolUse `permissionDecision` becomes deny/ask → exit 2 + reason (`permissionDecisionReason`, else `systemMessage`), allow → nothing |
| exit 0, any other stdout | forwarded (trailing newlines trimmed) |
| exit 2 | stdout, stderr and exit 2 forwarded. Host `antigravity` ignores exit codes, so the block becomes its decision JSON at exit 0 with the script's stderr as the reason (PreToolUse `deny`, Stop `continue`) |
| spawn failure, deadline hit (child `SIGKILL`ed), any other exit status | exit 0, no stdout, stderr `superskill hook run <plugin> <id>: <cause>; failing open (exit 0).` then the script's stderr (≤ 2000 chars) |

The script's own stderr is always forwarded after any adapter stderr.

**OpenCode 2.x native adapter (`apps/cli/src/opencode-hooks.ts`, template `templates/opencode-hook-module.txt`; task 0191).** Verified against `opencode@2.0.32` (`OPENCODE_NATIVE_HOOK_EVENTS` in `apps/cli/src/opencode-hooks.ts`, `apps/cli/tests/opencode-hook-live.test.ts`). OpenCode 2.x rejects rulesync's shared `rulesync-hooks.js` ("Plugin must export a default definition with an id and an effect or setup function") and one shared file also meant each plugin's install replaced the previous plugin's hooks. `superskill install --targets opencode` (and `hook emit --target opencode`) now writes one generated module per declared hook, `superskill-<plugin>-<hook>.js` (repeats get `-2`, `-3`), into `~/.config/opencode/plugins/` (global) or `<project>/.opencode/plugins/` (project). Each module default-exports `{ id, setup(ctx) }`: PreToolUse → `ctx.tool.hook('execute.before', …)` (a hook denial throws with the guard's reason and fails the tool call), PostToolUse → `ctx.tool.hook('execute.after', …)` (observe-only), with OpenCode tool names/inputs mapped to the canonical payload (`shell`→`Bash`, `read`/`write` `path`→`file_path`, `edit` `oldString`/`newString`/`replaceAll`→`old_string`/`new_string`/`replace_all`; `SUPERSKILL_HOOK_HOST=generic`, cwd = `ctx.location.directory`). Lifecycle hooks read the `ctx.event.subscribe()` stream: SessionStart → `session.created` (or the session's first `session.inbox.enqueued`, since plugins load lazily and can miss the first `session.created`; once per session), UserPromptSubmit → `session.inbox.enqueued`, Stop → `session.execution.succeeded`, SessionEnd → `location.shutdown`. They are observe-only, so a Stop hook runs but cannot continue the agent. The stream is server-wide: events of other projects and of subagent sessions are ignored. Lifecycle commands run detached because `opencode run` sends SIGTERM to its children when the turn ends. PreCompact and Notification have no OpenCode event and are reported as skipped during install. Ownership: each module carries the superskill banner and `// Plugin: <plugin>`; a reinstall removes only that plugin's modules and a hook dropped from the plugin is deleted on disk. Legacy `rulesync-hooks.js` is removed when it carries rulesync's generated marker (other plugins named in it are reported for reinstall); a hand-edited copy is kept and reported. Install planning/receipts, `update`, `hook emit` and Hermes-only installs use the new paths (Hermes writes no OpenCode hook files). Known limit: `execute` runs model-written code and whether other tools it reaches pass through the hook is unverified.

**Codex and Antigravity hook ownership merge (`apps/cli/src/hooks.ts`; task 0192).** Installing a plugin writes only that plugin's hooks and keeps user entries, other plugins' entries and unknown top-level keys. Codex keeps `.codex/hooks.json` (`{ hooks: { Event: [{ matcher, hooks }] } }`), owned by the entry command `superskill hook run <plugin> …`; the events are the Codex set: PreToolUse, PostToolUse, SessionStart, UserPromptSubmit, Stop, PreCompact. Antigravity keeps `.agents/hooks.json` (project) / `.gemini/config/hooks.json` (global) as named groups (`{ "<group>": { Event: […] } }`), owned by the group key `superskill-<plugin>`; PreToolUse/PostToolUse are matcher groups, SessionStart/Stop are flat handler lists, and the plugin's commands are pruned from the legacy `rulesync` group (deleted once empty). Antigravity matchers expand through the tool table (`Bash`→`run_command`, `Read`→`view_file|read_file`, `Write`→`write_to_file|write_file`, `Edit`→`replace_file_content|edit_file`); an alternative with no row (e.g. `Grep`) is dropped and reported, and a hook with no surviving alternative is skipped — never match-all. `cc/anti-hallucination` is no longer emitted on Antigravity (no transcript payload for it); it and any event agy does not offer (UserPromptSubmit, SessionEnd, PreCompact, Notification) are reported as skipped. A plugin's entries keep their position, an Antigravity group keeps its `enabled` switch, and an install that changes nothing leaves the file byte-identical (no Codex trust notice). An existing hook file that is unreadable, or has an unexpected shape in a part the merge edits (Codex `hooks`; the Antigravity `superskill-<plugin>` and `rulesync` groups), is left byte-identical and the install fails naming the target and path (Hermes shares this rule). Codex and Antigravity hooks no longer call rulesync and install never writes `.codex/config.toml`; a Codex install that adds or changes hooks prints that Codex runs them only after the user trusts them (superskill never writes trust state). `hook emit` applies the same per-target policy as install.

**Pi native adapter (`apps/cli/src/pi-hooks.ts`, template `templates/pi-hook-extension.txt`).** Pi has no declarative hooks, so `superskill install --targets pi` (and `hook emit --target pi`) turns each command hook of the plugin's `hooks.json` into one generated extension module, `superskill-<plugin>-<hook>.ts`, in Pi's auto-discovered extensions dir: `~/.pi/agent/extensions/` (global) or `<project>/.pi/extensions/` (project; Pi loads it only once the project is trusted). Repeated stems get `-2`, `-3`, … in canonical order. The `@vahor/pi-hooks` shim is no longer used or required. A plugin that declares its own Pi extensions (`plugin.json` `extensions.pi`, source file present) installs those bundled files under `<root>/.pi/agent/plugins/<plugin>/`, registers `plugins/<plugin>` in `<root>/.pi/agent/settings.json` `packages`, and gets no generated modules. Reinstall reconciles that package: extension files listed in a package.json this installer wrote (`name` equals the plugin and `pi.extensions` is a string array) and no longer provided are removed; the `packages` directory entry is removed when the plugin provides none. Other `packages` entries and files not listed there are left alone. Declared extensions also prune this plugin's generated modules and legacy shim entries so a hook does not run twice. A declared path whose source file is missing is not provided.

Each module subscribes `pi.on(<event>)`, runs the hook command through the shell (as every host does) with the Pi event as JSON on stdin (plus `sessionId` from `ctx.sessionManager.getSessionId()`), `cwd = ctx.cwd`, and `SUPERSKILL_HOOK_HOST=pi`, `SUPERSKILL_HOOK_EVENT=<canonical event>`. For `superskill hook run`, the host `pi` row above means the module receives the script's decision itself as JSON. It also understands a Claude-style PreToolUse `permissionDecision` and exit 2 + stderr, so non-superskill commands work too. The module's deadline is the hook's `timeout` (s), else 60 s; it kills the command's process group on expiry. A spawn failure, a timeout, any exit other than 0/2, or unparseable output allows (fail open).

| Canonical event | Pi event | `deny`/`block` | `ask` |
| --- | --- | --- | --- |
| `PreToolUse` | `tool_call` | `{block: true, reason}` | `ctx.ui.confirm(title, reason)`: confirmed → allow, declined → `{block: true, reason: "Declined by user: …"}`; `ctx.hasUI` false (print/JSON mode) → block, reason says no UI was available |
| `PostToolUse` | `tool_result` | the tool already ran: `[<plugin>/<hook>] <reason>` is appended to the result `content` the model sees; the tool's `structuredContent` (Pi 1.x, e.g. `bash`) is returned unchanged so the replacement does not drop it | allow |
| `Stop` | `agent_end` | continuation: `pi.sendMessage({customType: "superskill-hook", content: reason, display: true}, {deliverAs: "followUp", triggerTurn: true})`; Pi runs another turn with the reason, and the next `agent_end` payload carries `stop_hook_active: true` (the loop guard Claude Code provides) | allow |
| `UserPromptSubmit` (legacy alias: `beforeSubmitPrompt`) | `input` (skips `source: "extension"`, i.e. the continuation itself) | `{action: "handled"}` (prompt dropped) + `ctx.ui.notify(reason)` | allow |
| `SessionStart` / `SessionEnd` / `PreCompact` | `session_start` / `session_shutdown` / `session_before_compact` | not vetoable (as on Claude Code): `ctx.ui.notify(reason, "warning")` when a UI exists | allow |

Matchers apply to `tool_call`/`tool_result`, as a case-insensitive regex tested against the Pi tool name and its canonical name (`find` ↔ `Glob`, `bash` ↔ `Bash`, …). Ownership: each module carries the superskill banner and `// Plugin: <plugin>`; a reinstall deletes that plugin's modules first and prunes its entries from the legacy shim config (`~/.pi/agent/hooks.json` / `.pi/hooks.json`) so no hook runs twice. User and other plugins' entries stay. Install receipts list the modules.

Degraded by design, against Pi's extension API (`@earendil-works/pi-coding-agent@1.2.0`, `dist/core/extensions/types.d.ts`; same surface on `@earendil-works/pi-coding-agent@0.85.1`): `ask` with no UI blocks, since there is no one to confirm; `SubagentStop`, `Notification` and other Claude-only events have no Pi equivalent and are skipped; a hook cannot rewrite tool input (`updatedInput`) or inject `additionalContext` through this adapter. Verified end-to-end on `@earendil-works/pi-coding-agent@1.2.0` (and re-checked on `@earendil-works/pi-coding-agent@0.85.1`) in RPC mode (confirm answered over the extension UI protocol) and print mode, with a scripted OpenAI-compatible model: deny, ask confirmed / declined / no-UI block, PostToolUse annotation, UserPromptSubmit drop and Stop continuation with `stop_hook_active`.

### Stdin payload contract (`script run` / `hook run`)

Hook and script runners receive their payload on fd 0 from the spawning host. `readStdinNonBlocking`
(`apps/cli/src/stdin.ts`) reads it through stream events under a bounded budget, because a plain
`readFileSync(0)` blocks forever when a host opens the pipe but never writes and never closes it —
observed with Antigravity, and it hangs the agent mid-run.

| Condition | Result |
| ----------- | -------- |
| Interactive TTY | `undefined` — nothing was piped (manual invocation) |
| Data arrives, then `end` | full payload |
| Data streamed in several writes | full payload — the budget is re-armed per chunk, so a multi-write payload is **never** truncated |
| No byte within `firstByteMs` | `undefined` — bounded give-up, so a silent host cannot hang the process |
| Whitespace-only input | `undefined` |
| Stream error | `undefined` |

The budget is an **idle** timeout, never a deadline on the whole read. This is a correctness
requirement, not a tuning choice: every runner fails open on an unparseable payload
(plugin hook scripts behind `hook run`, `runStopGuard`), so a truncated read silently converts a guard `deny` into an
`allow`. Default `250` ms, overridable with **`SUPERSKILL_STDIN_TIMEOUT_MS`** (positive integer;
invalid values fall back to the default).

Residual, by design: a host whose *first* byte arrives later than `firstByteMs` has its payload
dropped and the runner fails open. Real hosts write at spawn and the payload is already buffered by
the time the runtime boots, so the budget is generous in practice — raise
`SUPERSKILL_STDIN_TIMEOUT_MS` for a host that genuinely writes late. `plugins/cc/scripts/anti-hallucination/ah_guard.ts`
carries a deliberate duplicate (`readPipedStdin`) for its staged direct-invocation path, which may
not import from `apps/cli`; keep the two in sync. The duplicate resolves `''` where this reader
resolves `undefined` — the Stop guard separates "no payload" from "no content" by the empty string
— and it honors the same `SUPERSKILL_STDIN_TIMEOUT_MS` default. Its transcript read is separately
bounded: `readTranscriptForStop` refuses a non-regular file (a directory, fifo or device) and reads
only the last `1 MiB` (`1048576` bytes) of a larger transcript, cut back to a whole line.

Skill folders are prose-only: `plugins/cc/skills/anti-hallucination/` holds `SKILL.md`, `references/*.md`, `agents/openai.yaml`, `metadata.openclaw` — no `.ts` runtime.

Historical Phase 4 proposal (amended by ADR-045): cross-agent enforcement re-developed as `spur workflow run anti-hallucination.yaml --vars '{"agent":"codex"}'`, replacing the 6 former per-agent launcher scripts. Blocked on Spur-side data-threading gap (see ADR-015).

## Skills-ecosystem module surface (`packages/core/src/skills-ecosystem/`)

Ports of vercel-labs/skills (MIT) for `npx skills` interop (feature B, tasks 0098/0099). All modules re-exported from `packages/core/src/index.ts`; the ecosystem `parseFrontmatter` is exported as `parseSkillMdFrontmatter` to avoid the ambiguous-`export *` collision with `content/frontmatter`.

| Module | Surface | Purpose |
| -------- | --------- | --------- |
| `source-parser.ts` | `parseSource`, `getOwnerRepo`, `sanitizeSubpath`, `isSubpathSafe`, `ParsedSource` | Full source grammar: `owner/repo[/subpath][@skill][#ref]`, `github:`/`gitlab:` prefixes, `/tree/` + `/-/tree/` URLs, git@/ssh/http(s), local paths, `SOURCE_ALIASES`, `..` rejection |
| `github-host.ts` | `getGitHubHost`, `isGitHubHost` | GHE host resolution; **`GH_HOST`** read per-call, never at module load |
| `sanitize.ts` | `sanitizeName`, `stripTerminalEscapes`, `sanitizeMetadata` | CWE-150 terminal-escape stripping; control bytes built via `String.fromCharCode` (no lint suppression) |
| `frontmatter.ts` | `parseFrontmatter` (as `parseSkillMdFrontmatter`), `parseSkillFrontmatter` | YAML-only SKILL.md frontmatter (no `---js` engine); name+description required strings |
| `agents.ts` | `TARGET_TIERS`, `TARGET_AGENTS`, `getTargetAgentConfig`, `detectInstalledTargetAgents`, `InstallTier` | 9-target registry with install tiers (`direct`/`symlink`/`translate`); env overrides **`CODEX_HOME`**, **`CLAUDE_CONFIG_DIR`**, **`HERMES_HOME`**, **`GROK_HOME`**, **`XDG_CONFIG_HOME`**; per-agent dirs vendor-faithful (interop data, not superskill's landing paths) |
| `locks.ts` | lock read/writers + `isCanonicalSkillPath`, `computeCanonicalSkillFolderHash`, `computeStructuredContentHash`, `computeContentHash` | Dual lock schemas below; version-mismatch preservation (never auto-wipe); atomic same-parent lock replacement; canonical-only, length-framed hash invariant |
| `fetch.ts` | `tryBlobInstall`, `fetchRepoTree`, `findSkillMdPaths`, `getSkillFolderHashFromTree`, `cloneRepo`, `cleanupTempDir`, `getGitHubToken`, `ghAuthTokenFromCli`, `spawnGit`/`spawnGh` (DI seams) | GitHub Trees/Blob fast path (clone-free, tree-SHA folder hash) + hardened `git clone --depth 1` fallback into mkdtemp (protocol allowlist `https:http:ssh:git:file`, `ext::` rejected, `GIT_TERMINAL_PROMPT=0`, LFS smudge off, 300 s timeout, https→gh→ssh auth fallback). Token resolution: **`GITHUB_TOKEN`**/**`GH_TOKEN`** env first, lazy `gh auth token` only after a 403/429 + `X-RateLimit-Remaining: 0` rate-limit. **`SKILLS_DOWNLOAD_URL`** overrides the skills.sh download base per call |
| `discovery.ts` | `discoverSkills`, `parseSkillMd`, `filterSkills`, `getSkillDisplayName`, `AGENT_PROJECT_SKILL_DIRS`, `SKIP_DIRS`, `isSubpathSafe` (re-export) | SKILL.md scan: searchPath, priority dirs (root, `skills/`, `.curated`/`.experimental`/`.system`, 26 agent dirs), catalog one-extra-level layout, depth-5 recursive fallback skipping `node_modules`/`.git`/`dist`/`build`/`__pycache__`; `metadata.internal` hidden unless **`INSTALL_INTERNAL_SKILLS=1`**; subpath safety enforced |
| `installer.ts` | `FilesystemTransaction`, `assertSafeRootedPath`, `readTransactionJournal`, `listTransactionJournals`, `recoverPendingTransactions`, `installTransactionsDir`, `transactionJournalPath`, `installSkillCanonical`, `sanitizeName`, `isPathSafe`, `pathsOverlap`, `getCanonicalSkillsDir`, `createSymlink`, `copyDir`, `writeBlobSkill` | Canonical copy to `<cwd\|~>/.agents/skills/<sanitizeName(name)>`; same-parent reversible replacement/removal plus optional durable preimage/recovery journal under `<scope>/.superskill/transactions/<runId>.json` (`prepared`→`applied`→`committed`/`recovery-required`); rooted path normalization refusing symlink/special-file escapes; relative symlinks (win32 `junction`) with copy fallback; `isPathSafe` on every checked write target; `pathsOverlap` refusal (never install onto/inside the source) |
| `emit.ts` | `emitSkillForTargets`, `removeSkillFromTargets`, `resolveSkillsToRemove`, `EmitOptions` | Three-tier per-target emission: direct (canonical only), symlink from the agent's native skills dir, translated copy re-driving the install pipeline's primitives (`translateSlashCommands` → `rewriteSkillReferences` with the skill name as plugin prefix). Removal sweeps all tiers; lock-key-wins name resolution via `lockKeys` (exact key returned for lock removal). `EmitOptions.name` overrides the canonical dir name; optional `transaction` retains reversible mutations for the calling operation |
| `operations.ts` | `addSkills`, `listSkills`, `removeSkills`, `updateSkills`, `checkSkills` + option/result envelopes | Domain operations behind the CLI verbs. Add/update resolve exclusively through `parseSource`; `ParsedSource` controls blob/clone URL, ref, subpath, filter, and source type. Add/remove preflight lock versions, stage every canonical/target mutation in one `FilesystemTransaction`, write the scope lock once, then commit or roll back. Global local sources persist absolute paths. `listSkills`: scoped lock + canonical on-disk scan for BOTH scopes (unlocked dirs surface as `source: 'disk-scan'`). Update's source-hash pre-check keeps unchanged skills a true no-op; undecidable sources reinstall (never a false no-op) |

**CLI verbs (task 0102).** Registered under the existing `skill` group (`apps/cli/src/commands/skill.ts`); `superskill install` is untouched. Non-interactive by design (AI-first); `-y` accepted for vendor-parity scripts; `--json` emits the operation's result envelope. Handlers accept an injected `homeDir` (test seam, not a CLI flag).

| Verb | Flags | Behavior |
| ------ | ------- | ---------- |
| `superskill skill add <source>` | `-s, --skill <name...>`, `-a, --agent <targets...>`, `-g, --global`, `--copy`, `-y, --yes`, `--list`, `--dry-run`, `--json` | Install from a local path or parsed GitHub/GitLab/git source (`@skill`, `#ref`, and subpaths honored). Project scope default; `-g` for user-level. `--list` discovers without installing; `--dry-run` previews with zero writes (no canonical copy, no lock) |
| `superskill skill list` | `-g, --global`, `--json` | Scoped lock entries + on-disk scan of the scope's canonical dir |
| `superskill skill remove <names...>` (alias `rm`) | `-g, --global`, `-y, --yes`, `--json` | Sweeps canonical + all target tiers, removes the scoped lock entry (lock-key-wins name resolution) |
| `superskill skill update [names...]` | `-g, --global`, `-y, --yes`, `--json`, `--check` (task 0134) | Read-only with `--check` (exit 0 current/unchecked, 1 stale, 2 unavailable); otherwise hash-based: no-op when the source hash equals the stored hash; reinstall + re-emit all tiers when changed. No names = every skill in the scope's lock |

**Local lock — `./skills-lock.json` (v1, `LOCAL_LOCK_VERSION = 1`).** Sorted keys, timestamp-free. Entry: required strings `source`, `sourceType`, `computedHash` (SHA-256 over sorted, unsigned-64-bit-length-framed relative path/content pairs from the CANONICAL skill folder), optional `sourceUrl`, `ref`, `skillPath` (strings when present), `subagents` (string array when present).

**Global lock — `~/.agents/.skill-lock.json` (v3, `GLOBAL_LOCK_VERSION = 3`; `$XDG_STATE_HOME/skills/` when set).** Entry: required strings `source`, `sourceType`, `sourceUrl`, `skillFolderHash` (same canonical length-framed SHA-256 as local), `installedAt`, `updatedAt`; optional `ref`, `skillPath`, `pluginName` (strings when present); file also carries optional `dismissed` and `lastSelectedAgents`. **Runtime entry validation (task 0153):** a supported-version lock whose own-key entries are not plain objects, or whose required fields are not strings, is treated as corrupt — both readers return the existing warning-bearing empty state, the raw writers refuse both caller input and such on-disk locks before touching bytes, and mutations (`add`/`remove`/`update`) refuse via the existing warning check. Validation is shape-only: empty strings, unknown `sourceType` values, unknown entry fields, own special-name keys (`__proto__`), and hash/timestamp formats are all accepted unfiltered. Vendor-shaped locks in the wild may omit `sourceUrl`; the runtime schema treats `sourceUrl` as optional in **both** kinds — reads tolerate the omission even though the published `GlobalSkillLockEntry` type still declares it required (as the vendor's own interface does). All global-lock accessors take an optional `homeDir` (test/seam injection; defaults to `os.homedir()`); `computeCanonicalSkillFolderHash` takes optional exclusion sets so a source directory hashes comparably to its canonical copy (update no-op check).

**Version-mismatch contract (R3).** Reads never wipe: newer or older versions return the parsed lock with a `warning` field; the vendor's wipe-on-bump is not ported. Writers refuse warned locks and throw when the on-disk version differs from the supported one — migration is always an explicit caller act.

## Canonical `hooks.json` config shape

A plugin's `hooks.json` is the canonical (abstract) hook definition consumed by `superskill install` and emitted to per-platform targets (codex, antigravity, hermes, pi, opencode, OMP). Top-level shape (`CanonicalHooksConfig` at `apps/cli/src/hooks.ts`):

| Field | Type | Purpose |
| ------ | ------ | --------- |
| `hooks` | `Record<string, HookEvent[]>` | Platform-agnostic hook entries keyed by event (`PreToolUse`, `PostToolUse`, `Stop`, …). The only required structural field. |
| `minCliVersion` | `string` (semver) | **Compat floor (task 0074, ADR-021).** When set, `superskill install` reads the installed CLI version and, if below the floor, warns + skips emitting this plugin's hooks (skills still install). Warn-and-skip only — Claude Code's marketplace sync bypasses `superskill install`, so the floor is early-warning, not enforcement; the load-bearing protection is the fail-open policy (ADR-020). Omitted/empty = no floor. |

Non-`hooks` top-level fields (including `minCliVersion`) survive round-trip conversion through `packages/core/src/mapper.ts` (`convertClaudeHooksToCanonical` preserves all non-hooks metadata).

## MCP tool manifest (`plugins/cc/mcp-tools.yaml`)

✅ done — ADR-042, feature H22; ADR-043 (feature H23) adds the two project-scoped skill tools, for 14 entries. The manifest is `plugins/cc/mcp-tools.yaml`; `plugins/cc/tests/mcp-tools.test.ts` pins the contract and runs each argv against the source CLI. The contract is owned upstream: spur-new task 1447, `apps/cli/schemas/mcp-tools.schema.json`. The tool argv calls the installed `superskill`, so an exit-0 `validate` result reaches the caller only on a build that includes the stdout routing fix (task 0166).

Spur exposes each entry as `cc_<name>`. The dispatcher builds the argv from a fixed `command` plus one fragment per supplied param, with no shell. It runs with cwd set to the superskill repo, and the MCP auth env var is blanked. A non-zero exit becomes a tool error that carries the stderr tail. Every tool is `readOnlyHint: true, destructiveHint: false, idempotentHint: true`, uses `output: json`, and has `timeoutMs: 30000`.

| Tool | argv | Params |
| --- | --- | --- |
| `cc_skill_list` | `superskill skill list --global --json` | none |
| `cc_<noun>_validate` | `superskill <noun> validate --json <path>` (+`--target <t>`, `--strict`) | `path: string` (required, absolute), `target?: enum TARGETS`, `strict?: boolean` |
| `cc_<noun>_evaluate` | `superskill <noun> evaluate --json <path>` (+`--target <t>`) | `path: string` (required, absolute), `target?: enum TARGETS` |
| `cc_script_verify` | `superskill script verify --global --json <plugin>` | `plugin: string` (required) |
| `cc_skill_rubric_work_order` | `superskill skill evaluate --json --mcp-work-order --project-root <root> <path>` (+`--target <t>`) | `projectRoot: string` (required, absolute, allowlisted), `path: string` (required, absolute), `target?: enum TARGETS` |
| `cc_skill_analyze` | `superskill skill evolve --analyze --json --mcp-project-history --project-root <root> <path>` (+`--target <t>`) | `projectRoot: string` (required, absolute, allowlisted), `path: string` (required, absolute), `target?: enum TARGETS` |
| `cc_update_check` | `superskill update --check --json --report-only` | none (argument-free) |
| `cc_grok_bot_doctor` | `superskill doctor --targets grok-bot --json --report-only` | none (argument-free) |

`<noun>` ∈ skill, agent, command, hook, magent. The `<noun>_*` tools take the `target` enum from `TARGETS` in `packages/core/src/targets.ts`. `path` is always absolute, because cwd is the superskill repo and not the calling project. `skill_list` and `script_verify` pin `--global`: in project scope they would report on the superskill repo (the cwd), not the caller's project. A `validate` result with exit 0 (valid, including valid with warnings) prints on stdout. An invalid result (exit 1) or a missing file (exit 2) prints on stderr, which reaches the caller as a tool error that carries the findings. `script verify` reports drift with exit 2, but it writes the reason and the changed/added/removed paths to stderr (`apps/cli/src/commands/script-verify.ts:175`), so the tool error carries them. That is unlike `update --check`, whose report is stdout-only. Never exposed: verbs that write files or the score store (`install`, `update`, skill `add/remove/update`, `scaffold`, `refine`, `evolve` apply, `evaluate --save/--ingest`, `package`, `migrate`) and code runners (`script run`, `hook run/emit`). `cc_update_check` (ADR-044, H24) is argument-free and runs `superskill update --check --json --report-only`: process exit 0 means one complete global report, whose `exitCode` carries the 0/1/2 domain outcome and which includes `diagnostics` when the scope-level skills inventory is unavailable. Invalid flags, thrown failures and report serialization errors still exit non-zero with stderr diagnostics. `cc_grok_bot_doctor` (ADR-044, H24) is argument-free and runs `superskill doctor --targets grok-bot --json --report-only` with the default probe receipt: process exit 0 means one complete report whose `available` field and `issues` carry the health outcome; no caller receipt or target override is reachable.

`cc_skill_rubric_work_order` (ADR-043, feature H23) is the first project-scoped MCP tool. `superskill skill evaluate --mcp-work-order --project-root <root> <path>` resolves the scope through `resolveMcpSkillScope` (`apps/cli/src/commands/mcp-project-scope.ts`): `projectRoot` must be an existing absolute directory whose canonical path exactly matches the JSON string array in `SUPERSKILL_MCP_PROJECT_ROOTS`, and `path` must resolve (after canonicalization) to a regular `SKILL.md` inside that root. Relative paths, missing/malformed configuration, unlisted roots and symlinks escaping the root exit 1 on stderr. The mode rejects `--save`, `--publish-project-history`, `--ingest`, `--history` and `--rubric` before reading source or touching the store. It always emits the scoring envelope with the packaged `skill.yaml` rubric, so the emitted rubric and weighted baseline ignore any `~/.superskill/rubrics/` override (unlike ordinary `evaluate`).

## Project history snapshot and attributable skill trends (ADR-043, H23)

`evaluations.source_path` is a nullable, backward-compatible column (added by the `openStore`
migration) holding the canonical root-relative `SKILL.md` path (POSIX separators). Ordinary heuristic
`skill evaluate --save` writes it only when the selected store is project-local (the data root is the
cwd, not the home fallback) and the canonical skill file lies inside that root; other types, home
stores and out-of-root files leave it NULL, and legacy rows stay NULL.

`skill evaluate --save --publish-project-history` publishes a point-in-time copy after a successful
project-local heuristic save. It requires `--save`, a project-local `.superskill/` store, the skill
file inside that root, and rejects `--ingest`, `--rubric`, `--history` and `--mcp-work-order`. The publisher validates that the data directory stays within the project and that the live database path is free of symbolic links before opening it. The
snapshot is written with `VACUUM INTO ?` through the writer adapter into a private staging directory
under `.superskill/`, chmod `0600`, then atomically renamed over
`<projectRoot>/.superskill/evaluations.snapshot.db`. A failed export exits 1, retains the previous
snapshot and says the score was already saved; concurrent refreshes use the last completed publish.

`skill evolve <path> --analyze --json --mcp-project-history --project-root <root>` is the dedicated
read-only analysis mode (`cc_skill_analyze`, ADR-043 / [H23 design](design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends)). It resolves the scope through `resolveMcpSkillScope` (same
`SUPERSKILL_MCP_PROJECT_ROOTS` allowlist as the work order), then reads the snapshot at
`<root>/.superskill/evaluations.snapshot.db` with `bun:sqlite` through a `pathToFileURL` immutable
read-only URI (`mode=ro&immutable=1`). It rejects data directories outside the project, symbolic links at the snapshot filename and any
present `-wal`/`-shm`/`-journal` sidecars, binds the query by `content_type`, `source_path` and
`target_agent`, orders by `created_at` then id, and reuses `computeTrends`. Output:
`{status:"ok", path, target, sampleCount, baseline:{score,evaluatedAt}, trends}` or
`{status:"no_history", path, target, sampleCount:0, baseline:null, trends:[]}` for a missing
snapshot, legacy schema without `source_path`, or zero matches. Corrupt/unreadable snapshots,
symlinks, sidecars, path errors and rejected evolve flags (`--from`, `--propose-only`, `--accept`,
`--reject`, `--ingest`, `--history`, `--rollback`, `--confirm`, `--eval-gate`, `--prune`, or missing
`--analyze --json`) exit nonzero on stderr. The mode branches before legacy store initialization and
never opens or writes the live database.

## Repository feature verification

Feature verification runs through the bundled `feature-lifecycle` FSM — no project workflow override.
Entering `verifying` executes `spur feature verify <id>`, whose default command resolves the SDLC
action `check-feature` → `bun run spur-check-feature` (alias of the full `spur-check` gate, bound via
the `bun` preset). The verb writes a v1 receipt (feature identity, verifier contract, input digest,
outcome) to `.spur/memory/evidence/` plus `.spur/run/<runId>-feature-verification.status`; the
`verifying → done` guard denies completion without a current PASS receipt. Biome excludes generated
`.spur/memory` evidence and run records. The retired `feature-verification` wrapper workflow (removed
by spur's script-absorption upgrade, ADR-142, live in @gobing-ai/spur@0.4.18) must not be re-added: its
receipt contract binds to `feature-lifecycle` only.
