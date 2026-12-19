---
schema_version: 1
name: Measure anti-hallucination v2 against baseline and prepare rollout evidence
status: done
template: standard
created_at: 2026-12-19T00:33:54.911Z
updated_at: "2026-12-19T02:02:58.932Z"
feature_id: H25
priority: P2
estimate_hours: 4

dependencies: ["0182", "0183"]
done_forced: "false"
done_reason: unforced close
---

## 0184. Measure anti-hallucination v2 against baseline and prepare rollout evidence

### Background

ADR-040 recorded 68% of 117 block reasons due solely to missing confidence labels. Existing scripts/ah-replay.ts and docs/design/quiet-guard-and-plugin-magents.md:87 provide baseline; H25 design specifies promotion thresholds.

**Refine corrections (2026-12-18)**
- Existing scripts/ah-replay.ts deliberately samples only previous blocks (lines 3-13, 65-95); block reduction is not recall or false-positive evidence for v2, whose scope expands. Add labeled allow and block cases and preserve the legacy invocation.
- Legacy RemainingBlock contains file paths and excerpts (scripts/ah-replay.ts:25-34,91); new report must export sanitized counters/IDs only.
- Fake provider fixtures test routing but cannot establish actual token savings or real task completion; mark unavailable usage/denominators separately and make promotion conditional. R7 is backed by actual completed planning handoff rather than duplicate implementation work.

### Requirements

- [x] R1. Produce a versioned reproducible JSON replay artifact with fixed labeled fixtures drawn from both blocked and allowed replies; compare pure v1/basic/shadow/standard/strict on identical inputs and scope. Measure unsupported-claim and fabricated-evidence recall, false-positive rate, actual token totals with repair/model cost provenance, latency, reuse and verified completion. Mark unavailable measurements explicitly; distinguish shadow observed verdict from v2 counterfactual.
- [x] R2. Apply H25 promotion criteria using measured denominators and comparable actual cost per correctly verified completion; when sample/measurement is insufficient or thresholds fail, retain basic as default and report reason. Do not treat fixture-only fake tokens or zero calls as observed model token savings.
- [x] R3. Verify H25 planning trace and manual handoff, run focused E2E and repo gates, attach repeatable results with fixture digests and revision/version; no raw private transcript, excerpt, full path or secrets in new artifact.

### Acceptance Criteria

- [x] AC1 — Shadow replay measures detection and cost before promotion (req: R1, R2, R3)
- [x] AC2 — Implementation plan is traceable and ready for handoff (req: R1, R2, R3)

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-19T00:34:28.965Z

**Decision:** retain basic default pending measured promotion thresholds; report unknown cost as unavailable. Depends on 0182 and 0183.

### Design

Depends on 0182 deterministic evaluator/typed verdict counters and 0183 explicit optional verification/report metrics. Existing scripts/ah-replay.ts:3-13 and replayTranscript at :65-95 select only old-block feedback because H21 policy was a subset; this sample cannot establish v2 recall or false positives over accepted replies. Preserve legacy replay output when existing caller invokes it; add a separate explicit mode to scripts/ah-replay.ts (--v2 <fixture manifest> --out <report path>) or a sibling replay entrypoint only if CLI compatibility requires it; choose existing script extension, no new dependency. Fixture schema v1 {id,input/payload,expected:[{claimId or exact fixture claim,verdict,category}],expectedV1Block,completion?}; synthetic fixtures plus locally sanitized, consented historical allow/block samples with reviewed labels and bounded sample manifest. Never sweep ~/.claude/projects for new evaluation automatically. Freeze fixed labels before evaluating candidate; report source provenance and corpus hash, sample counts by category, failed/unclassifiable cases. Assert valid external citation without confidence label, irrelevant citations, failed/duplicate tool receipts, made-up CLI flags, dirty/mismatched scope, malformed host payload, missing Spur, mode off/basic, no-model resolved paths. Use pure v1 verifyAntiHallucinationProtocol regardless of ambient env; compare candidate local evaluator and explicit bounded route with fake executable receipts separately from real provider runs, count shadow v1 output separately from v2 hypothetical verdict. 
Output schema v1 {schemaVersion,fixtureDigest,revision,toolVersions,modes:[{mode,counts,confusion,unsupportedRecall,fabricatedRecall,falsePositiveRate,latencyMs:{p50,p95},reuse:{hits,misses},tokens:{input,output,repair,decision,agent,total,source},completions:{correct,total},calls,capabilitySkips}],promotion:{eligible,reasons}}. Use null plus missing-reason for unavailable or zero-denominator metrics. Measure per fixture monotonic latency under same inputs/caps (warmup separately) and report p95 incremental local time; use actual provider/host usage records only if available and attributable, not token estimates as measured totals. Record true completion evidence (actual criterion receipts or labeled simulated cases explicitly labeled); no claim of real-world completion rates from synthetic artifacts. No raw texts/excerpts/private paths in new report, unlike legacy RemainingBlock. Store explicit run-scoped report in .spur/run/<runId>-ah-v2-replay.json (plus markdown summary if useful), repeat command with versioned manifest and same revision. 
Promotion gates per H25 design: no regression on valid v1 fixtures, improved unsupported/fabricated recall, FPR <= v1, p95 added local <=100ms measured, total tokens per correctly verified comparable completion <= v1 with complete usage data; no automatic mode change even on pass. If optional providers cannot meet caps report not exercised and promotion ineligible for claims needing provider evidence. R7 is an already-completed planning acceptance, use actual .spur/run/2697ac56-90aa-4dc3-8bdb-f66372730081-idea-handoff.md (all four READY, manual handoff) and task listing as trace, not a new feature implementation.

