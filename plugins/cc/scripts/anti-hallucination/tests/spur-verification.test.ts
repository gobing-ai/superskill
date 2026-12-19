import { describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVars } from '../lib/env';
import {
    bindDecisionResult,
    CAPABILITY_GAP_REPORT,
    isTaskCriterionClaim,
    normalizeEvidenceDigest,
    parseDecisionDescriptor,
    parseVerifyEvidenceRequest,
    redactEvidenceText,
    runVerifyEvidence,
    type VerifyEvidenceRequest,
} from '../spur-verification';

interface FakeSpurConfig {
    taskStatus?: string;
    taskShowFail?: boolean;
    taskShowRaw?: string;
    taskCheckPass?: boolean;
    featureStatus?: string;
    featureCheckPass?: boolean;
    minConfidence?: number;
    maker?: string;
    bounds?: { maxInputTokens: number; maxOutputTokens: number; readOnly: boolean };
    descriptorOverrides?: Record<string, unknown>;
    decisionShowRaw?: string;
    decisionMode?: 'accepted' | 'low-confidence' | 'fallback' | 'invalid' | 'wrong-id';
    decisionValue?: 'supports' | 'contradicts' | 'insufficient';
    decisionRaw?: string;
    confidence?: number;
    decisionOutputBytes?: number;
    sleepMs?: number;
}

const DIGEST = `sha256:${'a'.repeat(64)}`;

function makeFakeSpur(config: FakeSpurConfig = {}): {
    dir: string;
    log: string;
    env: NodeJS.ProcessEnv;
    cleanup: () => void;
} {
    const dir = mkdtempSync(join(tmpdir(), 'fake-spur-'));
    const log = join(dir, 'invocations.log');
    const configPath = join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
const crypto = require('node:crypto');
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(configPath)}, 'utf8'));
const logPath = ${JSON.stringify(log)};
const stripped = process.argv.slice(2).filter((a) => a !== '--no-logo');
const childEnv = process["env"];
function record(extra) {
  fs.appendFileSync(logPath, JSON.stringify({
    argv: stripped, mode: childEnv.SUPERSKILL_AH_MODE, hasSecret: Boolean(childEnv.FAKE_SECRET_TOKEN),
    pid: process.pid, ...(extra ?? {}),
  }) + '\\n');
}
function out(text, code) { process.stdout.write(text); process.exit(code ?? 0); }
function done() { process.exit(0); }
const json = (v) => out(JSON.stringify(v));
const isHelp = stripped.includes('--help');
let handled = false;
const command = stripped.filter((a) => !a.startsWith('--') && a !== '--help');
let flagValue = (name) => {};
const flag = (name) => { const i = stripped.indexOf(name); return i >= 0 ? stripped[i + 1] : undefined; };

