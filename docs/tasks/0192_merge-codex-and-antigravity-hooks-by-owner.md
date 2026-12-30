---
schema_version: 1
name: Merge Codex and Antigravity hooks by owner
status: todo
template: feature-impl
created_at: 2026-12-29T23:13:28.445Z
updated_at: "2026-12-30T00:08:26.898Z"
feature_id: G7
priority: P1
tags:
  - hooks
  - codex
  - antigravity
  - bug
estimate_hours: 10

dependencies: ["0191"]
---

## 0192. Merge Codex and Antigravity hooks by owner

### Background

Installing one plugin replaces every other hook in the Codex and Antigravity hook files.

- Reproduced for plugins (cc, sp, kk, cc leaves only the last hook-owning plugin; buglog, 2026-12-22) and for a user's own entry. rulesync 58.0.0 does the same.
- Hermes already merges by owner through `mergeCanonicalHooks` and `reconcileOwnedHookEvents` in `apps/cli/src/hooks.ts`. Codex uses the same grouped shape.
- Antigravity has a second problem. 8.29.0 writes matchers such as `Bash`, while the vendored v58 source records that Antigravity reports `run_command`, `write_file` and similar names (agy 1.5.1). Its payload uses `toolCall`, which `normalizeHookPayload` does not recognize. Guards there probably never act. This is not yet confirmed on the installed agy 1.6.5.
- The Hermes merge treats an unreadable `hooks.json` as empty and overwrites it. Reusing it unchanged would spread that data loss.

**Refine corrections (2026-12-29)** (Codex 0.180.0 run live in isolated homes; agy 1.6.5 read from the hook documentation embedded in its binary, not run)
- "Translating matchers and payload makes Antigravity guards act" → wrong: agy blocks only on exit 0 with `{"decision":"deny"}`; a non-zero exit counts as a failed hook and the call proceeds. `superskill hook run` answers with exit 2 → R3 and Design add an `antigravity` host.
- "Antigravity Stop works with the `deny` profile" (`HOOK_TARGET_POLICY`) → wrong for 1.6.5: only `{"decision":"continue"}` keeps the agent running, and the payload has no last message → new R5.
- "Stop shape and several named groups are open" → documented: all named groups for an event run in sequence, and only PreToolUse and PostToolUse are wrapped with `matcher` → the single-group fallback is removed.
- "Codex may need the `hooks` feature flag" → no: hooks run without it, but only once trusted. Untrusted hooks were skipped with no warning seen → new R6.
- Codex honors exit 2 as a denial → verified live ("Command blocked by PreToolUse hook").
- "Switch `hook emit`" → it skips the target policy today → R4 requires the same policy as install.
- Estimate: R5, R6 and the output half of R3 add scope. The set value of 10 h is kept under the refine policy; about 13 h is more realistic.

### Requirements

- [ ] R1. Installing a plugin changes only that plugin's entries in `.codex/hooks.json` and in the Antigravity `hooks.json`. User entries, other plugins' entries and unknown top-level keys are kept, and reinstalling is idempotent.
- [ ] R2. An existing hook file that is unreadable or has an unexpected shape is left byte-identical, and the install reports a failure for that target. This also applies to Hermes, which shares the merge.
- [ ] R3. On Antigravity, canonical tool matchers become the names the installed client reports, and `superskill hook run` receives the canonical tool name and input. Deny and ask results are returned in the form agy honors: exit 0 with a JSON decision. A matcher with no confirmed name is reported during install.
- [ ] R4. Hook installation no longer calls rulesync or writes `.codex/config.toml`. Planning, receipts, dry-run, `update` and `hook emit` agree with the files written, and `hook emit` applies the same target policy as install.
- [ ] R5. On Antigravity, a blocking Stop result is returned as `{"decision":"continue"}` with its reason. `cc/anti-hallucination` is no longer installed there. It, and any hook on an event agy does not offer, is reported as skipped.
- [ ] R6. When an install adds or changes Codex hooks, its output says that Codex runs them only after the user trusts them. Superskill never writes trust state and never uses the trust bypass flag.

**Out of scope:** OpenCode (previous task), new canonical events, repair of hook entries that earlier installs already deleted, and an anti-hallucination Stop guard that reads agy's transcript.

