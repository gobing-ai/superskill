---
schema_version: 1
name: Distinguish Grok bundles from verified hosted connector setups
status: todo
template: standard
created_at: 2026-12-29T20:18:16.032Z
updated_at: "2026-12-29T22:40:34.871Z"
feature_id: G6
priority: P1

dependencies: ["0186", "0187"]
estimate_hours: 6
---

## 0188. Distinguish Grok bundles from verified hosted connector setups

### Background

SS-MCP-005, SS-MCP-006 · Feature G6 R8, R9. The existing bundle test verifies emitted content. A target observation is needed for higher confidence. Share receipts with bot-workspace C3 0037–0039. See apps/cli/tests/commands/install-grok-bot.test.ts:618 and docs/design/mcp-configuration-portability.md:70.

**Refine corrections (2026-12-29)**

- "The existing bundle test verifies emitted content" → confirmed at `apps/cli/tests/commands/install-grok-bot.test.ts:618`. `docs/04_DESIGN.md:377` marks host expansion of `${CURSOR_PLUGIN_ROOT}` as unverified → the bundle claims `generated` only.
- "Share receipts with bot-workspace C3 0037–0039" → those tasks exist, but in a separate repo → this task publishes the 0187 receipt format and makes no edits there.
- "Rakazo exposes an inbound server" → confirmed (`bot-workspace/vendors/rakazo/docs/mcp-server.md`). Rakazo also lets users add an HTTPS MCP server from **Integrations** (`bot-workspace/vendors/rakazo/README.md:181`) → outbound setup is `guided`, not `unsupported`.
- Muse and Grok Bot provider pages cited in the design doc → not re-fetched, so unverified → step 1 rechecks them before any guidance text is written.

### Requirements

- [ ] R1. Report a Grok Bot bundle as generated until proven live. `mcp plan` returns `bundle` for `grok-bot`; generating it records `generated`. Sign-in and discovery appear only from operator-supplied target-side evidence. The bundle keeps `${CURSOR_PLUGIN_ROOT}`.
- [ ] R2. Classify hosted setup by direction and evidence. `mcp plan` accepts `muse` and `rakazo` and returns `guided` or `unsupported` with a rationale, direction and evidence source. Rakazo's inbound `/api/mcp` is never reported as an outbound installation.

**Out of scope:** automating a provider UI or private API, edits in `bot-workspace`, adding hosted platforms to `INSTALL_TARGETS`, and changing how the Grok Bot bundle is built.

**Seam:** `packages/core/src/mcp/targets.ts`, `apps/cli/src/commands/mcp.ts`, the Grok Bot branch of `apps/cli/src/commands/install.ts`.

### Acceptance Criteria

- [ ] AC1 — Report a Grok Bot bundle as generated until proven live (req: R1)
  - Given a plugin that declares a server using `${PLUGIN_ROOT}`
  - When the operator generates the Grok Bot bundle and later records an observed sign-in and discovery
  - Then the bundle contains `${CURSOR_PLUGIN_ROOT}`, the first receipt says `generated` and later entries are labelled `operator-observed`
  - Verify: extend `apps/cli/tests/commands/install-grok-bot.test.ts`; receipt steps in `apps/cli/tests/commands/mcp-verify.test.ts`
- [ ] AC2 — Classify hosted setup by direction and evidence (req: R2)
  - Given Muse without a proven registration API, and Rakazo with an inbound server
  - When the operator plans an outbound connector for each
  - Then each result is `guided` or `unsupported` with rationale, `muse` never claims unattended setup and a Rakazo inbound URL returns `unsupported: inbound-endpoint`
  - Verify: `packages/core/tests/mcp/targets.test.ts` and `apps/cli/tests/commands/mcp.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T22:40:33.325Z

- **Are Muse and Rakazo install targets?** Closed: no. They are planning-only names in the MCP matrix, so default targets and `superskill install` do not change.
- **Can a bundle become `installed`?** Closed: no. Superskill cannot read a Grok Bot host's config, so later stages need operator observation.
- **How is a self-hosted Rakazo inbound URL detected?** Closed: only `https://app.rakazo.com/api/mcp` is rejected automatically, because other servers may use the same path. Guidance always states the direction.
- **Update bot-workspace 0037–0039?** Deferred, owner Robin: separate repo.

### Design

**What.** Matrix rows and guidance for places Superskill cannot configure directly.

**Why.** A generated file or a documented UI is easy to misreport as a working connection.

**Frozen names.**

- `HOSTED_MCP_PLATFORMS = ['muse', 'rakazo'] as const` in `packages/core/src/mcp/targets.ts`, accepted only by `mcp plan --targets`. `mcp install` refuses them with `guided-only`.
- `McpGuidance`: `{ direction: 'outbound', steps: string[], evidence: { source, checkedAt }, rationale }`, attached to `guided` and `unsupported` plan entries.
- Reason codes added: `inbound-endpoint`, `guided-only`, `account-dependent`, `requires-https`.

**Rules.**

| Platform | HTTPS definition | stdio definition |
| --- | --- | --- |
| grok-bot | `bundle` when it comes from a plugin, else `guided` | `bundle` when it comes from a plugin, else `unsupported` |
| muse | `guided: account-dependent` | `unsupported: requires-https` |
| rakazo | `guided`, through **Integrations** | `guided`, stating that the operator must enable stdio and allow the command |

A Rakazo definition pointing at `https://app.rakazo.com/api/mcp` is `unsupported: inbound-endpoint`. The rationale explains that this URL lets other clients call Rakazo.

**Receipts.** The Grok Bot bundle step in `install.ts` writes a 0187 receipt with mode `bundle` and stage `generated`. Later stages use `mcp verify --observed`. A Superskill probe of the endpoint does not raise the Grok Bot stage.

**Anti-patterns.** No provider endpoints guessed from documentation. No `installed` stage for bundle or guided modes. No new target adapter classes for guidance-only rows.

**Dependencies and handoff.** Assumes 0186's CLI verbs and 0187's receipt and `--observed`; recheck when done. The bot-workspace tasks can consume `McpReceiptV1` as published.

### Plan

- [ ] 1. (R2) Recheck the provider pages and the Rakazo docs; record URL and date in `evidence`. Use `unsupported` for any route that cannot be confirmed.
- [ ] 2. (R1) Extend the Grok Bot test with the `generated` receipt, then write it from the bundle step.
- [ ] 3. (R2) Write failing classification tests for each table cell and the inbound URL, then add the rows and guidance.
- [ ] 4. (R1, R2) Run plan, bundle and `--observed` through the CLI in a temporary home and keep the JSON as evidence.
- [ ] 5. Update `docs/04_DESIGN.md`, then run `bun run spur-check` and `bun run build`.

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

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)

