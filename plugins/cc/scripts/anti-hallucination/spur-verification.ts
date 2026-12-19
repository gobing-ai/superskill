/**
 * Optional explicit evidence verification route (H25 / ADR-045, task 0183).
 *
 * Imported ONLY by the explicit async `validate_response.ts --verify-evidence` path — never by the
 * Stop hook or ordinary raw-text validation. It may consume the existing read-only Spur CLI
 * (`task|feature show|check`, `decision show|run task-evidence-support`) with validated identifiers
 * and a single shared 30 s deadline; it never edits downstream state and never runs arbitrary
 * commands. Providers whose per-call token bounds or read-only agent contract cannot be proven are
 * skipped with a structured capability skip (standalone deterministic mode still works).
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { type AhMode, type ResponseEvaluationOptions, verifyAntiHallucinationProtocol } from './ah_guard';
import {
    classifyClaims,
    type EvaluationCounters,
    type EvidenceScope,
    evaluateEvidence,
    type Verdict,
} from './evidence';
import { getEnvVars } from './lib/env';

export const VERIFY_EVIDENCE_SCHEMA_VERSION = 1;
export const MAX_REQUEST_BYTES = 65_536;
export const MAX_EVIDENCE_BYTES = 8 * 1024;
export const MAX_CHILD_OUTPUT_BYTES = 65_536;
export const DEFAULT_BUDGET_MS = 30_000;
const LOCAL_WORK_MS = 100;
const CLEANUP_GRACE_MS = 250;

export interface VerifyEvidenceRequest {
    schemaVersion: 1;
    responseText: string;
    taskWbs?: string;
    featureId?: string;
}

export interface VerifyEvidenceError {
    schemaVersion: 1;
    error: { code: string; message: string };
}

export interface VerifyCapabilitySkip {
    capability: 'spur-status' | 'spur-decision' | 'agent-research';
    reason: string;
}

export interface VerifyMetrics {
    childCalls: number;
    spurQueries: number;
    semanticCalls: number;
    researchCalls: number;
    elapsedMs: number;
    budgetExhausted: boolean;
    tokens: { status: 'unavailable'; input: null; output: null };
    capabilitySkips: VerifyCapabilitySkip[];
    capabilityGap: string | null;
    local: EvaluationCounters;
}

export interface VerifyEvidenceResult {
    schemaVersion: 1;
    mode: AhMode;
    verdicts: Verdict[];
    metrics: VerifyMetrics;
}

export type VerifyEvidenceOutcome = { result: VerifyEvidenceResult; exitCode: 0 | 1 };

export interface VerifyEvidenceOptions {
    mode?: AhMode;
    /** Environment used only for PATH discovery and minimal child-env projection. */
    env?: NodeJS.ProcessEnv;
    budgetMs?: number;
    scope?: EvidenceScope;
    monotonic?: () => number;
    wallClock?: () => number;
    cache?: ResponseEvaluationOptions['cache'];
}

// =============================================================================
// REQUEST VALIDATION
// =============================================================================

function requestError(code: string, message: string): { ok: false; error: VerifyEvidenceError } {
    return { ok: false, error: { schemaVersion: VERIFY_EVIDENCE_SCHEMA_VERSION, error: { code, message } } };
}

