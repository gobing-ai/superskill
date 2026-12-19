/**
 * Claim-scoped local evidence evaluation (H25 / ADR-045, task 0182).
 *
 * Local-only deterministic verification for the anti-hallucination guard: no subprocess, no
 * network, bounded file reads and a monotonic deadline. Verdicts never carry raw claim text or
 * transcript excerpts — only hashed claim ids, reason codes and sanitized record ids.
 *
 * Frozen deterministic forms (anything else stays `insufficient`):
 *  - test/completion claims: pass/fail counts against a matched tool output or structured receipt
 *    (`0 exit` alone is not proof; the command must match the claim).
 *  - version claims: a matched `<tool> --version` result reports exactly the claimed version.
 *  - CLI flag claims: a matched command result mentions every claimed `--flag`.
 *  - local/ADR source facts: a quoted exact string plus a confined repo-relative `path[:line]`
 *    whose bounded reread contains that exact quote.
 */

import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

// =============================================================================
// CONTRACT TYPES
// =============================================================================

export type ClaimKind = 'external' | 'test' | 'completion' | 'tool' | 'local' | 'adr';
export type VerdictValue = 'supported' | 'contradicted' | 'insufficient';
export type ReasonCode =
    | 'supported-exact'
    | 'contradicted-exact'
    | 'missing-proof'
    | 'invalid-proof'
    | 'stale-proof'
    | 'unsupported-shape'
    | 'budget';

export interface EvidenceScope {
    /** Canonical project identity (real absolute root). */
    project: string;
    revision?: string;
    toolVersion?: string;
    apiVersion?: string;
}

export interface Verdict {
    claimId: string;
    value: VerdictValue;
    reason: ReasonCode;
    evidenceIds: string[];
    method: 'tool-receipt' | 'receipt' | 'source-reread' | 'spur-status' | 'spur-decision' | 'none';
}

export interface EvaluationCounters {
    claims: number;
    supported: number;
    contradicted: number;
    insufficient: number;
    records: number;
    recordsRejected: number;
    cacheHits: number;
    cacheMisses: number;
    budgetExhausted: boolean;
    claimsTruncated: number;
    recordsTruncated: number;
}

export interface EvidenceEvaluation {
    verdicts: Verdict[];
    counters: EvaluationCounters;
}

export type EvidenceRecord =
    | {
          id: string;
          kind: 'tool';
          tool: string;
          command?: string;
          output: string;
          observedAt?: string | number;
          toolVersion?: string;
      }
    | {
          id: string;
          kind: 'receipt';
          command: string;
          criterion?: string;
          passed: boolean;
          counts?: { pass: number; fail: number };
          observedAt?: string | number;
          toolVersion?: string;
      };

interface CachedProof {
    scopeKey: string;
    digest: string;
    toolVersion: string;
    verdict: Verdict;
}

/** Bounded process-local proof cache; callers own its lifetime (one invocation or Pi session). */
export interface EvidenceCache {
    entries: Map<string, CachedProof>;
}

export function createEvidenceCache(): EvidenceCache {
    return { entries: new Map() };
}

export interface EvidenceInput {
    claims: readonly string[];
    records?: readonly EvidenceRecord[];
    cache?: EvidenceCache;
    /** Monotonic milliseconds used for the deadline check. */
    monotonic?: () => number;
    /** Wall milliseconds used for freshness checks. */
    wallClock?: () => number;
}

export const MAX_CLAIMS = 20;
export const MAX_RECORDS = 32;
export const MAX_SOURCE_BYTES = 65_536;
export const MUTABLE_FACT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_LOCAL_BUDGET_MS = 100;
const MAX_CACHE_ENTRIES = 64;
const MAX_RECORD_OUTPUT = 16 * 1024;

// =============================================================================
// SANITIZED CLAIM CLASSIFICATION
// =============================================================================

const TEST_COUNTS_RE = /\b(\d+)\s+pass(?:ed)?\s+(?:\/|and)\s+(\d+)\s+fail(?:ed)?\b/i;
const TEST_PASS_RE = /\b(\d+)\s+pass(?:ed)?\b/i;
const TEST_FAIL_RE = /\b(\d+)\s+fail(?:ed)?\b/i;
const TEST_SUCCESS_RE =
    /\b(?:all\s+)?tests?\s+(?:pass|passed|are green|green|succeeded)\b|\bexit(?:s|ed)?\s+(?:with\s+)?(?:code:?\s*)?\d+\b/i;
