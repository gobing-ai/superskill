---
schema_version: 1
name: Introduce optional anti-hallucination modes across host entry points
status: done
template: standard
created_at: 2026-12-19T00:33:54.904Z
updated_at: "2026-12-19T01:06:08.032Z"
feature_id: H25
priority: P2
estimate_hours: 3

done_forced: "false"
done_reason: unforced close
---

## 0181. Introduce optional anti-hallucination modes across host entry points

### Background

ADR-045 and docs/design/anti-hallucination-v2.md specify the opt-in environment contract. Current shared guard is plugins/cc/scripts/anti-hallucination/ah_guard.ts:646; Pi adapter calls it at plugins/cc/scripts/anti-hallucination/pi-stop.ts:33; compiled dispatch at apps/cli/src/commands/hook-run.ts:413.

**Refine corrections (2026-12-18)**
- Initial plan omitted compiled script-run's ccValidateResponse and tracked staged .mjs; both are verified normal entry points (apps/cli/src/commands/script-run.ts:62, package.json:24). Cover both and pass caller-provided env rather than ambient env in compiled runners.
- Off before all input inspection was ambiguous: existing bounded stdin adapters read before the guard (validate_response.ts:48, hook-run.ts:492); off bypasses transcript parsing/source reads and verification while preserving stdin drainage.
- Preserve pure v1 verifyAntiHallucinationProtocol for replay and avoid ambient mode leakage; shadow/standard/strict use basic enforcement until 0182 supplies the local evaluator.

### Requirements

- [x] R1. Resolve SUPERSKILL_AH_MODE once per invocation via plugin-owned resolver (exact lowercase off/basic/shadow/standard/strict; undefined/empty basic; any other value basic with one stderr diagnostic that does not echo the invalid value).
- [x] R2. Preserve byte-for-byte existing basic hook and validator outputs and exit semantics, shadow emits the basic verdict, off allows before transcript parsing or source reads. Use the same local mode routing for runStopGuard, direct validator, compiled hook/script, Pi settlement and generated staged validator; standard/strict initially report local v2 unavailable at explicit verification points and retain basic enforcement until 0182.
- [x] R3. Regenerate the tracked portable validate_response.mjs through bun run build:scripts; document env key/manual host opt-in, no external config or mandatory dependency. Verify hook block/deny profiles, direct and staged validator, compiled script/hook and Pi native settlement.

### Acceptance Criteria

- [x] AC1 — Mode resolution preserves the default and host parity (req: R1, R2, R3)

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-19T00:34:27.294Z

**Decision:** environment-only policy; basic remains v1, shadow preserves v1, no new config. See ADR-045. Dependencies: none.

### Design

In plugins/cc/scripts/anti-hallucination/ah_guard.ts introduce AhMode and resolveAhMode(raw: string | undefined): AhMode; emit invalid-mode diagnostic once at invocation boundary using the existing stderr path (logger.error or runner stderr). Keep verifyAntiHallucinationProtocol as the pure v1 baseline for legacy consumers and replay; add one shared local mode-aware evaluation function, evaluateResponse(text, mode, turnTools?) returning existing VerificationResult for basic and initial shadow/standard/strict. runStopGuard accepts an optional mode input (default env at actually invoked process); short-circuit off with buildStopOutput({ok:true,reason:'Anti-hallucination disabled'}, profile) before resolveStopContext. Explicit validateResponseText uses the same mode routing, preserving its empty-input reason and exit 0/1. Compiled ccAntiHallucination and ccValidateResponse already receive env objects; pass the value from those objects, not ambient process.env, so injected env and child tests are correct. Direct main and Pi read the existing plugin lib/env gateway; preserve Pi once-per-input cap, aborted/pending skips, and all stop_hook_active/empty/invalid fail-open paths. Off does not disable host stdin drainage (bounded reader unchanged), but avoids subsequent transcript parsing/filesystem/verification. No new flags for ordinary validation, no change to hook mapping, no fresh host adapters. 0182 owns v2 behavior and 0183 owns explicit asynchronous integration; local mode semantics remain shared. Files: ah_guard.ts, validate_response.ts, pi-stop.ts only if needed, apps/cli/src/commands/{hook-run,script-run}.ts, package.json existing build:scripts output and docs/04_DESIGN.md/skill reference. Staged Node bundle must remain Bun-free.

### Plan

- [ ] R1/R2: Before implementation capture allow/block/deny, malformed/empty/loop guard, invalid-mode stderr and off early-return (injected transcript reader must not execute) in existing plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts, validate_response.test.ts and pi-stop.test.ts; lock basic fixtures including real compound claim negatives.
- [ ] R1/R2: Add mode resolver and shared local mode dispatch in guard; keep v1 pure, pass env overrides from compiled runners; retain existing host exit/JSON and continuation contracts.
- [ ] R2/R3: Extend apps/cli/tests/commands/hook-run.test.ts and script-run.test.ts to exercise actual compiled registry adapters including supplied env differing from ambient, deny allow shape, stdin/RESPONSE_TEXT precedence, and stdout/stderr separation; run portable Node twin with same fixtures after bun run build:scripts.
- [ ] R3: Sync owning design/skill docs with implemented surface and explicit transitional behavior; run focused fixture suite, biome/typecheck, build and repo gates as required. Leave 0182 a pure v1 baseline and named local mode dispatch seam.

### Solution