export function parseVerifyEvidenceRequest(
    raw: string,
): { ok: true; request: VerifyEvidenceRequest } | { ok: false; error: VerifyEvidenceError } {
    if (!raw || raw.trim().length === 0) {
        return requestError('malformed-request', 'request body is empty');
    }
    if (Buffer.byteLength(raw, 'utf-8') > MAX_REQUEST_BYTES) {
        return requestError('request-too-large', `request exceeds ${MAX_REQUEST_BYTES} bytes`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return requestError('malformed-request', 'request is not valid JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return requestError('malformed-request', 'request must be a JSON object');
    }
    const body = parsed as Record<string, unknown>;
    if (body.schemaVersion !== VERIFY_EVIDENCE_SCHEMA_VERSION) {
        return requestError('unsupported-schema', `schemaVersion must be ${VERIFY_EVIDENCE_SCHEMA_VERSION}`);
    }
    if (typeof body.responseText !== 'string') {
        return requestError('malformed-request', 'responseText must be a string');
    }
    let taskWbs: string | undefined;
    if (body.taskWbs !== undefined) {
        if (typeof body.taskWbs !== 'string' || !/^\d{4}$/.test(body.taskWbs)) {
            return requestError('invalid-identifier', 'taskWbs must be a 4-digit WBS');
        }
        taskWbs = body.taskWbs;
    }
    let featureId: string | undefined;
    if (body.featureId !== undefined) {
        if (typeof body.featureId !== 'string' || !/^[A-Z]\d+$/.test(body.featureId)) {
            return requestError('invalid-identifier', 'featureId must be an uppercase letter plus digits');
        }
        featureId = body.featureId;
    }
    // Unknown request fields (command, evidence paths, argv, ...) are deliberately ignored: the
    // adapter only ever runs its pinned read-only command shapes.
    return {
        ok: true,
        request: {
            schemaVersion: VERIFY_EVIDENCE_SCHEMA_VERSION,
            responseText: body.responseText,
            ...(taskWbs !== undefined ? { taskWbs } : {}),
            ...(featureId !== undefined ? { featureId } : {}),
        },
    };
}

// =============================================================================
// CLAIM CRITERION RECOGNITION (exact identifiers only)
// =============================================================================

const TASK_STATUSES = ['backlog', 'todo', 'wip', 'testing', 'blocked', 'done', 'cancelled', 'deprecated'];
const FEATURE_STATUSES = ['backlog', 'active', 'verifying', 'done', 'archived', 'cancelled'];

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseTaskStatusClaim(text: string, wbs: string): string | undefined {
    const re = new RegExp(
        `^task\\s+${escapeRegex(wbs)}\\s+(?:is|status\\s+is)\\s+\`?(${TASK_STATUSES.join('|')})\`?[.!]?\\s*$`,
        'i',
    );
    return re.exec(text)?.[1]?.toLowerCase();
}

export function parseFeatureStatusClaim(text: string, featureId: string): string | undefined {
    const re = new RegExp(
        `^feature\\s+${escapeRegex(featureId)}\\s+(?:is|status\\s+is)\\s+\`?(${FEATURE_STATUSES.join('|')})\`?[.!]?\\s*$`,
        'i',
    );
    return re.exec(text)?.[1]?.toLowerCase();
}

function parseCheckClaim(text: string, subject: 'task' | 'feature', id: string): boolean | undefined {
    const re = new RegExp(
        `^${subject}\\s+${escapeRegex(id)}\\s+check\\s+(pass(?:es|ed)?|ok|fail(?:s|ed)?)[.!]?\\s*$`,
        'i',
    );
    const word = re.exec(text)?.[1]?.toLowerCase();
    if (!word) return undefined;
    return word.startsWith('pass') || word === 'ok';
}

type StatusQueryPlan =
    | { kind: 'task-show'; id: string; expected: string }
    | { kind: 'task-check'; id: string; expectedPass: boolean }
    | { kind: 'feature-show'; id: string; expected: string }
    | { kind: 'feature-check'; id: string; expectedPass: boolean };

function planStatusQuery(claimText: string, request: VerifyEvidenceRequest): StatusQueryPlan | undefined {
    const taskMatch = /\btask\s+(\d{4})\b/i.exec(claimText);
    if (taskMatch?.[1] !== undefined) {
        const wbs = taskMatch[1];
        if (request.taskWbs !== undefined && request.taskWbs !== wbs) return undefined;
        const expected = parseTaskStatusClaim(claimText, wbs);
        if (expected !== undefined) return { kind: 'task-show', id: wbs, expected };
        const expectedPass = parseCheckClaim(claimText, 'task', wbs);
        if (expectedPass !== undefined) return { kind: 'task-check', id: wbs, expectedPass };
    }
    const featureMatch = /\bfeature\s+([A-Z]\d+)\b/i.exec(claimText);
    if (featureMatch?.[1] !== undefined) {
        const featureId = featureMatch[1];
        if (!/^[A-Z]\d+$/.test(featureId)) return undefined;
        if (request.featureId !== undefined && request.featureId !== featureId) return undefined;
        const expected = parseFeatureStatusClaim(claimText, featureId);
        if (expected !== undefined) return { kind: 'feature-show', id: featureId, expected };
        const expectedPass = parseCheckClaim(claimText, 'feature', featureId);
        if (expectedPass !== undefined) return { kind: 'feature-check', id: featureId, expectedPass };
    }
    return undefined;
}

function queryCommandFor(plan: StatusQueryPlan): { help: string[]; run: string[] } {
    switch (plan.kind) {
        case 'task-show':
            return {
                help: ['--no-logo', 'task', 'show', '--help'],
                run: ['--no-logo', 'task', 'show', plan.id, '--json'],
            };
        case 'task-check':
            return {
                help: ['--no-logo', 'task', 'check', '--help'],
                run: ['--no-logo', 'task', 'check', plan.id, '--json'],
            };
        case 'feature-show':
            return {
                help: ['--no-logo', 'feature', 'show', '--help'],
                run: ['--no-logo', 'feature', 'show', plan.id, '--json'],
            };
        case 'feature-check':
            return {
                help: ['--no-logo', 'feature', 'check', '--help'],
                run: ['--no-logo', 'feature', 'check', plan.id, '--json'],
            };
    }
}

// =============================================================================
// CHILD PROCESS BOUNDARY (argv only, bounded output, shared deadline, cleanup)
// =============================================================================

const CHILD_ENV_ALLOWLIST = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'PATHEXT', 'LANG', 'LC_ALL'];

function buildChildEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const child: NodeJS.ProcessEnv = { SUPERSKILL_AH_MODE: 'off' };
    for (const key of CHILD_ENV_ALLOWLIST) {
        if (sourceEnv[key] !== undefined) child[key] = sourceEnv[key];
    }
    return child;
}

function findExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
    const pathValue = env.PATH ?? env.Path ?? '';
    for (const dir of pathValue.split(delimiter)) {
        if (!dir) continue;
        const candidate = join(dir, name);
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            // not executable here — keep searching PATH
        }
    }
    return null;
}

interface ChildOutcome {
    status: 'ok' | 'timeout' | 'overflow' | 'spawn-error' | 'cleanup-error';
    exitCode: number | null;
    stdout: string;
    stderr: string;
}

function killOwnedChild(pid: number | undefined, child: ChildProcess): boolean {
    let killed = false;
    if (pid !== undefined) {
        try {
            process.kill(-pid, 'SIGKILL');
            killed = true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') killed = true;
        }
    }
    try {
        if (child.kill('SIGKILL')) killed = true;
    } catch {
        // no live process to signal
    }
    return killed;
}

function runChild(
    executable: string,
    args: readonly string[],
    context: { env: NodeJS.ProcessEnv; deadline: number; monotonic: () => number },
): Promise<ChildOutcome> {
    const remaining = context.deadline - context.monotonic();
    if (remaining <= 0) return Promise.resolve({ status: 'timeout', exitCode: null, stdout: '', stderr: '' });

    return new Promise((resolve) => {
        const child = spawn(executable, [...args], {
            shell: false,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: context.env,
        });
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let combinedBytes = 0;
        let overflow = false;
        let timedOut = false;
        let settled = false;
        let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
        let abortTimer: ReturnType<typeof setTimeout> | undefined;

        const finish = (outcome: ChildOutcome) => {
            if (settled) return;
            settled = true;
            if (abortTimer !== undefined) clearTimeout(abortTimer);
            if (cleanupTimer !== undefined) clearTimeout(cleanupTimer);
            resolve(outcome);
        };
        const text = () => ({
            stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
            stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        });
        const append = (chunk: Buffer, sink: Buffer[]) => {
            if (overflow) return;
            const budget = MAX_CHILD_OUTPUT_BYTES - combinedBytes;
            if (chunk.length > budget) {
                overflow = true;
                if (budget > 0) sink.push(chunk.subarray(0, budget));
                combinedBytes = MAX_CHILD_OUTPUT_BYTES;
                abort('overflow');
                return;
            }
            sink.push(chunk);
            combinedBytes += chunk.length;
        };
        const abort = (reason: 'timeout' | 'overflow') => {
            if (reason === 'timeout') timedOut = true;
            else overflow = true;
            const cleaned = killOwnedChild(child.pid, child);
            if (!cleaned) {
                const { stdout, stderr } = text();
                finish({ status: 'cleanup-error', exitCode: null, stdout, stderr });
                return;
            }
            // Bound the wait for the owned child to close after the kill.
            cleanupTimer = setTimeout(() => {
                const { stdout, stderr } = text();
                finish({ status: 'cleanup-error', exitCode: null, stdout, stderr });
            }, CLEANUP_GRACE_MS);
        };

        child.stdout?.on('data', (chunk: Buffer) => append(chunk, stdoutChunks));
        child.stderr?.on('data', (chunk: Buffer) => append(chunk, stderrChunks));
        child.on('error', () => {
            const { stdout, stderr } = text();
            finish({ status: 'spawn-error', exitCode: null, stdout, stderr });
        });
        child.on('close', (code) => {
            const { stdout, stderr } = text();
            if (timedOut) finish({ status: 'timeout', exitCode: code, stdout, stderr });
            else if (overflow) finish({ status: 'overflow', exitCode: code, stdout, stderr });
            else finish({ status: 'ok', exitCode: code, stdout, stderr });
        });
        abortTimer = setTimeout(() => abort('timeout'), remaining);
    });
}

