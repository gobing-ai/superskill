# How to organize scripts for plugin development

Guidance for plugin authors on where executable logic lives in a superskill plugin and how it reaches install targets. The short version: **script source lives under `plugins/<plugin>/scripts/<feature>/`; install delivers it to every target; skills invoke it through a superskill-resolved path (standard) or, optionally, through the `superskill` binary registry when no filesystem path is wanted.**

## The two contracts

Every non-hook script is authored under the **standard** contract. A first-party pure engine may
*also* register on the optional contract — that is extra, not a replacement. Hook scripts use
`hook run`, which runs the script the plugin ships ([How to write a hook](#how-to-write-a-hook)). Choose using the table:

| Contract | How it ships to targets | How skills invoke it | When to choose |
| --- | --- | --- | --- |
| **Standard — staged path** | `superskill install` copies `scripts/<feature>/` into each target's scripts root (or lands the whole tree via the host plugin install for native targets). | `$(superskill script path <plugin> <rel>)` then the portable runner (`node` or `sh` — see Entrypoint Contract; do **not** assume Bun on targets). | Default. Script must be runnable from a real path on the target host. |
| **Optional — binary registry** | CLI deep-imports the module at build time and `bun build --compile` bundles it into `superskill`; nothing is staged to disk. | `superskill script run <plugin> <id>` (non-hook) or `superskill hook run <plugin> <id>` (hook). | Pure engines with no FS needs; you accept that a fix requires a CLI release. |

Within each contract, a script is still either a **hook script** (triggered by host hook events declared in `hooks.json`) or a **non-hook script** (triggered by an agent or host workflow, referenced from skill docs). Hook vs non-hook decides trigger source and exit-code semantics; staged path vs registry decides shipping + invocation.

## Physical layout (unchanged — ADR-015)

- Plugin-level only: `plugins/<plugin>/scripts/<feature>/` — shared across the plugin's skills, deduped. Source for both contracts lives here. `<feature>` is the engine name (often the skill name, but one engine may serve several skills).
- Skill folders are prose-only: `skills/<name>/` holds `SKILL.md`, references, agent metadata — **no executable `scripts/`**. Per-skill executables are forbidden (ADR-015 anti-pattern). `superskill skill validate` errors when a plugin skill (`plugins/<plugin>/skills/<name>/`) contains `scripts/` or the retired `extensions/` directory. Standalone skills (not under that path) may keep skill-local `scripts/` — that is the agentskills.io convention, not a superskill plugin layout.
- Repo-root `scripts/` (when present) is build/release tooling only — never part of a plugin payload, never installed.
- There is **no plugin-script class SDK.** Engines are ordinary processes (stdin / env / argv / exit). `ScriptRunner` / `HookRunner` are CLI-internal adapters for the optional registry, not interfaces authors implement in the plugin tree.

## Authoring recipe (standard contract — default)

For a plugin skill that needs an executable:

1. **Write the engine** at `plugins/<plugin>/scripts/<feature>/` as TypeScript or a portable `.js`/`.sh`. Keep tests in `scripts/<feature>/tests/`. Skill folders stay prose-only.
2. **If the source is TypeScript**, build the portable twin: `superskill script convert <plugin> <feature>/<file>.ts`. Convert writes a `#!/usr/bin/env node` **`.mjs`** beside the source (rejects leftover `Bun.*` in the bundle). Commit the `.mjs`.
3. **Teach invocation in the skill** with command substitution, never a hardcoded path:
   `node "$(superskill script path <plugin> <feature>/<file>.mjs)" [args]`
4. **Install delivers the tree.** Re-install after changing the twin; do not copy by hand.
5. **Reach for `script run` only** when the engine is a pure stdin/env validator, lives in *this* repo, needs no argv/async/FS, and you accept a superskill CLI release per fix. Then add a thin `ScriptRunner` in `apps/cli/src/commands/script-run.ts`. External plugins cannot self-register.

Canonical shipped example: `plugins/cc/scripts/anti-hallucination/` (`validate_response.ts` + committed `.mjs` twin; skill docs teach the path form first).

## How install delivers scripts

`superskill install` runs the mapper (`packages/core/src/mapper.ts:236-245`), which copies `plugins/<plugin>/scripts/` into `.rulesync/scripts/<plugin>/` preserving tree shape. The install command then dispatches per target class:

- **Native targets** (`claude`, `omp`, `grok`) — each installs via its own plugin CLI (`claude plugin install`, `omp plugin install`, `grok plugin install`) and receives the full plugin tree **including `scripts/`**. No shared-root staging is performed for native-only installs (`apps/cli/src/commands/install.ts:450-455`).
- **Rulesync + hermes targets** (`codex`, `pi`, `opencode`, `antigravity-cli`, `antigravity-ide`, `hermes`) — `stagePluginScripts` writes the staged tree to `~/.agents/scripts/<plugin>/` (global) or `<project>/.agents/scripts/<plugin>/` (project mode) once per install, regardless of how many targets are present (`apps/cli/src/commands/install.ts:921-960`). Re-install replaces only the `<plugin>/` subdir — sibling plugins are never touched.

Only **portable runtimes** are useful on targets: Node `.js`/`.mjs` and POSIX `.sh` (see Entrypoint Contract). A TypeScript-only entrypoint under `scripts/` is fine in-repo but MUST have a runnable twin (or be compiled) to be useful after staging — staged files are run as-is.

## Standard contract — staged path + `script path`

### Resolve the staged entrypoint

`superskill script path <plugin> <rel>` resolves a staged entrypoint by search order (`apps/cli/src/commands/script-path.ts:104-142`):

1. **Project agents root:** `<project>/.agents/scripts/<plugin>/<rel>`
2. **Global agents root:** `<home>/.agents/scripts/<plugin>/<rel>` — the same home `superskill install` uses: `HOME_DIR` when set, otherwise the OS home (`resolveHomeDir()`)

First existing **regular file** wins; directories and symlinks never satisfy resolution. Flags `--project` and `--global` narrow the search to one root.

Exit codes:

| Outcome | Exit | Notes |
| --- | --- | --- |
| Found | `0` | Prints the absolute path (or JSON with `--json`). |
| Not found | `2` | **Fail-closed.** A missing staged script is a deployment/setup error, not a graceful-degradation case (`script-path.ts:183-193`). |
| Invalid args | `1` | Unknown flag, missing plugin/rel, or `rel` with `..` / absolute / Windows-drive segments (`isUnsafeRel`, `script-path.ts:63-69`). |

### Invoke from a skill doc

```bash
# Node CLI: capture the staged .mjs path, run with a portable runtime
# (the .mjs twin is built from the .ts by `superskill script convert`)
node "$(superskill script path myplugin myfeat/tool.mjs)"

# Shell twin example
"$(superskill script path myplugin myfeat/run.sh)"
```

This is the **standard** form for every non-hook skill-doc caller, including engines that also have
an optional registry id (`cc/validate-response`). The registry form is extra, not preferred.

- Use command substitution `$(superskill script path …)` — never hardcode cache/repo/install paths; a skill doc that hardcodes any path is a bug.
- Resolve at runtime, not at author time. The path depends on the user's install mode (project vs global) and target class.
- Path traversal is rejected server-side (`isUnsafeRel`), so `<rel>` MUST be a plain relative path under the plugin's scripts tree (e.g. `anti-hallucination/validate_response.mjs`, not `../sibling` or `/etc/passwd`).

### Entrypoint Contract (portable runtimes)

Staged entrypoints MUST be runnable on a target host without Bun:

| Runtime | Extension | Notes |
| --- | --- | --- |
| Node | `.js`, `.mjs` | Plain JS; no TypeScript source. CommonJS or ESM as the host Node supports. |
| POSIX shell | `.sh` | Portable `sh`; no Bash-isms. |

Exit-code classes by role:

| Role | Pass | Violation | Block (hook only) |
| --- | --- | --- | --- |
| Validation CLI | `0` | `1` | — |
| Hook script | `0` | — | `2` |

- **Forbidden invocation forms** in skill docs and `hooks.json`:
  - `bun plugins/<plugin>/scripts/foo.ts` — repo-relative source path; cwd ≠ plugin root on any install.
  - `${CLAUDE_PLUGIN_ROOT}/scripts/foo.ts` — variable exists only inside Claude Code; retired for hooks in v0.3.3.
  - Any hard-coded absolute path (cache dir, repo clone, `~/.agents/scripts/...` literal).
- **Canonical doc form:** `$(superskill script path <plugin> <rel>)` plus the runtime the entrypoint requires.

### Build the portable twin — `script convert`

A TypeScript entrypoint (`#!/usr/bin/env bun`) is dev-only — byte-for-byte staging lands a `.ts` that a Bun-less target can't run. `superskill script convert` builds the portable `.mjs` twin from it:

```bash
superskill script convert <plugin> <rel>          # e.g. cc anti-hallucination/validate_response.ts
superskill script convert cc anti-hallucination/validate_response.ts --dry-run
```

- Bundles the `.ts` (+ its imports) into a single ESM **`.mjs`** beside the source (`--out` overrides), with a `#!/usr/bin/env node` shebang. ESM `.mjs` runs under bare Node on any target — no `type:module` package.json needed.
- **The source must not use Bun-only globals.** `script convert` bundles with `Bun.build({ target: 'node' })`, which rewrites imports but **does not polyfill `Bun.*`**. A source calling `Bun.argv`, `Bun.file`, `Bun.spawn`, or `Bun.spawnSync` is **rejected** — convert exits non-zero, names each offending global, and writes no `.mjs`. Replace them in the source, then re-run: `Bun.argv` → `process.argv.slice(2)`, `Bun.file` → `node:fs`, `Bun.spawn`/`Bun.spawnSync` → `node:child_process`. Even then, exit 0 only proves *no Bun globals* — verify runtime behavior by **running the twin under `node`**, never by trusting convert's exit code alone.

  > `plugins/cc/scripts/anti-hallucination/validate_response.ts` — the only converted script today —
  > uses no Bun globals, so the rejection is a no-op for it (`build:scripts` still succeeds).
- `<rel>` is **required**: whether a `.ts` is a `script path` entrypoint is a policy call, not detectable from the file (e.g. `ah_guard.ts` carries a shebang but is the hook engine, invoked via `hook run`).
- Commit the generated `.mjs` — it is the staged artifact. Regenerate whenever the source or its engine deps change. In-repo, `bun run build:scripts` (wired into `build`) just runs this `script convert` command for the plugin's twins.
- Reusable across plugins — resolves `plugins/<plugin>/scripts/<rel>` under the project root, so any plugin author (not just superskill's own `cc`) ships the standard-form entrypoint.

## Optional contract — binary registry

When a script is a pure engine (no FS state, deterministic from input) and you accept that a fix requires a CLI release, register it **in addition to** the staged twin — do not skip the standard contract.

### There is no class for plugin authors to implement

`ScriptRunner` is a CLI-internal adapter (`run({ stdinText, env }) => { stdout, exitCode }`) used only by the hardcoded `SCRIPT_RUNNERS` map in `apps/cli/src/commands/script-run.ts`. Authors do **not** export a class from `plugins/<plugin>/scripts/` and do **not** self-register. Flag-driven, async, or externally-maintained scripts stay on the standard contract.

### Non-hook: `script run`

```bash
printf '%s' "$FINAL_ANSWER" | superskill script run cc validate-response
```

- Input contract per id (convention: env var first, e.g. `RESPONSE_TEXT`; else stdin).
- Exit codes are **validation-CLI semantics** (0 pass / 1 violation), never hook block semantics.
- Unknown `<plugin>/<script-id>` **fails open** (exit 0 + stderr warning naming the id and CLI version) — version skew is a deployment issue, not a policy violation (`apps/cli/src/commands/script-run.ts:66-85`).
- Register a `ScriptRunner` in `apps/cli/src/commands/script-run.ts` mapping `<plugin>/<id>` → runner.
- **The registry is first-party-only — the runner's code must live in the superskill repo.**
  `SCRIPT_RUNNERS` is a hardcoded object populated by static top-level imports, and there is no
  dynamic or third-party registration path. A plugin maintained in another repository therefore
  cannot self-register: its logic must be ported into (or imported into) superskill's own tree, and
  every subsequent fix requires a superskill release. Weigh this before choosing the optional
  contract for an external plugin.
- **The runner signature is argv-less and synchronous:** `run({ stdinText, env }) => { stdout, exitCode }`.
  There is no argument channel, so a flag-driven CLI (`--wbs`, subcommands) does not fit without
  smuggling argv through environment variables, and a runner cannot `await`. (`HookRunner` *may* be
  async; `ScriptRunner` may not.) Flag-driven or async scripts belong on the **standard** contract.

### Hook: `hook run` (current hook form)

```json
{ "type": "command", "command": "superskill hook run <plugin> <hook-id>", "timeout": 10 }
```

- Portable PATH form; install translates it to each host's native hook format.
- `minCliVersion` in `hooks.json` gates emission: an older CLI skips hook emission with a warning while skills/commands still install.
- **No registration.** `hook run` runs the script your plugin ships for the id (ADR-039). Only
  this repo's own first-party engines are also compiled in as built-in runners (`cc/anti-hallucination`).

## How to write a hook

Adding a hook to any plugin takes **one script file and one `hooks.json` line**. superskill needs
no change and no release.

1. **Write `plugins/<plugin>/hooks/<hook-id>.ts`.** `scripts/hooks/<hook-id>.ts` also works and is
   the location to use when the hook must also run on staged-scripts targets (Codex, OpenCode,
   Antigravity, Hermes): install stages `scripts/`, not `hooks/`. `.mjs`/`.js` are accepted too.
2. **Declare it** in `plugins/<plugin>/hooks/hooks.json`:
   `{ "type": "command", "command": "superskill hook run <plugin> <hook-id>", "timeout": 10 }`.

That's all. The script contract:

- **Runtime:** Bun, in the host's cwd. Bun is always available because superskill runs on it.
  Keep the script self-contained (`node:*` builtins and relative imports only): targets have no
  `node_modules`.
- **Input:** one JSON payload on stdin, always in the canonical Claude-style shape
  (`hook_event_name`, `tool_name`, `tool_input.file_path` / `.command`, `tool_response.content`,
  `session_id`, `cwd`). Pi/omp events are normalized before your script sees them.
  The env adds `SUPERSKILL_PLUGIN_ROOT`, `SUPERSKILL_HOOK_ID`, `SUPERSKILL_HOOK_EVENT`,
  `SUPERSKILL_HOOK_HOST` and `SUPERSKILL_HOOK_PROFILE`.
- **Output:** print nothing (allow / capture-only hooks), or one host-neutral JSON object
  `{"decision": "allow" | "deny" | "ask" | "block", "reason": "…"}` and exit 0. superskill renders it
  per host and event: a Claude `permissionDecision`, a Codex/omp exit 2, or a Stop
  `decision:"block"`. An `ask` is a confirmation request: Claude Code (and a native Pi extension
  with `ctx.ui.confirm`) honor it; everywhere else it becomes a deny carrying the reason so a
  safety guard cannot silently pass. Don't print Claude's `permissionDecision:"allow"`: it would
  bypass the user's permission rules, so `hook run` drops it. Exit 2 + stderr remains a raw block;
  any other non-zero exit, a crash or a timeout fails open.
- **Deadline:** your declared `timeout` minus 500 ms, after which the script is killed and the hook
  fails open.

Minimal guard:

```ts
#!/usr/bin/env bun
// plugins/acme/hooks/no-env-writes.ts
const payload = JSON.parse((await Bun.stdin.text()) || '{}');
const file: string = payload.tool_input?.file_path ?? '';
if (payload.hook_event_name === 'PreToolUse' && /(^|\/)\.env/.test(file)) {
    process.stdout.write(JSON.stringify({ decision: 'deny', reason: `${file} holds secrets; edit it by hand.` }));
}
process.exit(0);
```

```json
{ "hooks": { "PreToolUse": [{ "matcher": "Write|Edit", "hooks": [
    { "type": "command", "command": "superskill hook run acme no-env-writes", "timeout": 5 }
] }] } }
```

Try it from a checkout without installing:
`echo '{"hook_event_name":"PreToolUse","tool_input":{"file_path":".env"}}' | SUPERSKILL_PLUGIN_ROOT=plugins/acme superskill hook run acme no-env-writes`.

Where superskill looks for the script (Claude Code / omp / Grok plugin caches, `CLAUDE_PLUGIN_ROOT`,
staged roots), the exact host translation table and the fail-open rules:
[04 §Plugin hook scripts](../04_DESIGN.md). On Pi, `superskill install` generates one native
extension module per hook, so the same script's `deny` blocks the tool call, its `ask` opens Pi's
confirm dialog (it blocks when Pi runs without a UI), and a Stop `block` makes Pi take another turn
with your reason. The next Stop payload has `stop_hook_active: true`; allow then to avoid a loop.
No Pi-specific code and no `@vahor/pi-hooks` install are needed.

## Decision tree

```text
Is it triggered by a host hook event (Stop/PreToolUse/…)?
  YES → hook script
        → write plugins/<plugin>/hooks/<id>.ts (see "How to write a hook")
        → hooks.json uses `superskill hook run <plugin> <id>`
  NO  → Is it invoked by an agent/host workflow (referenced from skill docs)?
    YES → Does the script need a real file on the target (portable runner, FS, args)?
      YES → STANDARD contract
            → author a portable entrypoint (.js/.mjs/.sh) under scripts/<feature>/
            → skill doc uses `$(superskill script path <plugin> <rel>)` + runtime
            → install stages it automatically
      NO  → Does it take flags/subcommands, need async, or live in another repo?
        YES → STANDARD contract (the registry cannot host it — argv-less, sync, first-party only)
        NO  → OPTIONAL contract
              → register ScriptRunner in script-run.ts
              → skill doc uses `superskill script run <plugin> <id>`
    NO  → Is it repo build/release tooling (version bumps, publish checks)?
      YES → repo-root scripts/ (NOT plugin scripts — never installed)
      NO  → Does it need to exist? Prose guidance in the skill may be enough.
```

## Anti-patterns

| Anti-pattern | Why it's wrong | Do instead |
| --- | --- | --- |
| `bun plugins/<plugin>/scripts/foo.ts` in a skill doc | Repo-relative source path; cwd ≠ plugin root on any install, file absent on non-Claude targets | Standard: `node "$(superskill script path <plugin> <rel>)"` · Optional: `superskill script run <plugin> <id>` |
| `${CLAUDE_PLUGIN_ROOT}/scripts/foo.ts` in `hooks.json` | Variable exists only inside Claude Code; retired for hooks in v0.3.3 | `superskill hook run <plugin> <id>` |
| Hard-coded absolute path (`~/.agents/scripts/...`, cache dir, repo clone) | Install mode and target class decide the real path | `$(superskill script path <plugin> <rel>)` |
| Per-skill `skills/<name>/scripts/` executables | Duplication across skills (ADR-015); skill folders are prose-only | Plugin-level `scripts/<feature>/` shared by all skills |
| Wiring a validation CLI (exit 0/1) into `hooks.json` | Hosts treat exit 1 as non-blocking error, not a block signal | Keep exit-0/1 CLIs as non-hook scripts (standard or optional); hook adapters use exit 2 |
| Assuming Bun is on the target host | Targets have no Bun/TS runtime guarantee; a `.ts` file staged as-is is not runnable | Ship a `.js`/`.mjs`/`.sh` portable entrypoint (Entrypoint Contract) (hook scripts are the exception: `hook run` supplies Bun) |
| Trusting `script convert`'s exit code as proof the twin works | Exit 0 means *no Bun globals*, not *the twin runs* — convert rejects `Bun.*` references but cannot prove runtime behavior | Run the generated `.mjs` under `node` as the acceptance check |
| Choosing the registry contract for a flag-driven or externally-maintained script | `ScriptRunner` is argv-less, synchronous, and hardcoded in superskill's tree | Standard contract: portable twin + `$(superskill script path …)` |
| Ad-hoc manual copy of scripts into target dirs | Bypasses staging dedup and re-install safety; drifts from source | Let `superskill install` stage; never copy by hand |

> **Note on "copying scripts":** install-time staging to `~/.agents/scripts/<plugin>/` (flattened targets: codex, pi, opencode, antigravity, hermes) and native plugin tree delivery (Claude/OMP/Grok) is the **intended** mechanism. What remains wrong is *ad-hoc* copying and *repo-relative* invocation — staging is the fix, not the anti-pattern.

## Testing and coverage

- Plugin-level `plugins/<plugin>/scripts/**/tests/` **are** counted in the repo coverage gate (`bunfig.toml` ignores only `plugins/cc/skills/**/scripts` and `plugins/cc/skills/**/tests` — the skill-level paths).
- **Standard contract** — test the entrypoint as a portable script (run it under `node`/`sh` in tests; assert stdout + exit code per role). Path resolution itself is covered by `apps/cli/tests/commands/script-path.test.ts`.
- **Optional contract** — registry adapters get unit tests for both dispatch paths (known id → runner; unknown id → fail-open) plus per-script contract tests (each input channel, each exit code, input-channel precedence).
- **Optional-contract scripts only** are coupled to a CLI release — that version coupling is the deliberate ADR-022 tradeoff. Standard-contract scripts fix with a re-install (no CLI release).

## Status

| Surface | State |
| --- | --- |
| Plugin-level `scripts/<feature>/` layout + prose-only skills (ADR-015) | Shipped |
| `superskill install` staging of plugin scripts → `~/.agents/scripts/<plugin>/` (flattened targets); native tree for Claude/OMP/Grok | Shipped (task 0090) |
| `superskill script path <plugin> <rel>` — fail-closed path resolution (exit 0 found / 2 not-found / 1 invalid) | Shipped (task 0091) |
| `superskill script convert <plugin> <rel>` — build a portable `.mjs` twin from a plugin script `.ts` (reusable across plugins) | Shipped; `cc anti-hallucination/validate_response.mjs` built via `build:scripts`. Rejects `Bun.*` globals that would survive the bundle (non-zero exit, writes nothing) — see [Build the portable twin](#build-the-portable-twin--script-convert). |
| Entrypoint Contract v1 (Node `.js`/`.mjs`, POSIX `.sh`; exit-code classes) | Defined (task 0089) |
| `superskill script run <plugin> <id>` + `ScriptRunner` registry (optional contract, non-hook) | Shipped (task 0087); `cc/validate-response` registered |
| `superskill hook run <plugin> <id>` (current hook form) | Shipped (v0.2.19+). Runs the plugin's own `hooks/<id>` script with host-neutral in/out (ADR-039); `cc/anti-hallucination` is a compiled built-in |
| Hook-path unification (hooks on staged paths instead of `hook run`) | Superseded by ADR-039: the runtime form stays `hook run`, which resolves the plugin-shipped script under native plugin roots and staged `.agents/scripts/<plugin>/hooks/` |
| Native Pi hook adapter (generated extension modules, `ask` → confirm, Stop continuation) | Shipped ([04 §Plugin hook scripts](../04_DESIGN.md)); replaces the `@vahor/pi-hooks` shim. Reinstall a plugin to Pi to switch over |
