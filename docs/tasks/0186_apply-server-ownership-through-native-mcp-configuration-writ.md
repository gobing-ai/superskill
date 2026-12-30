---
schema_version: 1
name: Apply server ownership through native MCP configuration writers
status: todo
template: standard
created_at: 2026-12-29T20:18:16.031Z
updated_at: "2026-12-30T00:08:28.032Z"
feature_id: G6
priority: P0

dependencies: ["0185"]
estimate_hours: 16
---

## 0186. Apply server ownership through native MCP configuration writers

### Background

SS-MCP-003 · Feature G6 R4, R5. DSH models loaders as patch inserts. An update must retain other inserts and unknown fields. See packages/core/src/operations/dsh-mcp-patch.ts:5 and docs/design/mcp-configuration-portability.md:97.

**Refine corrections (2026-12-29)**

- Implied by the design matrix ("existing rulesync path where supported") → unsafe. rulesync 8.29.0 replaces the whole MCP table: `superskill install` for codex, pi and opencode deleted a pre-existing `mine` server, and Codex and JSONC comments were lost (reproduced 2026-12-29 in isolated homes; Antigravity lost `mine` through `runRulesync`) → MCP writes leave rulesync and use the entry-level writer below. This is live data loss, not only a missing feature.
- "An update must retain other inserts and unknown fields" → half true. `planDshMcpPatch` keeps other inserts and comments, but replaces the whole matching entry and matches by server name without knowing who wrote it → ownership is checked before it is called, and it gains removal.
- Implied: install manifests can hold server ownership → false. `InstallManifestV1` records whole-file hashes per plugin and target (`packages/core/src/operations/install-manifest.ts`) → a separate ownership file.
- Implied: preserving comments needs a new parser → false. Bun 1.4.3 provides `Bun.TOML.parse` and `Bun.JSONC.parse`, enough to prove a text splice changed only one entry → no new dependency.

### Requirements

- [ ] R1. Preserve unrelated client settings through the lifecycle. Install, reapply, update and remove change only the named server entry. All other bytes, comments, servers and the file mode survive, and the second apply writes nothing. This holds for `superskill install` and `superskill mcp install` on every writable matrix row.
- [ ] R2. Respect shared and external ownership. A server stays until its last owner is removed. An entry without an ownership record is never changed, adopted or deleted; a request to take it over reports `conflict`.

**Out of scope:** probes and receipts (0187), hosted platforms (0188), interrupted-run recovery and `--plan` input (0189), adopting or cleaning up entries written by earlier versions, and repairing configs already damaged by the rulesync path.

**Seam:** `packages/core/src/mcp/writers.ts`, `packages/core/src/mcp/ownership.ts`, `packages/core/src/rulesync.ts`, `packages/core/src/operations/dsh-mcp-patch.ts`, `apps/cli/src/commands/{install,mcp}.ts`, `apps/cli/src/{install-transaction,update-plan}.ts`.

### Acceptance Criteria

- [ ] AC1 — Preserve unrelated client settings through the lifecycle (req: R1)
  - Given TOML, commented JSONC, blank Antigravity and DSH patch fixtures with unrelated settings, a user server and mode 0600
  - When an owned entry is installed, reapplied, updated and removed through the CLI
  - Then the second apply writes nothing, the user server, comments, scope and mode survive, and the final bytes equal the originals (a blank Antigravity file may become `{}`)
  - Verify: `apps/cli/tests/commands/mcp.test.ts`, plus a case in `apps/cli/tests/commands/install.integration.test.ts` that fails before the fix