// =============================================================================
// SPUR READ-ONLY ADAPTERS
// =============================================================================

interface DecisionDescriptor {
    id: string;
    minConfidence: number;
    labels: Record<string, string>;
    fallback: string;
    wbsRequired: boolean;
    maker: string | undefined;
    bounds: { maxInputTokens: number; maxOutputTokens: number; readOnly: boolean } | null;
}

interface BoundedDecisionResult {
    value: 'supports' | 'contradicts' | 'insufficient';
    confidence: number;
    invocationId: string;
    evidenceDigest: string;
}

/** Accepts `sha256:<64 lowercase hex>` or bare 64 hex; returns the normalized `sha256:…` form. */
export function normalizeEvidenceDigest(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const match = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(raw.trim());
    return match?.[1] === undefined ? null : `sha256:${match[1].toLowerCase()}`;
}

export function parseDecisionDescriptor(rawText: string): DecisionDescriptor | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const body = parsed as Record<string, unknown>;
    const criteria = body.criteria as Record<string, unknown> | undefined;
    const labels = criteria?.labels as Record<string, unknown> | undefined;
    const parameters = body.parameters as Record<string, unknown> | undefined;
    const wbsParam = parameters?.wbs as Record<string, unknown> | undefined;
    const effectiveMaker = body.effectiveMaker as Record<string, unknown> | undefined;
    if (body.id !== 'task-evidence-support') return null;
    if (body.fallback !== 'insufficient') return null;
    if (typeof body.minConfidence !== 'number' || body.minConfidence < 0 || body.minConfidence > 1) return null;
    if (
        !labels ||
        typeof labels.supports !== 'string' ||
        typeof labels.contradicts !== 'string' ||
        typeof labels.insufficient !== 'string'
    ) {
        return null;
    }
    if (wbsParam?.required !== true || wbsParam.type !== 'string') return null;
    const maker = typeof effectiveMaker?.name === 'string' ? effectiveMaker.name : undefined;
    const rawBounds = body.bounds as Record<string, unknown> | undefined;
    let bounds: DecisionDescriptor['bounds'] = null;
    if (rawBounds && typeof rawBounds === 'object') {
        const input = rawBounds.maxInputTokens;
        const output = rawBounds.maxOutputTokens;
        if (
            typeof input === 'number' &&
            Number.isFinite(input) &&
            input > 0 &&
            typeof output === 'number' &&
            Number.isFinite(output) &&
            output > 0 &&
            rawBounds.readOnly === true
        ) {
            bounds = { maxInputTokens: input, maxOutputTokens: output, readOnly: true };
        } else if (
            typeof input === 'number' ||
            typeof output === 'number' ||
            rawBounds.readOnly === false ||
            rawBounds.readOnly === true
        ) {
            // Displayed bounds exist but do not satisfy the full attestation contract.
            bounds = {
                maxInputTokens: Number(input ?? 0),
                maxOutputTokens: Number(output ?? 0),
                readOnly: rawBounds.readOnly === true,
            };
        }
    }
    return {
        id: 'task-evidence-support',
        minConfidence: body.minConfidence,
        labels: { supports: labels.supports, contradicts: labels.contradicts, insufficient: labels.insufficient },
        fallback: 'insufficient',
        wbsRequired: true,
        maker,
        bounds,
    };
}

export function bindDecisionResult(
    rawText: string,
    descriptor: DecisionDescriptor,
    expectedEvidenceDigest?: string,
): { ok: true; binding: BoundedDecisionResult } | { ok: false; reason: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        return { ok: false, reason: 'invalid-result' };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { ok: false, reason: 'invalid-result' };
    }
    const body = parsed as Record<string, unknown>;
    if (body.id !== 'task-evidence-support') return { ok: false, reason: 'invalid-result' };
    if (body.source !== 'model')
        return { ok: false, reason: body.source === 'fallback' ? 'fallback-result' : 'invalid-result' };
    if (body.reason !== 'accepted') return { ok: false, reason: 'fallback-result' };
    const confidence = body.confidence;
    if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return { ok: false, reason: 'invalid-result' };
    if (confidence > 1 || confidence < descriptor.minConfidence) return { ok: false, reason: 'low-confidence' };
    const value = typeof body.value === 'string' ? body.value : typeof body.label === 'string' ? body.label : undefined;
    if (value !== 'supports' && value !== 'contradicts' && value !== 'insufficient') {
        return { ok: false, reason: 'invalid-result' };
    }
    const invocationId = typeof body.invocationId === 'string' ? body.invocationId.trim() : '';
    const evidenceDigest = normalizeEvidenceDigest(body.evidenceDigest);
    if (invocationId.length === 0 || evidenceDigest === null) return { ok: false, reason: 'missing-provenance' };
    if (expectedEvidenceDigest !== undefined && evidenceDigest !== expectedEvidenceDigest)
        return { ok: false, reason: 'evidence-digest-mismatch' };
    return { ok: true, binding: { value, confidence, invocationId, evidenceDigest } };
}

