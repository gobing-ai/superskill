#!/usr/bin/env node
// @bun

// plugins/cc/scripts/anti-hallucination/lib/env.ts
function getEnvVar(name, fallback) {
  const raw = process.env[name];
  return raw === undefined ? fallback : raw;
}

// plugins/cc/scripts/anti-hallucination/ah_guard.ts
var SOURCE_PATTERNS = [
  /\[Source:\s*[^\]]+\]/i,
  /Source:\s*\[?[^\n]+\]?/i,
  /Sources:\s*\n\s*-\s*\[?[^\n]+\]/i,
  /https?:\/\/[^\s)]+/i,
  /\*\*Source\*\*:\s*[^\n]+/i,
  /\b[a-zA-Z][a-zA-Z0-9_-]*\.(?!(?:com|org|net|edu|gov|mil|io|dev|app|ai|co|info|biz|local|me|us|uk|cn|jp|de|fr|xyz|test|cloud|tech|site|online|store|shop|blog|tv|cc|pro|name|to|ly|gg|fm|au|ca|br|ru|kr|tw|hk|sg|nz|za|mx|es|it|nl|se|no|fi|ch|at|be|ie|pt|cz|ro|hu|tr|il|sa|ae|th|vn|ph|my|pk|bd|ng|eg|ar|cl|pe):)[a-zA-Z0-9]+:\d+(?:-\d+)?/,
  /\bexit(?:s|ed)?\s+(?:with\s+)?(?:code:?\s*)?\d+\b/i,
  /\b\d+\s+pass(?:ed)?\s+(?:\/|and)\s+\d+\s+fail(?:ed)?\b/i
];
var VERIFICATION_TOOL_PREFIXES = ["mcp__ref__", "mcp__grep__", "mcp__brave-search__"];
var HOOK_FEEDBACK_TAG = "[anti-hallucination/v1]";
var BLOCK_REASON_V1 = `${HOOK_FEEDBACK_TAG} Uncited external claim. Reply only with its source (URL or path:line) or "UNVERIFIED: <claim>" — max 3 lines, no acknowledgement.`;
function hasTurnToolEvidence(names) {
  return names.some((name) => name === "WebFetch" || name === "WebSearch" || VERIFICATION_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix)));
}
function hasSourceCitations(text) {
  if (!text)
    return false;
  for (const pattern of SOURCE_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}
var STRONG_CLAIM_PATTERNS = [
  /https?:\/\//,
  /recent\s+(?:change|update|release)/i,
  /\baccording to\b/i,
  /\bdocumentation\s+(?:says|states|shows|confirms)\b/i
];
var VERSION_CLAIM_PATTERNS = [
  /\bv\d+(?:\.\d+)+\b/i,
  /\b(?:version|release|semver)\s+v?\d+\.\d+/i,
  /(?<![\d.])\d+\.\d+\.\d+(?![\d.])(?!\s*%)/
];
var LOCAL_PATH_PATTERN = /`(?![^`]*:\/\/)[^`\s]*[\w-]\.(?!(?:com|org|net|io|dev|app|ai|co|xyz|cloud|local)`)[a-zA-Z][\w]*`/;
function splitSentences(text) {
  return text.split(/(?<=[.!?])(?:\s+|(?=[A-Z]))|\n+/);
}
function hasUnsourcedVersionClaim(text) {
  return splitSentences(text).some((sentence) => VERSION_CLAIM_PATTERNS.some((p) => p.test(sentence)) && !LOCAL_PATH_PATTERN.test(sentence));
}
var WEAK_KEYWORD_PATTERN = /\b(?:api|library|framework|sdk|package|endpoint|documentation)\b/i;
var CLAIM_COUPLER_PATTERN = /\b(?:returns|returned|accepts|accepted|expects|expected|supports|supported|requires|required|provides|provided|exposes|exposed|takes|took|emits|emitted|throws|threw|defaults? to|defaulted to)\b/i;
var MODAL_COUPLER_PATTERN = /\b(?:will|would|can|could|did|does)\s+(?:return|accept|expect|support|require|provide|expose|take|emit|throw|default to)\b/i;
var LIFECYCLE_VERB_PATTERN = /\b(?:was|were|is|are)\s+(?:introduced|added|deprecated|removed|renamed|released)\b/i;
function hasWeakExternalClaim(text) {
  return splitSentences(text).some((sentence) => WEAK_KEYWORD_PATTERN.test(sentence) && (CLAIM_COUPLER_PATTERN.test(sentence) || MODAL_COUPLER_PATTERN.test(sentence) || LIFECYCLE_VERB_PATTERN.test(sentence)));
}
function requiresExternalVerification(text) {
  if (!text)
    return false;
  for (const pattern of STRONG_CLAIM_PATTERNS) {
    if (pattern.test(text))
      return true;
  }
  if (hasUnsourcedVersionClaim(text))
    return true;
  return hasWeakExternalClaim(text);
}
function verifyAntiHallucinationProtocol(text, turnTools = []) {
  if (!text || text.trim().length === 0) {
    return { ok: true, reason: "Task is complete" };
  }
  const needsVerification = requiresExternalVerification(text);
  if (text.trim().length < 50 && !needsVerification) {
    return { ok: true, reason: "Task is complete" };
  }
  if (!needsVerification) {
    return { ok: true, reason: "Task is complete (internal discussion)" };
  }
  if (hasSourceCitations(text) || hasTurnToolEvidence(turnTools)) {
    return { ok: true, reason: "Task is complete (evidence present)" };
  }
  return { ok: false, reason: BLOCK_REASON_V1, issues: ["source citations for API/library claims"] };
}
var DEFAULT_STDIN_TIMEOUT_MS = 250;
function resolveStdinTimeoutMs(env = {
  SUPERSKILL_STDIN_TIMEOUT_MS: getEnvVar("SUPERSKILL_STDIN_TIMEOUT_MS")
}) {
  const parsed = Number.parseInt(env.SUPERSKILL_STDIN_TIMEOUT_MS ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_STDIN_TIMEOUT_MS;
}
function readPipedStdin(idleMs = resolveStdinTimeoutMs()) {
  if (process.stdin.isTTY)
    return Promise.resolve("");
  return new Promise((resolve) => {
    let data = "";
    let settled = false;
    let timer;
    const cleanup = () => {
      if (timer !== undefined)
        clearTimeout(timer);
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      process.stdin.removeListener("error", onError);
    };
    const finish = (value) => {
      if (settled)
        return;
      settled = true;
      cleanup();
      resolve(value.trim().length > 0 ? value : "");
    };
    const arm = () => {
      if (timer !== undefined)
        clearTimeout(timer);
      timer = setTimeout(() => finish(data), idleMs);
    };
    function onData(chunk) {
      data += chunk.toString();
      arm();
    }
    function onEnd() {
      finish(data);
    }
    function onError() {
      finish("");
    }
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onError);
    process.stdin.resume();
    arm();
  });
}
if (false) {}

// plugins/cc/scripts/anti-hallucination/lib/env.ts
function getEnvVar2(name, fallback) {
  const raw = process.env[name];
  return raw === undefined ? fallback : raw;
}

// plugins/cc/scripts/anti-hallucination/logger.ts
var globalSilent = false;
var logger2 = {
  log: (...args) => {
    if (globalSilent)
      return;
    console.log(...args);
  },
  error: (...args) => {
    if (globalSilent)
      return;
    console.error(...args);
  }
};

// plugins/cc/scripts/anti-hallucination/validate_response.ts
function validateResponseText(text) {
  if (!text || text.trim().length === 0) {
    return { ok: true, reason: "No response text provided" };
  }
  return verifyAntiHallucinationProtocol(text);
}
async function readStdinText(readStdin = readPipedStdin, isTty = Boolean(process.stdin.isTTY)) {
  if (isTty)
    return;
  try {
    const input = await readStdin();
    return input.trim().length > 0 ? input : undefined;
  } catch {
    return;
  }
}
async function main() {
  const responseText = getEnvVar2("RESPONSE_TEXT") ?? await readStdinText();
  const result = validateResponseText(responseText);
  logger2.log(JSON.stringify(result));
  return result.ok ? 0 : 1;
}
{
  process.exit(await main());
}
export {
  main,
  readStdinText,
  validateResponseText
};