const COMMAND_PASS_RE = /\b(?:passes|passed|succeeds|succeeded|green|fails?|failed)\b/i;
const COMPLETION_RE = /\btask\s+\d{3,4}\b[^.\n]*\b(?:done|complete|completed|finished)\b/i;
const TASK_CLAIM_RE =
    /\btask\s+\d{3,4}\b[^.\n]{0,80}?\b(?:is\s+`?(?:backlog|todo|wip|testing|blocked|done|cancelled|deprecated)`?|(?:pre)?check\b[^.\n]{0,40}?\b(?:pass(?:es|ed)?|ok|fail(?:s|ed)?)|(?:satisf(?:y|ies)|meets?|covers?|passes?)\b[^.\n]{0,40}\b(?:requirements?|criteria|criterion|R\d+))\b/i;
const FEATURE_CLAIM_RE =
    /\bfeature\s+[A-Z]\d+\b[^.\n]{0,80}?\b(?:is\s+`?(?:backlog|active|verifying|done|archived|cancelled)`?|check\b[^.\n]{0,40}?\b(?:pass(?:es|ed)?|ok|fail(?:s|ed)?))\b/i;
const VERSION_AT_RE = /\b([a-z][\w-]*)@(\d+\.\d+(?:\.\d+)?)\b/i;
const VERSION_WORD_RE = /\b([a-z][\w-]*)\s+(?:version\s+)?(?:is\s+)?v?(\d+\.\d+\.\d+)\b/i;
const VERSION_PLAIN_RE = /\b([a-z][\w-]*)\s+version\s+(?:is\s+)?v?(\d+\.\d+(?:\.\d+)?)\b/i;
const FLAG_RE = /--[a-z0-9][a-z0-9-]*/gi;
const TOOL_CAPABILITY_RE = /\b(?:supports?|accepts?|exposes?|provides?|offers?|has|available|exists?)\b/i;
// Conservative mirror of the v1 requiresExternalVerification strong/weak shapes (ah_guard.ts).
const EXTERNAL_STRONG_RE =
    /https?:\/\/|recent\s+(?:change|update|release)|\baccording to\b|\bdocumentation\s+(?:says|states|shows|confirms)\b|\bv\d+(?:\.\d+)+\b|\b(?:version|release|semver)\s+v?\d+\.\d+/i;
const EXTERNAL_WEAK_RE = /\b(?:api|library|framework|sdk|package|endpoint|documentation)\b/i;
const EXTERNAL_COUPLER_RE =
    /\b(?:returns|returned|accepts|accepted|expects|expected|supports|supported|requires|required|provides|provided|exposes|exposed|takes|took|emits|emitted|throws|threw|defaults?\s+to|defaulted\s+to|will|would|can|could|did|does\s+(?:return|accept|expect|support|require|provide|expose|take|emit|throw|default))\b/i;

