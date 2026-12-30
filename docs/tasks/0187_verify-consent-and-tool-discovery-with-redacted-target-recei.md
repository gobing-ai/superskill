---
schema_version: 1
name: Verify consent and tool discovery with redacted target receipts
status: todo
template: standard
created_at: 2026-12-29T20:18:16.031Z
updated_at: "2026-12-29T22:40:31.759Z"
feature_id: G6
priority: P0

dependencies: ["0185", "0186"]
estimate_hours: 12
---

## 0187. Verify consent and tool discovery with redacted target receipts

### Background

SS-MCP-004 · Feature G6 R6, R7. Install-only targets differ from execution targets. Use Spur G95 1750 and 1751 only for live endpoint verification. See packages/core/src/targets.ts:28 and docs/design/mcp-configuration-portability.md:106.

**Refine corrections (2026-12-29)**

- "Depends on 0185" → incomplete. The `installed` stage needs 0186's read-back → dependency on 0186 added.
- "Use Spur G95 1750 and 1751 only for live endpoint verification" → confirmed; both are `todo` in the sibling repo → they are not prerequisites. Acceptance uses a loopback fixture, and a live run is optional later evidence.
- Implied: the MCP SDK is available → only transitively through rulesync → the probe uses `fetch` for the three requests it needs; no new dependency.
- Implied: Superskill can probe a target's OAuth session → false. Tokens live in each client → those stages come from operator observation and are labelled as such.

### Requirements

- [ ] R1. Distinguish installation from verified connectivity. Each receipt records probe origin, timestamp and the highest proven stage. Current readiness expires after 24 hours and ends at once when a probe reports failed or revoked authentication; history remains. An empty permitted `bot_list` counts as success. No secret marker appears in receipts or output.
- [ ] R2. Limit remote verification to trusted actions. Network access happens only with `--probe`. Cross-origin redirects are refused before credentials are sent, only operator-named tools are called, and time and response size are bounded. Failures are recorded and exit non-zero.

**Out of scope:** probing stdio servers (this would launch a process; reports `stdio-probe-unsupported`), running OAuth flows, reading client token stores, calling tools with arguments, and server-side access control, which Spur enforces.

**Seam:** `packages/core/src/mcp/{probe,receipt}.ts`, `apps/cli/src/commands/mcp.ts`.

### Acceptance Criteria

- [ ] AC1 — Distinguish installation from verified connectivity (req: R1)
  - Given a loopback fixture that returns pending consent, then discovery, then an empty `bot_list`, using a synthetic secret
  - When the operator runs `mcp verify --probe` in each state and then revokes access
  - Then receipts show origin, timestamp and highest proven stage, readiness ends on revocation and after the expiry time, history remains and the secret appears nowhere
  - Verify: `apps/cli/tests/commands/mcp-verify.test.ts` with `Bun.serve` and an injected clock
- [ ] AC2 — Limit remote verification to trusted actions (req: R2)
  - Given one endpoint that redirects to a second origin and one whose tool description asks for another tool to be run
  - When a bounded probe starts
  - Then the second origin receives no request, only operator-named tools are called and the failure is visible in the receipt and exit code
  - Verify: `apps/cli/tests/commands/mcp-verify.test.ts`, asserting both servers' request logs

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T22:40:30.689Z

- **Where are receipts stored?** Closed: `<scopeRoot>/.superskill/mcp/receipts/<target>/<server>.json`, beside the ownership file and outside the plugin manifest.
- **How long is readiness valid?** Closed: 24 hours, one constant. Make it configurable only when someone needs it.
- **Who authorizes a tool call?** Closed: the operator, with `--call-tool`. Server annotations and descriptions grant nothing.
- **Use client diagnostics such as `grok mcp doctor` or `pi mcp list --json`?** Deferred, owner Robin: useful target-side evidence, but their output was not checked for stability.
- **Live Spur check?** Deferred until Spur 1750 and 1751 are done; not needed for acceptance.

### Design

**What.** `mcp verify` reads config back, optionally probes an HTTP endpoint and stores a redacted receipt.

**Why.** A written config proves nothing about sign-in or tools, and a probe from Superskill proves nothing about the target client.

**Frozen names.**

- CLI: `superskill mcp verify <source> --targets <list> [--no-global] [--probe] [--bearer-env <NAME>] [--expect-tool <name>...] [--call-tool <name>...] [--observed <stage>] [--json]`.
- `McpStage`: `generated | installed | authenticated | discovered | action-verified`.
- `McpReceiptV1`: `{ schemaVersion: 1, server, source, target, scope, mode, current, history }`. `current` and each history item hold `{ stage, origin, at, expiresAt, reason?, tools? }`. `origin` is `config-readback | superskill-probe | operator-observed`. `history` keeps the latest 20.
- Reason codes: `auth-required`, `auth-failed`, `cross-origin-redirect`, `timeout`, `response-too-large`, `missing-tool`, `protocol-error`, `stdio-probe-unsupported`, `not-installed`.

**Probe.** `initialize` → `notifications/initialized` → `tools/list` → each `--call-tool` with `{}`. Accept JSON and `text/event-stream` replies, and forward the returned session ID. Follow pagination within the limits. Use `redirect: 'manual'` and treat any cross-origin `Location` as failure. Limits: 10 s total, 1 MiB per response. HTTPS is required except on loopback.

**Stage rules.**

- Without `--probe`, the highest possible stage is `installed`, from 0186's read-back.
- 401 or 403 → `auth-required` when no credential was sent, else `auth-failed`; `current` drops to `installed`.
- A credential is read only from the variable named by `--bearer-env`, sent only to the definition's origin, and never stored.
- A superskill probe never claims that the target client is connected; output says so.
- `--observed` records what the operator saw in the client, with origin `operator-observed`.
- A missing `--expect-tool` is `missing-tool`. An empty result from a called tool is success.

**Redaction.** Store tool names only: no descriptions, payloads, headers or raw error bodies. Strip control characters from tool names before printing.

**Anti-patterns.** No retries that hide a failure. No probe from `plan`, `install` or `list`. No tool chosen because the server suggested it.

**Dependencies and handoff.** Assumes 0185's definitions and 0186's read-back; recheck both when done. 0188 reuses the receipt for Grok Bot and hosted setups. 0189 does not change receipts.

### Plan

- [ ] 1. (R1, R2) Build the loopback fixture: consent, revocation, discovery, empty `bot_list`, redirect, slow and oversized replies.
- [ ] 2. (R2) Write failing safety tests with request-log assertions, then implement `probe.ts`.
- [ ] 3. (R1) Write failing stage, expiry and redaction tests, then implement `receipt.ts`.
- [ ] 4. (R1, R2) Add `mcp verify`, and show verification age in `mcp list`.
- [ ] 5. (R1) Run the consent → discovery → revocation sequence through the CLI; search all output and receipts for the secret marker and keep the receipts as evidence.
- [ ] 6. Update `docs/04_DESIGN.md`, then run `bun run spur-check` and `bun run build`.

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