const SECRET_LIKE_RE =
    /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/g;

/** Redact secret-shaped values and bound the evidence text to MAX_EVIDENCE_BYTES (UTF-8). */
export function redactEvidenceText(text: string): string {
    const redacted = text.replace(SECRET_LIKE_RE, '[REDACTED]').replace(/\0/g, ' ');
    if (Buffer.byteLength(redacted, 'utf-8') <= MAX_EVIDENCE_BYTES) return redacted;
    let end = Math.min(redacted.length, MAX_EVIDENCE_BYTES);
    while (end > 0 && Buffer.byteLength(redacted.slice(0, end), 'utf-8') > MAX_EVIDENCE_BYTES) end -= 1;
    return redacted.slice(0, end);
}

// =============================================================================
// MAIN EXPLICIT VERIFICATION FLOW
// =============================================================================

const BLOCKING_KINDS = new Set(['external', 'test', 'completion', 'tool']);

function isBlockingClaim(kind: string): boolean {
    return BLOCKING_KINDS.has(kind);
}

/** Task-specific criterion form eligible for the shared task-evidence-support decision. */
export function isTaskCriterionClaim(text: string): boolean {
    return /\btask\s+\d{3,4}\b[^.\n]{0,80}?\b(?:satisf(?:y|ies)|meets?|covers?|passes?)\b[^.\n]{0,40}\b(?:requirements?|criteria|criterion|R\d+)\b/i.test(
        text,
    );
}

function isSpurStatusVerdict(verdict: Verdict): boolean {
    return verdict.method === 'spur-status';
}

function setCapabilityGap(metrics: VerifyMetrics, reason: string): void {
    metrics.capabilityGap = reason;
}

function addSkip(metrics: VerifyMetrics, capability: VerifyCapabilitySkip['capability'], reason: string): void {
    if (metrics.capabilitySkips.some((skip) => skip.capability === capability && skip.reason === reason)) return;
    metrics.capabilitySkips.push({ capability, reason });
}

interface SpurRunContext {
    executable: string;
    env: NodeJS.ProcessEnv;
    deadline: number;
    monotonic: () => number;
    metrics: VerifyMetrics;
}

async function callSpur(ctx: SpurRunContext, args: readonly string[]): Promise<ChildOutcome> {
    ctx.metrics.childCalls += 1;
    return runChild(ctx.executable, args, { env: ctx.env, deadline: ctx.deadline, monotonic: ctx.monotonic });
}

async function probeLeafHelp(
    ctx: SpurRunContext,
    helpArgs: readonly string[],
    requiredTokens: readonly string[],
): Promise<boolean> {
    const outcome = await callSpur(ctx, helpArgs);
    if (outcome.status !== 'ok' || outcome.exitCode !== 0) return false;
    const text = `${outcome.stdout}\n${outcome.stderr}`;
    const expected = helpArgs.filter((arg) => arg !== '--no-logo' && arg !== '--help').join(' ');
    const alias = /^(?:task|feature) show$/.test(expected) ? '(?:\\|get)?' : '';
    if (!new RegExp(`(?:^|\\n)\\s*Usage:\\s*spur\\s+${escapeRegex(expected)}${alias}(?:\\s|$)`, 'i').test(text))
        return false;
    return requiredTokens.every((token) => text.includes(token));
}

function bindStatusResult(plan: StatusQueryPlan, stdout: string): { matched: boolean } | { invalid: true } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return { invalid: true };
    }
    if (plan.kind === 'task-show' || plan.kind === 'feature-show') {
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { invalid: true };
        const body = parsed as Record<string, unknown>;
        const observed = typeof body.status === 'string' ? body.status.toLowerCase() : undefined;
        if (observed === undefined) return { invalid: true };
        if (plan.kind === 'task-show') {
            if (body.wbs !== plan.id) return { invalid: true };
        } else if (body.id !== plan.id) {
            return { invalid: true };
        }
        return { matched: observed === plan.expected };
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return { invalid: true };
    for (const row of parsed) {
        if (typeof row !== 'object' || row === null) continue;
        const body = row as Record<string, unknown>;
        const id = plan.kind === 'task-check' ? body.wbs : body.id;
        if (id !== plan.id) continue;
        if (typeof body.pass !== 'boolean') return { invalid: true };
        return { matched: body.pass === plan.expectedPass };
    }
    return { invalid: true };
}

