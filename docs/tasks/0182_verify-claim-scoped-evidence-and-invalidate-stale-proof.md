---
schema_version: 1
name: Verify claim-scoped evidence and invalidate stale proof
status: done
template: standard
created_at: 2026-12-19T00:33:54.909Z
updated_at: "2026-12-19T01:23:13.580Z"
feature_id: H25
priority: P2
estimate_hours: 6

dependencies: ["0181"]
done_forced: "false"
done_reason: unforced close
---

## 0182. Verify claim-scoped evidence and invalidate stale proof

### Background

Current verifier accepts source regex or any recognized turn tool name (plugins/cc/scripts/anti-hallucination/ah_guard.ts:595). ADR-045 and design § Claim and evidence contract define the replacement evidence seam.

**Refine corrections (2026-12-18)**
- Current Claude transcript parser only extracts tool names (ah_guard.ts:250,290-329,380-440), not paired results. Pair IDs and reject failure/ambiguous records; other host payloads remain text-only when their result shape is unverified.
- A cache inside a one-shot CLI cannot reuse across sessions. Limit first implementation to bounded invocation/session reuse and revalidate reopened artifacts; do not promise a durable cache.
- Citation existence and successful process status do not establish semantic entailment. Freeze exact supported deterministic forms and insufficient fallback; shadow comparison is observable via in-memory result/explicit replay, without raw live transcript persistence.

### Requirements

- [x] R1. Classify material API/tool/local/ADR/test/completion claims; produce a claim-specific supported/contradicted/insufficient verdict from matched, actual successful evidence; unsupported grammar or unavailable provenance remains insufficient. A mere citation, tool name or zero exit cannot certify a claim.
- [x] R2. Bind verified proof to exact claim text, canonical project scope, content digest including dirty sources, source/tool version when applicable and freshness; reuse only after revalidation. Limit to 20 claims/32 records, no persistent database; distinguish per-process cache hits from reopened artifacts.
- [x] R3. Keep Stop local-only: preserve early allow and v1 shadow verdict, return a bounded sanitized comparison summary to explicit/replay callers, enforce one corrective response and 100ms additional local work target with fail-open or insufficient on missing context/deadline. Never emit raw transcript, secrets, or untrusted instructions.

### Acceptance Criteria

- [x] AC1 — Evidence supports individual claims and verified outcomes (req: R1, R2, R3)
- [x] AC2 — Evidence invalidation and trust limits prevent stale reuse (req: R1, R2, R3)

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-19T00:34:27.975Z

**Decision:** use a bounded session evidence cache and exact claim/source digest; no persistent new database. Depends on 0181 mode parity.

### Design

Depends on 0181 AhMode and evaluateResponse; retain pure v1 verifyAntiHallucinationProtocol. Add plugin-local evidence.ts for typed Claim, Evidence, Verdict and evaluateEvidence(input, scope, deadline) returning per-claim verdicts and aggregate counters. Claim IDs are SHA-256 of exact trimmed claim plus canonical scope (do not collapse semantically relevant whitespace inside quoted source). Evidence fields follow docs/design/anti-hallucination-v2.md:33; distinguish observations from semantic inference, never promote an unvalidated caller-provided record to support. 
Use conservative recognizers for explicit factual assertions in existing requiresExternalVerification and exact local/CLI/test/ADR assertion forms. v1 text citation patterns are candidates only. Support an exact source fact only when a bounded safe local reread mechanically establishes it (e.g. exact quoted declaration/ADR text), or a successful structured receipt proves that precise command/criterion; absence alone does not prove contradiction, select insufficient where grammar, semantic entailment or provenance is ambiguous. No generic natural-language entailment promise. Do not parse/run arbitrary shell from claims, no subprocess/network in Stop. For external source/tool/CLI claims, a matched actual result must establish exact proposition and applicable version; missing supported proof stays insufficient, never trust a fabricated citation. 
Extend ah_guard.ts's existing Claude bounded transcript parsing without duplicate full reads: pair same-turn tool_use.id to tool_result.tool_use_id, require unique IDs, valid host result shape, no is_error, same turn/non-sidechain; reject unknown, duplicate, stale, truncated or malformed pairs. Successful output is only candidate proof, not proof of every claim. Current resolveStopContext exposes turnTools names only; legacy text-only, Codex/Pi/omp messages without compatible result shape remain insufficient for those facts. Preserve v1 turn names and early allow paths; host-specific new adapters only if concrete fixtures prove shape. Local scope defaults to canonical process cwd (validate host project context, reject off-root paths including symlink escape, nonregular files and secret-bearing paths/content); no blind citation filesystem traversal, no reread raw large files. Bounded reads (max 64KiB per source, <=32 records, transcript tail cap), check monotonic 100ms deadline before/after each bounded operation; report deadline exhausted and never block on a partial evaluation. Hash current source bytes on each cache reuse; reject dirty mismatch, wrong tool/source version, scope mismatch, unknown version for version-dependent proof and mutable facts >24h. Dedup cache in one invocation or Pi session only if scoped and revalidated; cross-process reuse reopens verifiable artifacts, no fabricated persistence or indefinite reuse. Do not write private logs from Stop: shadow preserves exact v1 outward verdict and produces only sanitized in-memory counters/verdict reason codes for replay or explicit report. Explicit callers can save aggregate reports. Standard/strict local path blocks only material external contradiction or insufficient with meaningful claim-specific evidence reason; local ambiguous claims remain insufficient at explicit point; preserve tagged feedback and host/Pi loop cap. Define reason codes supported-exact, contradicted-exact, missing-proof, invalid-proof, stale-proof, unsupported-shape, budget. 0183 consumes structured result at explicit points; 0184 consumes comparison counters. No additional host config or duplicated completion gate.