**Seam:** `apps/cli/src/hooks.ts` and `apps/cli/src/hook-host.ts`.

### Acceptance Criteria

- [ ] AC1 — Preserve other owners' hooks on Codex and Antigravity (req: R1)
  - Given hook files with a user entry, another plugin's entries and an unknown key
  - When a plugin is installed, reinstalled, then installed with one hook fewer
  - Then only its own entries change, the second run leaves the file byte-identical and the dropped hook is gone
  - Verify: `apps/cli/tests/commands/install-hooks.test.ts`, through the real install command, for each target in both scopes; the cc, sp, kk, cc sequence keeps every plugin
- [ ] AC2 — Refuse to overwrite an unreadable hook file (req: R2)
  - Given a hook file with a syntax error for Codex, Antigravity and Hermes
  - When a plugin is installed
  - Then the file is byte-identical, the target is reported as failed with its path, and exit is non-zero
  - Verify: same test file
- [ ] AC3 — Fire tool-matched hooks on Antigravity (req: R3)
  - Given recorded payloads from the installed agy for its shell and file tools
  - When each payload is matched against the written matcher and piped to `superskill hook run` with a denying guard
  - Then the matcher selects it, the guard sees the canonical name and input, and the result is exit 0 with only `{"decision":"deny","reason":…}` on stdout; an `ask` result stays `ask`
  - Verify: fixture test in `apps/cli/tests/commands/hook-run.test.ts`, plus one live agy run with its log saved; if the live run cannot be done, record it as unverified
- [ ] AC4 — Install hooks without a rulesync call (req: R4)
  - Given a plugin with hooks and a runner that throws when asked for `hooks`
  - When install runs with dry-run and then for real
  - Then both succeed, planned and written paths match, `hook emit` produces the same entries, and `.codex/config.toml` is unchanged
  - Verify: same test file
- [ ] AC5 — Continue or skip Stop hooks on Antigravity (req: R5)
  - Given a plugin with a blocking Stop hook and a SessionEnd hook, and the cc plugin
  - When they are installed for Antigravity and a Stop payload is piped to `superskill hook run`
  - Then the Stop entry is a flat handler list, the output is `{"decision":"continue"}` with the reason, and install reports SessionEnd and `cc/anti-hallucination` as skipped
  - Verify: `apps/cli/tests/hook-host.test.ts` and `apps/cli/tests/commands/install-hooks.test.ts`