| File | Lines | Summary |
| --- | --- | --- |
| `plugins/cc/scripts/anti-hallucination/ah_guard.ts` | 129-159 | Plugin-owned `AhMode`/`AH_MODE_ENV` resolver (`resolveAhMode`, `ahModeDiagnostic`) with fallback to `basic` and one value-free stderr diagnostic. |
| `plugins/cc/scripts/anti-hallucination/ah_guard.ts` | 654-670 | `evaluateResponse(text, mode, turnTools?)` local mode seam: `off` allows; `basic`/`shadow`/`standard`/`strict` keep the pure v1 verdict for 0182. |
| `plugins/cc/scripts/anti-hallucination/ah_guard.ts` | 690-732 | `runStopGuard` takes resolved mode + injectable transcript reader; `off` short-circuits before payload parsing/reads; direct `main` emits the invalid-mode diagnostic on stderr only. |
| `plugins/cc/scripts/anti-hallucination/validate_response.ts` | 34-80 | `validateResponseText(text, mode?)` routes through `evaluateResponse`; empty-input reason, exit 0/1 and stdout JSON preserved; invalid-mode diagnostic goes to stderr. |
| `plugins/cc/scripts/anti-hallucination/pi-stop.ts` | 32-45 | Pi settlement resolves mode via `lib/env`, logs one diagnostic, and calls the shared guard with the mode (off/shadow/basic parity). |
| `apps/cli/src/commands/hook-run.ts` | 419-431 | Compiled Stop runner resolves mode from the injected `env` object and returns the diagnostic in `stderr` (stdout verdict untouched). |
| `apps/cli/src/commands/script-run.ts` | 66-74 | Compiled validator adapter resolves mode from injected `env`, returns stderr diagnostic separately from stdout JSON. |
| `plugins/cc/scripts/anti-hallucination/validate_response.mjs` | regenerated | Tracked portable twin rebuilt by `bun run build:scripts` (Node/Bun-free). |
| `docs/04_DESIGN.md` | 472-483 | Guard engine/validator rows and transitional v2 section document the env-only opt-in and mode semantics. |
| `plugins/cc/skills/anti-hallucination/SKILL.md` | 206 | Manual opt-in and exact mode contract documented for skill consumers. |
| `plugins/cc/skills/anti-hallucination/references/guard-implementation.md` | 41-55 | Mode-selection section (resolver, diagnostic, injected-env boundary). |
| `plugins/cc/skills/anti-hallucination/references/non-hook-enforcement.md` | 124-127 | Validator mode env opt-in documented. |
| `docs/design/anti-hallucination-v2.md` | 1-3, 40 | Pre-existing `cited-version-strings` gate repair: document confidence declaration + `spur@0.4.70` source anchor. |
| Tests (6 files) | — | Pre-implementation fixtures for resolver, evaluateResponse, off early-return with transcript-reader spy, shadow/basic byte parity, invalid-mode stderr separation, injected-vs-ambient env, deny allow shape, Pi parity and portable Node twin. |

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| R3 | MET | bunx biome check apps/cli/src/commands/hook-run.ts apps/cli/src/commands/script-run.ts apps/cli/tests/commands/hook-run.test.ts apps/cli/tests/commands/script-run.test.ts apps/cli/tests/commands/validate-response-twin.test.ts plugins/cc/scripts/anti-hallucination/ah_guard.ts plugins/cc/scripts/anti-hallucination/pi-stop.ts plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts plugins/cc/scripts/anti-hallucination/tests/pi-stop.test.ts plugins/cc/scripts/anti-hallucination/tests/validate_response.test.ts plugins/cc/scripts/anti-hallucination/validate_response.mjs plugins/cc/scripts/anti-hallucination/validate_response.ts (PASS), bun run test-pre-check (PASS), cd apps/cli && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/hook-run.test.ts tests/commands/script-run.test.ts tests/commands/validate-response-twin.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

#### Findings

| Severity | File | Finding | Recommendation |
| --- | --- | --- | --- |
| P4 | `plugins/cc/scripts/anti-hallucination/pi-stop.ts:32` | Invalid `SUPERSKILL_AH_MODE` emits its diagnostic on each Pi settle event (Pi has no other per-invocation boundary). | Acceptable: only misconfigured env hits it; keep until 0182 formalizes mode diagnostics. |

#### Verdict

| Req | Status | Evidence |
| --- | --- | --- |
| R1 | MET | `plugins/cc/scripts/anti-hallucination/ah_guard.ts:148` resolver + `:154` diagnostic; tests `plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts:1389`, `apps/cli/tests/commands/hook-run.test.ts:574` |
| R2 | MET | `plugins/cc/scripts/anti-hallucination/ah_guard.ts:659`, `:690`; `validate_response.ts:34`; `pi-stop.ts:32`; `hook-run.ts:419`; `script-run.ts:66`; gate:test:apps/cli |
| R3 | MET | `plugins/cc/scripts/anti-hallucination/validate_response.mjs:1`; `docs/04_DESIGN.md:472`; `plugins/cc/skills/anti-hallucination/SKILL.md:206`; gate:format-lint:changed, gate:rules:pre, gate:typecheck:apps/cli |

| AC | Status | Evidence Type | Evidence |
| --- | --- | --- | --- |
| AC1 | MET | command | gate:test:apps/cli, gate:typecheck:apps/cli |

Verdict: PASS

### References

ADR-045; docs/design/anti-hallucination-v2.md:7; plugins/cc/scripts/anti-hallucination/ah_guard.ts:646; plugins/cc/scripts/anti-hallucination/pi-stop.ts:33; apps/cli/src/commands/hook-run.ts:413.

### History

- 2026-12-19T01:03:07.286Z todo → wip (system)
- 2026-12-19T01:06:07.108Z wip → testing (system)
- 2026-12-19T01:06:08.027Z testing → done (system)

