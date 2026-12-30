/**
 * Redacted MCP verification receipts (feature G6, SS-MCP-004; task 0187).
 *
 * One receipt per target and server at `<scopeRoot>/.superskill/mcp/receipts/<target>/<server>.json`,
 * beside the ownership file and outside the plugin manifest. A receipt records the highest proven
 * stage (`generated | installed | authenticated | discovered | action-verified`), its origin and
 * timestamp, and the last 20 entries as history. Current readiness expires after 24 hours and ends
 * at once when a probe reports failed or revoked authentication; history remains. Tool NAMES are
 * stored — never descriptions, payloads, headers or error bodies.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { McpReasonCode } from './definition';
import { MCP_PROBE_LIMITS, type McpProbeOrigin, type McpStage, sanitizeToolName } from './probe';

/** Ordered stages from weakest to strongest proof. */
export const MCP_STAGES: readonly McpStage[] = [
    'generated',
    'installed',
    'authenticated',
    'discovered',
    'action-verified',
];

/** One stage observation inside a receipt. */
export interface McpReceiptEntry {
    stage: McpStage;
    origin: McpProbeOrigin;
    at: string;
    expiresAt: string;
    reason?: McpReasonCode;
    tools?: string[];
}

/** Persisted receipt document (schema version 1). */
export interface McpReceiptV1 {
    schemaVersion: 1;
    server: string;
    source: string;
    target: string;
    scope: 'global' | 'project';
    mode: string;
    current: McpReceiptEntry | null;
    history: McpReceiptEntry[];
}

/** Absolute path of one receipt file. */
export function mcpReceiptPath(scopeRoot: string, target: string, server: string): string {
    return join(scopeRoot, '.superskill', 'mcp', 'receipts', target, `${server}.json`);
}

/** Numeric rank of a stage, for "highest proven stage" comparisons. */
export function mcpStageRank(stage: McpStage): number {
    return MCP_STAGES.indexOf(stage);
}

/** 24-hour expiry timestamp for an observation made at `at`. */
export function mcpExpiresAt(at: string | Date, ttlMs: number = MCP_PROBE_LIMITS.readinessTtlMs): string {
    const base = typeof at === 'string' ? new Date(at) : at;
    return new Date(base.getTime() + ttlMs).toISOString();
}

/** Redact one receipt before it is written: tool names only, stripped of control characters. */
export function redactReceipt(receipt: McpReceiptV1): McpReceiptV1 {
    const clean = (entry: McpReceiptEntry | null): McpReceiptEntry | null => {
        if (entry === null) return null;
        const out: McpReceiptEntry = {
            stage: entry.stage,
            origin: entry.origin,
            at: entry.at,
            expiresAt: entry.expiresAt,
            ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
            ...(entry.tools !== undefined
                ? { tools: entry.tools.slice(0, 200).map((name) => sanitizeToolName(name)) }
                : {}),
        };
        return out;
    };
    return {
        ...receipt,
        current: clean(receipt.current),
        history: receipt.history.map((entry) => clean(entry) ?? entry).slice(-MCP_PROBE_LIMITS.maxHistory),
    };
}

/** Read one receipt; a missing or malformed file reads as null. */
export function readMcpReceipt(scopeRoot: string, target: string, server: string): McpReceiptV1 | null {
    const file = mcpReceiptPath(scopeRoot, target, server);
    if (!existsSync(file)) return null;
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf-8')) as Partial<McpReceiptV1>;
        if (parsed.schemaVersion !== 1 || typeof parsed.server !== 'string') return null;
        return {
            schemaVersion: 1,
            server: parsed.server,
            source: typeof parsed.source === 'string' ? parsed.source : '',
            target: typeof parsed.target === 'string' ? parsed.target : target,
            scope: parsed.scope === 'project' ? 'project' : 'global',
            mode: typeof parsed.mode === 'string' ? parsed.mode : '',
            current: parsed.current ?? null,
            history: Array.isArray(parsed.history) ? parsed.history : [],
        };
    } catch {
        return null;
    }
}

/** Write one receipt atomically, redacted. */
export function writeMcpReceipt(scopeRoot: string, receipt: McpReceiptV1): string {
    const file = mcpReceiptPath(scopeRoot, receipt.target, receipt.server);
    mkdirSync(dirname(file), { recursive: true });
    const redacted = redactReceipt(receipt);
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temp, `${JSON.stringify(redacted, null, 2)}\n`);
    renameSync(temp, file);
    return file;
}

/** Identity fields a new receipt needs before its first observation. */
export interface McpReceiptIdentity {
    server: string;
    source: string;
    target: string;
    scope: 'global' | 'project';
    mode: string;
}

/**
 * Record one observation into a receipt (creating it when absent).
 *
 * Rules: a stronger stage replaces `current`; an auth failure (`auth-required`/`auth-failed`)
 * drops `current` to `installed` with that reason at once; every observation is appended to
 * `history` (last 20 kept).
 */
export function recordMcpObservation(
    existing: McpReceiptV1 | null,
    identity: McpReceiptIdentity,
    entry: McpReceiptEntry,
): McpReceiptV1 {
    const receipt: McpReceiptV1 = existing ?? {
        schemaVersion: 1,
        ...identity,
        current: null,
        history: [],
    };
    const base = { ...receipt, ...identity };
    const authFailure = entry.reason === 'auth-required' || entry.reason === 'auth-failed';
    let current: McpReceiptEntry | null;
    if (authFailure) {
        current = {
            stage: 'installed',
            origin: 'config-readback',
            at: entry.at,
            expiresAt: entry.expiresAt,
            reason: entry.reason,
        };
    } else if (entry.reason !== undefined) {
        // Any other failure is recorded on the current entry so it is visible in the receipt and
        // never raises the proven stage.
        current = { ...entry };
    } else if (base.current === null || mcpStageRank(entry.stage) >= mcpStageRank(base.current.stage)) {
        current = entry;
    } else {
        current = base.current;
    }
    const history = [...base.history, entry].slice(-MCP_PROBE_LIMITS.maxHistory);
    return { ...base, current, history };
}

/**
 * Current readiness of a receipt at `now`:
 * - `ready` — a non-expired `current` entry proving at least `installed` with no recorded failure;
 * - `failed` — the current entry records a probe failure (e.g. a redirect, timeout or missing tool);
 * - `auth-failed` — the current entry records a failed or revoked authentication;
 * - `expired` — the entry exists but `expiresAt` has passed (history remains);
 * - `none` — no observation yet.
 */
export function mcpReceiptReadiness(
    receipt: McpReceiptV1 | null,
    now: Date | string = new Date(),
): {
    state: 'ready' | 'failed' | 'expired' | 'none' | 'auth-failed';
    stage: McpStage | null;
    ageMs: number | null;
} {
    if (receipt === null || receipt.current === null) return { state: 'none', stage: null, ageMs: null };
    const at = new Date(receipt.current.at);
    const nowMs = typeof now === 'string' ? new Date(now).getTime() : now.getTime();
    const ageMs = nowMs - at.getTime();
    if (receipt.current.reason === 'auth-required' || receipt.current.reason === 'auth-failed') {
        return { state: 'auth-failed', stage: receipt.current.stage, ageMs };
    }
    if (receipt.current.reason !== undefined) {
        return { state: 'failed', stage: receipt.current.stage, ageMs };
    }
    if (new Date(receipt.current.expiresAt).getTime() <= nowMs) {
        return { state: 'expired', stage: receipt.current.stage, ageMs };
    }
    return { state: 'ready', stage: receipt.current.stage, ageMs };
}