export async function runVerifyEvidence(
    request: VerifyEvidenceRequest,
    options: VerifyEvidenceOptions = {},
): Promise<VerifyEvidenceOutcome> {
    const mode = options.mode ?? 'basic';
    const monotonic = options.monotonic ?? (() => performance.now());
    const wallClock = options.wallClock ?? (() => Date.now());
    const envSource: NodeJS.ProcessEnv = options.env ?? getEnvVars();
    const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    const start = monotonic();
    const deadline = start + budgetMs;
    const scope: EvidenceScope = options.scope ?? { project: canonicalCwd() };

    const metrics: VerifyMetrics = {
        childCalls: 0,
        spurQueries: 0,
        semanticCalls: 0,
        researchCalls: 0,
        elapsedMs: 0,
        budgetExhausted: false,
        tokens: { status: 'unavailable', input: null, output: null },
        capabilitySkips: [],
        capabilityGap: null,
        local: {
            claims: 0,
            supported: 0,
            contradicted: 0,
            insufficient: 0,
            records: 0,
            recordsRejected: 0,
            cacheHits: 0,
            cacheMisses: 0,
            budgetExhausted: false,
            claimsTruncated: 0,
            recordsTruncated: 0,
        },
    };

    const classified = classifyClaims(request.responseText);
    const claims = classified.map((claim) => claim.text);
    const kinds = classified.map((claim) => claim.kind);
    const localDeadline = Math.min(deadline, start + LOCAL_WORK_MS);
    const evaluation = evaluateEvidence(
        { claims, records: [], cache: options.cache, monotonic, wallClock },
        scope,
        localDeadline,
    );
    metrics.local = evaluation.counters;
    const verdicts: Verdict[] = evaluation.verdicts.map((verdict) => ({ ...verdict }));
    if (evaluation.counters.budgetExhausted) metrics.budgetExhausted = true;

    const finish = (exitCode: 0 | 1): VerifyEvidenceOutcome => {
        metrics.elapsedMs = Math.max(0, Math.round(monotonic() - start));
        return { result: { schemaVersion: VERIFY_EVIDENCE_SCHEMA_VERSION, mode, verdicts, metrics }, exitCode };
    };
    const blockingVerdictIndexes = (): number[] => {
        const indexes: number[] = [];
        for (let i = 0; i < claims.length; i++) {
            const kind = kinds[i];
            if (kind === undefined || !isBlockingClaim(kind)) continue;
            const verdict = verdicts[i];
            if (!verdict || verdict.value === 'supported') continue;
            indexes.push(i);
        }
        return indexes;
    };

    // Off / basic / shadow never execute Spur, even with --verify-evidence.
    if (mode === 'off' || mode === 'basic' || mode === 'shadow') {
        const v1 = verifyAntiHallucinationProtocol(request.responseText);
        if (mode === 'off') return finish(0);
        return finish(v1.ok ? 0 : 1);
    }

    // standard / strict: deterministic local proof first, then optional read-only Spur help.
    let unresolved = blockingVerdictIndexes();
    let exe: string | null | undefined;
    const resolveExe = () => {
        if (exe === undefined) exe = findExecutable('spur', envSource);
        return exe;
    };

    if (unresolved.length > 0) {
        const firstIndex = unresolved[0];
        const firstClaim = claims[firstIndex ?? -1] ?? '';
        const plan = planStatusQuery(firstClaim, request);
        if (plan) {
            const executable = resolveExe();
            if (!executable) {
                addSkip(metrics, 'spur-status', 'spur-missing');
                setCapabilityGap(metrics, 'spur-missing');
            } else {
                const ctx: SpurRunContext = { executable, env: buildChildEnv(envSource), deadline, monotonic, metrics };
                const commands = queryCommandFor(plan);
                const helpOk = await probeLeafHelp(ctx, commands.help, ['--json']);
                if (!helpOk) {
                    if (monotonic() > deadline) metrics.budgetExhausted = true;
                    addSkip(metrics, 'spur-status', monotonic() > deadline ? 'timeout' : 'spur-incompatible');
                    setCapabilityGap(metrics, monotonic() > deadline ? 'timeout' : 'spur-incompatible');
                } else {
                    metrics.spurQueries += 1;
                    const outcome = await callSpur(ctx, commands.run);
                    if (outcome.status !== 'ok' || outcome.exitCode !== 0) {
                        const reason =
                            outcome.status === 'timeout'
                                ? 'timeout'
                                : outcome.status === 'overflow'
                                  ? 'output-overflow'
                                  : outcome.status === 'cleanup-error'
                                    ? 'cleanup-unavailable'
                                    : 'spur-incompatible';
                        if (outcome.status === 'timeout') metrics.budgetExhausted = true;
                        addSkip(metrics, 'spur-status', reason);
                        setCapabilityGap(metrics, reason);
                    } else {
                        const bound = bindStatusResult(plan, outcome.stdout);
                        if ('invalid' in bound) {
                            addSkip(metrics, 'spur-status', 'spur-incompatible');
                            setCapabilityGap(metrics, 'spur-incompatible');
                        } else if (firstIndex !== undefined) {
                            verdicts[firstIndex] = {
                                claimId: verdicts[firstIndex]?.claimId ?? '',
                                value: bound.matched ? 'supported' : 'contradicted',
                                reason: bound.matched ? 'supported-exact' : 'contradicted-exact',
                                evidenceIds: [`spur:${plan.kind}:${plan.id}`],
                                method: 'spur-status',
                            };
                        }
                    }
                }
            }
        }
    }

    unresolved = blockingVerdictIndexes().filter((index) => !isSpurStatusVerdict(verdicts[index] ?? ({} as Verdict)));

    if (unresolved.length > 0 && isTaskCriterionClaim(claims[unresolved[0] ?? -1] ?? '')) {
        const executable = resolveExe();
        const firstIndex = unresolved[0];
        const firstClaim = claims[firstIndex ?? -1] ?? '';
        const wbsMatch = /\btask\s+(\d{4})\b/i.exec(firstClaim);
        const wbs = request.taskWbs ?? wbsMatch?.[1];
        if (!executable) {
            addSkip(metrics, 'spur-decision', 'spur-missing');
            setCapabilityGap(metrics, 'spur-missing');
        } else if (wbs === undefined) {
            addSkip(metrics, 'spur-decision', 'no-exact-criterion');
        } else {
            const ctx: SpurRunContext = { executable, env: buildChildEnv(envSource), deadline, monotonic, metrics };
            const helpTokens = ['--param', '--evidence', '--maker', '--json'];
            const runHelpOk = await probeLeafHelp(ctx, ['--no-logo', 'decision', 'run', '--help'], helpTokens);
            const showHelpOk = await probeLeafHelp(ctx, ['--no-logo', 'decision', 'show', '--help'], ['--json']);
            if (!runHelpOk || !showHelpOk) {
                if (monotonic() > deadline) metrics.budgetExhausted = true;
                const reason = monotonic() > deadline ? 'timeout' : 'spur-incompatible';
                addSkip(metrics, 'spur-decision', reason);
                setCapabilityGap(metrics, reason);
            } else {
                const descriptorOutcome = await callSpur(ctx, [
                    '--no-logo',
                    'decision',
                    'show',
                    'task-evidence-support',
                    '--json',
                ]);
                const descriptor =
                    descriptorOutcome.status === 'ok' && descriptorOutcome.exitCode === 0
                        ? parseDecisionDescriptor(descriptorOutcome.stdout)
                        : null;
                if (descriptor === null) {
                    const reason =
                        descriptorOutcome.status === 'timeout'
                            ? 'timeout'
                            : descriptorOutcome.status === 'overflow'
                              ? 'output-overflow'
                              : descriptorOutcome.status === 'cleanup-error'
                                ? 'cleanup-unavailable'
                                : 'spur-incompatible';
                    if (descriptorOutcome.status === 'timeout') metrics.budgetExhausted = true;
                    addSkip(metrics, 'spur-decision', reason);
                    setCapabilityGap(metrics, reason);
                } else if (descriptor.maker === undefined || !/^[A-Za-z0-9._-]+$/.test(descriptor.maker)) {
                    addSkip(metrics, 'spur-decision', 'maker-unproven');
                    setCapabilityGap(metrics, 'maker-unproven');
                } else if (
                    descriptor.bounds === null ||
                    descriptor.bounds.maxInputTokens <= 0 ||
                    descriptor.bounds.maxOutputTokens <= 0
                ) {
                    // Real Spur 0.4.70 descriptors expose no per-call token bound → skip the backend.
                    addSkip(metrics, 'spur-decision', 'max-tokens-unproven');
                    setCapabilityGap(metrics, 'max-tokens-unproven');
                } else if (!descriptor.bounds.readOnly) {
                    addSkip(metrics, 'spur-decision', 'read-only-unproven');
                    setCapabilityGap(metrics, 'read-only-unproven');
                } else {
                    const evidenceText = redactEvidenceText(firstClaim);
                    let tempDir: string | undefined;
                    try {
                        tempDir = mkdtempSync(join(tmpdir(), 'superskill-ah-evidence-'));
                        chmodSync(tempDir, 0o700);
                        const evidencePath = join(tempDir, 'evidence.txt');
                        writeFileSync(evidencePath, evidenceText, { mode: 0o600 });
                        chmodSync(evidencePath, 0o600);
                        metrics.semanticCalls += 1;
                        const outcome = await callSpur(ctx, [
                            '--no-logo',
                            'decision',
                            'run',
                            'task-evidence-support',
                            '--param',
                            `wbs=${wbs}`,
                            '--evidence',
                            evidencePath,
                            '--maker',
                            descriptor.maker,
                            '--json',
                        ]);
                        if (outcome.status !== 'ok' || outcome.exitCode !== 0) {
                            const reason =
                                outcome.status === 'timeout'
                                    ? 'timeout'
                                    : outcome.status === 'overflow'
                                      ? 'output-overflow'
                                      : outcome.status === 'cleanup-error'
                                        ? 'cleanup-unavailable'
                                        : 'spur-incompatible';
                            if (outcome.status === 'timeout') metrics.budgetExhausted = true;
                            addSkip(metrics, 'spur-decision', reason);
                            setCapabilityGap(metrics, reason);
                        } else {
                            const digest = `sha256:${createHash('sha256').update(evidenceText).digest('hex')}`;
                            const bound = bindDecisionResult(outcome.stdout, descriptor, digest);
                            if (!bound.ok) {
                                addSkip(metrics, 'spur-decision', bound.reason);
                                setCapabilityGap(metrics, bound.reason);
                            } else if (firstIndex !== undefined) {
                                // The request carries a claim, not independent criterion evidence.
                                // A decision about that claim is advisory even when its receipt matches.
                                verdicts[firstIndex] = {
                                    claimId: verdicts[firstIndex]?.claimId ?? '',
                                    value: 'insufficient',
                                    reason: 'missing-proof',
                                    evidenceIds: [`spur:decision:${bound.binding.evidenceDigest.slice(0, 19)}`],
                                    method: 'spur-decision',
                                };
                            }
                        }
                    } finally {
                        if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
                    }
                }
            }
        }
        // Strict research route: no read-only agent contract is established by the installed CLI.
        if (mode === 'strict') {
            metrics.researchCalls = 0;
            addSkip(metrics, 'agent-research', 'read-only-unproven');
        }
    }

    // Deadline exhausted: never leave unresolved blocking claims looking supported; mark budget.
    if (monotonic() > deadline) {
        metrics.budgetExhausted = true;
        for (const index of blockingVerdictIndexes()) {
            const verdict = verdicts[index];
            if (!verdict || verdict.value === 'supported') continue;
            verdicts[index] = {
                ...verdict,
                value: 'insufficient',
                reason: 'budget',
                evidenceIds: [],
                method: 'none',
            };
        }
    }

    const blocked = blockingVerdictIndexes().some((index) => verdicts[index]?.value !== 'supported');
    return finish(blocked ? 1 : 0);
}

