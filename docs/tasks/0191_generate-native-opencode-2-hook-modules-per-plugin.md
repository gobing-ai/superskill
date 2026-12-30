---
schema_version: 1
name: Generate native OpenCode 2 hook modules per plugin
status: todo
template: feature-impl
created_at: 2026-12-29T23:13:28.444Z
updated_at: "2026-12-30T00:07:56.105Z"
feature_id: G7
priority: P0
tags:
  - hooks
  - opencode
  - bug
estimate_hours: 8

---

## 0191. Generate native OpenCode 2 hook modules per plugin

### Background

Plugin hooks do not run on OpenCode 2.x. This is a live defect, independent of the rulesync removal.

- rulesync 8.29.0 writes `export const RulesyncHooksPlugin`. OpenCode 2.0.32 rejects a file of that shape: "Plugin must export a default definition with an id and an effect or setup function". A probe with a default export and `setup(ctx)` loaded. Both ran on 2026-12-29 in isolated homes with `opencode run --standalone --print-logs`.
- Effect: the sp plugin's `careful-guard` and `task-write-guard` never run there, and the install still reports success.
- All plugins share one file, `rulesync-hooks.js`, so each install also replaces the previous plugin's hooks (buglog, 2026-12-22).
- Pi and OMP already use one generated module set per plugin: `apps/cli/src/pi-hooks.ts` and `apps/cli/src/omp-hooks.ts`.

**Refine corrections (2026-12-29)** (OpenCode 2.0.32, run live in isolated homes against a local fake model)
- "Module loads; blocking not proven" → verified: a throw in `execute.before` stopped the shell call, and the tool failed with the thrown message → AC1 requires the live call and drops the no-model escape.
- "Payload passes through unchanged" → incomplete: file tools send `path`, `oldString`, `newString`, `replaceAll`, so `task-write-guard` would see no `file_path` → Design adds a field map.
- "Tool names come from the vendored 2.3.2 record" → `shell`, `read`, `write`, `edit`, `glob`, `grep` confirmed on 2.0.32 → table fixed in Design.
- "Record lifecycle events in step 1" → observed; no `session.idle` or `session.deleted` seen → event table fixed in Design; only SessionEnd stays conditional.
- "A Hermes-only install appears to emit OpenCode hooks" → confirmed at `apps/cli/src/commands/install.ts:1317-1345` and `apps/cli/src/install-transaction.ts:539-553` → R4 requires the fix.
- "Switch `hook emit`" → today it calls `runRulesync` without `TARGET_TO_RULESYNC_HOOKS` or `applyHookTargetPolicy` → R4 requires the same policy as install.
- Module name `superskill-<plugin>-<n>-<event>.js` → differs from Pi for no reason → use Pi's `superskill-<plugin>-<hook>` stem.

### Requirements

- [ ] R1. Installing a plugin for OpenCode writes modules that OpenCode 2.x loads. PreToolUse denial blocks the tool call with the hook's reason. PostToolUse, SessionStart, UserPromptSubmit, Stop and SessionEnd run when 2.x offers a matching hook or event; an event without one is reported as skipped during install.
- [ ] R2. Ownership is per plugin. Reinstalling replaces only that plugin's modules, and a hook removed from the plugin is removed on disk. Files superskill did not generate are never changed.
- [ ] R3. The legacy `rulesync-hooks.js` is removed when it matches the generated shape. Install output names other plugins found in it, because they need a reinstall. A hand-edited file is kept and reported.
- [ ] R4. Install planning, receipts, dry-run, `superskill update` and `superskill hook emit` use the new paths. OpenCode is no longer in `TARGET_TO_RULESYNC_HOOKS`. `hook emit` applies the same target policy as install, and a Hermes-only install writes no OpenCode hook files.

**Out of scope:** OpenCode 1.x, new canonical events, MCP and skills.

**Seam:** new `apps/cli/src/opencode-hooks.ts` beside `pi-hooks.ts`.

### Acceptance Criteria

- [ ] AC1 — Run plugin hooks on OpenCode 2.x (req: R1)
  - Given a fixture plugin with a denying Bash guard and a SessionStart hook, installed into an isolated home
  - When `opencode run --standalone --auto --print-logs` runs with stdin closed against a local fake model that requests one shell call
  - Then the log has no "failed to load plugin" line, SessionStart ran once, the command had no effect and the tool error carries the guard's reason; the same run with an allowing guard executes the command
  - Verify: a script under `apps/cli/tests/` that saves the log; it reports skipped, never passed, when `opencode` is absent. The fake model is a local OpenAI-compatible `/chat/completions` stream, so no credentials or network are needed. The same run covers `write` and `edit` with a guard that reads `file_path`
- [ ] AC2 — Keep other plugins' OpenCode modules (req: R2)
  - Given plugins A and B installed and a user file in the same folder
  - When A is reinstalled with one hook fewer
  - Then A's removed module is gone while B's modules and the user file are byte-identical
  - Verify: `apps/cli/tests/opencode-hooks.test.ts`, through the real install command
- [ ] AC3 — Retire the legacy OpenCode hook file (req: R3)
  - Given one home with a generated `rulesync-hooks.js` and one with an edited copy
  - When a plugin is installed
  - Then the generated file is removed and its other plugins are named; the edited file is kept and reported
  - Verify: same test file
