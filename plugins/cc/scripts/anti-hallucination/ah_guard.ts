#!/usr/bin/env bun
/**
 * Anti-Hallucination Guard - prevent-stop hook engine
 *
 * This script enforces the anti-hallucination protocol on the reply text: an external claim
 * must be backed by a citation in the text or by a verification tool call in the current turn.
 * Confidence labels and uncertainty phrases are recommended prose, never decision inputs.
 *
 * Input channels (first non-empty wins — see {@link resolveStopContext}):
 *     ARGUMENTS env - legacy/test channel: JSON with `messages` / `last_message`
 *     stdin         - what real hosts deliver:
 *                     - Claude/Codex Stop payload: `{last_assistant_message, stop_hook_active, ...}`
 *                       (older Claude payloads fall back to `transcript_path` JSONL;
 *                       `stop_hook_active: true` allows immediately to prevent block loops)
 *                     - omp agent_end event: `{type: "agent_end", messages: [...]}`
 *
 * Exit Code:
 *     0 - Always. Supported hosts consume the canonical stdout decision at exit 0. Claude Code
 *         would discard that JSON at exit 2 and surface stderr as a "blocking error". The
 *         `decision` field in the output JSON is the sole block/allow signal.
 *
 * Output Format (stdout) — host-canonical prevent-stop JSON:
 *     {}                                       # Allow stop (block profile)
 *     {"decision":"block","reason":"…"}        # Block stop (block profile)
 */

import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import {
    classifyClaims,
    DEFAULT_LOCAL_BUDGET_MS,
    type EvidenceCache,
    type EvidenceEvaluation,
    type EvidenceRecord,
    type EvidenceScope,
    evaluateEvidence,
    type ReasonCode,
    type Verdict,
    type VerdictValue,
} from './evidence';
import { getEnvVar } from './lib/env';
import { logger } from './logger';

// =============================================================================
// VERIFICATION PATTERNS
// =============================================================================