const QUOTE_DOUBLE_RE = /"([^"\n]{3,})"/;
const QUOTE_BACKTICK_RE = /`([^`\n]*\s[^`\n]*)`/;
const BACKTICK_TOKEN_RE = /`([^`\n]+)`/g;
const BARE_PATH_TOKEN_RE = /(?<![\w@:.-])((?:\.?[\w.-]+\/)*\.?[\w.-]+\.[A-Za-z][\w]*)(?::(\d+))?(?![\w.-])/g;

export interface ClassifiedClaim {
    text: string;
    kind: ClaimKind;
}

/** Sentence split mirroring ah_guard's per-sentence claim checks (filename dots do not split). */
function splitSentences(text: string): string[] {
    return text.split(/(?<=[.!?])(?:\s+|(?=[A-Z]))|\n+/);
}

interface SourceFactForm {
    quote: string;
    path: string;
    line?: number;
}

function extractSourceFact(sentence: string): SourceFactForm | undefined {
    const quoteMatch = QUOTE_DOUBLE_RE.exec(sentence) ?? QUOTE_BACKTICK_RE.exec(sentence);
    if (!quoteMatch) return undefined;
    const quote = quoteMatch[1] ?? '';
    if (quote.trim().length < 3) return undefined;

    const candidates: Array<{ token: string; line?: number }> = [];
    const tokenRe = new RegExp(BACKTICK_TOKEN_RE.source, 'g');
    let match = tokenRe.exec(sentence);
    while (match !== null) {
        const token = match[1] ?? '';
        if (token !== quote.trim() && !/\s/.test(token) && !token.startsWith('-')) {
            const pathLine = /^(.+?):(\d+)$/.exec(token);
            candidates.push(pathLine ? { token: pathLine[1] ?? '', line: Number(pathLine[2]) } : { token });
        }
        match = tokenRe.exec(sentence);
    }
    const bareRe = new RegExp(BARE_PATH_TOKEN_RE.source, 'g');
    match = bareRe.exec(sentence);
    while (match !== null) {
        const token = match[1] ?? '';
        const start = match.index;
        if (!(start >= 7 && sentence.slice(start - 7, start).includes('://'))) {
            const line = match[2] !== undefined ? Number(match[2]) : undefined;
            candidates.push(line !== undefined ? { token, line } : { token });
        }
        match = bareRe.exec(sentence);
    }

    const path = candidates.find(
        (c) =>
            c.token.length > 0 &&
            c.token.includes('.') &&
            !c.token.includes('://') &&
            !c.token.startsWith('-') &&
            c.token !== quote.trim(),
    );
    if (!path) return undefined;
    return path.line !== undefined ? { quote, path: path.token, line: path.line } : { quote, path: path.token };
}

function backtickTokens(sentence: string): string[] {
    const tokens: string[] = [];
    const tokenRe = new RegExp(BACKTICK_TOKEN_RE.source, 'g');
    let match = tokenRe.exec(sentence);
    while (match !== null) {
        const token = (match[1] ?? '').trim();
        if (token.length > 0) tokens.push(token);
        match = tokenRe.exec(sentence);
    }
    return tokens;
}

function commandToken(sentence: string): string | undefined {
    return backtickTokens(sentence).find(
        (token) =>
            !token.startsWith('-') &&
            !token.startsWith('http') &&
            !(/\.[A-Za-z][A-Za-z0-9]*$/.test(token) && !token.includes(' ')),
    );
}

function parseVersionClaim(sentence: string): { tool: string; version: string } | undefined {
    const at = VERSION_AT_RE.exec(sentence);
    if (at) return { tool: at[1] ?? '', version: at[2] ?? '' };
    const word = VERSION_PLAIN_RE.exec(sentence) ?? VERSION_WORD_RE.exec(sentence);
    if (word) return { tool: word[1] ?? '', version: word[2] ?? '' };
    return undefined;
}

function hasExternalHeuristic(sentence: string): boolean {
    if (EXTERNAL_STRONG_RE.test(sentence)) return true;
    return EXTERNAL_WEAK_RE.test(sentence) && EXTERNAL_COUPLER_RE.test(sentence);
}

function classifySentence(sentence: string): ClaimKind | undefined {
    const trimmed = sentence.trim();
    if (trimmed.length === 0) return undefined;
    if (extractSourceFact(trimmed)) return /\bADR-\d+\b/i.test(trimmed) ? 'adr' : 'local';
    if (TEST_COUNTS_RE.test(trimmed)) return 'test';
    if (TEST_SUCCESS_RE.test(trimmed)) return 'test';
    if (commandToken(trimmed) && COMMAND_PASS_RE.test(trimmed)) return 'test';
    if (TASK_CLAIM_RE.test(trimmed) || FEATURE_CLAIM_RE.test(trimmed)) return 'external';
    if (COMPLETION_RE.test(trimmed)) return 'completion';
    if (parseVersionClaim(trimmed)) return 'external';
    const tokens = backtickTokens(trimmed);
    const flags = trimmed.match(FLAG_RE);
    if (
        commandToken(trimmed) &&
        ((flags && flags.length > 0) || TOOL_CAPABILITY_RE.test(trimmed)) &&
        tokens.length > 0
    ) {
        return 'tool';
    }
    if (hasExternalHeuristic(trimmed)) return 'external';
    return undefined;
}

/** Extract conservative material claims from reply text; ordinary implementation talk yields none. */
export function classifyClaims(text: string): ClassifiedClaim[] {
    if (!text || text.trim().length === 0) return [];
    const claims: ClassifiedClaim[] = [];
    for (const sentence of splitSentences(text)) {
        const kind = classifySentence(sentence);
        if (kind !== undefined) claims.push({ text: sentence.trim(), kind });
    }
    return claims;
}

// =============================================================================
// CLAIM IDENTITY AND SCOPE
// =============================================================================

function canonicalScope(scope: EvidenceScope): string {
    return JSON.stringify([scope.project, scope.revision ?? '', scope.toolVersion ?? '', scope.apiVersion ?? '']);
}

function sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

/** Claim id = sha256(exact trimmed claim + canonical scope); quoted whitespace is preserved. */
export function claimIdFor(text: string, scope: EvidenceScope): string {
    return sha256(`${text.trim()}\u0000${canonicalScope(scope)}`);
}

// =============================================================================
// RECORD VALIDATION (untrusted input is validated, never promoted)
// =============================================================================

const SECRET_CONTENT_RE =
    /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(^|[^A-Za-z0-9_-])(ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/;
const SECRET_PATH_RE =
    /(^|\/)(?:\.env(?:\.[^/]*)?|[^/]*(?:secret|credential|private[_-]?key)[^/]*|id_rsa[^/]*|[^/]*\.pem)$/i;

interface PreparedRecord {
    raw: EvidenceRecord;
    rejectReason?: ReasonCode;
}

function observedAtMs(value: string | number | undefined): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}

function prepareRecords(input: readonly EvidenceRecord[], scope: EvidenceScope, nowWall: number): PreparedRecord[] {
    const idCounts = new Map<string, number>();
    for (const raw of input) {
        if (typeof raw === 'object' && raw !== null && typeof raw.id === 'string') {
            idCounts.set(raw.id, (idCounts.get(raw.id) ?? 0) + 1);
        }
    }
    const prepared: PreparedRecord[] = [];
    for (const raw of input) {
        const reject = (reason: ReasonCode) => prepared.push({ raw, rejectReason: reason });
        if (typeof raw !== 'object' || raw === null || typeof raw.id !== 'string' || raw.id.length === 0) {
            reject('invalid-proof');
            continue;
        }
        // A duplicated record id is ambiguous: none of the copies can be trusted as proof.
        if ((idCounts.get(raw.id) ?? 0) > 1) {
            reject('invalid-proof');
            continue;
        }

        const observed = observedAtMs(raw.observedAt);
        const badShape =
            observed === undefined ||
            (raw.kind !== 'tool' && raw.kind !== 'receipt') ||
            (raw.kind === 'tool' && (typeof raw.tool !== 'string' || typeof raw.output !== 'string')) ||
            (raw.kind === 'receipt' && (typeof raw.command !== 'string' || typeof raw.passed !== 'boolean'));
        if (badShape) {
            reject('invalid-proof');
            continue;
        }
        const observedMs = observed ?? nowWall;
        if (nowWall - observedMs > MUTABLE_FACT_MAX_AGE_MS) {
            reject('stale-proof');
            continue;
        }
        const text =
            raw.kind === 'tool'
                ? `${raw.tool} ${raw.command ?? ''}\n${raw.output}`
                : `${raw.command} ${raw.criterion ?? ''}`;
        if (SECRET_CONTENT_RE.test(text)) {
            reject('invalid-proof');
            continue;
        }
        if (scope.toolVersion && raw.toolVersion && raw.toolVersion !== scope.toolVersion) {
            reject('stale-proof');
            continue;
        }
        prepared.push({ raw });
    }
    return prepared;
}

function recordsDigest(prepared: readonly PreparedRecord[]): string {
    const serialized = prepared.map((entry) => {
        const raw = entry.raw;
        const base =
            raw.kind === 'tool'
                ? `${raw.kind}|${raw.tool}|${raw.command ?? ''}|${raw.output}`
                : `${raw.kind}|${raw.command}|${raw.criterion ?? ''}|${raw.passed}`;
        return `${raw.id}|${base}|${raw.observedAt ?? ''}|${entry.rejectReason ?? ''}`;
    });
    return sha256(serialized.join('\n'));
}

// =============================================================================
// DETERMINISTIC MATCHERS
// =============================================================================

function normalize(value: string): string {
    return value.trim().replace(/\s+/g, ' ');
}

function commandMatchesClaim(sentence: string, recordCommand: string | undefined): boolean {
    if (!recordCommand) return false;
    const command = normalize(recordCommand);
    const tokens = backtickTokens(sentence).filter(
        (t) => !t.startsWith('-') && !t.startsWith('http') && !(/\.[A-Za-z][A-Za-z0-9]*$/.test(t) && !t.includes(' ')),
    );
    if (tokens.length > 0) {
        return tokens.some((token) => command.includes(normalize(token)));
    }
    return /\b(?:test|check|lint|pytest|vitest)\b/i.test(command);
}

interface Counts {
    pass: number;
    fail: number;
}

function parseClaimCounts(sentence: string): Counts | undefined {
    const counts = TEST_COUNTS_RE.exec(sentence);
    if (counts) return { pass: Number(counts[1]), fail: Number(counts[2]) };
    return undefined;
}

function parseOutputCounts(output: string): Counts | undefined {
    const pass = TEST_PASS_RE.exec(output);
    const fail = TEST_FAIL_RE.exec(output);
    if (pass && fail) return { pass: Number(pass[1]), fail: Number(fail[1]) };
    return undefined;
}

function isSuccessClaim(sentence: string): boolean {
    return TEST_SUCCESS_RE.test(sentence) || (commandToken(sentence) !== undefined && COMMAND_PASS_RE.test(sentence));
}

function receiptMatches(sentence: string, raw: Extract<EvidenceRecord, { kind: 'receipt' }>): boolean {
    if (!commandMatchesClaim(sentence, raw.command)) return false;
    if (raw.criterion !== undefined && !normalize(sentence).includes(normalize(raw.criterion))) return false;
    return true;
}

function versionCommandMatches(command: string | undefined, tool: string): boolean {
    if (!command) return false;
    const normalized = normalize(command);
    return (
        new RegExp(`\\b${tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(normalized) &&
        /\b(?:--version|version|-v)\b/i.test(normalized)
    );
}

