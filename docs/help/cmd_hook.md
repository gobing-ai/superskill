# `superskill hook`

Manage **hook** definitions — JSON configs that register shell commands to fire on agent lifecycle events (e.g. `PreToolUse`, `PostToolUse`, `Stop`). Hooks let you validate, block, or augment agent actions automatically.

The `hook` command exposes four operations (`validate`, `evaluate`, `refine`, `evolve`) plus two hook-only operations: **`emit`** (emit hooks to a single target) and **`run`** (the cross-agent hook runtime dispatcher installed hook configs invoke at runtime). Note: `refine` is **suggest-only** for hooks (task 0061) — it surfaces findings as recommendations without file mutation; `evolve` is **analyze-only** (task 0056). Hooks are authored as entries in `hooks.json` (event → matcher → command → timeout), typically merged into an existing file; there is no scaffold operation (task 0066 decision B) — author hooks by hand and validate with `hook validate`.

## How to use it

### Synopsis

```
superskill hook <operation> <name> [options]
```

### Standard operations

The standard operations (`validate`, `evaluate`, `refine`, `evolve`) mirror the other type commands, with two exceptions for hooks: `refine` is **suggest-only** (surfaces findings, no auto-apply — task 0061) and `evolve` is **analyze-only** (no apply/history/rollback — task 0056). There is no `scaffold` operation for hooks (task 0066 decision B) — author hooks directly in `hooks.json`. The two hook-only operations are documented below: `emit` (install a hook to one target) and `run` (the runtime dispatcher). See [`cmd_agent.md`](cmd_agent.md#how-to-use-it) for the shared option table.

**What `validate` checks:** valid JSON, a top-level `hooks` object, and for each event a list of matcher blocks whose `hooks` entries have a `type`, a non-empty `command` or `prompt` to match it, and a positive `timeout` in seconds if set. Errors name the path, such as `hooks.Stop[0].hooks[0].command`, and exit 1. An unknown event is only a warning.

**Quality dimensions:**

| Dimension | Weight | What it measures |
|-----------|--------|------------------|
| `correctness` | 0.30 | Does the hook's logic produce the intended effect? Penalize wrong event, wrong mutation, wrong exit code. |
| `event-coverage` | 0.30 | Does the hook handle all events it claims to? Penalize silent no-ops and missing required events. |
| `safety` | 0.25 | Does the hook avoid destructive side effects? Penalize force-push, delete without confirmation, bypassed gates. |
| `pattern-match-quality` | 0.15 | Are the matchers precise? Penalize over-matching (fires on unrelated commands) or under-matching. |

```bash
# Validate and score
superskill hook validate hooks/hooks.json
superskill hook evaluate hooks/hooks.json --save

# Surface findings as suggestions (suggest-only — no auto-apply for hooks)
superskill hook refine hooks/hooks.json
```

### `emit` — emit hooks to a single target (hook-only)

```bash
superskill hook emit <name> [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-t, --target <agent>` | Target agent platform | `claude` |
| `--global` | Install to user-level global directory | `true` |
| `--dry-run` | Preview without writing files | `false` |

`emit` resolves a plugin to a temporary `.superskill-stage/hooks.json` and dispatches hooks to a **single** target. This is a thin wrapper over the install hook path — useful when you only want to update hooks for one agent without re-running a full install.

```bash
# Emit hooks for the pi target only
superskill hook emit my-plugin --target pi

# Preview what would be written
superskill hook emit my-plugin --target hermes --dry-run
```

### `run` — runtime dispatcher for installed hooks (hook-only)

```
superskill hook run <plugin> <hook-id>
```

Installed hook configs invoke this stable PATH command instead of a plugin-checkout script path or a Claude-only `${CLAUDE_PLUGIN_ROOT}` reference. The dispatcher (`commands/hook-run.ts`) has no plugin-specific code. It runs a first-party built-in runner when one exists. Otherwise it runs the plugin's own `hooks/<hook-id>.ts` (or `scripts/hooks/<hook-id>.ts`, `.mjs`/`.js`) from the installed plugin root under Bun, with the payload on stdin.

| Runner | Event | Behavior |
|--------|-------|----------|
| `<plugin>/<hook-id>` (any plugin) | per the plugin's `hooks.json` | Runs the plugin-shipped script. Pi/omp payloads are normalized to the canonical shape. A host-neutral `{"decision":"allow\|deny\|ask\|block","reason"}` result is rendered for Claude Code / Codex / omp / Pi. An unconfirmable `ask` on `PreToolUse` fails closed as a deny (exit 2 + reason); spawn failure, timeout (declared `timeout` − 500 ms) or a non-0/2 exit still fail open. Contract and tables: [04 §Plugin hook scripts](../04_DESIGN.md); author guide: [How to write a hook](how_to_organize_scripts_for_plugin_development.md#how-to-write-a-hook). |
| `cc/anti-hallucination` (built-in) | `Stop` | Blocks stop when the last assistant message claims external facts without source citations / confidence / verification-tool evidence. Fails open (allow stop) on empty/invalid `ARGUMENTS`. |

`SUPERSKILL_PLUGIN_ROOT=<dir>` points `hook run` at a plugin checkout (no install needed). An id with neither a built-in runner nor a script fails open: exit 0 plus a stderr warning naming the searched layout and the installed CLI version (ADR-020).

## How it's implemented

The `hook` command follows the shared type-command architecture documented in [`cmd_agent.md`](cmd_agent.md#how-its-implemented): `commands/hook.ts` registers the Commander subcommands that delegate to the shared operation modules. The command architecture, quality lifecycle sequence, ER diagram, and double-loop gate are identical to the `agent` command.

The hook-only `emit` operation reuses the install pipeline's hook dispatch logic.

### Emit architecture

```mermaid
flowchart TD
    subgraph "hook emit (commands/hook.ts)"
        EH["emitHook(name, opts)"]
    end

    subgraph "Resolve"
        MP["resolvePlugin<br/>(marketplace.ts)"]
        FB["Fallback: plugins/&lt;name&gt;/"]
    end

    subgraph "Map"
        MAP["mapPluginToCanonical<br/>(mapper.ts)"]
        RR[".superskill-stage/hooks.json"]
    end

    subgraph "native hook emitters"
        PT["prepareTargetInput"]
        RS["emitCodexHooks / emitAntigravityHooks / emitOpenCodeNativeHooks"]
    end

    subgraph "Surrogate targets (pi/omp/hermes)"
        SS["surrogate = hermes→opencode, else pi"]
        PT2["prepareTargetInput(surrogate)"]
        EM["emitHooksForSurrogateTarget<br/>(install.ts)"]
        HOOKS["hooks.ts<br/>emitPiStyleHooks / emitHermesHooks"]
    end

    EH --> MP
    MP -->|found| MAP
    MP -->|not found| FB
    FB --> MAP
    MAP --> RR

    EH -->|"target not in pi/omp/hermes"| PT
    PT --> RS
    RS -->|hooksCount| EH

    EH -->|"target in pi/omp/hermes"| SS
    SS --> PT2
    PT2 --> EM
    EM --> HOOKS
    HOOKS -->|EmitHooksResult| EH
```

### Emit sequence

```mermaid
sequenceDiagram
    participant User
    participant Cmd as commands/hook.ts
    participant MP as marketplace.ts
    participant Map as mapper.ts
    participant RS as hooks.ts / opencode-hooks.ts
    participant H as hooks.ts
    participant FS as Filesystem

    User->>Cmd: hook emit my-plugin --target pi
    Cmd->>MP: resolvePlugin(undefined, "my-plugin")
    MP-->>Cmd: pluginRoot
    Cmd->>Map: mapPluginToCanonical(pluginRoot, name, ".superskill-stage")
    Map->>FS: write .superskill-stage/hooks.json

    alt native hook target (codex/opencode/antigravity-cli/antigravity-ide)
        Cmd->>Cmd: prepareTargetInput(".superskill-stage", target)
        Cmd->>RS: emitCodexHooks / emitAntigravityHooks / emitOpenCodeNativeHooks
        RS->>FS: merge or write native hook config
        RS-->>Cmd: {count, message}
    else surrogate target (pi/omp/hermes)
        Cmd->>Cmd: surrogate = hermes→opencode, else pi
        Cmd->>Cmd: prepareTargetInput(".superskill-stage", surrogate)
        Cmd->>H: emitHooksForSurrogateTarget(target, surrogateDir, outputRoot, options, plugin)
        H->>H: emitPiNativeHooks (pi), emitPiStyleHooks (omp) or emitHermesHooks
        H->>FS: write ~/.pi/agent/extensions/superskill-<plugin>-<hook>.ts, ~/.omp/agent/hooks.json or ~/.hermes/hooks.json
        H-->>Cmd: {count, message}
    end

    Cmd-->>User: "Emitted N hook(s) to pi."
```

### Hook conversion (canonical → Pi native extensions)

For `pi`, `emitPiNativeHooks` (`pi-hooks.ts`) writes one native Pi extension module per command hook, `superskill-<plugin>-<hook>.ts`, into `~/.pi/agent/extensions/` (global) or `.pi/extensions/` (project). Each module maps its Pi event (`tool_call`, `tool_result`, `agent_end`, `input`, `session_start`, `session_shutdown`, `session_before_compact`) to a `superskill hook run` invocation with `SUPERSKILL_HOOK_HOST=pi`. It then applies the returned decision: deny blocks, `ask` → `ctx.ui.confirm`, Stop block → follow-up continuation. Full table: [04 §Plugin hook scripts](../04_DESIGN.md). The plugin's previous modules and its legacy `@vahor/pi-hooks` entries in Pi's `hooks.json` are removed first; user hooks and other plugins are untouched. Existing Pi installs keep running through the shim until the plugin is reinstalled (or `hook emit --target pi` is run).

For `omp`, `hook emit` still writes the Pi-style `@vahor/pi-hooks` config (`emitPiStyleHooks`, events via `CANONICAL_HOOK_EVENTS`); `superskill install` uses omp's native plugin CLI plus generated `hooks/pre|post` modules. For `hermes`, `emitHermesHooks` merges the plugin's entries into `~/.hermes/hooks.json` and leaves other hooks alone.

### Key source files

| File | Role |
|------|------|
| `apps/cli/src/commands/hook.ts` | Commander registration (6 subcommands: validate/evaluate/refine/evolve/emit + `run` registered via `registerHookRun`) + `emitHook` |
| `apps/cli/src/quality/hook.ts` | Hook-specific dimension evaluators (correctness, event-coverage, safety, pattern-match-quality) |
| `apps/cli/src/rubrics/hook.yaml` | Rubric criteria + weights + anchors |
| `apps/cli/src/hooks.ts` | Canonical → Pi-hooks (omp `hook emit`) conversion; `emitPiStyleHooks` / `emitHermesHooks` / `emitCodexHooks` / `emitAntigravityHooks`; per-target hook policy |
| `apps/cli/src/opencode-hooks.ts` + `templates/opencode-hook-module.txt` | Native OpenCode hook modules: `emitOpenCodeNativeHooks` |
| `apps/cli/src/pi-hooks.ts` + `templates/pi-hook-extension.txt` | Native Pi hook extensions: `emitPiNativeHooks`, ownership pruning, legacy shim pruning |
| `apps/cli/src/commands/install.ts` | `emitHooksForSurrogateTarget` (reused by `hook emit`) |
| `apps/cli/src/commands/hook-run.ts` | `run` subcommand: built-in registry (`cc/anti-hallucination`), plugin hook-script resolution + runner; `hookRun`, `resolveHookScript`, `runHookScript`, `registerHookRun` |
| `apps/cli/src/hook-host.ts` | Host adapters: Pi/omp payload normalization, neutral-result → Claude/Codex/omp/Pi translation (Pi gets the neutral JSON itself) |

The shared modules (`operations/*.ts`, `commands/helpers.ts`, `quality/dimensions.ts`, `store/*`) are documented in [`cmd_agent.md`](cmd_agent.md#key-source-files).