// Source citation patterns (no 'g' flag to avoid stateful lastIndex). (0079 R2: coding
// agents cite via file:line anchors and pasted command output, not just Source:/URL —
// recognize those evidence forms so evidence-dense replies aren't nagged for a URL they
// never needed. A bare fenced code block is intentionally NOT credited — too broad.)
const SOURCE_PATTERNS = [
    /\[Source:\s*[^\]]+\]/i, // [Source: URL or Title]
    /Source:\s*\[?[^\n]+\]?/i, // Source: URL or Title
    /Sources:\s*\n\s*-\s*\[?[^\n]+\]/i, // Sources: list format
    /https?:\/\/[^\s)]+/i, // Any HTTP/HTTPS URL
    /\*\*Source\*\*:\s*[^\n]+/i, // Markdown bold Source:
    // (0079) file:line anchor — the canonical in-repo citation form, e.g. `ah_guard.ts:288`
    // or `foo.ts:12-20`, including Codex links like `foo.ts#L12-L20`. Requires a letter extension to avoid matching decimals like 94.87.
    // The TLD denylist keeps `example.com:8080` / `foo.test:1` from passing as a citation. It is a
    // denylist rather than a code-extension allowlist on purpose: a missed extension would
    // *uncredit* a real citation and block an evidenced reply (the 0079 failure mode), whereas no
    // source file ends in `.com`/`.io`/`.dev`/`.xyz`, so excluding TLDs cannot cost a legitimate
    // anchor. Expand the denylist when a host:port form is observed clearing the gate.
    // TLD denylist only — never include real source extensions (ts/js/py/go/rs/sh/pl/…).
    /\b[a-zA-Z][a-zA-Z0-9_-]*\.(?!(?:com|org|net|edu|gov|mil|io|dev|app|ai|co|info|biz|local|me|us|uk|cn|jp|de|fr|xyz|test|cloud|tech|site|online|store|shop|blog|tv|cc|pro|name|to|ly|gg|fm|au|ca|br|ru|kr|tw|hk|sg|nz|za|mx|es|it|nl|se|no|fi|ch|at|be|ie|pt|cz|ro|hu|tr|il|sa|ae|th|vn|ph|my|pk|bd|ng|eg|ar|cl|pe)[:#])[a-zA-Z0-9]+(?::\d+(?:-\d+)?|#L[1-9]\d*(?:-L[1-9]\d*)?(?=$|[\s)\],;:>\x60]|\.(?=\s|$)))/i,
    // (0079) explicit exit-code line, e.g. "exit 0", "exit code 1" — evidence a command ran.
    // Prose forms count too ("the gate exits 1", "exited with code 2"); a bare "exits" does not.
    /\bexit(?:s|ed)?\s+(?:with\s+)?(?:code:?\s*)?\d+\b/i,
    // (0079) pasted test-result line, e.g. "1626 pass / 0 fail" or "3 passed and 0 failed".
    /\b\d+\s+pass(?:ed)?\s+(?:\/|and)\s+\d+\s+fail(?:ed)?\b/i,
];

// Confidence level patterns (no 'g' flag to avoid stateful lastIndex)
const CONFIDENCE_PATTERNS = [
    // Allow optional markdown bold around the value (e.g. `Confidence: **HIGH**`),
    // not just around the label — both bold-on-value and bold-on-label are valid.
    // (0147 F6) The level must be a whole word. A trailing `\b` is not enough: `-` is a
    // non-word character, so `Confidence: MEDIUM-rare` would match (`M`→`-` is a boundary).
    // `(?!\w)` alone is not enough either, because `-` is not `\w`. `(?![\w-])` rejects a
    // following letter, digit, `_` or `-`, which is what closes HIGHWAY / HIGHly / LOWER /
    // MEDIUM-rare without narrowing the leading boundary.
    /Confidence:\s*\**\b(?:HIGH|MEDIUM|LOW)(?![\w-])\**/i,
    /\*\*Confidence\*\*:\s*\**\b(?:HIGH|MEDIUM|LOW)(?![\w-])\**/i,
    // A bare `### Confidence` heading only declares a level when a level appears within the
    // next 80 characters; otherwise the heading alone satisfied the protocol.
    /### Confidence\b[\s\S]{0,80}?\b(?:HIGH|MEDIUM|LOW)(?![\w-])/i,
];

// Verification tool usage patterns (evidence tools)
const TOOL_PATTERNS = [
    /ref_search_documentation/,
    /ref_read_url/,
    /searchCode/,
    /WebSearch/,
    /WebFetch/,
    /mcp__ref__ref_search_documentation/,
    /mcp__ref__ref_read_url/,
    /mcp__grep__searchCode/,
];

/**
 * Tool-name prefixes that count as turn evidence (H21 R4): a tool call under one of these
 * namespaces actually read an external source during the current turn.
 */
export const VERIFICATION_TOOL_PREFIXES = ['mcp__ref__', 'mcp__grep__', 'mcp__brave-search__'] as const;

/**
 * Versioned machine tags that identify the evaluator (H21 R7 / H25). Owned here so the rule module,
 * the persona instructions and the docs quote one literal; `hook-feedback-protocol.test.ts`
 * fails loud when only one side bumps the version.
 */
export const HOOK_FEEDBACK_TAG = '[anti-hallucination/v1]';
export const HOOK_FEEDBACK_TAG_V2 = '[anti-hallucination/v2]';

/**
 * The one block reason for the evidence policy (H21 R7): terse, versioned, and shaped so the
 * model can answer it in at most three lines without an extra conversational turn.
 */
export const BLOCK_REASON_V1 = `${HOOK_FEEDBACK_TAG} Uncited external claim. Reply only with its source (URL or path:line) or "UNVERIFIED: <claim>" — max 3 lines, no acknowledgement.`;

// Red flags - patterns that indicate claims without verification
const RED_FLAG_PATTERNS = [
    /I (?:think|believe|recall) (?:that|the)?/gi,
    /(?:It|This) (?:should|might|may|could)/gi,
    /Probably|Likely|Possibly/gi,
    /(?:As far as|If I) (?:know|recall)/gi,
];

// =============================================================================
// TYPES
// =============================================================================

interface VerificationResult {
    ok: boolean;
    reason: string;
    issues?: string[];
}

// =============================================================================
// MODE RESOLUTION (ADR-045 / H25 R1)
// =============================================================================

/** Opt-in anti-hallucination mode; `basic` is the quiet shipped default. */
export type AhMode = 'off' | 'basic' | 'shadow' | 'standard' | 'strict';

/** Environment variable selecting the mode, read once per invocation. */
export const AH_MODE_ENV = 'SUPERSKILL_AH_MODE';

const AH_MODES: readonly AhMode[] = ['off', 'basic', 'shadow', 'standard', 'strict'];

/**
 * One stderr diagnostic for an invalid mode value. Deliberately never echoes the raw value so a
 * typo cannot leak an environment value into host output.
 */
export const INVALID_AH_MODE_DIAGNOSTIC = `superskill: invalid ${AH_MODE_ENV} value; falling back to basic`;

/**
 * Resolve the raw mode value: undefined/empty → basic, exact lowercase valid values win, anything
 * else (wrong case, padding, unknown) falls back to basic.
 */
export function resolveAhMode(raw: string | undefined): AhMode {
    if (raw === undefined || raw === '') return 'basic';
    return (AH_MODES as readonly string[]).includes(raw) ? (raw as AhMode) : 'basic';
}

/** Diagnostic string for an invalid raw mode value; undefined when absent or valid. */
export function ahModeDiagnostic(raw: string | undefined): string | undefined {
    if (raw === undefined || raw === '') return undefined;
    return (AH_MODES as readonly string[]).includes(raw) ? undefined : INVALID_AH_MODE_DIAGNOSTIC;
}

/**
 * Output profiles for the prevent-stop hook across hosts (cross-agent Stop contract).
 *
 * - `block` — Claude Code `Stop`, Codex `Stop`, and Hermes `pre_verify`. Emits
 *   `{"decision":"block","reason":…}` at exit 0. Hermes `pre_verify` explicitly accepts the
 *   Claude Code Stop shape (blocking the stop = keep going).
 * - `deny` — Gemini CLI / Antigravity `AfterAgent`. Emits `{"decision":"deny","reason":…}` at
 *   exit 0; `decision:"deny"` rejects the response and feeds `reason` back as a new prompt.
 *   Allow omits `decision` so the turn completes.
 *
 * OpenCode / omp / Pi / Grok command hooks cannot prevent stop — install gates them out.
 * Pi's native settlement extension reuses this engine independently of command-hook profiles.
 */
export type StopProfile = 'block' | 'deny';

/**
 * Build the host-canonical prevent-stop JSON for a verification result under the given profile.
 * `block` uses only top-level `decision:"block"` + `reason`, or `{}` to allow: Codex rejects
 * `hookSpecificOutput` on Stop, while Claude/Hermes accept the same minimal shape.
 * `deny` retains `decision:"deny"` + `hookEventName:"AfterAgent"` (Gemini/Antigravity). The exit code stays
 * 0 — the `decision` field is the block/allow signal (Claude Code honors stdout JSON only at exit 0;
 * Codex/Gemini/Antigravity/Hermes likewise read the JSON at exit 0).
 */
export function buildStopOutput(result: VerificationResult, profile: StopProfile = 'block'): string {
    if (profile === 'block') {
        return JSON.stringify(result.ok ? {} : { decision: 'block', reason: result.reason });
    }
    const hookEventName = 'AfterAgent';
    if (result.ok) {
        return JSON.stringify({ hookSpecificOutput: { hookEventName } });
    }
    const decision = 'deny';
    return JSON.stringify({
        decision,
        reason: result.reason,
        hookSpecificOutput: { hookEventName },
    });
}

interface Message {
    role: string;
    // Optional and nullable: a real host may send a trailing assistant turn with no content
    // field, or with `content: null` (0147 F1).
    content?: string | Array<{ type: string; text?: string }> | null;
}

interface HookContext {
    messages?: Message[];
    last_message?: string;
}

// =============================================================================
// VERIFICATION FUNCTIONS
// =============================================================================

/** Extract the text of a message body (string, or joined text parts of mixed content). */
function messageText(content: Message['content'] | null | undefined): string {
    if (Array.isArray(content)) {
        // Handle mixed content (text + tool_use)
        const textParts: string[] = [];
        for (const part of content) {
            if (part?.type === 'text' && typeof part.text === 'string') {
                textParts.push(part.text);
            }
        }
        return textParts.join('\n');
    }
    // A missing/`null`/non-string body has no text. Never `String()` it: `String(undefined)` and
    // `String(null)` are non-empty, so a blank trailing turn would hide the real claim (0147 F1).
    return typeof content === 'string' ? content : '';
}

export function extractLastAssistantMessage(context: HookContext): string | undefined {
    const messages = context.messages ?? [];

    // Walk from the end and skip assistant turns whose text is blank, mirroring the transcript
    // scanner: a trailing blank/tool_use-only turn must not hide the last textual claim (0147 F1).
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message?.role !== 'assistant') continue;
        const text = messageText(message.content);
        if (text.trim().length > 0) return text;
    }

    // Fallback to last_message only when no assistant turn had text. A non-blank string is real
    // payload — even the literal words `undefined`/`null` (0147 Q1).
    const lastMsg = context.last_message;
    if (typeof lastMsg === 'string' && lastMsg.trim().length > 0) {
        return lastMsg;
    }

    return undefined;
}