function canonicalCwd(): string {
    try {
        return realpathSync(process.cwd());
    } catch {
        return process.cwd();
    }
}

/** Structured capability-gap record for the installed read-only discovery (R4, Spur 0.4.70). */
export const CAPABILITY_GAP_REPORT = {
    subject: 'spur 0.4.70 read-only decision/agent capability',
    verifiedAt: '2026-12-18',
    observed: [
        'spur --no-logo decision show task-evidence-support --json: minConfidence 0.8, labels supports/contradicts/insufficient, fallback insufficient, wbs parameter required, effectiveMaker single name (kev-local)',
        'spur --no-logo decision run task-evidence-support --help: --param/--evidence/--maker/--json only; no per-call token bound or read-only maker flag; exits 0 for every backend outcome',
        'spur --no-logo agent run --help: no read-only execution or per-call token cap flag',
    ],
    consequence:
        'semantic decision and strict agent-research routes are skipped with capability-unavailable reasons until a bounded read-only provider contract exists; deterministic local evaluation and read-only task/feature show/check remain available',
    safeAlternatives: [
        'claim-scoped deterministic local evaluator (evidence.ts) with exact source rereads and paired receipts',
        'single read-only spur task/feature show|check query with validated identifiers for exact status/check claims',
        'report insufficient rather than trusting exit zero, fallback or malformed results',
    ],
    downstreamChangeRequired: true,
    downstreamNote:
        'Strict research support would require a documented read-only execution + per-call token-bound contract from Spur; ask Robin before any downstream change.',
} as const;