if (isHelp) {
  const key = command.slice(0, 2).join(' ');
  record({ help: key });
  if (key === 'task show') out('Usage: spur task show|get [options] <wbs>\\nOptions:\\n  --json\\n');
  if (key === 'task check') out('Usage: spur task check [options] <wbs>\\nOptions:\\n  --json\\n');
  if (key === 'feature show') out('Usage: spur feature show|get [options] <id>\\nOptions:\\n  --json\\n');
  if (key === 'feature check') out('Usage: spur feature check [options] <id>\\nOptions:\\n  --json\\n');
  if (key === 'decision run') out('Usage: spur decision run [options] <id>\\nOptions:\\n  --param <pairs...>\\n  --evidence <files...>\\n  --maker <name>\\n  --json\\n');
  if (key === 'decision show') out('Usage: spur decision show [options] <id>\\nOptions:\\n  --json\\n');
  record({ unknownHelp: key });
  out('Usage: unknown\\n', 1);
}
if (command[0] === 'task' && command[1] === 'show') {
  const wbs = command[2];
  record();
  if (cfg.taskShowFail) out('error', 1);
  if (cfg.taskShowRaw !== undefined) out(cfg.taskShowRaw);
  json({ wbs, name: 'X', status: cfg.taskStatus ?? 'done', dependencies: [] });
}
if (command[0] === 'task' && command[1] === 'check') {
  const wbs = command[2];
  record();
  json(cfg.taskCheckRaw !== undefined ? JSON.parse(cfg.taskCheckRaw) : [{ wbs, status: cfg.taskStatus ?? 'done', pass: cfg.taskCheckPass ?? true, findings: [] }]);
}
if (command[0] === 'feature' && command[1] === 'show') {
  const id = command[2];
  record();
  json({ id, name: 'Feature', status: cfg.featureStatus ?? 'active' });
}
if (command[0] === 'feature' && command[1] === 'check') {
  const id = command[2];
  record();
  json([{ id, pass: cfg.featureCheckPass ?? true, findings: [] }]);
}
if (command[0] === 'decision' && command[1] === 'show') {
  record();
  if (cfg.decisionShowRaw !== undefined) out(cfg.decisionShowRaw);
  const descriptor = {
    id: 'task-evidence-support',
    type: 'choice',
    description: 'Does the cited evidence support this criterion, contradict it, or leave it unresolved?',
    minConfidence: cfg.minConfidence ?? 0.8,
    criteria: { kind: 'choice', labels: { supports: 'supports', contradicts: 'contradicts', insufficient: 'insufficient' } },
    fallback: 'insufficient',
    parameters: { wbs: { name: 'wbs', type: 'string', required: true }, instructions: { name: 'instructions', type: 'string', required: false } },
    effectiveMaker: { name: cfg.maker ?? 'kev-local', source: 'config-default' },
    ...(cfg.bounds ? { bounds: cfg.bounds } : {}),
    ...(cfg.descriptorOverrides ?? {}),
  };
  json(descriptor);
}
if (command[0] === 'decision' && command[1] === 'run') {
  const evidencePath = flag('--evidence');
  let evidence;
  if (evidencePath && fs.existsSync(evidencePath)) {
    const stat = fs.statSync(evidencePath);
    evidence = { exists: true, mode: (stat.mode & 0o777).toString(8), content: fs.readFileSync(evidencePath, 'utf8') };
  } else {
    evidence = { exists: false };
  }
  record({ evidence, maker: flag('--maker'), param: flag('--param'), evidencePath });
  if (cfg.sleepMs) { handled = true; setTimeout(() => finishDecision(), cfg.sleepMs); } else { finishDecision(); }
  function finishDecision() {
    if (cfg.decisionRaw !== undefined) return out(cfg.decisionRaw);
    if (cfg.decisionOutputBytes !== undefined) return out('x'.repeat(cfg.decisionOutputBytes));
    const base = { id: 'task-evidence-support', value: cfg.decisionValue ?? 'supports', confidence: cfg.confidence ?? 0.9 };
    if (cfg.decisionMode === 'fallback') return out(JSON.stringify({ ...base, source: 'fallback', reason: 'fallback' }));
    if (cfg.decisionMode === 'low-confidence') return out(JSON.stringify({ ...base, confidence: 0.5, source: 'model', reason: 'accepted', invocationId: 'inv-1', evidenceDigest: ${JSON.stringify(DIGEST)} }));
    if (cfg.decisionMode === 'invalid') return out(JSON.stringify({ ...base, source: 'model', reason: 'accepted' }));
    if (cfg.decisionMode === 'wrong-id') return out(JSON.stringify({ ...base, id: 'other-decision', source: 'model', reason: 'accepted', invocationId: 'inv-1', evidenceDigest: ${JSON.stringify(DIGEST)} }));
    return out(JSON.stringify({ ...base, source: 'model', reason: 'accepted', invocationId: 'inv-1', evidenceDigest: 'sha256:' + crypto.createHash('sha256').update(evidence.content ?? '').digest('hex') }));
  }
}
if (!handled) {
  record({ unknown: stripped });
  out('unknown command', 1);
}
`;
    const exe = join(dir, 'spur');
    writeFileSync(exe, script);
    chmodSync(exe, 0o755);
    const env: NodeJS.ProcessEnv = {
        PATH: `${dir}:${getEnvVars().PATH ?? ''}`,
        FAKE_SECRET_TOKEN: 'do-not-pass',
        OPENAI_API_KEY: 'fake-secret-key',
    };
    return { dir, log, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function loggedInvocations(log: string): Array<Record<string, unknown>> {
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf-8')
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function request(overrides: Partial<VerifyEvidenceRequest> = {}): VerifyEvidenceRequest {
    return {
        schemaVersion: 1,
        responseText: 'The library API returns user JSON.',
        ...overrides,
    };
}

describe('verify-evidence request validation', () => {
    it('rejects malformed, unsupported, oversized and invalid-identifier requests', () => {
        expect(parseVerifyEvidenceRequest('').ok).toBe(false);
        expect(parseVerifyEvidenceRequest('not json')).toMatchObject({
            ok: false,
            error: { schemaVersion: 1, error: { code: 'malformed-request' } },
        });
        expect(parseVerifyEvidenceRequest(JSON.stringify({ schemaVersion: 2, responseText: 'x' })).ok).toBe(false);
        expect(parseVerifyEvidenceRequest(JSON.stringify({ schemaVersion: 1 })).ok).toBe(false);
        expect(
            parseVerifyEvidenceRequest(JSON.stringify({ schemaVersion: 1, responseText: 'x', taskWbs: '12' })),
        ).toMatchObject({
            ok: false,
            error: { error: { code: 'invalid-identifier' } },
        });
        expect(
            parseVerifyEvidenceRequest(JSON.stringify({ schemaVersion: 1, responseText: 'x', featureId: 'h25' })),
        ).toMatchObject({ ok: false, error: { error: { code: 'invalid-identifier' } } });
        const huge = JSON.stringify({ schemaVersion: 1, responseText: 'x'.repeat(70_000) });
        expect(parseVerifyEvidenceRequest(huge)).toMatchObject({
            ok: false,
            error: { error: { code: 'request-too-large' } },
        });
    });

    it('accepts a valid request and ignores unsupported command/path fields', () => {
        const parsed = parseVerifyEvidenceRequest(
            JSON.stringify({
                schemaVersion: 1,
                responseText: 'Task 0182 is done.',
                taskWbs: '0182',
                featureId: 'H25',
                command: 'rm -rf /',
                evidencePath: '/etc/passwd',
            }),
        );
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.request).toEqual({
                schemaVersion: 1,
                responseText: 'Task 0182 is done.',
                taskWbs: '0182',
                featureId: 'H25',
            });
        }
    });
});

describe('decision descriptor and provenance binding', () => {
    it('accepts the documented descriptor shape and attests bounds only when complete', () => {
        const realish = JSON.stringify({
            id: 'task-evidence-support',
            type: 'choice',
            minConfidence: 0.8,
            criteria: { labels: { supports: 's', contradicts: 'c', insufficient: 'i' } },
            fallback: 'insufficient',
            parameters: { wbs: { type: 'string', required: true } },
            effectiveMaker: { name: 'kev-local', source: 'config-default' },
        });
        const descriptor = parseDecisionDescriptor(realish);
        expect(descriptor?.minConfidence).toBe(0.8);
        expect(descriptor?.bounds).toBeNull();
        expect(descriptor?.maker).toBe('kev-local');

        const bounded = parseDecisionDescriptor(
            JSON.stringify({
                id: 'task-evidence-support',
                minConfidence: 0.8,
                criteria: { labels: { supports: 's', contradicts: 'c', insufficient: 'i' } },
                fallback: 'insufficient',
                parameters: { wbs: { type: 'string', required: true } },
                effectiveMaker: { name: 'kev-local' },
                bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
            }),
        );
        expect(bounded?.bounds).toEqual({ maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true });
        expect(parseDecisionDescriptor('not json')).toBeNull();
        expect(parseDecisionDescriptor(JSON.stringify({ id: 'other' }))).toBeNull();
    });

    it('normalizes evidence digests and rejects fallback/zero-exit/malformed results as support', () => {
        expect(normalizeEvidenceDigest(`sha256:${'A'.repeat(64)}`)).toBe(DIGEST);
        expect(normalizeEvidenceDigest('b'.repeat(64))).toBe(`sha256:${'b'.repeat(64)}`);
        expect(normalizeEvidenceDigest('nope')).toBeNull();

        const descriptor = parseDecisionDescriptor(
            JSON.stringify({
                id: 'task-evidence-support',
                minConfidence: 0.8,
                criteria: { labels: { supports: 's', contradicts: 'c', insufficient: 'i' } },
                fallback: 'insufficient',
                parameters: { wbs: { type: 'string', required: true } },
                effectiveMaker: { name: 'kev-local' },
            }),
        );
        if (descriptor === null) throw new Error('descriptor fixture failed');
        const accepted = bindDecisionResult(
            JSON.stringify({
                id: 'task-evidence-support',
                value: 'supports',
                confidence: 0.9,
                source: 'model',
                reason: 'accepted',
                invocationId: 'inv-1',
                evidenceDigest: DIGEST,
            }),
            descriptor,
        );
        expect(accepted).toMatchObject({ ok: true, binding: { value: 'supports', confidence: 0.9 } });
        expect(
            bindDecisionResult(
                JSON.stringify({
                    id: 'task-evidence-support',
                    value: 'supports',
                    source: 'fallback',
                    reason: 'fallback',
                }),
                descriptor,
            ),
        ).toEqual({ ok: false, reason: 'fallback-result' });
        expect(
            bindDecisionResult(
                JSON.stringify({
                    id: 'task-evidence-support',
                    value: 'supports',
                    source: 'model',
                    reason: 'accepted',
                    confidence: 0.4,
                    invocationId: 'i',
                    evidenceDigest: DIGEST,
                }),
                descriptor,
            ),
        ).toEqual({ ok: false, reason: 'low-confidence' });
        expect(
            bindDecisionResult(
                JSON.stringify({
                    id: 'task-evidence-support',
                    value: 'supports',
                    source: 'model',
                    reason: 'accepted',
                    confidence: 0.9,
                }),
                descriptor,
            ),
        ).toEqual({ ok: false, reason: 'missing-provenance' });
        expect(bindDecisionResult('{"id":"task-evidence-support"}', descriptor)).toEqual({
            ok: false,
            reason: 'invalid-result',
        });
    });

    it('redacts secret-shaped evidence and bounds it to 8 KiB', () => {
        const raw = `token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 ${'y'.repeat(9000)}`;
        const redacted = redactEvidenceText(raw);
        expect(redacted).not.toContain('ghp_');
        expect(redacted).toContain('[REDACTED]');
        expect(Buffer.byteLength(redacted, 'utf-8')).toBeLessThanOrEqual(8 * 1024);
    });

    it('exposes the recorded Spur capability-gap report', () => {
        expect(CAPABILITY_GAP_REPORT.observed.join('\n')).toContain('minConfidence 0.8');
        expect(CAPABILITY_GAP_REPORT.observed.join('\n')).toContain('no per-call token bound');
        expect(CAPABILITY_GAP_REPORT.downstreamChangeRequired).toBe(true);
        expect(CAPABILITY_GAP_REPORT.safeAlternatives.length).toBeGreaterThan(0);
    });
});

describe('R1/R3: explicit verification flow', () => {
    it('off/basic/shadow never execute Spur even with matching fake executable on PATH', async () => {
        const fake = makeFakeSpur({ taskStatus: 'done' });
        try {
            const req = request({
                responseText: 'Task 0182 is done. The library API returns a promise.',
                taskWbs: '0182',
            });
            const off = await runVerifyEvidence(req, { mode: 'off', env: fake.env });
            expect('result' in off && off.exitCode).toBe(0);
            const basic = await runVerifyEvidence(req, { mode: 'basic', env: fake.env });
            expect('result' in basic && basic.exitCode).toBe(1);
            const shadow = await runVerifyEvidence(req, { mode: 'shadow', env: fake.env });
            expect('result' in shadow && shadow.exitCode).toBe(1);
            expect(loggedInvocations(fake.log)).toEqual([]);
            for (const outcome of [off, basic, shadow]) {
                if ('result' in outcome) expect(outcome.result.metrics.childCalls).toBe(0);
            }
        } finally {
            fake.cleanup();
        }
    });

    it('standard resolves an exact task status claim from a single read-only query with isolated child env', async () => {
        const fake = makeFakeSpur({ taskStatus: 'done' });
        try {
            const outcome = await runVerifyEvidence(request({ responseText: 'Task 0182 is done.', taskWbs: '0182' }), {
                mode: 'standard',
                env: fake.env,
            });
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(0);
            expect(outcome.result.verdicts[0]).toMatchObject({
                value: 'supported',
                reason: 'supported-exact',
                method: 'spur-status',
            });
            expect(outcome.result.metrics.spurQueries).toBe(1);
            expect(outcome.result.metrics.capabilityGap).toBeNull();
            const calls = loggedInvocations(fake.log);
            expect(calls.map((c) => (c.argv as string[]).join(' '))).toEqual([
                'task show --help',
                'task show 0182 --json',
            ]);
            for (const call of calls) {
                expect(call.mode).toBe('off');
                expect(call.hasSecret).toBe(false);
            }
        } finally {
            fake.cleanup();
        }
    });

    it('contradicts when the recorded task status differs from the claim', async () => {
        const fake = makeFakeSpur({ taskStatus: 'todo' });
        try {
            const outcome = await runVerifyEvidence(request({ responseText: 'Task 0182 is done.', taskWbs: '0182' }), {
                mode: 'standard',
                env: fake.env,
            });
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.verdicts[0]).toMatchObject({
                value: 'contradicted',
                reason: 'contradicted-exact',
                method: 'spur-status',
            });
        } finally {
            fake.cleanup();
        }
    });

    it('resolves task and feature check criteria from structured pass booleans only', async () => {
        const fake = makeFakeSpur({ taskCheckPass: true, featureCheckPass: false });
        try {
            const task = await runVerifyEvidence(
                request({ responseText: 'Task 0182 check passes.', taskWbs: '0182' }),
                {
                    mode: 'standard',
                    env: fake.env,
                },
            );
            if (!('result' in task)) throw new Error('unexpected error');
            expect(task.exitCode).toBe(0);
            expect(task.result.verdicts[0]).toMatchObject({ value: 'supported', method: 'spur-status' });

            const feature = await runVerifyEvidence(
                request({ responseText: 'Feature H25 check passes.', featureId: 'H25' }),
                {
                    mode: 'standard',
                    env: fake.env,
                },
            );
            if (!('result' in feature)) throw new Error('unexpected error');
            expect(feature.exitCode).toBe(1);
            expect(feature.result.verdicts[0]).toMatchObject({
                value: 'contradicted',
                method: 'spur-status',
            });
        } finally {
            fake.cleanup();
        }
    });

    it('resolves feature status claims and rejects malformed JSON shape as incompatible', async () => {
        const fake = makeFakeSpur({ featureStatus: 'active' });
        try {
            const ok = await runVerifyEvidence(request({ responseText: 'Feature H25 is active.', featureId: 'H25' }), {
                mode: 'standard',
                env: fake.env,
            });
            if (!('result' in ok)) throw new Error('unexpected error');
            expect(ok.exitCode).toBe(0);
            expect(ok.result.verdicts[0].method).toBe('spur-status');
        } finally {
            fake.cleanup();
        }
        const broken = makeFakeSpur({ taskShowRaw: '{"status":"done"}' });
        try {
            const bad = await runVerifyEvidence(request({ responseText: 'Task 0182 is done.', taskWbs: '0182' }), {
                mode: 'standard',
                env: broken.env,
            });
            if (!('result' in bad)) throw new Error('unexpected error');
            expect(bad.exitCode).toBe(1);
            expect(bad.result.verdicts[0].value).toBe('insufficient');
            expect(bad.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-status',
                reason: 'spur-incompatible',
            });
        } finally {
            broken.cleanup();
        }
    });

    it('keeps a generic external claim deterministic/insufficient: no Spur query or decision call', async () => {
        const fake = makeFakeSpur({ bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true } });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'The library API returns user JSON.', taskWbs: '0182' }),
                {
                    mode: 'standard',
                    env: fake.env,
                },
            );
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.verdicts[0].value).toBe('insufficient');
            expect(outcome.result.metrics.childCalls).toBe(0);
            expect(loggedInvocations(fake.log)).toEqual([]);
        } finally {
            fake.cleanup();
        }
    });

    it('skips the semantic route when Spur descriptor exposes no token/read-only bounds (capability gap)', async () => {
        const fake = makeFakeSpur({});
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: fake.env },
            );
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.verdicts[0].value).toBe('insufficient');
            expect(outcome.result.metrics.semanticCalls).toBe(0);
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'max-tokens-unproven',
            });
            expect(outcome.result.metrics.capabilityGap).toBe('max-tokens-unproven');
            const cmds = loggedInvocations(fake.log).map((call) => (call.argv as string[]).join(' '));
            expect(cmds.some((cmd) => cmd.startsWith('decision run') && !cmd.endsWith('--help'))).toBe(false);
            expect(cmds).toContain('decision show task-evidence-support --json');
        } finally {
            fake.cleanup();
        }
    });

    it('records the strict research capability skip without spawning an agent', async () => {
        const fake = makeFakeSpur({});
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'strict', env: fake.env },
            );
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.metrics.researchCalls).toBe(0);
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'agent-research',
                reason: 'read-only-unproven',
            });
            const cmds = loggedInvocations(fake.log).map((call) => (call.argv as string[]).join(' '));
            expect(cmds.some((cmd) => cmd.startsWith('agent'))).toBe(false);
        } finally {
            fake.cleanup();
        }
    });

    it('records an accepted model decision without certifying claim-only input, redacts and cleans evidence', async () => {
        const fake = makeFakeSpur({
            bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
            decisionMode: 'accepted',
            decisionValue: 'supports',
        });
        try {
            const outcome = await runVerifyEvidence(
                request({
                    responseText: 'Task 0182 satisfies requirement R1. token=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
                    taskWbs: '0182',
                }),
                { mode: 'standard', env: fake.env },
            );
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.verdicts[0]).toMatchObject({
                value: 'insufficient',
                reason: 'missing-proof',
                method: 'spur-decision',
            });
            expect(outcome.result.metrics.semanticCalls).toBe(1);
            const calls = loggedInvocations(fake.log).filter((call) => {
                const argv = call.argv as string[];
                return argv.join(' ').startsWith('decision run') && !argv.includes('--help');
            });
            expect(calls).toHaveLength(1);
            expect(calls[0]?.maker).toBe('kev-local');
            expect(calls[0]?.param).toBe('wbs=0182');
            const evidence = calls[0]?.evidence as { exists: boolean; mode: string; content: string };
            expect(evidence.mode).toBe('600');
            expect(evidence.content).not.toContain('ghp_');
            expect(Buffer.byteLength(evidence.content, 'utf-8')).toBeLessThanOrEqual(8 * 1024);
            expect(existsSync(String(calls[0]?.evidencePath))).toBe(false);
        } finally {
            fake.cleanup();
        }
    });

    it('never treats fallback, low-confidence, wrong-id or missing-provenance results as support', async () => {
        const cases: Array<[FakeSpurConfig['decisionMode'], string]> = [
            ['fallback', 'fallback-result'],
            ['low-confidence', 'low-confidence'],
            ['wrong-id', 'invalid-result'],
            ['invalid', 'missing-provenance'],
        ];
        for (const [decisionMode, reason] of cases) {
            const fake = makeFakeSpur({
                bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
                decisionMode,
            });
            try {
                const outcome = await runVerifyEvidence(
                    request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                    { mode: 'standard', env: fake.env },
                );
                if (!('result' in outcome)) throw new Error('unexpected error');
                expect(`${decisionMode}:${outcome.exitCode}:${outcome.result.verdicts[0]?.value}`).toBe(
                    `${decisionMode}:1:insufficient`,
                );
                expect(outcome.result.metrics.semanticCalls).toBe(1);
                expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                    capability: 'spur-decision',
                    reason,
                });
            } finally {
                fake.cleanup();
            }
        }
    });

    it('kills an owned decision child on timeout and records budget exhaustion', async () => {
        const fake = makeFakeSpur({
            bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
            decisionMode: 'accepted',
            sleepMs: 5000,
        });
        try {
            const started = Date.now();
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: fake.env, budgetMs: 800 },
            );
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(Date.now() - started).toBeLessThan(2500);
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.metrics.budgetExhausted).toBe(true);
            expect(outcome.result.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'budget' });
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'timeout',
            });
            const runCall = loggedInvocations(fake.log).find((call) =>
                (call.argv as string[]).join(' ').startsWith('decision run'),
            );
            const pid = Number(runCall?.pid);
            expect(Number.isInteger(pid)).toBe(true);
            await new Promise((resolve) => setTimeout(resolve, 100));
            let alive = true;
            try {
                process.kill(pid, 0);
            } catch {
                alive = false;
            }
            expect(alive).toBe(false);
        } finally {
            fake.cleanup();
        }
    });

    it('kills and rejects a child whose combined output exceeds 64 KiB', async () => {
        const fake = makeFakeSpur({
            bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
            decisionMode: 'accepted',
            decisionOutputBytes: 70_000,
        });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: fake.env },
            );
            if (!('result' in outcome)) throw new Error('unexpected error');
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.verdicts[0].value).toBe('insufficient');
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'output-overflow',
            });
        } finally {
            fake.cleanup();
        }
    });

    it('reports spur-missing without breaking standalone local source evaluation', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'ah-scope-')));
        try {
            writeFileSync(join(root, 'doc.md'), 'exact phrase here\n');
            const emptyPathEnv: NodeJS.ProcessEnv = { PATH: '' };
            const status = await runVerifyEvidence(request({ responseText: 'Task 0182 is done.', taskWbs: '0182' }), {
                mode: 'standard',
                env: emptyPathEnv,
                scope: { project: root },
            });
            if (!('result' in status)) throw new Error('unexpected error');
            expect(status.exitCode).toBe(1);
            expect(status.result.metrics.childCalls).toBe(0);
            expect(status.result.metrics.capabilityGap).toBe('spur-missing');
            expect(status.result.verdicts[0].value).toBe('insufficient');

            const local = await runVerifyEvidence(
                request({ responseText: 'The file states "exact phrase here" at `doc.md:1`.' }),
                { mode: 'standard', env: emptyPathEnv, scope: { project: root } },
            );
            if (!('result' in local)) throw new Error('unexpected error');
            expect(local.exitCode).toBe(0);
            expect(local.result.verdicts[0]).toMatchObject({ value: 'supported', method: 'source-reread' });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('recognizes the task criterion form used for semantic escalation only', () => {
        expect(isTaskCriterionClaim('Task 0182 satisfies requirement R1.')).toBe(true);
        expect(isTaskCriterionClaim('Task 0182 is done.')).toBe(false);
        expect(isTaskCriterionClaim('The library API returns JSON.')).toBe(false);
    });

    it('rejects incomplete descriptor shapes and skips unproven bounds or maker', async () => {
        expect(parseDecisionDescriptor('not json')).toBeNull();
        expect(parseDecisionDescriptor('[]')).toBeNull();
        const base = {
            id: 'task-evidence-support',
            minConfidence: 0.8,
            criteria: { labels: { supports: 's', contradicts: 'c', insufficient: 'i' } },
            fallback: 'insufficient',
            parameters: { wbs: { type: 'string', required: true } },
            effectiveMaker: { name: 'kev-local' },
        };
        expect(parseDecisionDescriptor(JSON.stringify({ ...base, fallback: 'other' }))).toBeNull();
        expect(parseDecisionDescriptor(JSON.stringify({ ...base, minConfidence: 2 }))).toBeNull();
        expect(parseDecisionDescriptor(JSON.stringify({ ...base, criteria: {} }))).toBeNull();
        expect(
            parseDecisionDescriptor(JSON.stringify({ ...base, parameters: { wbs: { type: 'string' } } })),
        ).toBeNull();
        const partialBounds = parseDecisionDescriptor(
            JSON.stringify({ ...base, bounds: { maxInputTokens: 100, maxOutputTokens: 0, readOnly: false } }),
        );
        expect(partialBounds?.bounds).toEqual({ maxInputTokens: 100, maxOutputTokens: 0, readOnly: false });

        const readOnlyMissing = makeFakeSpur({
            bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: false },
        });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: readOnlyMissing.env },
            );
            expect(outcome.result.metrics.semanticCalls).toBe(0);
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'read-only-unproven',
            });
        } finally {
            readOnlyMissing.cleanup();
        }

        const badMaker = makeFakeSpur({
            bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
            maker: 'bad maker name',
        });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: badMaker.env },
            );
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'maker-unproven',
            });
        } finally {
            badMaker.cleanup();
        }
    });

    it('marks invalid descriptor/status JSON as incompatible and maps contradict/insufficient decision values', async () => {
        const badDescriptor = makeFakeSpur({ decisionShowRaw: 'not json' });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: badDescriptor.env },
            );
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'spur-incompatible',
            });
        } finally {
            badDescriptor.cleanup();
        }

        const badCheck = makeFakeSpur({ taskCheckRaw: 'not json' });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 check passes.', taskWbs: '0182' }),
                {
                    mode: 'standard',
                    env: badCheck.env,
                },
            );
            expect(outcome.result.verdicts[0]?.value).toBe('insufficient');
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-status',
                reason: 'spur-incompatible',
            });
        } finally {
            badCheck.cleanup();
        }

        for (const [value, expected] of [
            ['contradicts', 'insufficient'],
            ['insufficient', 'insufficient'],
        ] as const) {
            const fake = makeFakeSpur({
                bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
                decisionMode: 'accepted',
                decisionValue: value,
            });
            try {
                const outcome = await runVerifyEvidence(
                    request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                    { mode: 'standard', env: fake.env },
                );
                expect(outcome.result.verdicts[0]).toMatchObject({
                    value: expected,
                    method: 'spur-decision',
                });
            } finally {
                fake.cleanup();
            }
        }
    });
});

describe('residual-proof status claim binding', () => {
    it('does not certify an additional unsupported assertion in a status sentence', async () => {
        const fake = makeFakeSpur({ taskStatus: 'done' });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 is done and passed 1000 tests.', taskWbs: '0182' }),
                { mode: 'standard', env: fake.env },
            );
            expect(outcome.exitCode).toBe(1);
        } finally {
            fake.cleanup();
        }
    });
});

describe('decision evidence identity', () => {
    it('rejects a well-formed accepted decision about a different evidence digest', async () => {
        const fake = makeFakeSpur({
            bounds: { maxInputTokens: 2048, maxOutputTokens: 512, readOnly: true },
            decisionRaw: JSON.stringify({
                id: 'task-evidence-support',
                value: 'supports',
                confidence: 0.9,
                source: 'model',
                reason: 'accepted',
                invocationId: 'inv-1',
                evidenceDigest: DIGEST,
            }),
        });
        try {
            const outcome = await runVerifyEvidence(
                request({ responseText: 'Task 0182 satisfies requirement R1.', taskWbs: '0182' }),
                { mode: 'standard', env: fake.env },
            );
            expect(outcome.exitCode).toBe(1);
            expect(outcome.result.metrics.capabilitySkips).toContainEqual({
                capability: 'spur-decision',
                reason: 'evidence-digest-mismatch',
            });
        } finally {
            fake.cleanup();
        }
    });
});