/**
 * Extract the last assistant message with non-empty text from a Claude Code
 * transcript (JSONL; assistant entries are `{type:"assistant", message:{role,content}}`).
 * Entries whose content carries no text (e.g. tool_use-only turns) are skipped —
 * the verifiable claim lives in the last *textual* assistant turn.
 */
export function extractLastAssistantFromTranscript(jsonl: string): string | undefined {
    const lines = jsonl.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line) continue;
        let entry: { type?: string; message?: Message };
        try {
            entry = JSON.parse(line);
        } catch {
            continue;
        }
        if (entry.type !== 'assistant' || entry.message?.role !== 'assistant') continue;
        const text = messageText(entry.message.content);
        if (text.trim().length > 0) return text;
    }
    return undefined;
}

/** Structural subset of a Claude Code transcript entry the turn scan reads. */
interface TranscriptEntry {
    type?: string;
    isMeta?: boolean;
    isSidechain?: boolean;
    message?: {
        content?:
            | string
            | null
            | Array<{
                  type?: string;
                  name?: string;
                  id?: string;
                  tool_use_id?: string;
                  is_error?: boolean;
                  input?: { subagent_type?: string; command?: string };
                  content?: string | Array<{ type?: string; text?: string }>;
              }>;
    };
}

/** Parse a JSONL transcript, skipping unparseable and non-object lines. */
function parseTranscriptLines(jsonl: string): TranscriptEntry[] {
    const entries: TranscriptEntry[] = [];
    for (const line of jsonl.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (typeof parsed === 'object' && parsed !== null) entries.push(parsed as TranscriptEntry);
        } catch {
            // Unparseable line — a truncated or foreign record never credits or resets a turn.
        }
    }
    return entries;
}

/** True when the entry is a real user prompt: a turn boundary (H21 R3). */
function isTurnBoundary(entry: TranscriptEntry): boolean {
    if (entry.type !== 'user' || entry.isMeta === true || entry.isSidechain === true) return false;
    const content = entry.message?.content;
    if (typeof content === 'string') return content.trim().length > 0;
    // A user entry carrying only tool_result parts is the host echoing a tool result back, not a
    // new human turn — treating it as one would drop the tool calls that led to it.
    if (Array.isArray(content)) return content.some((part) => part?.type !== 'tool_result');
    return false;
}

/** A matched, successful same-turn tool_use/tool_result pair (H25 R1 evidence candidate). */
export interface TurnToolEvidence {
    id: string;
    name: string;
    command?: string;
    output: string;
}

interface TurnContext {
    names: string[];
    evidence: TurnToolEvidence[];
}

const MAX_TURN_EVIDENCE = 32;
const MAX_TURN_EVIDENCE_OUTPUT = 8 * 1024;

function resultText(part: { content?: string | Array<{ type?: string; text?: string }> }): string | undefined {
    const content = part.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return undefined;
    const texts: string[] = [];
    for (const item of content) {
        if (item?.type !== 'text' || typeof item.text !== 'string') return undefined;
        texts.push(item.text);
    }
    return texts.join('\n');
}

/**
 * Parse a Claude Code transcript once for the current turn's tool names and paired evidence.
 *
 * A tool_result counts as evidence only when it pairs a unique same-turn, non-sidechain
 * tool_use by id with a valid non-error result shape. Error, duplicate, unmatched, previous-turn,
 * malformed and truncated records are rejected.
 */
