---
schema_version: 1
name: Distinguish Grok bundles from verified hosted connector setups
status: done
template: standard
created_at: 2026-12-29T20:18:16.032Z
updated_at: "2026-12-30T04:18:44.724Z"
feature_id: G6
priority: P1

dependencies: ["0186", "0187"]
estimate_hours: 6
done_forced: "false"
done_reason: unforced close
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

- [x] R1. Report a Grok Bot bundle as generated until proven live. `mcp plan` returns `bundle` for `grok-bot`; generating it records `generated`. Sign-in and discovery appear only from operator-supplied target-side evidence. The bundle keeps `${CURSOR_PLUGIN_ROOT}`.
- [x] R2. Classify hosted setup by direction and evidence. `mcp plan` accepts `muse` and `rakazo` and returns `guided` or `unsupported` with a rationale, direction and evidence source. Rakazo's inbound `/api/mcp` is never reported as an outbound installation.

**Out of scope:** automating a provider UI or private API, edits in `bot-workspace`, adding hosted platforms to `INSTALL_TARGETS`, and changing how the Grok Bot bundle is built.

**Seam:** `packages/core/src/mcp/targets.ts`, `apps/cli/src/commands/mcp.ts`, the Grok Bot branch of `apps/cli/src/commands/install.ts`.

### Acceptance Criteria

- [x] AC1 — Report a Grok Bot bundle as generated until proven live (req: R1)
  - Given a plugin that declares a server using `${PLUGIN_ROOT}`
  - When the operator generates the Grok Bot bundle and later records an observed sign-in and discovery
  - Then the bundle contains `${CURSOR_PLUGIN_ROOT}`, the first receipt says `generated` and later entries are labelled `operator-observed`
  - Verify: extend `apps/cli/tests/commands/install-grok-bot.test.ts`; receipt steps in `apps/cli/tests/commands/mcp-verify.test.ts`
- [x] AC2 — Classify hosted setup by direction and evidence (req: R2)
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

- [x] 1. (R2) Recheck the provider pages and the Rakazo docs; record URL and date in `evidence`. Use `unsupported` for any route that cannot be confirmed.
- [x] 2. (R1) Extend the Grok Bot test with the `generated` receipt, then write it from the bundle step.
- [x] 3. (R2) Write failing classification tests for each table cell and the inbound URL, then add the rows and guidance.
- [x] 4. (R1, R2) Run plan, bundle and `--observed` through the CLI in a temporary home and keep the JSON as evidence.
- [x] 5. Update `docs/04_DESIGN.md`, then run `bun run spur-check` and `bun run build`.

### Solution

Goal: report a Grok Bot bundle as `generated` only until operator evidence arrives, and classify hosted Muse/Rakazo setups by direction and evidence source so an inbound endpoint or an account-dependent UI is never reported as an unattended outbound install. Non-goals: automating a provider UI or private API, edits in bot-workspace, adding hosted platforms to `INSTALL_TARGETS`, changing how the Grok Bot bundle is built. Addresses R1, R2 (AC1, AC2).