### Plan

- [ ] R1/R3: Write frozen sanitized allow/block labeled fixture manifest and tests in scripts/tests/ah-replay.test.ts before extending replay; include compound residual-proof negative and positive, unavailable provider/token/zero-denominator and dirty-source cases.
- [ ] R1: Extend existing replay with explicit --v2 mode, preserve legacy invocation; evaluate pure v1 vs local candidate/shadow counterfactual and explicit route with known fake fixtures, collect actual measured provider/host usage only in authorized bounded runs.
- [ ] R1/R2: Execute deterministic and optional bounded comparisons over identical labels, emit sanitized JSON artifact with hashes, timings, costs/completeness and outcome; record promotion decision and capability limits. Do not expose raw transcripts.
- [ ] R3: Check actual ideation handoff and dependencies; run focused replay/adapter tests, bun run lint/test/build/spur-check and feature verification only after implementation; attach concrete check evidence, sync docs and preserve environment default.

### Solution

| File | Lines | Summary |
| --- | --- | --- |
| `scripts/ah-v2-replay.ts` (new) | 1-635 | Explicit v2 replay engine: `parseManifest` (schema v1 validation), `runV2Replay` across off/v1/basic/shadow/standard/strict with frozen clock/scope, confusion matrices, unsupported/fabricated recall, FPR, p50/p95 latency, cache reuse, null-with-reason unavailable tokens/completions, sanitized failures, explicit bounded route aggregation, promotion gate (`eligible/reasons/defaultMode/promotedMode`); `runV2ReplayFromFile` writes sanitized JSON. |
| `scripts/ah-replay.ts` | 158-195 | `runCli(args)` added: `--v2 <manifest> --out <report>` writes report + compact summary, usage error exit 2; legacy positional invocation/output keys unchanged. |
| `scripts/tests/fixtures/ah-v2-replay/manifest.json` (new) | 1-260 | Frozen sanitized labeled manifest (12 cases: allowed valid citation, unsupported claim, fabricated/irrelevant citations, failed/duplicate receipts, invented CLI flag, stale scope, malformed payload, missing Spur, two no-model source proofs) with provenance/frozenAt and exact expected claim verdicts/categories. |
| `scripts/tests/fixtures/ah-v2-replay/evidence-doc.md` (new) | 1 | Stable source-fact fixture file for bounded exact-quote rereads (local proof + cache hit). |
| `docs/04_DESIGN.md` | 475-485 | v2 replay harness surface row + shipped 0184 measurement/gap summary (promotion ineligible, basic default retained). |
| `docs/design/anti-hallucination-v2.md` | 76-78 | Measured replay outcome recorded: recall improvement vs FPR regression, unavailable tokens/provider evidence, retained basic default. |
| `.spur/run/1912ba70-eda2-4ad0-a408-41486b174e54-ah-v2-replay.json` + `.md` | artifacts | Generated reproducible report (fixtureDigest `b8216d00…`, revision `8844d446…`, superskill 0.4.6 / bun@1.4.3) and sanitized summary, including explicit-route missing-Spur result and R7 handoff/task-trace verification. |
| `scripts/tests/ah-replay.test.ts` | 131-420 | Legacy tests preserved + frozen-manifest replay assertions, unavailable/zero-denominator null reasons, residual-proof negative/positive, CLI --v2/legacy in-process & subprocess, parseManifest rejection branches, default revision/versions + label mismatch fixtures. |
| Coverage fixtures (plugin tests) | tests files | Additional evidence/spur-verification/validate_response fixtures covering matcher fallback, rejected-record propagation, cache eviction, budget reads, descriptor/bounds/maker branches, decision value mappings and in-process explicit entrypoint paths (per-file ≥90% lines/functions). |

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R2 | MET | bunx biome check apps/cli/src/commands/hook-run.ts apps/cli/src/commands/script-run.ts apps/cli/tests/commands/hook-run.test.ts apps/cli/tests/commands/script-run.test.ts apps/cli/tests/commands/validate-response-twin.test.ts plugins/cc/scripts/anti-hallucination/ah_guard.ts plugins/cc/scripts/anti-hallucination/evidence.ts plugins/cc/scripts/anti-hallucination/pi-stop.ts plugins/cc/scripts/anti-hallucination/spur-verification.ts plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts plugins/cc/scripts/anti-hallucination/tests/evidence.test.ts plugins/cc/scripts/anti-hallucination/tests/pi-stop.test.ts plugins/cc/scripts/anti-hallucination/tests/spur-verification.test.ts plugins/cc/scripts/anti-hallucination/tests/validate_response.test.ts plugins/cc/scripts/anti-hallucination/validate_response.mjs plugins/cc/scripts/anti-hallucination/validate_response.ts scripts/ah-replay.ts scripts/ah-v2-replay.ts scripts/tests/ah-replay.test.ts scripts/tests/fixtures/ah-v2-replay/manifest.json (PASS), bun run test-pre-check (PASS) |
| R3 | MET | bunx biome check apps/cli/src/commands/hook-run.ts apps/cli/src/commands/script-run.ts apps/cli/tests/commands/hook-run.test.ts apps/cli/tests/commands/script-run.test.ts apps/cli/tests/commands/validate-response-twin.test.ts plugins/cc/scripts/anti-hallucination/ah_guard.ts plugins/cc/scripts/anti-hallucination/evidence.ts plugins/cc/scripts/anti-hallucination/pi-stop.ts plugins/cc/scripts/anti-hallucination/spur-verification.ts plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts plugins/cc/scripts/anti-hallucination/tests/evidence.test.ts plugins/cc/scripts/anti-hallucination/tests/pi-stop.test.ts plugins/cc/scripts/anti-hallucination/tests/spur-verification.test.ts plugins/cc/scripts/anti-hallucination/tests/validate_response.test.ts plugins/cc/scripts/anti-hallucination/validate_response.mjs plugins/cc/scripts/anti-hallucination/validate_response.ts scripts/ah-replay.ts scripts/ah-v2-replay.ts scripts/tests/ah-replay.test.ts scripts/tests/fixtures/ah-v2-replay/manifest.json (PASS), bun run test-pre-check (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

#### Findings

| Severity | File | Finding | Recommendation |
| --- | --- | --- | --- |
| P4 | `scripts/ah-v2-replay.ts:294` | Manifest `expected[].verdict` is shape-checked as string and cast to `VerdictValue`, not validated against the closed verdict vocabulary. | Validate membership if the manifest schema grows beyond the frozen fixture. |
| P4 | `scripts/tests/fixtures/ah-v2-replay/manifest.json:1` | Frozen manifest is synthetic-sanitized only (no consented historical allowed/blocked samples), so promotion evidence remains label-limited. | Add reviewed, consented historical samples before re-running promotion. |
| P4 | `scripts/ah-v2-replay.ts:267` | `revision` records committed HEAD, not dirty worktree state; the artifact's fixture digest/version still identify inputs. | Optionally record a dirty/status digest when replaying an uncommitted tree. |

#### Verdict

| Req | Status | Evidence |
| --- | --- | --- |
| R1 | MET | `scripts/ah-v2-replay.ts:365`, `:161`; manifest `scripts/tests/fixtures/ah-v2-replay/manifest.json`; tests `scripts/tests/ah-replay.test.ts:131`; gate:test:apps/cli |
| R2 | MET | `scripts/ah-v2-replay.ts:552-606`; tests `ah-replay.test.ts:131`, `:379`; gate:format-lint:changed, gate:rules:pre |
| R3 | MET | `scripts/ah-replay.ts:158`; `ah-v2-replay.ts:294`, `:621`; report artifact `.spur/run/1912ba70-eda2-4ad0-a408-41486b174e54-ah-v2-replay.json`; repo lint/test/build/spur-check; gate:format-lint:changed, gate:rules:pre |

| AC | Status | Evidence Type | Evidence |
| --- | --- | --- | --- |
| AC1 | MET | command | gate:test:apps/cli, gate:typecheck:apps/cli |
| AC2 | MET | command | gate:test:apps/cli, gate:typecheck:apps/cli |

Verdict: PASS

### References

docs/00_ADR.md:863; docs/design/quiet-guard-and-plugin-magents.md:87; docs/design/anti-hallucination-v2.md:55; scripts/ah-replay.ts.

### History

- 2026-12-19T02:00:40.632Z todo → wip (system)
- 2026-12-19T02:02:57.920Z wip → testing (system)
- 2026-12-19T02:02:58.924Z testing → done (system)