function extractTurnContext(jsonl: string): TurnContext {
    const entries = parseTranscriptLines(jsonl);
    let start = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry && isTurnBoundary(entry)) {
            start = i;
            break;
        }
    }
    if (start === -1) return { names: [], evidence: [] };

    const names: string[] = [];
    const uses = new Map<string, { name: string; command?: string }>();
    const duplicateUseIds = new Set<string>();
    const results = new Map<string, string>();
    const rejectedResultIds = new Set<string>();

    for (let i = start + 1; i < entries.length; i++) {
        const entry = entries[i];
        if (!entry || entry.isSidechain === true) continue;
        const content = entry.message?.content;
        if (!Array.isArray(content)) continue;
        if (entry.type === 'assistant') {
            for (const part of content) {
                if (part?.type !== 'tool_use' || typeof part.name !== 'string') continue;
                const isSubagent = part.name === 'Agent' || part.name === 'Task';
                const displayName = isSubagent && part.input?.subagent_type === 'web-fetch' ? 'WebFetch' : part.name;
                names.push(displayName);
                if (typeof part.id !== 'string' || part.id.length === 0) continue;
                if (uses.has(part.id) || duplicateUseIds.has(part.id)) {
                    duplicateUseIds.add(part.id);
                    uses.delete(part.id);
                    continue;
                }
                const command = typeof part.input?.command === 'string' ? part.input.command : undefined;
                uses.set(part.id, command !== undefined ? { name: displayName, command } : { name: displayName });
            }
        } else if (entry.type === 'user') {
            for (const part of content) {
                if (part?.type !== 'tool_result' || typeof part.tool_use_id !== 'string') continue;
                const id = part.tool_use_id;
                if (part.is_error === true) {
                    rejectedResultIds.add(id);
                    continue;
                }
                const output = resultText(part);
                if (output === undefined) {
                    rejectedResultIds.add(id);
                    continue;
                }
                if (results.has(id)) {
                    rejectedResultIds.add(id);
                    results.delete(id);
                    continue;
                }
                results.set(id, output.slice(0, MAX_TURN_EVIDENCE_OUTPUT));
            }
        }
    }

    const evidence: TurnToolEvidence[] = [];
    for (const [id, use] of uses) {
        if (duplicateUseIds.has(id) || rejectedResultIds.has(id)) continue;
        const output = results.get(id);
        if (output === undefined) continue;
        evidence.push({
            id,
            name: use.name,
            ...(use.command !== undefined ? { command: use.command } : {}),
            output,
        });
        if (evidence.length >= MAX_TURN_EVIDENCE) break;
    }
    return { names, evidence };
}

/**
 * Collect paired same-turn tool evidence from a Claude Code transcript (H25 R1). Rejects error,
 * duplicate, unmatched, previous-turn, malformed and truncated records.
 */
export function extractTurnToolEvidence(jsonl: string): TurnToolEvidence[] {
    return extractTurnContext(jsonl).evidence;
}

/**
 * Collect the `tool_use` names of the **current turn** from a Claude Code transcript (H21 R3).
 *
 * The turn starts at the last real user prompt (see {@link isTurnBoundary}) and runs to the end of
 * the transcript; sidechain (subagent) entries are ignored. An `Agent`/`Task` call with
 * `input.subagent_type: "web-fetch"` is reported as `WebFetch`, because that subagent is the
 * evidence-producing call. Unparseable lines are skipped, and a transcript with no boundary
 * yields `[]` — never the whole tail.
 */
export function extractTurnToolNames(jsonl: string): string[] {
    return extractTurnContext(jsonl).names;
}

/**
 * True when the current turn actually read an external source (H21 R4): a fetch/search call or a
 * tool under one of {@link VERIFICATION_TOOL_PREFIXES}. A tool name merely mentioned in the reply
 * text is not evidence — that is a claim, not proof.
 */
export function hasTurnToolEvidence(names: readonly string[]): boolean {
    return names.some(
        (name) =>
            name === 'WebFetch' ||
            name === 'WebSearch' ||
            VERIFICATION_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix)),
    );
}

/** Outcome of resolving a Stop payload: extracted content, or an immediate-allow reason. */
export interface ResolvedStopContext {
    /** Last assistant message text, when the payload yielded one. */
    content?: string;
    /** Set when the payload dictates an immediate allow (loop guard, unreadable input). */
    allowReason?: string;
    /** Tool names used in the current turn, when the payload carried a readable transcript. */
    turnTools?: string[];
    /** Paired successful same-turn tool results, when the transcript carried them. */
    turnEvidence?: TurnToolEvidence[];
}

/** Byte cap for the Stop-hook transcript read (0147 R7). 1 MiB holds the last few turns. */
export const TRANSCRIPT_TAIL_BYTES = 1_048_576;

/**
 * Read a transcript for the Stop guard, bounded and regular-file-only (0147 F7).
 *
 * A directory, fifo or device is refused with a throw (the caller maps it to a fail-open
 * `transcript unavailable`). A file at or under `maxBytes` is read whole; a larger one yields
 * only its last `maxBytes`, cut back to the first complete line so a partial JSONL record can
 * never be parsed as a truncated one.
 *
 * ponytail: a single JSONL record larger than `maxBytes` has no complete line in the tail and
 * fail-opens (returns `''`); raise `maxBytes` if transcripts ever carry records that big.
 */
export function readTranscriptForStop(filePath: string, maxBytes = TRANSCRIPT_TAIL_BYTES): string {
    const st = statSync(filePath);
    if (!st.isFile()) throw new Error(`transcript is not a regular file: ${filePath}`);
    if (st.size <= maxBytes) return readFileSync(filePath, 'utf-8');
    const buf = Buffer.alloc(maxBytes);
    const fd = openSync(filePath, 'r');
    try {
        readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
    } finally {
        closeSync(fd);
    }
    const text = buf.toString('utf-8');
    const newline = text.indexOf('\n');
    return newline === -1 ? '' : text.slice(newline + 1);
}

/**
 * Resolve the Stop-hook payload from whichever channel the host used.
 *
 * Real hosts deliver on stdin: Claude Code sends `{transcript_path, stop_hook_active}` (content
 * must be read from the transcript; `stop_hook_active: true` means this stop was already blocked
 * once — allow immediately or the agent loops), omp forwards its `agent_end` event
 * (`{messages}`). The `ARGUMENTS` env var is the legacy/test channel and wins when set.
 * Every unreadable input resolves to an allow — this guard fails open by design.
 */