- [ ] AC2 — Respect shared and external ownership (req: R2)
  - Given two plugins that own the same compatible entry, and a user server with no ownership record
  - When the first plugin's ownership is removed and a different definition requests the user's server name
  - Then the shared entry stays for the second owner, the takeover reports `conflict` and the user entry is byte-identical
  - Verify: `packages/core/tests/mcp/ownership.test.ts` and `apps/cli/tests/commands/mcp.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T22:40:25.605Z

- **Use native client commands (`codex mcp add`) as the writer?** Closed: no, except Claude's user scope, where `.claude.json` also holds live client state. `codex mcp add` does preserve comments, but its flags lack `env_vars` and custom headers, and `opencode mcp` has no remove verb.
- **Add `jsonc-parser` or a TOML editor?** Closed: no new dependency. If the JSONC splice grows past a small scanner, ask Robin to approve `jsonc-parser` (already present transitively through rulesync).
- **Legacy entries without ownership?** Closed: treated as external. Report them; never adopt or delete.
- **Pi entries already written to Codex's config?** Closed: left in place as external, and mentioned in the install output.
- **Ship the data-loss fix first?** Recommended, for Robin to decide: Plan steps 1–4 can land as a standalone `fix:`.

### Design

**What.** An entry-level writer with an ownership record, used by both plugin installs and `superskill mcp`.

**Why.** rulesync treats the MCP table as its own output, so it deletes what it did not generate.

**Frozen names.**

- `spliceMcpEntry(text, format, name, rendered | null): string` in `writers.ts`. Pure. `null` removes. `format` is `toml | jsonc`; plain JSON uses `jsonc`.
- `McpOwnershipV1` in `ownership.ts`, stored at `<scopeRoot>/.superskill/mcp/ownership.json`: `{ schemaVersion: 1, entries: [{ path, name, owners: [{ target, source }], definitionDigest, renderedDigest }] }`. The key is real path plus name, because `antigravity-cli` and `antigravity-ide` share a global file.
- CLI: `superskill mcp install <source> --targets <list> [--no-global] [--dry-run] [--json]`, `superskill mcp uninstall <source> --targets <list> [--no-global] [--dry-run] [--json]`, `superskill mcp list [--no-global] [--json]`.
- Reason codes added: `unowned-entry`, `externally-edited`, `different-definition`, `stale-revision`, `unsafe-splice`.

**Splice rule.** Parse before and after with `Bun.TOML.parse` or `Bun.JSONC.parse`. The result must deep-equal the original with only that entry changed; otherwise return `unsafe-splice` and write nothing. TOML entries are the `[mcp_servers.<name>]` block and its subtables. Inline `mcp_servers = { … }` therefore refuses instead of guessing.

**Decision order.**

1. No live entry → `add`.
2. Live entry, no record → `conflict: unowned-entry`, even when identical.
3. Live digest differs from `renderedDigest` → `conflict: externally-edited`.
4. Same definition → `unchanged`; add the owner if new.
5. Different definition, requester is the only owner → `update`. Otherwise → `conflict: different-definition`.
6. Uninstall removes the owner, then the entry only when no owner remains.

**Write order.** Inside `withInstallMutationGuards`: re-read the file and compare `revision` → splice → temp file with the original mode → rename → read back and compare → write ownership. Refuse symlinked or out-of-scope paths with `assertSafeRootedPath`.

**Rendering.** Per target, from its own fixtures. rulesync's Codex output uses `type` and `headers`, while `codex mcp add` writes `url` and `bearer_token_env_var`; follow the client. A field the client cannot express is `unsupported`, never dropped.

**Integration.** `superskill install` stops passing the `mcp` feature to rulesync and calls the shared writer with the staged `mcp.json`; `--features mcp` keeps working. `pi` writes Pi's own file. Update `planRulesyncPaths`, `seedBlankAntigravityMcpConfigs`, receipt collection and `SharedConfigSource` in `apps/cli/src/update-plan.ts` so `superskill update` neither replays MCP through rulesync nor hashes whole shared files. Claude, omp and Grok plugin installs stay with their native installers. DSH passes the ownership check, then uses `planDshMcpPatch`, which gains removal.

**Anti-patterns.** No parse-and-reserialize of a user's file. No ownership inferred from matching content. No secret values in the ownership file or output.

**Dependencies and handoff.** Assumes 0185 delivers the definition type, matrix and planner; recheck the frozen names when it is done. 0187 uses the read-back function for its `installed` stage. 0189 adds recovery around the same write order.

### Plan

- [ ] 1. (R1) Add failing CLI tests that install a plugin with `mcp.json` over configs containing a user server, for codex, pi, opencode and antigravity-cli.
- [ ] 2. (R1) List splice failure cases (inline tables, dotted keys, trailing commas, comments beside the entry, blank file, CRLF), then implement `spliceMcpEntry`.
- [ ] 3. (R2) Implement ownership and the decision order with tests for each branch.
- [ ] 4. (R1, R2) Move plugin MCP writes off rulesync, correct the Pi path, and update the planning, receipt and update consumers. Step 1 tests pass.
- [ ] 5. (R1, R2) Add DSH ownership and removal; add `mcp install`, `mcp uninstall` and `mcp list`.
- [ ] 6. (R1) Run the full lifecycle per target in temporary homes and keep the before/after diffs as evidence.
- [ ] 7. Update `docs/03_ARCHITECTURE.md`, `docs/04_DESIGN.md` and the design doc's Codex/OpenCode/Antigravity row, then run `bun run spur-check` and `bun run build`.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

- Feature: [G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md)
- Decision: `docs/00_ADR.md`, ADR-047
- Design: [MCP configuration portability](../design/mcp-configuration-portability.md)
- Plan: [Implementation plan](../plans/2026-12-29-mcp-configuration-portability.md)
- Decision: `docs/00_ADR.md`, ADR-048 (rulesync retirement). Task 0193 depends on this one: afterwards no MCP write may call rulesync.

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)