function baseCommandOf(sentence: string): { base: string; flags: string[] } | undefined {
    const token = commandToken(sentence);
    if (!token) return undefined;
    const base = token
        .split(/\s+/)
        .filter((part) => !part.startsWith('-'))
        .join(' ');
    if (base.length === 0) return undefined;
    const flags = (sentence.match(FLAG_RE) ?? []).map((flag) => flag.toLowerCase()).filter((flag) => flag !== '--help');
    return { base, flags };
}

// =============================================================================
// LOCAL SOURCE REREAD
// =============================================================================

interface SourceRead {
    digest?: string;
    content?: string;
    reason?: ReasonCode;
}

function readSourceFact(
    project: string,
    fact: SourceFactForm,
    budgetOkay: () => boolean,
): { read: SourceRead; value: VerdictValue; reason: ReasonCode } {
    if (
        fact.path.includes('://') ||
        fact.path.startsWith('/') ||
        /^[A-Za-z]:[\\/]/.test(fact.path) ||
        fact.path.split(/[\\/]/).includes('..') ||
        SECRET_PATH_RE.test(fact.path)
    ) {
        return { read: { reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
    }
    let root: string;
    try {
        root = realpathSync(project);
    } catch {
        return { read: { reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
    }
    let target: string;
    try {
        target = realpathSync(resolve(root, fact.path));
    } catch {
        return { read: { reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
    }
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
        return { read: { reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
    }
    if (!budgetOkay()) {
        return { read: { reason: 'budget' }, value: 'insufficient', reason: 'budget' };
    }
    try {
        const stats = statSync(target);
        if (!stats.isFile()) {
            return { read: { reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
        }
        const length = Math.min(stats.size, MAX_SOURCE_BYTES);
        const buffer = Buffer.alloc(length);
        const fd = openSync(target, 'r');
        try {
            readSync(fd, buffer, 0, length, 0);
        } finally {
            closeSync(fd);
        }
        const content = buffer.toString('utf-8');
        const digest = sha256(content);
        if (!budgetOkay()) {
            return { read: { digest, content, reason: 'budget' }, value: 'insufficient', reason: 'budget' };
        }
        if (SECRET_CONTENT_RE.test(content)) {
            return { read: { digest, reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
        }
        let found: boolean;
        if (fact.line !== undefined) {
            const lines = content.split('\n');
            if (fact.line < 1 || fact.line > lines.length) {
                return { read: { digest, content }, value: 'insufficient', reason: 'missing-proof' };
            }
            found = (lines[fact.line - 1] ?? '').replace(/\r$/, '').includes(fact.quote);
        } else {
            found = content.includes(fact.quote);
        }
        return {
            read: { digest, content },
            value: found ? 'supported' : 'insufficient',
            reason: found ? 'supported-exact' : 'missing-proof',
        };
    } catch {
        return { read: { reason: 'invalid-proof' }, value: 'insufficient', reason: 'invalid-proof' };
    }
}

// =============================================================================
// EVALUATION
// =============================================================================

function insufficient(
    claimId: string,
    reason: ReasonCode,
    evidenceIds: string[] = [],
    method: Verdict['method'] = 'none',
): Verdict {
    return { claimId, value: 'insufficient', reason, evidenceIds, method };
}

function evaluateNonSourceClaim(
    sentence: string,
    kind: ClaimKind,
    claimId: string,
    prepared: readonly PreparedRecord[],
): Verdict {
    const usable: PreparedRecord[] = prepared.filter((entry) => entry.rejectReason === undefined);
    const rejected = prepared.filter((entry) => entry.rejectReason !== undefined);
    let rejectedMatch: ReasonCode | undefined;
    const noteRejected = (match: boolean, entry: PreparedRecord) => {
        if (match && entry.rejectReason && !rejectedMatch) rejectedMatch = entry.rejectReason;
    };
    const finish = (verdict: Verdict): Verdict => verdict;
    void finish;

    const versionClaim = kind === 'external' ? parseVersionClaim(sentence) : undefined;

    if (kind === 'test' || kind === 'completion') {
        const claimedCounts = parseClaimCounts(sentence);
        const successClaim = isSuccessClaim(sentence);
        if (!claimedCounts && !successClaim && kind === 'completion') {
            // Completion claims need an exact structured receipt; bare prose is not proof.
            for (const entry of rejected) {
                if (entry.raw.kind === 'receipt') noteRejected(receiptMatches(sentence, entry.raw), entry);
            }
            if (rejectedMatch) return insufficient(claimId, rejectedMatch);
            return insufficient(claimId, 'missing-proof');
        }
        for (const entry of usable) {
            const raw = entry.raw;
            if (raw.kind === 'tool') {
                const matched = commandMatchesClaim(sentence, raw.command);
                if (!matched) continue;
                const output = raw.output.slice(0, MAX_RECORD_OUTPUT);
                const observed = parseOutputCounts(output);
                if (claimedCounts) {
                    if (!observed) continue;
                    if (observed.pass === claimedCounts.pass && observed.fail === claimedCounts.fail) {
                        return finish({
                            claimId,
                            value: 'supported',
                            reason: 'supported-exact',
                            evidenceIds: [raw.id],
                            method: 'tool-receipt',
                        });
                    }
                    return finish({
                        claimId,
                        value: 'contradicted',
                        reason: 'contradicted-exact',
                        evidenceIds: [raw.id],
                        method: 'tool-receipt',
                    });
                }
                if (observed) {
                    if (observed.fail === 0) {
                        return finish({
                            claimId,
                            value: 'supported',
                            reason: 'supported-exact',
                            evidenceIds: [raw.id],
                            method: 'tool-receipt',
                        });
                    }
                    return finish({
                        claimId,
                        value: 'contradicted',
                        reason: 'contradicted-exact',
                        evidenceIds: [raw.id],
                        method: 'tool-receipt',
                    });
                }
                if (isSuccessClaim(sentence) && /\b[1-9]\d*\s+fail(?:ed)?\b/i.test(output)) {
                    return finish({
                        claimId,
                        value: 'contradicted',
                        reason: 'contradicted-exact',
                        evidenceIds: [raw.id],
                        method: 'tool-receipt',
                    });
                }
                continue;
            }
            if (!receiptMatches(sentence, raw)) continue;
            if (!raw.passed) {
                return finish({
                    claimId,
                    value: 'contradicted',
                    reason: 'contradicted-exact',
                    evidenceIds: [raw.id],
                    method: 'receipt',
                });
            }
            if (claimedCounts) {
                if (raw.counts && raw.counts.pass === claimedCounts.pass && raw.counts.fail === claimedCounts.fail) {
                    return finish({
                        claimId,
                        value: 'supported',
                        reason: 'supported-exact',
                        evidenceIds: [raw.id],
                        method: 'receipt',
                    });
                }
                if (raw.counts) {
                    return finish({
                        claimId,
                        value: 'contradicted',
                        reason: 'contradicted-exact',
                        evidenceIds: [raw.id],
                        method: 'receipt',
                    });
                }
                continue;
            }
            return finish({
                claimId,
                value: 'supported',
                reason: 'supported-exact',
                evidenceIds: [raw.id],
                method: 'receipt',
            });
        }
        for (const entry of rejected) {
            const raw = entry.raw;
            const match =
                raw.kind === 'tool'
                    ? commandMatchesClaim(sentence, raw.command)
                    : raw.kind === 'receipt'
                      ? receiptMatches(sentence, raw)
                      : false;
            noteRejected(match, entry);
        }
        return insufficient(claimId, rejectedMatch ?? 'missing-proof');
    }

    if (versionClaim) {
        for (const entry of usable) {
            const raw = entry.raw;
            if (raw.kind !== 'tool') continue;
            if (!versionCommandMatches(raw.command, versionClaim.tool)) continue;
            const output = raw.output.slice(0, MAX_RECORD_OUTPUT);
            if (new RegExp(`(?<![\\d.])${versionClaim.version.replace(/\./g, '\\.')}(?![\\d.])`).test(output)) {
                return {
                    claimId,
                    value: 'supported',
                    reason: 'supported-exact',
                    evidenceIds: [raw.id],
                    method: 'tool-receipt',
                };
            }
            if (/\b\d+\.\d+(?:\.\d+)?\b/.test(output)) {
                return {
                    claimId,
                    value: 'contradicted',
                    reason: 'contradicted-exact',
                    evidenceIds: [raw.id],
                    method: 'tool-receipt',
                };
            }
        }
        for (const entry of rejected) {
            if (entry.raw.kind === 'tool' && versionCommandMatches(entry.raw.command, versionClaim.tool)) {
                noteRejected(true, entry);
            }
        }
        return insufficient(claimId, rejectedMatch ?? 'missing-proof');
    }

    if (kind === 'tool') {
        const command = baseCommandOf(sentence);
        if (!command || command.flags.length === 0) {
            return insufficient(claimId, 'unsupported-shape');
        }
        let sawMatchedCommand = false;
        for (const entry of usable) {
            const raw = entry.raw;
            if (raw.kind !== 'tool' || !raw.command) continue;
            if (!normalize(raw.command).includes(normalize(command.base))) continue;
            sawMatchedCommand = true;
            const output = raw.output.slice(0, MAX_RECORD_OUTPUT);
            if (command.flags.every((flag) => output.includes(flag))) {
                return {
                    claimId,
                    value: 'supported',
                    reason: 'supported-exact',
                    evidenceIds: [raw.id],
                    method: 'tool-receipt',
                };
            }
        }
        for (const entry of rejected) {
            const raw = entry.raw;
            if (raw.kind === 'tool' && raw.command && normalize(raw.command).includes(normalize(command.base))) {
                noteRejected(true, entry);
            }
        }
        if (rejectedMatch) return insufficient(claimId, rejectedMatch);
        return insufficient(claimId, sawMatchedCommand ? 'missing-proof' : 'missing-proof');
    }

    // External non-version claims: no deterministic entailment from text citations or tool names.
    return insufficient(claimId, 'missing-proof');
}

function recordCache(cache: EvidenceCache | undefined, claimId: string, entry: CachedProof): void {
    if (!cache) return;
    cache.entries.delete(claimId);
    cache.entries.set(claimId, entry);
    while (cache.entries.size > MAX_CACHE_ENTRIES) {
        const oldest = cache.entries.keys().next().value;
        if (oldest === undefined) break;
        cache.entries.delete(oldest);
    }
}

/**
 * Evaluate the material claims of one reply against matched evidence records and safe local
 * rereads, under the caller's monotonic deadline. Only bounded local work runs — never a
 * subprocess or network call.
 */
export function evaluateEvidence(input: EvidenceInput, scope: EvidenceScope, deadline: number): EvidenceEvaluation {
    const monotonic = input.monotonic ?? (() => performance.now());
    const wallClock = input.wallClock ?? (() => Date.now());
    const nowWall = wallClock();
    const scopeKey = canonicalScope(scope);
    const cache = input.cache;

    const counters: EvaluationCounters = {
        claims: 0,
        supported: 0,
        contradicted: 0,
        insufficient: 0,
        records: 0,
        recordsRejected: 0,
        cacheHits: 0,
        cacheMisses: 0,
        budgetExhausted: false,
        claimsTruncated: Math.max(0, input.claims.length - MAX_CLAIMS),
        recordsTruncated: Math.max(0, (input.records ?? []).length - MAX_RECORDS),
    };

    const preparedAll = prepareRecords((input.records ?? []).slice(0, MAX_RECORDS), scope, nowWall);
    counters.records = preparedAll.filter((entry) => entry.rejectReason === undefined).length;
    counters.recordsRejected = preparedAll.length - counters.records;
    const currentRecordsDigest = recordsDigest(preparedAll);

    const budgetOkay = (): boolean => {
        if (monotonic() > deadline) {
            counters.budgetExhausted = true;
            return false;
        }
        return true;
    };

    const verdicts: Verdict[] = [];
    const claimTexts = input.claims.slice(0, MAX_CLAIMS);
    for (let index = 0; index < claimTexts.length; index++) {
        const text = claimTexts[index] ?? '';
        const id = claimIdFor(text, scope);
        const classified = classifyClaims(text);
        const kind = classified[0]?.kind;
        if (!budgetOkay()) {
            for (let rest = index; rest < claimTexts.length; rest++) {
                const restId = claimIdFor(claimTexts[rest] ?? '', scope);
                counters.claims += 1;
                counters.insufficient += 1;
                verdicts.push(insufficient(restId, 'budget'));
            }
            break;
        }
        counters.claims += 1;
        const sourceFact = kind === 'local' || kind === 'adr' ? extractSourceFact(text) : undefined;

        if (sourceFact) {
            const read = readSourceFact(scope.project, sourceFact, budgetOkay);
            let verdict: Verdict;
            if (read.read.digest !== undefined && read.value === 'supported') {
                verdict = {
                    claimId: id,
                    value: 'supported',
                    reason: 'supported-exact',
                    evidenceIds: [read.read.digest.slice(0, 16)],
                    method: 'source-reread',
                };
            } else if (read.value === 'insufficient' || read.reason !== 'supported-exact') {
                verdict = insufficient(id, read.reason);
            } else {
                verdict = insufficient(id, 'unsupported-shape');
            }

            if (cache) {
                const cached = cache.entries.get(id);
                if (cached && cached.scopeKey === scopeKey && cached.toolVersion === (scope.toolVersion ?? '')) {
                    if (read.read.digest !== undefined && cached.digest === read.read.digest) {
                        counters.cacheHits += 1;
                        verdict = { ...cached.verdict };
                    } else {
                        counters.cacheMisses += 1;
                        if (verdict.value !== 'supported' && verdict.reason !== 'invalid-proof') {
                            verdict = insufficient(id, 'stale-proof');
                        }
                        recordCache(cache, id, {
                            scopeKey,
                            digest: read.read.digest ?? '',
                            toolVersion: scope.toolVersion ?? '',
                            verdict,
                        });
                    }
                } else {
                    counters.cacheMisses += 1;
                    if (verdict.value !== 'supported' && read.read.digest !== undefined) {
                        verdict = insufficient(id, read.reason);
                    }
                    recordCache(cache, id, {
                        scopeKey,
                        digest: read.read.digest ?? '',
                        toolVersion: scope.toolVersion ?? '',
                        verdict,
                    });
                }
            }
            verdicts.push(verdict);
            if (verdict.value === 'supported') counters.supported += 1;
            else if (verdict.value === 'contradicted') counters.contradicted += 1;
            else counters.insufficient += 1;
            continue;
        }

        let verdict: Verdict;
        if (kind === undefined) {
            verdict = insufficient(id, 'unsupported-shape');
        } else {
            verdict = evaluateNonSourceClaim(text, kind, id, preparedAll);
        }

        if (cache) {
            const cached = cache.entries.get(id);
            const toolVersion = scope.toolVersion ?? '';
            if (
                cached &&
                cached.scopeKey === scopeKey &&
                cached.digest === currentRecordsDigest &&
                cached.toolVersion === toolVersion
            ) {
                counters.cacheHits += 1;
                verdict = { ...cached.verdict };
            } else {
                counters.cacheMisses += 1;
                recordCache(cache, id, { scopeKey, digest: currentRecordsDigest, toolVersion, verdict });
            }
        }

        verdicts.push(verdict);
        if (verdict.value === 'supported') counters.supported += 1;
        else if (verdict.value === 'contradicted') counters.contradicted += 1;
        else counters.insufficient += 1;
    }

    return { verdicts, counters };
}