export function resolveStopContext(
    argumentsJson: string | undefined,
    stdinText: string,
    readTranscript: (path: string) => string = readTranscriptForStop,
): ResolvedStopContext {
    if (argumentsJson) {
        try {
            return { content: extractLastAssistantMessage(JSON.parse(argumentsJson) as HookContext) };
        } catch {
            return { allowReason: 'Task is complete (invalid context ignored)' };
        }
    }

    if (!stdinText || stdinText.trim().length === 0) return {};

    let payload: HookContext & {
        transcript_path?: string;
        stop_hook_active?: boolean;
        last_assistant_message?: unknown;
    };
    try {
        payload = JSON.parse(stdinText);
    } catch {
        return { allowReason: 'Task is complete (invalid context ignored)' };
    }
    if (typeof payload !== 'object' || payload === null) {
        return { allowReason: 'Task is complete (invalid context ignored)' };
    }

    if (payload.stop_hook_active === true) {
        return { allowReason: 'Task is complete (stop already processed — loop guard)' };
    }

    // H21 R5: read the transcript at most once, and only when the payload names one. A read or
    // parse failure leaves `turnTools` empty without touching `content`/`allowReason` — the
    // `transcript unavailable` allow still applies only when the transcript is the content source.
    let transcript: string | undefined;
    let turnTools: string[] = [];
    let turnEvidence: TurnToolEvidence[] = [];
    if (typeof payload.transcript_path === 'string') {
        try {
            transcript = readTranscript(payload.transcript_path);
            const turn = extractTurnContext(transcript);
            turnTools = turn.names;
            turnEvidence = turn.evidence;
        } catch {
            transcript = undefined;
        }
    }

    if (typeof payload.last_assistant_message === 'string' && payload.last_assistant_message.trim().length > 0) {
        return { content: payload.last_assistant_message, turnTools, turnEvidence };
    }

    if (payload.messages || payload.last_message) {
        return { content: extractLastAssistantMessage(payload) };
    }

    if (typeof payload.transcript_path === 'string') {
        if (transcript === undefined) {
            return { allowReason: 'Task is complete (transcript unavailable)' };
        }
        return { content: extractLastAssistantFromTranscript(transcript), turnTools, turnEvidence };
    }

    return {};
}

export function hasSourceCitations(text: string): boolean {
    if (!text) return false;

    for (const pattern of SOURCE_PATTERNS) {
        if (pattern.test(text)) {
            return true;
        }
    }
    return false;
}

export function hasConfidenceLevel(text: string): boolean {
    if (!text) return false;

    for (const pattern of CONFIDENCE_PATTERNS) {
        if (pattern.test(text)) {
            return true;
        }
    }
    return false;
}

export function hasToolUsageEvidence(text: string): boolean {
    if (!text) return false;

    for (const pattern of TOOL_PATTERNS) {
        if (pattern.test(text)) {
            return true;
        }
    }
    return false;
}

export function hasRedFlags(text: string): string[] {
    if (!text) return [];

    const foundFlags: string[] = [];
    for (const pattern of RED_FLAG_PATTERNS) {
        const matches = text.match(pattern);
        if (matches) {
            foundFlags.push(...matches);
        }
    }
    return foundFlags;
}

// Assertion-shaped external claims — sufficient on their own to require verification.
// (0077 R1: bare vocabulary must not trigger; these shapes assert a fact about the
// external world that a reader could act on.)
const STRONG_CLAIM_PATTERNS = [
    /https?:\/\//, // URLs mentioned
    /recent\s+(?:change|update|release)/i,
    /\baccording to\b/i,
    /\bdocumentation\s+(?:says|states|shows|confirms)\b/i,
];

// Version references need a cue so metrics/percentages (94.87%, 100.00), ratios,
// durations (1.5s) and file:line refs do NOT read as versions. (0079)
const VERSION_CLAIM_PATTERNS = [
    /\bv\d+(?:\.\d+)+\b/i, // v-prefixed: v2, v2.0, v1.2.3
    /\b(?:version|release|semver)\s+v?\d+\.\d+/i, // worded: "version 2.0", "release 1.4"
    /(?<![\d.])\d+\.\d+\.\d+(?![\d.])(?!\s*%)/, // 3-part semver (d.d.d), not part of a longer number, not a %
];