- [ ] AC6 — Tell the user that Codex hooks need trust (req: R6)
  - Given an isolated Codex home
  - When a plugin with hooks is installed, then reinstalled unchanged
  - Then the first run prints the trust notice, the second does not, and no trust state is written
  - Verify: `apps/cli/tests/commands/install-hooks.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:43.237Z

- **Add SessionEnd on Codex?** Deferred. rulesync 58.0.0 emits it and 8.29.0 does not. Keeping today's events separates the fix from a behavior change.
- **Restore entries lost in earlier installs?** Closed: not possible from the current files. Reinstalling each plugin restores its hooks.

#### Q&A entry — 2026-12-30T00:08:26.350Z

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:43.237Z

- **Add SessionEnd on Codex?** Deferred. rulesync 58.0.0 emits it and 8.29.0 does not. Keeping today's events separates the fix from a behavior change.
- **Restore entries lost in earlier installs?** Closed: not possible from the current files. Reinstalling each plugin restores its hooks.

#### Q&A entry — refine, 2026-12-29
- **Rebuild `cc/anti-hallucination` for agy now?** Closed: no. It cannot act there today, so removing it loses nothing. A working version must read `transcriptPath`, whose format is unchecked; that is separate work.
- **Mark the host with an environment prefix in the command?** Closed: no. `hookRunKey` requires the command to start with `superskill hook run`, so a prefix would break ownership. Detect agy by payload shape.

### Design

**What.** Extend the existing Hermes merge to Codex and Antigravity.

**Why.** The ownership code already exists and is tested. The new parts are two file shapes, one tool table and one host case.

| Target | File shape | Ownership |
| --- | --- | --- |
| Codex | `{ hooks: { Event: [{ matcher, hooks }] } }` | entries whose command is `superskill hook run <plugin> …` |
| Antigravity | `{ "<group>": { Event: […] } }` | group key `superskill-<plugin>` |

**Rules**

- Codex output keeps the events 8.29.0 supports: PreToolUse, PostToolUse, SessionStart, UserPromptSubmit, Stop and PreCompact.
- On Antigravity, PreToolUse and PostToolUse use `[{ matcher, hooks }]`. SessionStart and Stop are flat handler lists, although 8.29.0 wrote them wrapped. UserPromptSubmit, SessionEnd, PreCompact and Notification have no agy event.
- From the legacy Antigravity `rulesync` group, remove only the installing plugin's commands, and delete the group once empty.
- Do not write `[features] hooks = true`. Codex 0.180.0 runs hooks without it. Never override a user's `hooks = false`.
- Commands that do not start with `superskill hook run` carry no owner. They are kept and deduplicated by signature, as on Hermes.

**Antigravity host** (`hook-host.ts`)

- Add `antigravity` to `HookHost`. Select it when the stdin payload has `hookEventName` together with `conversationId` or `toolCall`. This wins over inherited variables such as `CLAUDE_PROJECT_DIR`.
- Input: `hookEventName`→`hook_event_name`, `toolCall.name`→`tool_name`, `toolCall.args`→`tool_input`, `transcriptPath`→`transcript_path`, `conversationId`→`session_id`, `continuationActive`→`stop_hook_active`. Use the payload's `cwd`: the hook process itself starts in the folder that holds `hooks.json`.
- Output: exit 0 with only the decision JSON, because agy parses stdout strictly. PreToolUse gives `deny` or `ask`; a blocking Stop gives `continue`; PostToolUse cannot block. `preToolUseByExitCode` must take this path too, so guards that print Claude-native JSON also work.

**Antigravity tools** (names present in the 1.6.5 binary; arguments from `vendors/rulesync/src/features/hooks/antigravity-hooks.ts:83-100` and its adapter)

| Canonical | agy names | Arguments |
| --- | --- | --- |
| `Bash` | `run_command` | `CommandLine`→`command` |
| `Read` | `view_file`, `read_file` | `AbsolutePath` or `Path`→`file_path` |
| `Write` | `write_to_file`, `write_file` | `TargetFile` or `Path`→`file_path`; `CodeContent` or `Content`→`content` |
| `Edit` | `replace_file_content`, `edit_file` | `TargetFile` or `Path`→`file_path`; `TargetContent` or `Target`→`old_string`; `ReplacementContent` or `Replacement`→`new_string` |

Expand each `|` alternative of a matcher through this table. Leave out and report alternatives with no row, such as `Grep`. If none remain, skip the hook; never fall back to match-all.

**Format reference.** `vendors/rulesync/src/features/hooks/{codexcli-hooks,antigravity-hooks,antigravity-hook-adapter}.ts`. Do not port the Node adapter script; `superskill hook run` already sits between the client and the guard.

### Plan

- [ ] 1. (R3) Record real agy payloads for its shell and file tools, and correct the tool table where they differ. If agy cannot run without real credentials, use the documented shapes and record the live check as unverified.
- [ ] 2. (R1, R2) Add failing tests for lost entries and for an unreadable file.
- [ ] 3. (R1, R2) Generalize the merge in `hooks.ts` and make unreadable input an error, for Hermes as well.
- [ ] 4. (R3, R5) Add the tool table and the `antigravity` case to host detection, `normalizeHookPayload`, `translateHookResult` and `preToolUseByExitCode`. Remove both Antigravity entries from the `cc/anti-hallucination` policy.
- [ ] 5. (R4, R6) Switch install, planning, update and `hook emit`; add the Codex trust notice; delete `TARGET_TO_RULESYNC_HOOKS` and `rulesyncHooksRelPaths` when unused.
- [ ] 6. (R4) Update `docs/03_ARCHITECTURE.md`, `docs/04_DESIGN.md` and `docs/05_FEATURES.md`, and close the 2026-12-22 buglog entry.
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
- `apps/cli/src/hooks.ts` — `reconcileOwnedHookEvents`, `mergeCanonicalHooks`, `HOOK_TARGET_POLICY`
- `apps/cli/src/hook-host.ts` — `normalizeHookPayload`
- `.spur/context/buglog.md`, 2026-12-22 OPEN entry

### History