| File | Change |
| --- | --- |
| `packages/core/src/mcp/targets.ts:201-227` | `HOSTED_MCP_PLATFORMS = ['muse','rakazo']`, `McpPlanTarget`, `isHostedMcpPlatform`, `McpGuidance { direction, steps, evidence, rationale }`, `RAKAZO_INBOUND_ENDPOINT` |
| `packages/core/src/mcp/targets.ts:352-365` | Evidence constants with the checked date (2026-12-29) and source URL / sibling-repo line for Muse, Grok Bot and Rakazo |
| `packages/core/src/mcp/targets.ts:373-440` | `planHostedEntry`: `muse` HTTPS → `guided: account-dependent` (Settings → Connectors / ask Muse, never unattended), stdio → `unsupported: requires-https`; `rakazo` inbound URL → `unsupported: inbound-endpoint` (direction `inbound`, rationale naming other clients calling Rakazo), stdio → `guided` requiring `MCP_STDIO_ENABLED=true` + `MCP_STDIO_ALLOWED_COMMANDS`, HTTPS → `guided` via Integrations |
| `packages/core/src/mcp/targets.ts:449-485` | `planGrokBotStandalone`: standalone HTTPS → `guided` (desktop app Add a custom connector, Remote HTTPS), standalone stdio → `unsupported`; plugin sources keep `bundle` with `${CURSOR_PLUGIN_ROOT}` |
| `packages/core/src/mcp/targets.ts:495-530` | `planMcp` accepts `McpPlanTarget[]` and routes hosted names through `planHostedEntry`, grok-bot standalone through `planGrokBotStandalone` |
| `packages/core/src/mcp/definition.ts:38-80` | Reason codes added: `inbound-endpoint`, `guided-only`, `account-dependent`, `requires-https` |
| `apps/cli/src/commands/mcp.ts:146-160` | `mcp plan --targets` accepts hosted platform names, unknown values report `unknown plan target` |
| `apps/cli/src/commands/mcp.ts:228-236` | `mcp install`/`uninstall`/`verify` refuse hosted names with `guided-only` (exit 2, nothing written) |
| `apps/cli/src/commands/install.ts:2186-2214` | The Grok Bot bundle step writes a `mode: bundle`, `stage: generated`, `origin: config-readback` receipt per server from the staged (pre-substitution) `mcp.json` |
| `packages/core/tests/mcp/targets.test.ts:126-228` | AC2 hosted classification tests plus the updated grok-bot plugin/standalone rows |
| `apps/cli/tests/commands/mcp.test.ts:283-352` | AC2 through the CLI: `mcp plan --targets muse,rakazo --json` entries/guidance and `mcp install --targets muse` → `guided-only` |
| `apps/cli/tests/commands/mcp-verify.test.ts:262-322` | AC1 receipt steps: bundle `generated` then `--observed authenticated` / `--observed discovered` labelled `operator-observed`, no `installed` entry |
| `apps/cli/tests/commands/install-grok-bot.test.ts:648-681` | AC1 bundle emission keeps `${CURSOR_PLUGIN_ROOT}` and writes the `generated` bundle receipt |
| `docs/04_DESIGN.md:396,411` | Document hosted plan targets, guidance and reason codes |
| `docs/design/mcp-configuration-portability.md:81` | Record the hosted classification and the checked evidence date |

Checks run (narrow, inside the execution tree):
- `(cd packages/core && bun test tests/mcp)` → all pass (targets 11 pass).
- `(cd apps/cli && bun test tests/commands/mcp.test.ts tests/commands/mcp-verify.test.ts)` → 17 pass.
- `(cd apps/cli && bun test tests/commands/install-grok-bot.test.ts --test-name-pattern 0188)` → 1 pass.
- Core + CLI typecheck exit 0.
- CLI probe in a temporary home: `install grok-bot --materialize plugin` exit 0 with `${CURSOR_PLUGIN_ROOT}` in the bundle and a `generated` receipt; `mcp plan --targets muse,rakazo,grok-bot` exit 0; `mcp verify --observed` exit 0 for authenticated then discovered; `mcp install --targets muse` exit 2 `guided-only`; artifact `.spur/run/0188-mcp-hosted-evidence.json`.

Plan step 1 evidence: Muse page `https://www.meta.com/en-gb/help/superintelligence/1687253048996149/` (connectors in Settings / custom connector by asking Muse; no registration API), Grok Bot page `https://docs.grok.com/grok-bot/computer-and-apps` (Add a custom connector in the desktop app), Rakazo `bot-workspace: vendors/rakazo/README.md line 180` and `docs/mcp-server.md line 7` — all checked 2026-12-29.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |
| R2 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC2 | MET | command | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

- Feature: [G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md)
- Decision: `docs/00_ADR.md`, ADR-047
- Design: [MCP configuration portability](../design/mcp-configuration-portability.md)
- Plan: [Implementation plan](../plans/2026-12-29-mcp-configuration-portability.md)

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)
- 2026-12-30T04:17:13.651Z todo → wip (system)
- 2026-12-30T04:18:43.768Z wip → testing (system)
- 2026-12-30T04:18:44.718Z testing → done (system)