### Plan

- [ ] R1/R3: Pin fixtures in existing ah_guard.test.ts and new evidence.test.ts under plugin tests for matching successful/failing/duplicate/unpaired/previous-turn tool_result, sidechain, fake source citation, unrelated success, wrong command/count, source proof and text-only fallbacks. Include actual trigger halves in residual-proof negatives.
- [ ] R1/R2: Implement typed local evaluation and source/receipt validation in evidence.ts; extend bounded transcript resolver with candidate results; use canonical path confinement, bounded file reads, version/digest/freshness checks and cache hit/miss counters. Test dirty files, symlink escape, stale versions, secret-bearing data and failing receipt.
- [ ] R3: Wire mode-aware local evaluator and shadow counters, deadline/overflow handling and bounded repair tag into shared guard/validator; no external calls from hook. Exercise real host adapter fixtures in hook-run.test.ts, script-run.test.ts and pi-stop.test.ts; assert v1/loop/deny outputs and no child process calls.
- [ ] R1/R2/R3: Regenerate staged bundle, run targeted tests and repo gates, document exact recognized evidence forms and unsupported shape fallback; expose internal typed evaluator and sanitized counters to 0183/0184.

### Solution

| File | Lines | Summary |
| --- | --- | --- |
| `plugins/cc/scripts/anti-hallucination/evidence.ts` (new) | 1-932 | Claim-scoped deterministic evaluator: conservative `classifyClaims`, sha256 `claimIdFor(text, scope)`, `createEvidenceCache`, `evaluateEvidence(input, scope, deadline)` with frozen supported forms (matched test counts/receipts, version results, CLI flags, confined exact source rereads), `missing-proof`/`invalid-proof`/`stale-proof`/`unsupported-shape`/`budget` reasons, 20-claim/32-record/64 KiB/24h/100 ms bounds and sanitized output only. |
| `plugins/cc/scripts/anti-hallucination/ah_guard.ts` | 278-480 | Single-parse transcript pairing `extractTurnContext` / `extractTurnToolEvidence`: unique same-turn non-sidechain tool_use↔tool_result pairs with valid non-error shape; rejects error/duplicate/unmatched/previous-turn/sidechain/malformed/truncated records; `turnEvidence` on `ResolvedStopContext`. |
| `plugins/cc/scripts/anti-hallucination/ah_guard.ts` | 781-905 | `ResponseEvaluationOptions`, `evaluateLocalEvidence` (deadline + cwd scope), `evaluateVerifiedClaims` (blocks material contradicted/insufficient external claims with tagged reason; degrades to v1 on budget), `evaluateResponse` standard/strict routing; `runStopGuard` shadow keeps v1 outward + in-memory `comparison`, off/basic envelopes unchanged. |
| `plugins/cc/scripts/anti-hallucination/pi-stop.ts` | 25-48 | Pi guard owns a session-scoped `createEvidenceCache()` (cleared on `session_start`) and passes it to `runStopGuard`. |
| `plugins/cc/scripts/anti-hallucination/validate_response.mjs` | regenerated | Portable Node twin rebuilt (`bun run build:scripts`, Bun-free) carrying the evidence evaluator for standard/strict mode parity. |
| `docs/04_DESIGN.md` | 472-484 | Evidence evaluator surface row + shipped 0182 behavior (available forms, bounds, fallback). |
| `plugins/cc/skills/anti-hallucination/references/guard-implementation.md` | 36-72 | New "Claim-scoped evidence (0182)" contract: frozen deterministic forms, transcript pairing rules, reason codes, bounds, shadow/standard semantics. |
| `plugins/cc/skills/anti-hallucination/SKILL.md` | 206 | Mode paragraph updated: standard/strict use claim-scoped local evaluator; unsupported forms stay insufficient. |
| `plugins/cc/scripts/anti-hallucination/tests/evidence.test.ts` (new) | 1-345 | Fixtures for classification (incl. residual-proof local negative), claimId scope/whitespace, supported/contradicted/insufficient forms, fake citation, wrong command/count, failing receipt, version/flag/source proof, traversal/symlink/secret/nonregular paths, 64 KiB bound, 24h + version staleness, malformed/duplicate/self-certified records, cache hit/miss + dirty-source revalidation, truncation caps and budget degradation. |
| `plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts` | 1409-1595 | Pairing fixtures (success/failing/duplicate/unpaired/previous-turn/sidechain/malformed/truncated), shadow byte parity + sanitized comparison, standard allow/contradiction/budget-fallback/local-insufficient, updated evaluateResponse mode dispatch. |
| `apps/cli/tests/commands/hook-run.test.ts` | 617-685 | Compiled hook: standard allows a paired transcript receipt while basic blocks; shadow preserves v1 output. |
| `apps/cli/tests/commands/script-run.test.ts` | 147-193 | Adapter mode fixtures incl. standard/strict tagged `missing-proof` reason. |
| `plugins/cc/scripts/anti-hallucination/tests/validate_response.test.ts` | 35-50, 170-240 | Validator mode parity and standard/strict claim-reason fixture. |
| `plugins/cc/scripts/anti-hallucination/tests/pi-stop.test.ts` | 67-110 | Pi off/shadow/standard/invalid parity + session cache. |
| `apps/cli/tests/commands/validate-response-twin.test.ts` | 44-80 | Portable Node twin off/shadow/invalid + standard/strict reason fixtures. |

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R3 | MET | bunx biome check apps/cli/src/commands/hook-run.ts apps/cli/src/commands/script-run.ts apps/cli/tests/commands/hook-run.test.ts apps/cli/tests/commands/script-run.test.ts apps/cli/tests/commands/validate-response-twin.test.ts plugins/cc/scripts/anti-hallucination/ah_guard.ts plugins/cc/scripts/anti-hallucination/evidence.ts plugins/cc/scripts/anti-hallucination/pi-stop.ts plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts plugins/cc/scripts/anti-hallucination/tests/evidence.test.ts plugins/cc/scripts/anti-hallucination/tests/pi-stop.test.ts plugins/cc/scripts/anti-hallucination/tests/validate_response.test.ts plugins/cc/scripts/anti-hallucination/validate_response.mjs plugins/cc/scripts/anti-hallucination/validate_response.ts (PASS), bun run test-pre-check (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

#### Findings

| Severity | File | Finding | Recommendation |
| --- | --- | --- | --- |
| P4 | `plugins/cc/scripts/anti-hallucination/evidence.ts:765` | One module carries classification, record validation, matchers, source reread and cache (~930 lines). | Acceptable for 0182; split matchers/routing when 0183 adds optional Spur verification. |
| P4 | `plugins/cc/scripts/anti-hallucination/evidence.ts:799` | Cache hit/miss counters are per `evaluateEvidence` call, not cumulative across a session cache. | 0184 replay must sum counters across calls rather than reading only the last call. |

#### Verdict

| Req | Status | Evidence |
| --- | --- | --- |
| R1 | MET | `evidence.ts:268`, `:765`; tests `evidence.test.ts:95`, `ah_guard.test.ts:1409`; gate:test:apps/cli |
| R2 | MET | `evidence.ts:291`, `:317`, `:502`, `:694`; tests `evidence.test.ts:209`; gate:test:apps/cli |
| R3 | MET | `ah_guard.ts:821`, `:839`, `:874`; tests `ah_guard.test.ts:1480`; `pi-stop.ts:25`; gate:format-lint:changed, gate:rules:pre, gate:test:apps/cli |

| AC | Status | Evidence Type | Evidence |
| --- | --- | --- | --- |
| AC1 | MET | command | gate:test:apps/cli, gate:typecheck:apps/cli |
| AC2 | MET | command | gate:test:apps/cli, gate:typecheck:apps/cli |

Verdict: PASS

### References

ADR-040; plugins/cc/scripts/anti-hallucination/ah_guard.ts:595; docs/design/anti-hallucination-v2.md:33.

### History

- 2026-12-19T01:22:26.422Z todo → wip (system)
- 2026-12-19T01:23:12.888Z wip → testing (system)
- 2026-12-19T01:23:13.576Z testing → done (system)