// A backticked local file path (`package.json`, `apps/cli/src/x.ts`) names where a version was read.
// It only exempts a version in the SAME sentence; a URL or a TLD-ending host is not a local file.
const LOCAL_PATH_PATTERN =
    /`(?![^`]*:\/\/)[^`\s]*[\w-]\.(?!(?:com|org|net|io|dev|app|ai|co|xyz|cloud|local)`)[a-zA-Z][\w]*`/;

/** Sentence split shared by the per-sentence claim checks (see 0147 F2 on filename dots). */
function splitSentences(text: string): string[] {
    return text.split(/(?<=[.!?])(?:\s+|(?=[A-Z]))|\n+/);
}

function hasUnsourcedVersionClaim(text: string): boolean {
    return splitSentences(text).some(
        (sentence) => VERSION_CLAIM_PATTERNS.some((p) => p.test(sentence)) && !LOCAL_PATH_PATTERN.test(sentence),
    );
}

// External-artifact vocabulary — too common in ordinary implementation talk
// ("added a helper function", "refactored the method") to trigger alone.
// `function`/`method` are deliberately absent: they name the agent's *own* code far more often
// than an external one, and the coupler below cannot tell "the function returns early" (local,
// needs nothing) from "the API returns a list" (external, needs a citation). Keeping them made
// the guard nag on the most common sentence shape in a coding reply.
const WEAK_KEYWORD_PATTERN = /\b(?:api|library|framework|sdk|package|endpoint|documentation)\b/i;

// Capability couplers: a weak keyword only becomes a claim when the text asserts what the
// external thing does/has ("the API returns…", "this framework exposes…").
// (0147 F3) Past tense included: a reply that reports what an external thing *did*
// ("the library returned a Buffer") asserts the same fact as the present-tense form and
// must not slip through. Kept as an explicit alternation so each tense is auditable —
// optional-s forms like `returns?` are rejected because they also match nouns.
const CLAIM_COUPLER_PATTERN =
    /\b(?:returns|returned|accepts|accepted|expects|expected|supports|supported|requires|required|provides|provided|exposes|exposed|takes|took|emits|emitted|throws|threw|defaults? to|defaulted to)\b/i;

// (0147 F3) Modal + base verb: "the API will return…" is a claim about the external world
// just like "the API returns…", but the base verb carries no tense suffix, so the explicit
// alternation above never sees it. Only the modal half is coupled here.
const MODAL_COUPLER_PATTERN =
    /\b(?:will|would|can|could|did|does)\s+(?:return|accept|expect|support|require|provide|expose|take|emit|throw|default to)\b/i;

// Lifecycle verbs ("was removed", "were added") assert an external fact only when the subject is an
// external artifact. Bare, they are the single most common shape in a coding summary — "a regression
// test was added", "the exclusion was removed", "the tests fail if the re-arm is removed" — so as a
// STRONG pattern this fired on nearly every substantive reply and demanded citations for the agent's
// own edits. Same lesson as 0077 R1, applied to the verb half: couple it to external vocabulary.
const LIFECYCLE_VERB_PATTERN = /\b(?:was|were|is|are)\s+(?:introduced|added|deprecated|removed|renamed|released)\b/i;

/** Weak vocabulary and its assertion must occur in the same sentence. */
function hasWeakExternalClaim(text: string): boolean {
    // (0147 F2) Split after `.`/`!`/`?` only at whitespace or before a capital letter. The
    // previous `(?=\S)` alternative also split before a lowercase letter or digit, so a
    // filename dot (`readme.md`, `lodash.js`, `service.ts`) severed the weak keyword from its
    // coupler and the claim was allowed. A new sentence after a dot starts with a capital;
    // `local.The helper …` still splits, `readme.md` (one sentence) does not.
    return splitSentences(text).some(
        (sentence) =>
            WEAK_KEYWORD_PATTERN.test(sentence) &&
            (CLAIM_COUPLER_PATTERN.test(sentence) ||
                MODAL_COUPLER_PATTERN.test(sentence) ||
                LIFECYCLE_VERB_PATTERN.test(sentence)),
    );
}

export function requiresExternalVerification(text: string): boolean {
    if (!text) return false;

    for (const pattern of STRONG_CLAIM_PATTERNS) {
        if (pattern.test(text)) return true;
    }
    if (hasUnsourcedVersionClaim(text)) return true;

    // Weak vocabulary needs an assertion-shaped coupler in the same sentence — either a capability
    // claim ("the API returns…") or a lifecycle claim ("the endpoint was deprecated"). Either half
    // alone is ordinary implementation talk and passes without demanding citations.
    return hasWeakExternalClaim(text);
}

/**
 * Apply the evidence policy to a reply (H21 R1): block **iff** the text makes an external claim
 * that neither the text itself nor the current turn backs with evidence.
 *
 * Evidence is a source citation in the text (`path:line`, URL, pasted command output) or a
 * verification tool call in the current turn ({@link hasTurnToolEvidence}). Confidence labels,
 * uncertainty phrases and tool-name mentions are no longer decision inputs — they block on their
 * own for nothing and let an unevidenced claim through. The exports stay for the docs and skills
 * that describe the recommended prose conventions.
 */
export function verifyAntiHallucinationProtocol(text: string, turnTools: readonly string[] = []): VerificationResult {
    if (!text || text.trim().length === 0) {
        return { ok: true, reason: 'Task is complete' };
    }

    // Check if content requires verification (shared by the short-message floor below).
    const needsVerification = requiresExternalVerification(text);

    // Very short *internal* notes ("Done", "OK") skip the protocol. Short external
    // claims must not use the length floor as a smuggle path — "The API returns X."
    // is still a claim even under 50 characters.
    if (text.trim().length < 50 && !needsVerification) {
        return { ok: true, reason: 'Task is complete' };
    }

    if (!needsVerification) {
        // Internal discussion, no verification needed
        return { ok: true, reason: 'Task is complete (internal discussion)' };
    }

    if (hasSourceCitations(text) || hasTurnToolEvidence(turnTools)) {
        return { ok: true, reason: 'Task is complete (evidence present)' };
    }

    return { ok: false, reason: BLOCK_REASON_V1, issues: ['source citations for API/library claims'] };
}

/** Options for the local v2 claim evaluation (H25 R1/R2/R3, task 0182). */
export interface ResponseEvaluationOptions {
    /** Candidate evidence records from explicit callers; transcript pairs are added by the guard. */
    evidence?: readonly TurnToolEvidence[];
    /** Canonical project root scope; defaults to the canonical cwd. */
    scope?: EvidenceScope;
    /** Bounded process-local proof cache owned by the caller (invocation or Pi session). */
    cache?: EvidenceCache;
    /** Additional local work budget in ms (100 ms target by default). */
    deadlineMs?: number;
    /** Monotonic clock override (tests). */
    monotonic?: () => number;
    /** Wall clock override (tests/freshness). */
    wallClock?: () => number;
}

function canonicalProjectRoot(): string {
    try {
        return realpathSync(process.cwd());
    } catch {
        return process.cwd();
    }
}

function turnEvidenceRecords(evidence: readonly TurnToolEvidence[] | undefined, nowWall: number): EvidenceRecord[] {
    const observedAt = new Date(nowWall).toISOString();
    return (evidence ?? []).slice(0, 32).map((entry, index) => ({
        id: entry.id || `turn-${index}`,
        kind: 'tool',
        tool: entry.name,
        ...(entry.command !== undefined ? { command: entry.command } : {}),
        output: entry.output,
        observedAt,
    }));
}

/**
 * Sanitized local v2 evaluation (H25 R2/R3): classify material claims, check bounded local
 * evidence under a monotonic deadline. Returns hashed claim ids and reason codes only — never
 * raw claim text, transcript output or secrets.
 */
export function evaluateLocalEvidence(text: string, options: ResponseEvaluationOptions = {}): EvidenceEvaluation {
    const monotonic = options.monotonic ?? (() => performance.now());
    const wallClock = options.wallClock ?? (() => Date.now());
    const nowWall = wallClock();
    const claims = classifyClaims(text).map((claim) => claim.text);
    const records = turnEvidenceRecords(options.evidence, nowWall);
    const scope: EvidenceScope = options.scope ?? { project: canonicalProjectRoot() };
    const deadline = monotonic() + (options.deadlineMs ?? DEFAULT_LOCAL_BUDGET_MS);
    return evaluateEvidence({ claims, records, cache: options.cache, monotonic, wallClock }, scope, deadline);
}

function v2BlockReason(value: VerdictValue, reason: ReasonCode): string {
    const label = value === 'contradicted' ? 'Contradicted' : 'Unsupported';
    return `${HOOK_FEEDBACK_TAG_V2} ${label} external claim (${reason}). Reply only with its source (URL or path:line) or "UNVERIFIED: <claim>" — max 3 lines, no acknowledgement.`;
}

const BLOCKING_CLAIM_KINDS = new Set(['external', 'test', 'completion', 'tool']);

function evaluateVerifiedClaims(
    text: string,
    turnTools: readonly string[],
    options: ResponseEvaluationOptions,
): { result: VerificationResult; evaluation: EvidenceEvaluation } {
    const evaluation = evaluateLocalEvidence(text, options);
    if (evaluation.counters.budgetExhausted || evaluation.verdicts.some((verdict) => verdict.reason === 'budget')) {
        // Deadline exhausted: degrade to the v1 verdict rather than blocking on partial work.
        return { result: verifyAntiHallucinationProtocol(text, turnTools), evaluation };
    }
    const claims = classifyClaims(text);
    let blocking: Verdict | undefined;
    for (let i = 0; i < claims.length; i++) {
        const claim = claims[i];
        if (!claim || !BLOCKING_CLAIM_KINDS.has(claim.kind)) continue;
        const verdict = evaluation.verdicts[i];
        if (!verdict || verdict.value === 'supported') continue;
        if (!blocking || verdict.value === 'contradicted') blocking = verdict;
        if (verdict.value === 'contradicted') break;
    }
    if (blocking) {
        return {
            result: { ok: false, reason: v2BlockReason(blocking.value, blocking.reason), issues: [blocking.reason] },
            evaluation,
        };
    }
    return { result: { ok: true, reason: 'Task is complete (evidence verified)' }, evaluation };
}

/**
 * Mode-aware local evaluation (H25 R1/R2/R3). `off` allows without verification; `basic` and
 * `shadow` emit the v1 verdict; `standard`/`strict` use claim-scoped deterministic evidence and
 * fall back to v1 if the local budget is exhausted. Local (non-external) ambiguous claims stay
 * insufficient in the comparison without blocking the Stop path.
 */
export function evaluateResponse(
    text: string,
    mode: AhMode,
    turnTools: readonly string[] = [],
    options: ResponseEvaluationOptions = {},
): VerificationResult {
    if (mode === 'off') {
        return { ok: true, reason: 'Anti-hallucination disabled' };
    }
    if (mode === 'standard' || mode === 'strict') {
        return evaluateVerifiedClaims(text, turnTools, options).result;
    }
    return verifyAntiHallucinationProtocol(text, turnTools);
}

// =============================================================================
// STOP GUARD — single orchestration owner
// =============================================================================

/** Result of running the Stop guard end-to-end: canonical Stop JSON (decision is the signal). */
export interface StopGuardResult {
    /** Canonical host prevent-stop JSON (built by {@link buildStopOutput}). */
    output: string;
    /**
     * Always 0. Supported hosts consume the canonical decision JSON at exit 0. The `decision`
     * field in `output` is the sole block/allow signal.
     */
    exitCode: 0;
    /**
     * Sanitized in-memory v2 comparison summary for shadow and standard/strict modes (replay and
     * explicit report callers only; never written to host output or persisted by the Stop path).
     */
    comparison?: EvidenceEvaluation;
}

/**
 * Run the Stop guard end-to-end. The single owner of the Stop branch table: resolve the payload
 * ({@link resolveStopContext}) → allow on loop guard / unreadable input → allow when no content
 * was extracted → verify via {@link verifyAntiHallucinationProtocol} → allow on ok / block on deny
 * (canonical Stop JSON `decision:"block"` + `reason`, always at exit 0). Adapters ({@link main} CLI,
 * `ccAntiHallucination` HookRunner) call this and only translate the result to their I/O shape — they
 * never re-implement the branches. Fails open (allow) on empty/invalid/`stop_hook_active` payloads by
 * construction of `resolveStopContext`.
 */
export function runStopGuard(
    argumentsEnv: string | undefined,
    stdinText: string,
    profile: StopProfile = 'block',
    mode: AhMode = resolveAhMode(getEnvVar(AH_MODE_ENV)),
    readTranscript: (path: string) => string = readTranscriptForStop,
    options: ResponseEvaluationOptions = {},
): StopGuardResult {
    // `off` short-circuits before payload parsing, transcript reads and verification.
    if (mode === 'off') {
        return { output: buildStopOutput({ ok: true, reason: 'Anti-hallucination disabled' }, profile), exitCode: 0 };
    }
    const resolved = resolveStopContext(argumentsEnv, stdinText, readTranscript);
    if (resolved.allowReason) {
        return { output: buildStopOutput({ ok: true, reason: resolved.allowReason }, profile), exitCode: 0 };
    }
    if (resolved.content === undefined) {
        return { output: buildStopOutput({ ok: true, reason: 'No content to verify' }, profile), exitCode: 0 };
    }
    const evalOptions: ResponseEvaluationOptions = {
        ...options,
        evidence: [...(resolved.turnEvidence ?? []), ...(options.evidence ?? [])],
    };
    if (mode === 'shadow') {
        // Shadow keeps the exact v1 outward verdict and computes only a sanitized comparison.
        const result = verifyAntiHallucinationProtocol(resolved.content, resolved.turnTools ?? []);
        const comparison = evaluateLocalEvidence(resolved.content, evalOptions);
        return { output: buildStopOutput(result, profile), exitCode: 0, comparison };
    }
    if (mode === 'standard' || mode === 'strict') {
        const evaluated = evaluateVerifiedClaims(resolved.content, resolved.turnTools ?? [], evalOptions);
        return { output: buildStopOutput(evaluated.result, profile), exitCode: 0, comparison: evaluated.evaluation };
    }
    const result = verifyAntiHallucinationProtocol(resolved.content, resolved.turnTools ?? []);
    // Block rides on the `decision` + `reason` JSON in `output` at exit 0 — the clean feedback
    // channel for every profiled host (block/deny). Exit 2 would discard that JSON and surface
    // stderr as a "blocking error" (the misrendering this guard must not regress to).
    return { output: buildStopOutput(result, profile), exitCode: 0 };
}

// =============================================================================
// MAIN ENTRY POINT (thin CLI adapter)
// =============================================================================

/**
 * Direct CLI entry: a thin adapter over {@link runStopGuard}. Writes the canonical Stop JSON via
 * `logger.log` and returns the exit code (always 0 — the `decision` field in the JSON is the
 * block/allow signal). The branch table lives in `runStopGuard`; this surface only translates I/O.
 */
export function main(stdinText = ''): number {
    const rawMode = getEnvVar(AH_MODE_ENV);
    const result = runStopGuard(getEnvVar('ARGUMENTS'), stdinText, 'block', resolveAhMode(rawMode));
    const diagnostic = ahModeDiagnostic(rawMode);
    if (diagnostic) logger.error(diagnostic);
    logger.log(result.output);
    return result.exitCode;
}

/** Default idle budget, in ms, for the Stop-hook stdin read (mirrors the CLI default). */
export const DEFAULT_STDIN_TIMEOUT_MS = 250;

/**
 * Resolve the default stdin idle budget, honoring `SUPERSKILL_STDIN_TIMEOUT_MS` so a host with
 * unusual piping latency can be tuned without a code change. Non-numeric or non-positive values
 * fall back to {@link DEFAULT_STDIN_TIMEOUT_MS}. Mirrors `apps/cli/src/stdin.ts`; keep in sync.
 */
export function resolveStdinTimeoutMs(
    env: Record<string, string | undefined> = {
        SUPERSKILL_STDIN_TIMEOUT_MS: getEnvVar('SUPERSKILL_STDIN_TIMEOUT_MS'),
    },
): number {
    const parsed = Number.parseInt(env.SUPERSKILL_STDIN_TIMEOUT_MS ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_STDIN_TIMEOUT_MS;
}

/**
 * Read a piped Stop payload without blocking indefinitely.
 *
 * Mirrors `apps/cli/src/stdin.ts` `readStdinNonBlocking`, deliberately duplicated: this script is
 * staged and invoked by path on non-Claude targets (ADR-024), so it must stay self-contained — a
 * plugin script may not import from `apps/cli`. Keep the two in sync, including the default budget
 * (`SUPERSKILL_STDIN_TIMEOUT_MS`).
 *
 * Contract difference from the CLI twin: this reader resolves `''` where `readStdinNonBlocking`
 * resolves `undefined`. The Stop guard distinguishes "no payload" from "no content" by the empty
 * string, and `resolveStopContext` already treats a blank payload as nothing to verify. A TTY, a
 * whitespace-only payload, a stream error and an idle timeout all yield `''`. A stream error
 * discards any partial buffer rather than verifying half a payload.
 *
 * Otherwise the read is bounded by `idleMs` of silence, **re-armed on every chunk**, so a host that
 * holds fd 0 open without writing cannot hang the agent and a multi-write payload is never truncated.
 */
export function readPipedStdin(idleMs = resolveStdinTimeoutMs(), maxBytes = Number.POSITIVE_INFINITY): Promise<string> {
    if (process.stdin.isTTY) return Promise.resolve('');
    return new Promise((resolve) => {
        let data = '';
        let bytes = 0;
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const cleanup = () => {
            if (timer !== undefined) clearTimeout(timer);
            process.stdin.removeListener('data', onData);
            process.stdin.removeListener('end', onEnd);
            process.stdin.removeListener('error', onError);
        };
        const finish = (value: string) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(value.trim().length > 0 ? value : '');
        };
        const arm = () => {
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => finish(data), idleMs);
        };
        function onData(chunk: string | Buffer) {
            const text = chunk.toString();
            bytes += Buffer.byteLength(text, 'utf-8');
            if (bytes > maxBytes) {
                // Preserve the explicit validator's request-too-large signal without retaining input.
                finish('x'.repeat(maxBytes + 1));
                return;
            }
            data += text;
            arm();
        }
        function onEnd() {
            finish(data);
        }
        function onError() {
            // Discard the partial buffer: a truncated payload must fail open, never half-verify.
            finish('');
        }

        process.stdin.setEncoding('utf-8');
        process.stdin.on('data', onData);
        process.stdin.on('end', onEnd);
        process.stdin.on('error', onError);
        process.stdin.resume();
        arm();
    });
}

if (import.meta.main) {
    process.exit(main(await readPipedStdin()));
}