- [ ] AC4 — Plan and update the new OpenCode paths (req: R4)
  - Given a plugin with hooks
  - When install runs with dry-run, then for real, then `update` runs without upstream changes
  - Then dry-run writes nothing, its paths equal the installed ones, update reports no drift, `hook emit` lists the same modules, and a Hermes-only install creates nothing in the OpenCode plugin folder
  - Verify: extend `apps/cli/tests/commands/install-hooks.test.ts` and `install-manifest.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:42.745Z

- **Support OpenCode 1.x as well?** Closed: no. 2.0.32 is the installed version, and one format keeps the module small.
- **Wait for the version pin?** Closed: no dependency. This work removes a rulesync call and can ship first.
- **Fail open or closed when a guard crashes?** Closed: open, matching the existing Pi and OMP modules.

### Design

**What.** One generated module per declared hook, named `superskill-<plugin>-<hook>.js` with `-2`, `-3` suffixes for repeats (the `pi-hooks.ts` rule), in `.config/opencode/plugins/` (global) or `.opencode/plugins/` (project). Each has the superskill banner and a `// Plugin: <plugin>` header, like the Pi modules.

**Why.** Separate files make ownership a file listing. No JavaScript needs to be parsed or merged.

**Module contract**

- Default export `{ id, setup(ctx) }`.
- `ctx.tool.hook("execute.before" | "execute.after", …)` for tool events and `ctx.event.subscribe` for lifecycle events.
- The hook command receives the canonical Claude payload (`hook_event_name`, `tool_name`, `tool_input`, `cwd`) on stdin with `SUPERSKILL_HOOK_HOST=generic`. The module builds that shape itself, so `hook-host.ts` needs no change. It runs the command in `ctx.location.directory` and sends that as `cwd`.
- Exit 2 from PreToolUse throws with stderr as the reason. The `generic` host already turns `ask` into exit 2, so `ask` blocks here. Spawn failure, crash or timeout allows the call, as on Pi.
- Only `execute.before` can block. Events are observe-only, so a Stop hook runs but cannot make the agent continue.
- The event stream runs in the background: `setup` must return without awaiting it.

**Tool map** (observed on 2.0.32; unlisted tools keep their own name and input)

| OpenCode | Canonical | Input fields |
| --- | --- | --- |
| `shell` | `Bash` | `command` |
| `read` | `Read` | `path`→`file_path` |
| `write` | `Write` | `path`→`file_path`, `content` |
| `edit` | `Edit` | `path`→`file_path`, `oldString`→`old_string`, `newString`→`new_string`, `replaceAll`→`replace_all` |
| `glob`, `grep` | `Glob`, `Grep` | passed through; fields not observed |

**Event map**

| Canonical | OpenCode 2.0.32 | Data |
| --- | --- | --- |
| PreToolUse | `ctx.tool.hook('execute.before')` | `tool`, `input`, `sessionID`, `id` |
| PostToolUse | `ctx.tool.hook('execute.after')` | adds `status` and `result.content[].text` → `tool_response` |
| SessionStart | `session.created` | session id |
| UserPromptSubmit | `session.inbox.enqueued` | `data.item.payload.text` → `prompt` |
| Stop | `session.execution.succeeded` | session id |
| SessionEnd | `location.shutdown` | emitted only if step 1 shows the command finishes before exit; otherwise skipped |
| PreCompact, Notification | none observed | skipped and reported |

**Known limit.** `execute` runs model-written code. In the probe it could not reach the built-in shell ("Unknown tool 'shell'"). Whether tools it can reach pass through the hook is not verified; say so in the docs instead of claiming coverage.

**Reuse.** `readCanonicalHooks`, `applyHookTargetPolicy`, `flattenCanonicalHookEntries`, and the spawn and timeout code in `templates/pi-hook-extension.txt`.

**Format reference.** `vendors/rulesync/src/features/hooks/opencode-v2-plugin-generator.ts`. Do not port its process-tree handling or context injection; no plugin hook here needs them.

**Anti-patterns.** One shared file for all plugins, deleting files without the banner, or reporting a hook as emitted when its event was skipped.

### Plan

- [ ] 1. (R1) Save the payloads listed in Design as a fixture. Check whether a command started on `location.shutdown` finishes, and keep or drop SessionEnd accordingly.
- [ ] 2. (R1) Add the failing load-and-deny check.
- [ ] 3. (R1, R2) Add the template and `opencode-hooks.ts` with emit, list and prune functions modeled on `pi-hooks.ts`.
- [ ] 4. (R4) Switch install, `install-transaction.ts`, `update-plan.ts` and `hook emit` to it. Remove the OpenCode hook pass from Hermes-only installs in both planner and installer.
- [ ] 5. (R3) Add legacy file retirement.
- [ ] 6. (R4) Update `docs/03_ARCHITECTURE.md`, `docs/04_DESIGN.md` and `docs/05_FEATURES.md`, then the OpenCode part of the 2026-12-22 buglog entry.
- [ ] 7. Run the project gate.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `apps/cli/src/pi-hooks.ts`, `apps/cli/src/omp-hooks.ts`, `apps/cli/src/templates/pi-hook-extension.txt`
- `apps/cli/src/commands/install.ts:1317-1345`, `apps/cli/src/update-plan.ts:192-260`, `apps/cli/src/install-transaction.ts:505-545`
- `.spur/context/buglog.md`, 2026-12-22 OPEN entry

### History
