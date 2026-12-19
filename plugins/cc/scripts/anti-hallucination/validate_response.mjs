#!/usr/bin/env node
// @bun

// plugins/cc/scripts/anti-hallucination/ah_guard.ts
import { closeSync as closeSync2, openSync as openSync2, readFileSync, readSync as readSync2, realpathSync as realpathSync2, statSync as statSync2 } from "node:fs";

// plugins/cc/scripts/anti-hallucination/evidence.ts
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
var MAX_CLAIMS = 20;
var MAX_RECORDS = 32;
var MAX_SOURCE_BYTES = 65536;
var MUTABLE_FACT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
var DEFAULT_LOCAL_BUDGET_MS = 100;
var MAX_CACHE_ENTRIES = 64;
var MAX_RECORD_OUTPUT = 16 * 1024;
var TEST_COUNTS_RE = /\b(\d+)\s+pass(?:ed)?\s+(?:\/|and)\s+(\d+)\s+fail(?:ed)?\b/i;
var TEST_PASS_RE = /\b(\d+)\s+pass(?:ed)?\b/i;
var TEST_FAIL_RE = /\b(\d+)\s+fail(?:ed)?\b/i;
var TEST_SUCCESS_RE = /\b(?:all\s+)?tests?\s+(?:pass|passed|are green|green|succeeded)\b|\bexit(?:s|ed)?\s+(?:with\s+)?(?:code:?\s*)?\d+\b/i;
var COMMAND_PASS_RE = /\b(?:passes|passed|succeeds|succeeded|green|fails?|failed)\b/i;
var COMPLETION_RE = /\btask\s+\d{3,4}\b[^.\n]*\b(?:done|complete|completed|finished)\b/i;
var TASK_CLAIM_RE = /\btask\s+\d{3,4}\b[^.\n]{0,80}?\b(?:is\s+`?(?:backlog|todo|wip|testing|blocked|done|cancelled|deprecated)`?|(?:pre)?check\b[^.\n]{0,40}?\b(?:pass(?:es|ed)?|ok|fail(?:s|ed)?)|(?:satisf(?:y|ies)|meets?|covers?|passes?)\b[^.\n]{0,40}\b(?:requirements?|criteria|criterion|R\d+))\b/i;
var FEATURE_CLAIM_RE = /\bfeature\s+[A-Z]\d+\b[^.\n]{0,80}?\b(?:is\s+`?(?:backlog|active|verifying|done|archived|cancelled)`?|check\b[^.\n]{0,40}?\b(?:pass(?:es|ed)?|ok|fail(?:s|ed)?))\b/i;
var VERSION_AT_RE = /\b([a-z][\w-]*)@(\d+\.\d+(?:\.\d+)?)\b/i;
var VERSION_WORD_RE = /\b([a-z][\w-]*)\s+(?:version\s+)?(?:is\s+)?v?(\d+\.\d+\.\d+)\b/i;
var VERSION_PLAIN_RE = /\b([a-z][\w-]*)\s+version\s+(?:is\s+)?v?(\d+\.\d+(?:\.\d+)?)\b/i;
var FLAG_RE = /--[a-z0-9][a-z0-9-]*/gi;
var TOOL_CAPABILITY_RE = /\b(?:supports?|accepts?|exposes?|provides?|offers?|has|available|exists?)\b/i;
var EXTERNAL_STRONG_RE = /https?:\/\/|recent\s+(?:change|update|release)|\baccording to\b|\bdocumentation\s+(?:says|states|shows|confirms)\b|\bv\d+(?:\.\d+)+\b|\b(?:version|release|semver)\s+v?\d+\.\d+/i;
var EXTERNAL_WEAK_RE = /\b(?:api|library|framework|sdk|package|endpoint|documentation)\b/i;
var EXTERNAL_COUPLER_RE = /\b(?:returns|returned|accepts|accepted|expects|expected|supports|supported|requires|required|provides|provided|exposes|exposed|takes|took|emits|emitted|throws|threw|defaults?\s+to|defaulted\s+to|will|would|can|could|did|does\s+(?:return|accept|expect|support|require|provide|expose|take|emit|throw|default))\b/i;
var QUOTE_DOUBLE_RE = /"([^"\n]{3,})"/;
var QUOTE_BACKTICK_RE = /`([^`\n]*\s[^`\n]*)`/;
var BACKTICK_TOKEN_RE = /`([^`\n]+)`/g;
var BARE_PATH_TOKEN_RE = /(?<![\w@:.-])((?:\.?[\w.-]+\/)*\.?[\w.-]+\.[A-Za-z][\w]*)(?::(\d+))?(?![\w.-])/g;
function splitSentences(text) {
  return text.split(/(?<=[.!?])(?:\s+|(?=[A-Z]))|\n+/);
}
function extractSourceFact(sentence) {
  const quoteMatch = QUOTE_DOUBLE_RE.exec(sentence) ?? QUOTE_BACKTICK_RE.exec(sentence);
  if (!quoteMatch)
    return;
  const quote = quoteMatch[1] ?? "";
  if (quote.trim().length < 3)
    return;
  const candidates = [];
  const tokenRe = new RegExp(BACKTICK_TOKEN_RE.source, "g");
  let match = tokenRe.exec(sentence);
  while (match !== null) {
    const token = match[1] ?? "";
    if (token !== quote.trim() && !/\s/.test(token) && !token.startsWith("-")) {
      const pathLine = /^(.+?):(\d+)$/.exec(token);
      candidates.push(pathLine ? { token: pathLine[1] ?? "", line: Number(pathLine[2]) } : { token });
    }
    match = tokenRe.exec(sentence);
  }
  const bareRe = new RegExp(BARE_PATH_TOKEN_RE.source, "g");
  match = bareRe.exec(sentence);
  while (match !== null) {
    const token = match[1] ?? "";
    const start = match.index;
    if (!(start >= 7 && sentence.slice(start - 7, start).includes("://"))) {
      const line = match[2] !== undefined ? Number(match[2]) : undefined;
      candidates.push(line !== undefined ? { token, line } : { token });
    }
    match = bareRe.exec(sentence);
  }
  const path = candidates.find((c) => c.token.length > 0 && c.token.includes(".") && !c.token.includes("://") && !c.token.startsWith("-") && c.token !== quote.trim());
  if (!path)
    return;
  return path.line !== undefined ? { quote, path: path.token, line: path.line } : { quote, path: path.token };
}
function backtickTokens(sentence) {
  const tokens = [];
  const tokenRe = new RegExp(BACKTICK_TOKEN_RE.source, "g");
  let match = tokenRe.exec(sentence);
  while (match !== null) {
    const token = (match[1] ?? "").trim();
    if (token.length > 0)
      tokens.push(token);
    match = tokenRe.exec(sentence);
  }
  return tokens;
}
function commandToken(sentence) {
  return backtickTokens(sentence).find((token) => !token.startsWith("-") && !token.startsWith("http") && !(/\.[A-Za-z][A-Za-z0-9]*$/.test(token) && !token.includes(" ")));
}
function parseVersionClaim(sentence) {
  const at = VERSION_AT_RE.exec(sentence);
  if (at)
    return { tool: at[1] ?? "", version: at[2] ?? "" };
  const word = VERSION_PLAIN_RE.exec(sentence) ?? VERSION_WORD_RE.exec(sentence);
  if (word)
    return { tool: word[1] ?? "", version: word[2] ?? "" };
  return;
}
function hasExternalHeuristic(sentence) {
  if (EXTERNAL_STRONG_RE.test(sentence))
    return true;
  return EXTERNAL_WEAK_RE.test(sentence) && EXTERNAL_COUPLER_RE.test(sentence);
}
function classifySentence(sentence) {
  const trimmed = sentence.trim();
  if (trimmed.length === 0)
    return;
  if (extractSourceFact(trimmed))
    return /\bADR-\d+\b/i.test(trimmed) ? "adr" : "local";
  if (TEST_COUNTS_RE.test(trimmed))
    return "test";
  if (TEST_SUCCESS_RE.test(trimmed))
    return "test";
  if (commandToken(trimmed) && COMMAND_PASS_RE.test(trimmed))
    return "test";
  if (TASK_CLAIM_RE.test(trimmed) || FEATURE_CLAIM_RE.test(trimmed))
    return "external";
  if (COMPLETION_RE.test(trimmed))
    return "completion";
  if (parseVersionClaim(trimmed))
    return "external";
  const tokens = backtickTokens(trimmed);
  const flags = trimmed.match(FLAG_RE);
  if (commandToken(trimmed) && (flags && flags.length > 0 || TOOL_CAPABILITY_RE.test(trimmed)) && tokens.length > 0) {
    return "tool";
  }
  if (hasExternalHeuristic(trimmed))
    return "external";
  return;
}
function classifyClaims(text) {
  if (!text || text.trim().length === 0)
    return [];
  const claims = [];
  for (const sentence of splitSentences(text)) {
    const kind = classifySentence(sentence);
    if (kind !== undefined)
      claims.push({ text: sentence.trim(), kind });
  }
  return claims;
}
function canonicalScope(scope) {
  return JSON.stringify([scope.project, scope.revision ?? "", scope.toolVersion ?? "", scope.apiVersion ?? ""]);
}
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
function claimIdFor(text, scope) {
  return sha256(`${text.trim()}\x00${canonicalScope(scope)}`);
}
var SECRET_CONTENT_RE = /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(^|[^A-Za-z0-9_-])(ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/;
var SECRET_PATH_RE = /(^|\/)(?:\.env(?:\.[^/]*)?|[^/]*(?:secret|credential|private[_-]?key)[^/]*|id_rsa[^/]*|[^/]*\.pem)$/i;
function observedAtMs(value) {
  if (value === undefined)
    return;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
function prepareRecords(input, scope, nowWall) {
  const idCounts = new Map;
  for (const raw of input) {
    if (typeof raw === "object" && raw !== null && typeof raw.id === "string") {
      idCounts.set(raw.id, (idCounts.get(raw.id) ?? 0) + 1);
    }
  }
  const prepared = [];
  for (const raw of input) {
    const reject = (reason) => prepared.push({ raw, rejectReason: reason });
    if (typeof raw !== "object" || raw === null || typeof raw.id !== "string" || raw.id.length === 0) {
      reject("invalid-proof");
      continue;
    }
    if ((idCounts.get(raw.id) ?? 0) > 1) {
      reject("invalid-proof");
      continue;
    }
    const observed = observedAtMs(raw.observedAt);
    const badShape = observed === undefined || raw.kind !== "tool" && raw.kind !== "receipt" || raw.kind === "tool" && (typeof raw.tool !== "string" || typeof raw.output !== "string") || raw.kind === "receipt" && (typeof raw.command !== "string" || typeof raw.passed !== "boolean");
    if (badShape) {
      reject("invalid-proof");
      continue;
    }
    const observedMs = observed ?? nowWall;
    if (nowWall - observedMs > MUTABLE_FACT_MAX_AGE_MS) {
      reject("stale-proof");
      continue;
    }
    const text = raw.kind === "tool" ? `${raw.tool} ${raw.command ?? ""}
${raw.output}` : `${raw.command} ${raw.criterion ?? ""}`;
    if (SECRET_CONTENT_RE.test(text)) {
      reject("invalid-proof");
      continue;
    }
    if (scope.toolVersion && raw.toolVersion && raw.toolVersion !== scope.toolVersion) {
      reject("stale-proof");
      continue;
    }
    prepared.push({ raw });
  }
  return prepared;
}
function recordsDigest(prepared) {
  const serialized = prepared.map((entry) => {
    const raw = entry.raw;
    const base = raw.kind === "tool" ? `${raw.kind}|${raw.tool}|${raw.command ?? ""}|${raw.output}` : `${raw.kind}|${raw.command}|${raw.criterion ?? ""}|${raw.passed}`;
    return `${raw.id}|${base}|${raw.observedAt ?? ""}|${entry.rejectReason ?? ""}`;
  });
  return sha256(serialized.join(`
`));
}
function normalize(value) {
  return value.trim().replace(/\s+/g, " ");
}
function commandMatchesClaim(sentence, recordCommand) {
  if (!recordCommand)
    return false;
  const command = normalize(recordCommand);
  const tokens = backtickTokens(sentence).filter((t) => !t.startsWith("-") && !t.startsWith("http") && !(/\.[A-Za-z][A-Za-z0-9]*$/.test(t) && !t.includes(" ")));
  if (tokens.length > 0) {
    return tokens.some((token) => command.includes(normalize(token)));
  }
  return /\b(?:test|check|lint|pytest|vitest)\b/i.test(command);
}
function parseClaimCounts(sentence) {
  const counts = TEST_COUNTS_RE.exec(sentence);
  if (counts)
    return { pass: Number(counts[1]), fail: Number(counts[2]) };
  return;
}
function parseOutputCounts(output) {
  const pass = TEST_PASS_RE.exec(output);
  const fail = TEST_FAIL_RE.exec(output);
  if (pass && fail)
    return { pass: Number(pass[1]), fail: Number(fail[1]) };
  return;
}
function isSuccessClaim(sentence) {
  return TEST_SUCCESS_RE.test(sentence) || commandToken(sentence) !== undefined && COMMAND_PASS_RE.test(sentence);
}
function receiptMatches(sentence, raw) {
  if (!commandMatchesClaim(sentence, raw.command))
    return false;
  if (raw.criterion !== undefined && !normalize(sentence).includes(normalize(raw.criterion)))
    return false;
  return true;
}
function versionCommandMatches(command, tool) {
  if (!command)
    return false;
  const normalized = normalize(command);
  return new RegExp(`\\b${tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(normalized) && /\b(?:--version|version|-v)\b/i.test(normalized);
}
function baseCommandOf(sentence) {
  const token = commandToken(sentence);
  if (!token)
    return;
  const base = token.split(/\s+/).filter((part) => !part.startsWith("-")).join(" ");
  if (base.length === 0)
    return;
  const flags = (sentence.match(FLAG_RE) ?? []).map((flag) => flag.toLowerCase()).filter((flag) => flag !== "--help");
  return { base, flags };
}
function readSourceFact(project, fact, budgetOkay) {
  if (fact.path.includes("://") || fact.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(fact.path) || fact.path.split(/[\\/]/).includes("..") || SECRET_PATH_RE.test(fact.path)) {
    return { read: { reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
  }
  let root;
  try {
    root = realpathSync(project);
  } catch {
    return { read: { reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
  }
  let target;
  try {
    target = realpathSync(resolve(root, fact.path));
  } catch {
    return { read: { reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
  }
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    return { read: { reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
  }
  if (!budgetOkay()) {
    return { read: { reason: "budget" }, value: "insufficient", reason: "budget" };
  }
  try {
    const stats = statSync(target);
    if (!stats.isFile()) {
      return { read: { reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
    }
    const length = Math.min(stats.size, MAX_SOURCE_BYTES);
    const buffer = Buffer.alloc(length);
    const fd = openSync(target, "r");
    try {
      readSync(fd, buffer, 0, length, 0);
    } finally {
      closeSync(fd);
    }
    const content = buffer.toString("utf-8");
    const digest = sha256(content);
    if (!budgetOkay()) {
      return { read: { digest, content, reason: "budget" }, value: "insufficient", reason: "budget" };
    }
    if (SECRET_CONTENT_RE.test(content)) {
      return { read: { digest, reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
    }
    let found;
    if (fact.line !== undefined) {
      const lines = content.split(`
`);
      if (fact.line < 1 || fact.line > lines.length) {
        return { read: { digest, content }, value: "insufficient", reason: "missing-proof" };
      }
      found = (lines[fact.line - 1] ?? "").replace(/\r$/, "").includes(fact.quote);
    } else {
      found = content.includes(fact.quote);
    }
    return {
      read: { digest, content },
      value: found ? "supported" : "insufficient",
      reason: found ? "supported-exact" : "missing-proof"
    };
  } catch {
    return { read: { reason: "invalid-proof" }, value: "insufficient", reason: "invalid-proof" };
  }
}
function insufficient(claimId, reason, evidenceIds = [], method = "none") {
  return { claimId, value: "insufficient", reason, evidenceIds, method };
}
function evaluateNonSourceClaim(sentence, kind, claimId, prepared) {
  const usable = prepared.filter((entry) => entry.rejectReason === undefined);
  const rejected = prepared.filter((entry) => entry.rejectReason !== undefined);
  let rejectedMatch;
  const noteRejected = (match, entry) => {
    if (match && entry.rejectReason && !rejectedMatch)
      rejectedMatch = entry.rejectReason;
  };
  const finish = (verdict) => verdict;
  const versionClaim = kind === "external" ? parseVersionClaim(sentence) : undefined;
  if (kind === "test" || kind === "completion") {
    const claimedCounts = parseClaimCounts(sentence);
    const successClaim = isSuccessClaim(sentence);
    if (!claimedCounts && !successClaim && kind === "completion") {
      for (const entry of rejected) {
        if (entry.raw.kind === "receipt")
          noteRejected(receiptMatches(sentence, entry.raw), entry);
      }
      if (rejectedMatch)
        return insufficient(claimId, rejectedMatch);
      return insufficient(claimId, "missing-proof");
    }
    for (const entry of usable) {
      const raw = entry.raw;
      if (raw.kind === "tool") {
        const matched = commandMatchesClaim(sentence, raw.command);
        if (!matched)
          continue;
        const output = raw.output.slice(0, MAX_RECORD_OUTPUT);
        const observed = parseOutputCounts(output);
        if (claimedCounts) {
          if (!observed)
            continue;
          if (observed.pass === claimedCounts.pass && observed.fail === claimedCounts.fail) {
            return finish({
              claimId,
              value: "supported",
              reason: "supported-exact",
              evidenceIds: [raw.id],
              method: "tool-receipt"
            });
          }
          return finish({
            claimId,
            value: "contradicted",
            reason: "contradicted-exact",
            evidenceIds: [raw.id],
            method: "tool-receipt"
          });
        }
        if (observed) {
          if (observed.fail === 0) {
            return finish({
              claimId,
              value: "supported",
              reason: "supported-exact",
              evidenceIds: [raw.id],
              method: "tool-receipt"
            });
          }
          return finish({
            claimId,
            value: "contradicted",
            reason: "contradicted-exact",
            evidenceIds: [raw.id],
            method: "tool-receipt"
          });
        }
        if (isSuccessClaim(sentence) && /\b[1-9]\d*\s+fail(?:ed)?\b/i.test(output)) {
          return finish({
            claimId,
            value: "contradicted",
            reason: "contradicted-exact",
            evidenceIds: [raw.id],
            method: "tool-receipt"
          });
        }
        continue;
      }
      if (!receiptMatches(sentence, raw))
        continue;
      if (!raw.passed) {
        return finish({
          claimId,
          value: "contradicted",
          reason: "contradicted-exact",
          evidenceIds: [raw.id],
          method: "receipt"
        });
      }
      if (claimedCounts) {
        if (raw.counts && raw.counts.pass === claimedCounts.pass && raw.counts.fail === claimedCounts.fail) {
          return finish({
            claimId,
            value: "supported",
            reason: "supported-exact",
            evidenceIds: [raw.id],
            method: "receipt"
          });
        }
        if (raw.counts) {
          return finish({
            claimId,
            value: "contradicted",
            reason: "contradicted-exact",
            evidenceIds: [raw.id],
            method: "receipt"
          });
        }
        continue;
      }
      return finish({
        claimId,
        value: "supported",
        reason: "supported-exact",
        evidenceIds: [raw.id],
        method: "receipt"
      });
    }
    for (const entry of rejected) {
      const raw = entry.raw;
      const match = raw.kind === "tool" ? commandMatchesClaim(sentence, raw.command) : raw.kind === "receipt" ? receiptMatches(sentence, raw) : false;
      noteRejected(match, entry);
    }
    return insufficient(claimId, rejectedMatch ?? "missing-proof");
  }
  if (versionClaim) {
    for (const entry of usable) {
      const raw = entry.raw;
      if (raw.kind !== "tool")
        continue;
      if (!versionCommandMatches(raw.command, versionClaim.tool))
        continue;
      const output = raw.output.slice(0, MAX_RECORD_OUTPUT);
      if (new RegExp(`(?<![\\d.])${versionClaim.version.replace(/\./g, "\\.")}(?![\\d.])`).test(output)) {
        return {
          claimId,
          value: "supported",
          reason: "supported-exact",
          evidenceIds: [raw.id],
          method: "tool-receipt"
        };
      }
      if (/\b\d+\.\d+(?:\.\d+)?\b/.test(output)) {
        return {
          claimId,
          value: "contradicted",
          reason: "contradicted-exact",
          evidenceIds: [raw.id],
          method: "tool-receipt"
        };
      }
    }
    for (const entry of rejected) {
      if (entry.raw.kind === "tool" && versionCommandMatches(entry.raw.command, versionClaim.tool)) {
        noteRejected(true, entry);
      }
    }
    return insufficient(claimId, rejectedMatch ?? "missing-proof");
  }
  if (kind === "tool") {
    const command = baseCommandOf(sentence);
    if (!command || command.flags.length === 0) {
      return insufficient(claimId, "unsupported-shape");
    }
    let sawMatchedCommand = false;
    for (const entry of usable) {
      const raw = entry.raw;
      if (raw.kind !== "tool" || !raw.command)
        continue;
      if (!normalize(raw.command).includes(normalize(command.base)))
        continue;
      sawMatchedCommand = true;
      const output = raw.output.slice(0, MAX_RECORD_OUTPUT);
      if (command.flags.every((flag) => output.includes(flag))) {
        return {
          claimId,
          value: "supported",
          reason: "supported-exact",
          evidenceIds: [raw.id],
          method: "tool-receipt"
        };
      }
    }
    for (const entry of rejected) {
      const raw = entry.raw;
      if (raw.kind === "tool" && raw.command && normalize(raw.command).includes(normalize(command.base))) {
        noteRejected(true, entry);
      }
    }
    if (rejectedMatch)
      return insufficient(claimId, rejectedMatch);
    return insufficient(claimId, sawMatchedCommand ? "missing-proof" : "missing-proof");
  }
  return insufficient(claimId, "missing-proof");
}
function recordCache(cache, claimId, entry) {
  if (!cache)
    return;
  cache.entries.delete(claimId);
  cache.entries.set(claimId, entry);
  while (cache.entries.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.entries.keys().next().value;
    if (oldest === undefined)
      break;
    cache.entries.delete(oldest);
  }
}
function evaluateEvidence(input, scope, deadline) {
  const monotonic = input.monotonic ?? (() => performance.now());
  const wallClock = input.wallClock ?? (() => Date.now());
  const nowWall = wallClock();
  const scopeKey = canonicalScope(scope);
  const cache = input.cache;
  const counters = {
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
    recordsTruncated: Math.max(0, (input.records ?? []).length - MAX_RECORDS)
  };
  const preparedAll = prepareRecords((input.records ?? []).slice(0, MAX_RECORDS), scope, nowWall);
  counters.records = preparedAll.filter((entry) => entry.rejectReason === undefined).length;
  counters.recordsRejected = preparedAll.length - counters.records;
  const currentRecordsDigest = recordsDigest(preparedAll);
  const budgetOkay = () => {
    if (monotonic() > deadline) {
      counters.budgetExhausted = true;
      return false;
    }
    return true;
  };
  const verdicts = [];
  const claimTexts = input.claims.slice(0, MAX_CLAIMS);
  for (let index = 0;index < claimTexts.length; index++) {
    const text = claimTexts[index] ?? "";
    const id = claimIdFor(text, scope);
    const classified = classifyClaims(text);
    const kind = classified[0]?.kind;
    if (!budgetOkay()) {
      for (let rest = index;rest < claimTexts.length; rest++) {
        const restId = claimIdFor(claimTexts[rest] ?? "", scope);
        counters.claims += 1;
        counters.insufficient += 1;
        verdicts.push(insufficient(restId, "budget"));
      }
      break;
    }
    counters.claims += 1;
    const sourceFact = kind === "local" || kind === "adr" ? extractSourceFact(text) : undefined;
    if (sourceFact) {
      const read = readSourceFact(scope.project, sourceFact, budgetOkay);
      let verdict;
      if (read.read.digest !== undefined && read.value === "supported") {
        verdict = {
          claimId: id,
          value: "supported",
          reason: "supported-exact",
          evidenceIds: [read.read.digest.slice(0, 16)],
          method: "source-reread"
        };
      } else if (read.value === "insufficient" || read.reason !== "supported-exact") {
        verdict = insufficient(id, read.reason);
      } else {
        verdict = insufficient(id, "unsupported-shape");
      }
      if (cache) {
        const cached = cache.entries.get(id);
        if (cached && cached.scopeKey === scopeKey && cached.toolVersion === (scope.toolVersion ?? "")) {
          if (read.read.digest !== undefined && cached.digest === read.read.digest) {
            counters.cacheHits += 1;
            verdict = { ...cached.verdict };
          } else {
            counters.cacheMisses += 1;
            if (verdict.value !== "supported" && verdict.reason !== "invalid-proof") {
              verdict = insufficient(id, "stale-proof");
            }
            recordCache(cache, id, {
              scopeKey,
              digest: read.read.digest ?? "",
              toolVersion: scope.toolVersion ?? "",
              verdict
            });
          }
        } else {
          counters.cacheMisses += 1;
          if (verdict.value !== "supported" && read.read.digest !== undefined) {
            verdict = insufficient(id, read.reason);
          }
          recordCache(cache, id, {
            scopeKey,
            digest: read.read.digest ?? "",
            toolVersion: scope.toolVersion ?? "",
            verdict
          });
        }
      }
      verdicts.push(verdict);
      if (verdict.value === "supported")
        counters.supported += 1;
      else if (verdict.value === "contradicted")
        counters.contradicted += 1;
      else
        counters.insufficient += 1;
      continue;
    }
    let verdict;
    if (kind === undefined) {
      verdict = insufficient(id, "unsupported-shape");
    } else {
      verdict = evaluateNonSourceClaim(text, kind, id, preparedAll);
    }
    if (cache) {
      const cached = cache.entries.get(id);
      const toolVersion = scope.toolVersion ?? "";
      if (cached && cached.scopeKey === scopeKey && cached.digest === currentRecordsDigest && cached.toolVersion === toolVersion) {
        counters.cacheHits += 1;
        verdict = { ...cached.verdict };
      } else {
        counters.cacheMisses += 1;
        recordCache(cache, id, { scopeKey, digest: currentRecordsDigest, toolVersion, verdict });
      }
    }
    verdicts.push(verdict);
    if (verdict.value === "supported")
      counters.supported += 1;
    else if (verdict.value === "contradicted")
      counters.contradicted += 1;
    else
      counters.insufficient += 1;
  }
  return { verdicts, counters };
}

// plugins/cc/scripts/anti-hallucination/lib/env.ts
function getEnvVar(name, fallback) {
  const raw = process.env[name];
  return raw === undefined ? fallback : raw;
}
function getEnvVars() {
  return process.env;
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
var AH_MODE_ENV = "SUPERSKILL_AH_MODE";
var AH_MODES = ["off", "basic", "shadow", "standard", "strict"];
var INVALID_AH_MODE_DIAGNOSTIC = `superskill: invalid ${AH_MODE_ENV} value; falling back to basic`;
function resolveAhMode(raw) {
  if (raw === undefined || raw === "")
    return "basic";
  return AH_MODES.includes(raw) ? raw : "basic";
}
function ahModeDiagnostic(raw) {
  if (raw === undefined || raw === "")
    return;
  return AH_MODES.includes(raw) ? undefined : INVALID_AH_MODE_DIAGNOSTIC;
}
var MAX_TURN_EVIDENCE_OUTPUT = 8 * 1024;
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
function splitSentences2(text) {
  return text.split(/(?<=[.!?])(?:\s+|(?=[A-Z]))|\n+/);
}
function hasUnsourcedVersionClaim(text) {
  return splitSentences2(text).some((sentence) => VERSION_CLAIM_PATTERNS.some((p) => p.test(sentence)) && !LOCAL_PATH_PATTERN.test(sentence));
}
var WEAK_KEYWORD_PATTERN = /\b(?:api|library|framework|sdk|package|endpoint|documentation)\b/i;
var CLAIM_COUPLER_PATTERN = /\b(?:returns|returned|accepts|accepted|expects|expected|supports|supported|requires|required|provides|provided|exposes|exposed|takes|took|emits|emitted|throws|threw|defaults? to|defaulted to)\b/i;
var MODAL_COUPLER_PATTERN = /\b(?:will|would|can|could|did|does)\s+(?:return|accept|expect|support|require|provide|expose|take|emit|throw|default to)\b/i;
var LIFECYCLE_VERB_PATTERN = /\b(?:was|were|is|are)\s+(?:introduced|added|deprecated|removed|renamed|released)\b/i;
function hasWeakExternalClaim(text) {
  return splitSentences2(text).some((sentence) => WEAK_KEYWORD_PATTERN.test(sentence) && (CLAIM_COUPLER_PATTERN.test(sentence) || MODAL_COUPLER_PATTERN.test(sentence) || LIFECYCLE_VERB_PATTERN.test(sentence)));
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
function canonicalProjectRoot() {
  try {
    return realpathSync2(process.cwd());
  } catch {
    return process.cwd();
  }
}
function turnEvidenceRecords(evidence, nowWall) {
  const observedAt = new Date(nowWall).toISOString();
  return (evidence ?? []).slice(0, 32).map((entry, index) => ({
    id: entry.id || `turn-${index}`,
    kind: "tool",
    tool: entry.name,
    ...entry.command !== undefined ? { command: entry.command } : {},
    output: entry.output,
    observedAt
  }));
}
function evaluateLocalEvidence(text, options = {}) {
  const monotonic = options.monotonic ?? (() => performance.now());
  const wallClock = options.wallClock ?? (() => Date.now());
  const nowWall = wallClock();
  const claims = classifyClaims(text).map((claim) => claim.text);
  const records = turnEvidenceRecords(options.evidence, nowWall);
  const scope = options.scope ?? { project: canonicalProjectRoot() };
  const deadline = monotonic() + (options.deadlineMs ?? DEFAULT_LOCAL_BUDGET_MS);
  return evaluateEvidence({ claims, records, cache: options.cache, monotonic, wallClock }, scope, deadline);
}
function v2BlockReason(value, reason) {
  const label = value === "contradicted" ? "Contradicted" : "Unsupported";
  return `${HOOK_FEEDBACK_TAG} ${label} external claim (${reason}). Reply only with its source (URL or path:line) or "UNVERIFIED: <claim>" — max 3 lines, no acknowledgement.`;
}
var BLOCKING_CLAIM_KINDS = new Set(["external", "test", "completion", "tool"]);
function evaluateVerifiedClaims(text, turnTools, options) {
  const evaluation = evaluateLocalEvidence(text, options);
  if (evaluation.counters.budgetExhausted || evaluation.verdicts.some((verdict) => verdict.reason === "budget")) {
    return { result: verifyAntiHallucinationProtocol(text, turnTools), evaluation };
  }
  const claims = classifyClaims(text);
  let blocking;
  for (let i = 0;i < claims.length; i++) {
    const claim = claims[i];
    if (!claim || !BLOCKING_CLAIM_KINDS.has(claim.kind))
      continue;
    const verdict = evaluation.verdicts[i];
    if (!verdict || verdict.value === "supported")
      continue;
    if (!blocking || verdict.value === "contradicted")
      blocking = verdict;
    if (verdict.value === "contradicted")
      break;
  }
  if (blocking) {
    return {
      result: { ok: false, reason: v2BlockReason(blocking.value, blocking.reason), issues: [blocking.reason] },
      evaluation
    };
  }
  return { result: { ok: true, reason: "Task is complete (evidence verified)" }, evaluation };
}
function evaluateResponse(text, mode, turnTools = [], options = {}) {
  if (mode === "off") {
    return { ok: true, reason: "Anti-hallucination disabled" };
  }
  if (mode === "standard" || mode === "strict") {
    return evaluateVerifiedClaims(text, turnTools, options).result;
  }
  return verifyAntiHallucinationProtocol(text, turnTools);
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

// plugins/cc/scripts/anti-hallucination/spur-verification.ts
import { spawn } from "node:child_process";
import { accessSync, chmodSync, constants, mkdtempSync, realpathSync as realpathSync3, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// plugins/cc/scripts/anti-hallucination/ah_guard.ts
var SOURCE_PATTERNS2 = [
  /\[Source:\s*[^\]]+\]/i,
  /Source:\s*\[?[^\n]+\]?/i,
  /Sources:\s*\n\s*-\s*\[?[^\n]+\]/i,
  /https?:\/\/[^\s)]+/i,
  /\*\*Source\*\*:\s*[^\n]+/i,
  /\b[a-zA-Z][a-zA-Z0-9_-]*\.(?!(?:com|org|net|edu|gov|mil|io|dev|app|ai|co|info|biz|local|me|us|uk|cn|jp|de|fr|xyz|test|cloud|tech|site|online|store|shop|blog|tv|cc|pro|name|to|ly|gg|fm|au|ca|br|ru|kr|tw|hk|sg|nz|za|mx|es|it|nl|se|no|fi|ch|at|be|ie|pt|cz|ro|hu|tr|il|sa|ae|th|vn|ph|my|pk|bd|ng|eg|ar|cl|pe):)[a-zA-Z0-9]+:\d+(?:-\d+)?/,
  /\bexit(?:s|ed)?\s+(?:with\s+)?(?:code:?\s*)?\d+\b/i,
  /\b\d+\s+pass(?:ed)?\s+(?:\/|and)\s+\d+\s+fail(?:ed)?\b/i
];
var VERIFICATION_TOOL_PREFIXES2 = ["mcp__ref__", "mcp__grep__", "mcp__brave-search__"];
var HOOK_FEEDBACK_TAG2 = "[anti-hallucination/v1]";
var BLOCK_REASON_V12 = `${HOOK_FEEDBACK_TAG2} Uncited external claim. Reply only with its source (URL or path:line) or "UNVERIFIED: <claim>" — max 3 lines, no acknowledgement.`;
var AH_MODE_ENV2 = "SUPERSKILL_AH_MODE";
var INVALID_AH_MODE_DIAGNOSTIC2 = `superskill: invalid ${AH_MODE_ENV2} value; falling back to basic`;
var MAX_TURN_EVIDENCE_OUTPUT2 = 8 * 1024;
function hasTurnToolEvidence2(names) {
  return names.some((name) => name === "WebFetch" || name === "WebSearch" || VERIFICATION_TOOL_PREFIXES2.some((prefix) => name.startsWith(prefix)));
}
function hasSourceCitations2(text) {
  if (!text)
    return false;
  for (const pattern of SOURCE_PATTERNS2) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}
var STRONG_CLAIM_PATTERNS2 = [
  /https?:\/\//,
  /recent\s+(?:change|update|release)/i,
  /\baccording to\b/i,
  /\bdocumentation\s+(?:says|states|shows|confirms)\b/i
];
var VERSION_CLAIM_PATTERNS2 = [
  /\bv\d+(?:\.\d+)+\b/i,
  /\b(?:version|release|semver)\s+v?\d+\.\d+/i,
  /(?<![\d.])\d+\.\d+\.\d+(?![\d.])(?!\s*%)/
];
var LOCAL_PATH_PATTERN2 = /`(?![^`]*:\/\/)[^`\s]*[\w-]\.(?!(?:com|org|net|io|dev|app|ai|co|xyz|cloud|local)`)[a-zA-Z][\w]*`/;
function splitSentences3(text) {
  return text.split(/(?<=[.!?])(?:\s+|(?=[A-Z]))|\n+/);
}
function hasUnsourcedVersionClaim2(text) {
  return splitSentences3(text).some((sentence) => VERSION_CLAIM_PATTERNS2.some((p) => p.test(sentence)) && !LOCAL_PATH_PATTERN2.test(sentence));
}
var WEAK_KEYWORD_PATTERN2 = /\b(?:api|library|framework|sdk|package|endpoint|documentation)\b/i;
var CLAIM_COUPLER_PATTERN2 = /\b(?:returns|returned|accepts|accepted|expects|expected|supports|supported|requires|required|provides|provided|exposes|exposed|takes|took|emits|emitted|throws|threw|defaults? to|defaulted to)\b/i;
var MODAL_COUPLER_PATTERN2 = /\b(?:will|would|can|could|did|does)\s+(?:return|accept|expect|support|require|provide|expose|take|emit|throw|default to)\b/i;
var LIFECYCLE_VERB_PATTERN2 = /\b(?:was|were|is|are)\s+(?:introduced|added|deprecated|removed|renamed|released)\b/i;
function hasWeakExternalClaim2(text) {
  return splitSentences3(text).some((sentence) => WEAK_KEYWORD_PATTERN2.test(sentence) && (CLAIM_COUPLER_PATTERN2.test(sentence) || MODAL_COUPLER_PATTERN2.test(sentence) || LIFECYCLE_VERB_PATTERN2.test(sentence)));
}
function requiresExternalVerification2(text) {
  if (!text)
    return false;
  for (const pattern of STRONG_CLAIM_PATTERNS2) {
    if (pattern.test(text))
      return true;
  }
  if (hasUnsourcedVersionClaim2(text))
    return true;
  return hasWeakExternalClaim2(text);
}
function verifyAntiHallucinationProtocol2(text, turnTools = []) {
  if (!text || text.trim().length === 0) {
    return { ok: true, reason: "Task is complete" };
  }
  const needsVerification = requiresExternalVerification2(text);
  if (text.trim().length < 50 && !needsVerification) {
    return { ok: true, reason: "Task is complete" };
  }
  if (!needsVerification) {
    return { ok: true, reason: "Task is complete (internal discussion)" };
  }
  if (hasSourceCitations2(text) || hasTurnToolEvidence2(turnTools)) {
    return { ok: true, reason: "Task is complete (evidence present)" };
  }
  return { ok: false, reason: BLOCK_REASON_V12, issues: ["source citations for API/library claims"] };
}
var BLOCKING_CLAIM_KINDS2 = new Set(["external", "test", "completion", "tool"]);
if (false) {}

// plugins/cc/scripts/anti-hallucination/spur-verification.ts
var VERIFY_EVIDENCE_SCHEMA_VERSION = 1;
var MAX_REQUEST_BYTES = 65536;
var MAX_EVIDENCE_BYTES = 8 * 1024;
var MAX_CHILD_OUTPUT_BYTES = 65536;
var DEFAULT_BUDGET_MS = 30000;
var LOCAL_WORK_MS = 100;
var CLEANUP_GRACE_MS = 250;
function requestError(code, message) {
  return { ok: false, error: { schemaVersion: VERIFY_EVIDENCE_SCHEMA_VERSION, error: { code, message } } };
}
function parseVerifyEvidenceRequest(raw) {
  if (!raw || raw.trim().length === 0) {
    return requestError("malformed-request", "request body is empty");
  }
  if (Buffer.byteLength(raw, "utf-8") > MAX_REQUEST_BYTES) {
    return requestError("request-too-large", `request exceeds ${MAX_REQUEST_BYTES} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return requestError("malformed-request", "request is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return requestError("malformed-request", "request must be a JSON object");
  }
  const body = parsed;
  if (body.schemaVersion !== VERIFY_EVIDENCE_SCHEMA_VERSION) {
    return requestError("unsupported-schema", `schemaVersion must be ${VERIFY_EVIDENCE_SCHEMA_VERSION}`);
  }
  if (typeof body.responseText !== "string") {
    return requestError("malformed-request", "responseText must be a string");
  }
  let taskWbs;
  if (body.taskWbs !== undefined) {
    if (typeof body.taskWbs !== "string" || !/^\d{4}$/.test(body.taskWbs)) {
      return requestError("invalid-identifier", "taskWbs must be a 4-digit WBS");
    }
    taskWbs = body.taskWbs;
  }
  let featureId;
  if (body.featureId !== undefined) {
    if (typeof body.featureId !== "string" || !/^[A-Z]\d+$/.test(body.featureId)) {
      return requestError("invalid-identifier", "featureId must be an uppercase letter plus digits");
    }
    featureId = body.featureId;
  }
  return {
    ok: true,
    request: {
      schemaVersion: VERIFY_EVIDENCE_SCHEMA_VERSION,
      responseText: body.responseText,
      ...taskWbs !== undefined ? { taskWbs } : {},
      ...featureId !== undefined ? { featureId } : {}
    }
  };
}
var TASK_STATUSES = ["backlog", "todo", "wip", "testing", "blocked", "done", "cancelled", "deprecated"];
var FEATURE_STATUSES = ["backlog", "active", "verifying", "done", "archived", "cancelled"];
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function parseTaskStatusClaim(text, wbs) {
  const re = new RegExp(`\\btask\\s+${escapeRegex(wbs)}\\b[^.\\n]{0,80}?\\b(?:is|status\\s+is)\\s+\`?(${TASK_STATUSES.join("|")})\`?\\b`, "i");
  return re.exec(text)?.[1]?.toLowerCase();
}
function parseFeatureStatusClaim(text, featureId) {
  const re = new RegExp(`\\bfeature\\s+${escapeRegex(featureId)}\\b[^.\\n]{0,80}?\\b(?:is|status\\s+is)\\s+\`?(${FEATURE_STATUSES.join("|")})\`?\\b`, "i");
  return re.exec(text)?.[1]?.toLowerCase();
}
function parseCheckClaim(text, subject, id) {
  const re = new RegExp(`\\b${subject}\\s+${escapeRegex(id)}\\b[^.\\n]{0,60}?\\b(?:pre)?check\\b[^.\\n]{0,40}?\\b(pass(?:es|ed)?|ok|fail(?:s|ed)?)\\b`, "i");
  const word = re.exec(text)?.[1]?.toLowerCase();
  if (!word)
    return;
  return word.startsWith("pass") || word === "ok";
}
function planStatusQuery(claimText, request) {
  const taskMatch = /\btask\s+(\d{4})\b/i.exec(claimText);
  if (taskMatch?.[1] !== undefined) {
    const wbs = taskMatch[1];
    if (request.taskWbs !== undefined && request.taskWbs !== wbs)
      return;
    const expected = parseTaskStatusClaim(claimText, wbs);
    if (expected !== undefined)
      return { kind: "task-show", id: wbs, expected };
    const expectedPass = parseCheckClaim(claimText, "task", wbs);
    if (expectedPass !== undefined)
      return { kind: "task-check", id: wbs, expectedPass };
  }
  const featureMatch = /\bfeature\s+([A-Z]\d+)\b/i.exec(claimText);
  if (featureMatch?.[1] !== undefined) {
    const featureId = featureMatch[1];
    if (!/^[A-Z]\d+$/.test(featureId))
      return;
    if (request.featureId !== undefined && request.featureId !== featureId)
      return;
    const expected = parseFeatureStatusClaim(claimText, featureId);
    if (expected !== undefined)
      return { kind: "feature-show", id: featureId, expected };
    const expectedPass = parseCheckClaim(claimText, "feature", featureId);
    if (expectedPass !== undefined)
      return { kind: "feature-check", id: featureId, expectedPass };
  }
  return;
}
function queryCommandFor(plan) {
  switch (plan.kind) {
    case "task-show":
      return {
        help: ["--no-logo", "task", "show", "--help"],
        run: ["--no-logo", "task", "show", plan.id, "--json"]
      };
    case "task-check":
      return {
        help: ["--no-logo", "task", "check", "--help"],
        run: ["--no-logo", "task", "check", plan.id, "--json"]
      };
    case "feature-show":
      return {
        help: ["--no-logo", "feature", "show", "--help"],
        run: ["--no-logo", "feature", "show", plan.id, "--json"]
      };
    case "feature-check":
      return {
        help: ["--no-logo", "feature", "check", "--help"],
        run: ["--no-logo", "feature", "check", plan.id, "--json"]
      };
  }
}
var CHILD_ENV_ALLOWLIST = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SystemRoot", "PATHEXT", "LANG", "LC_ALL"];
function buildChildEnv(sourceEnv) {
  const child = { SUPERSKILL_AH_MODE: "off" };
  for (const key of CHILD_ENV_ALLOWLIST) {
    if (sourceEnv[key] !== undefined)
      child[key] = sourceEnv[key];
  }
  return child;
}
function findExecutable(name, env) {
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const dir of pathValue.split(delimiter)) {
    if (!dir)
      continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}
function killOwnedChild(pid, child) {
  let killed = false;
  if (pid !== undefined) {
    try {
      process.kill(-pid, "SIGKILL");
      killed = true;
    } catch (error) {
      if (error.code === "ESRCH")
        killed = true;
    }
  }
  try {
    if (child.kill("SIGKILL"))
      killed = true;
  } catch {}
  return killed;
}
function runChild(executable, args, context) {
  const remaining = context.deadline - context.monotonic();
  if (remaining <= 0)
    return Promise.resolve({ status: "timeout", exitCode: null, stdout: "", stderr: "" });
  return new Promise((resolve) => {
    const child = spawn(executable, [...args], {
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: context.env
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let combinedBytes = 0;
    let overflow = false;
    let timedOut = false;
    let settled = false;
    let cleanupTimer;
    let abortTimer;
    const finish = (outcome) => {
      if (settled)
        return;
      settled = true;
      if (abortTimer !== undefined)
        clearTimeout(abortTimer);
      if (cleanupTimer !== undefined)
        clearTimeout(cleanupTimer);
      resolve(outcome);
    };
    const text = () => ({
      stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
      stderr: Buffer.concat(stderrChunks).toString("utf-8")
    });
    const append = (chunk, sink) => {
      if (overflow)
        return;
      const budget = MAX_CHILD_OUTPUT_BYTES - combinedBytes;
      if (chunk.length > budget) {
        overflow = true;
        if (budget > 0)
          sink.push(chunk.subarray(0, budget));
        combinedBytes = MAX_CHILD_OUTPUT_BYTES;
        abort("overflow");
        return;
      }
      sink.push(chunk);
      combinedBytes += chunk.length;
    };
    const abort = (reason) => {
      if (reason === "timeout")
        timedOut = true;
      else
        overflow = true;
      const cleaned = killOwnedChild(child.pid, child);
      if (!cleaned) {
        const { stdout, stderr } = text();
        finish({ status: "cleanup-error", exitCode: null, stdout, stderr });
        return;
      }
      cleanupTimer = setTimeout(() => {
        const { stdout, stderr } = text();
        finish({ status: "cleanup-error", exitCode: null, stdout, stderr });
      }, CLEANUP_GRACE_MS);
    };
    child.stdout?.on("data", (chunk) => append(chunk, stdoutChunks));
    child.stderr?.on("data", (chunk) => append(chunk, stderrChunks));
    child.on("error", () => {
      const { stdout, stderr } = text();
      finish({ status: "spawn-error", exitCode: null, stdout, stderr });
    });
    child.on("close", (code) => {
      const { stdout, stderr } = text();
      if (timedOut)
        finish({ status: "timeout", exitCode: code, stdout, stderr });
      else if (overflow)
        finish({ status: "overflow", exitCode: code, stdout, stderr });
      else
        finish({ status: "ok", exitCode: code, stdout, stderr });
    });
    abortTimer = setTimeout(() => abort("timeout"), remaining);
  });
}
function normalizeEvidenceDigest(raw) {
  if (typeof raw !== "string")
    return null;
  const match = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(raw.trim());
  return match?.[1] === undefined ? null : `sha256:${match[1].toLowerCase()}`;
}
function parseDecisionDescriptor(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return null;
  const body = parsed;
  const criteria = body.criteria;
  const labels = criteria?.labels;
  const parameters = body.parameters;
  const wbsParam = parameters?.wbs;
  const effectiveMaker = body.effectiveMaker;
  if (body.id !== "task-evidence-support")
    return null;
  if (body.fallback !== "insufficient")
    return null;
  if (typeof body.minConfidence !== "number" || body.minConfidence < 0 || body.minConfidence > 1)
    return null;
  if (!labels || typeof labels.supports !== "string" || typeof labels.contradicts !== "string" || typeof labels.insufficient !== "string") {
    return null;
  }
  if (wbsParam?.required !== true || wbsParam.type !== "string")
    return null;
  const maker = typeof effectiveMaker?.name === "string" ? effectiveMaker.name : undefined;
  const rawBounds = body.bounds;
  let bounds = null;
  if (rawBounds && typeof rawBounds === "object") {
    const input = rawBounds.maxInputTokens;
    const output = rawBounds.maxOutputTokens;
    if (typeof input === "number" && Number.isFinite(input) && input > 0 && typeof output === "number" && Number.isFinite(output) && output > 0 && rawBounds.readOnly === true) {
      bounds = { maxInputTokens: input, maxOutputTokens: output, readOnly: true };
    } else if (typeof input === "number" || typeof output === "number" || rawBounds.readOnly === false || rawBounds.readOnly === true) {
      bounds = {
        maxInputTokens: Number(input ?? 0),
        maxOutputTokens: Number(output ?? 0),
        readOnly: rawBounds.readOnly === true
      };
    }
  }
  return {
    id: "task-evidence-support",
    minConfidence: body.minConfidence,
    labels: { supports: labels.supports, contradicts: labels.contradicts, insufficient: labels.insufficient },
    fallback: "insufficient",
    wbsRequired: true,
    maker,
    bounds
  };
}
function bindDecisionResult(rawText, descriptor) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, reason: "invalid-result" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid-result" };
  }
  const body = parsed;
  if (body.id !== "task-evidence-support")
    return { ok: false, reason: "invalid-result" };
  if (body.source !== "model")
    return { ok: false, reason: body.source === "fallback" ? "fallback-result" : "invalid-result" };
  if (body.reason !== "accepted")
    return { ok: false, reason: "fallback-result" };
  const confidence = body.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence))
    return { ok: false, reason: "invalid-result" };
  if (confidence < descriptor.minConfidence)
    return { ok: false, reason: "low-confidence" };
  const value = typeof body.value === "string" ? body.value : typeof body.label === "string" ? body.label : undefined;
  if (value !== "supports" && value !== "contradicts" && value !== "insufficient") {
    return { ok: false, reason: "invalid-result" };
  }
  const invocationId = typeof body.invocationId === "string" ? body.invocationId.trim() : "";
  const evidenceDigest = normalizeEvidenceDigest(body.evidenceDigest);
  if (invocationId.length === 0 || evidenceDigest === null)
    return { ok: false, reason: "missing-provenance" };
  return { ok: true, binding: { value, confidence, invocationId, evidenceDigest } };
}
var SECRET_LIKE_RE = /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/g;
function redactEvidenceText(text) {
  const redacted = text.replace(SECRET_LIKE_RE, "[REDACTED]").replace(/\0/g, " ");
  if (Buffer.byteLength(redacted, "utf-8") <= MAX_EVIDENCE_BYTES)
    return redacted;
  let end = Math.min(redacted.length, MAX_EVIDENCE_BYTES);
  while (end > 0 && Buffer.byteLength(redacted.slice(0, end), "utf-8") > MAX_EVIDENCE_BYTES)
    end -= 1;
  return redacted.slice(0, end);
}
var BLOCKING_KINDS = new Set(["external", "test", "completion", "tool"]);
function isBlockingClaim(kind) {
  return BLOCKING_KINDS.has(kind);
}
function isTaskCriterionClaim(text) {
  return /\btask\s+\d{3,4}\b[^.\n]{0,80}?\b(?:satisf(?:y|ies)|meets?|covers?|passes?)\b[^.\n]{0,40}\b(?:requirements?|criteria|criterion|R\d+)\b/i.test(text);
}
function isSpurStatusVerdict(verdict) {
  return verdict.method === "spur-status";
}
function setCapabilityGap(metrics, reason) {
  metrics.capabilityGap = reason;
}
function addSkip(metrics, capability, reason) {
  if (metrics.capabilitySkips.some((skip) => skip.capability === capability && skip.reason === reason))
    return;
  metrics.capabilitySkips.push({ capability, reason });
}
async function callSpur(ctx, args) {
  ctx.metrics.childCalls += 1;
  return runChild(ctx.executable, args, { env: ctx.env, deadline: ctx.deadline, monotonic: ctx.monotonic });
}
async function probeLeafHelp(ctx, helpArgs, requiredTokens) {
  const outcome = await callSpur(ctx, helpArgs);
  if (outcome.status !== "ok" || outcome.exitCode !== 0)
    return false;
  const text = `${outcome.stdout}
${outcome.stderr}`;
  if (!/(?:^|\n)\s*Usage:\s*\S+/i.test(text))
    return false;
  return requiredTokens.every((token) => text.includes(token));
}
function bindStatusResult(plan, stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { invalid: true };
  }
  if (plan.kind === "task-show" || plan.kind === "feature-show") {
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return { invalid: true };
    const body = parsed;
    const observed = typeof body.status === "string" ? body.status.toLowerCase() : undefined;
    if (observed === undefined)
      return { invalid: true };
    if (plan.kind === "task-show") {
      if (body.wbs !== plan.id)
        return { invalid: true };
    } else if (body.id !== plan.id) {
      return { invalid: true };
    }
    return { matched: observed === plan.expected };
  }
  if (!Array.isArray(parsed) || parsed.length === 0)
    return { invalid: true };
  for (const row of parsed) {
    if (typeof row !== "object" || row === null)
      continue;
    const body = row;
    const id = plan.kind === "task-check" ? body.wbs : body.id;
    if (id !== plan.id)
      continue;
    if (typeof body.pass !== "boolean")
      return { invalid: true };
    return { matched: body.pass === plan.expectedPass };
  }
  return { invalid: true };
}
async function runVerifyEvidence(request, options = {}) {
  const mode = options.mode ?? "basic";
  const monotonic = options.monotonic ?? (() => performance.now());
  const wallClock = options.wallClock ?? (() => Date.now());
  const envSource = options.env ?? getEnvVars();
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const start = monotonic();
  const deadline = start + budgetMs;
  const scope = options.scope ?? { project: canonicalCwd() };
  const metrics = {
    childCalls: 0,
    spurQueries: 0,
    semanticCalls: 0,
    researchCalls: 0,
    elapsedMs: 0,
    budgetExhausted: false,
    tokens: { status: "unavailable", input: null, output: null },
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
      recordsTruncated: 0
    }
  };
  const classified = classifyClaims(request.responseText);
  const claims = classified.map((claim) => claim.text);
  const kinds = classified.map((claim) => claim.kind);
  const localDeadline = Math.min(deadline, start + LOCAL_WORK_MS);
  const evaluation = evaluateEvidence({ claims, records: [], cache: options.cache, monotonic, wallClock }, scope, localDeadline);
  metrics.local = evaluation.counters;
  const verdicts = evaluation.verdicts.map((verdict) => ({ ...verdict }));
  if (evaluation.counters.budgetExhausted)
    metrics.budgetExhausted = true;
  const finish = (exitCode) => {
    metrics.elapsedMs = Math.max(0, Math.round(monotonic() - start));
    return { result: { schemaVersion: VERIFY_EVIDENCE_SCHEMA_VERSION, mode, verdicts, metrics }, exitCode };
  };
  const blockingVerdictIndexes = () => {
    const indexes = [];
    for (let i = 0;i < claims.length; i++) {
      const kind = kinds[i];
      if (kind === undefined || !isBlockingClaim(kind))
        continue;
      const verdict = verdicts[i];
      if (!verdict || verdict.value === "supported")
        continue;
      indexes.push(i);
    }
    return indexes;
  };
  if (mode === "off" || mode === "basic" || mode === "shadow") {
    const v1 = verifyAntiHallucinationProtocol2(request.responseText);
    if (mode === "off")
      return finish(0);
    return finish(v1.ok ? 0 : 1);
  }
  let unresolved = blockingVerdictIndexes();
  let exe;
  const resolveExe = () => {
    if (exe === undefined)
      exe = findExecutable("spur", envSource);
    return exe;
  };
  if (unresolved.length > 0) {
    const firstIndex = unresolved[0];
    const firstClaim = claims[firstIndex ?? -1] ?? "";
    const plan = planStatusQuery(firstClaim, request);
    if (plan) {
      const executable = resolveExe();
      if (!executable) {
        addSkip(metrics, "spur-status", "spur-missing");
        setCapabilityGap(metrics, "spur-missing");
      } else {
        const ctx = { executable, env: buildChildEnv(envSource), deadline, monotonic, metrics };
        const commands = queryCommandFor(plan);
        const helpOk = await probeLeafHelp(ctx, commands.help, ["--json"]);
        if (!helpOk) {
          if (monotonic() > deadline)
            metrics.budgetExhausted = true;
          addSkip(metrics, "spur-status", monotonic() > deadline ? "timeout" : "spur-incompatible");
          setCapabilityGap(metrics, monotonic() > deadline ? "timeout" : "spur-incompatible");
        } else {
          metrics.spurQueries += 1;
          const outcome = await callSpur(ctx, commands.run);
          if (outcome.status !== "ok" || outcome.exitCode !== 0) {
            const reason = outcome.status === "timeout" ? "timeout" : outcome.status === "overflow" ? "output-overflow" : outcome.status === "cleanup-error" ? "cleanup-unavailable" : "spur-incompatible";
            if (outcome.status === "timeout")
              metrics.budgetExhausted = true;
            addSkip(metrics, "spur-status", reason);
            setCapabilityGap(metrics, reason);
          } else {
            const bound = bindStatusResult(plan, outcome.stdout);
            if ("invalid" in bound) {
              addSkip(metrics, "spur-status", "spur-incompatible");
              setCapabilityGap(metrics, "spur-incompatible");
            } else if (firstIndex !== undefined) {
              verdicts[firstIndex] = {
                claimId: verdicts[firstIndex]?.claimId ?? "",
                value: bound.matched ? "supported" : "contradicted",
                reason: bound.matched ? "supported-exact" : "contradicted-exact",
                evidenceIds: [`spur:${plan.kind}:${plan.id}`],
                method: "spur-status"
              };
            }
          }
        }
      }
    }
  }
  unresolved = blockingVerdictIndexes().filter((index) => !isSpurStatusVerdict(verdicts[index] ?? {}));
  if (unresolved.length > 0 && isTaskCriterionClaim(claims[unresolved[0] ?? -1] ?? "")) {
    const executable = resolveExe();
    const firstIndex = unresolved[0];
    const firstClaim = claims[firstIndex ?? -1] ?? "";
    const wbsMatch = /\btask\s+(\d{4})\b/i.exec(firstClaim);
    const wbs = request.taskWbs ?? wbsMatch?.[1];
    if (!executable) {
      addSkip(metrics, "spur-decision", "spur-missing");
      setCapabilityGap(metrics, "spur-missing");
    } else if (wbs === undefined) {
      addSkip(metrics, "spur-decision", "no-exact-criterion");
    } else {
      const ctx = { executable, env: buildChildEnv(envSource), deadline, monotonic, metrics };
      const helpTokens = ["--param", "--evidence", "--maker", "--json"];
      const runHelpOk = await probeLeafHelp(ctx, ["--no-logo", "decision", "run", "--help"], helpTokens);
      const showHelpOk = await probeLeafHelp(ctx, ["--no-logo", "decision", "show", "--help"], ["--json"]);
      if (!runHelpOk || !showHelpOk) {
        if (monotonic() > deadline)
          metrics.budgetExhausted = true;
        const reason = monotonic() > deadline ? "timeout" : "spur-incompatible";
        addSkip(metrics, "spur-decision", reason);
        setCapabilityGap(metrics, reason);
      } else {
        const descriptorOutcome = await callSpur(ctx, [
          "--no-logo",
          "decision",
          "show",
          "task-evidence-support",
          "--json"
        ]);
        const descriptor = descriptorOutcome.status === "ok" && descriptorOutcome.exitCode === 0 ? parseDecisionDescriptor(descriptorOutcome.stdout) : null;
        if (descriptor === null) {
          const reason = descriptorOutcome.status === "timeout" ? "timeout" : descriptorOutcome.status === "overflow" ? "output-overflow" : descriptorOutcome.status === "cleanup-error" ? "cleanup-unavailable" : "spur-incompatible";
          if (descriptorOutcome.status === "timeout")
            metrics.budgetExhausted = true;
          addSkip(metrics, "spur-decision", reason);
          setCapabilityGap(metrics, reason);
        } else if (descriptor.maker === undefined || !/^[A-Za-z0-9._-]+$/.test(descriptor.maker)) {
          addSkip(metrics, "spur-decision", "maker-unproven");
          setCapabilityGap(metrics, "maker-unproven");
        } else if (descriptor.bounds === null || descriptor.bounds.maxInputTokens <= 0 || descriptor.bounds.maxOutputTokens <= 0) {
          addSkip(metrics, "spur-decision", "max-tokens-unproven");
          setCapabilityGap(metrics, "max-tokens-unproven");
        } else if (!descriptor.bounds.readOnly) {
          addSkip(metrics, "spur-decision", "read-only-unproven");
          setCapabilityGap(metrics, "read-only-unproven");
        } else {
          const evidenceText = redactEvidenceText(`${firstClaim}
${request.responseText}`);
          let tempDir;
          try {
            tempDir = mkdtempSync(join(tmpdir(), "superskill-ah-evidence-"));
            chmodSync(tempDir, 448);
            const evidencePath = join(tempDir, "evidence.txt");
            writeFileSync(evidencePath, evidenceText, { mode: 384 });
            chmodSync(evidencePath, 384);
            metrics.semanticCalls += 1;
            const outcome = await callSpur(ctx, [
              "--no-logo",
              "decision",
              "run",
              "task-evidence-support",
              "--param",
              `wbs=${wbs}`,
              "--evidence",
              evidencePath,
              "--maker",
              descriptor.maker,
              "--json"
            ]);
            if (outcome.status !== "ok" || outcome.exitCode !== 0) {
              const reason = outcome.status === "timeout" ? "timeout" : outcome.status === "overflow" ? "output-overflow" : outcome.status === "cleanup-error" ? "cleanup-unavailable" : "spur-incompatible";
              if (outcome.status === "timeout")
                metrics.budgetExhausted = true;
              addSkip(metrics, "spur-decision", reason);
              setCapabilityGap(metrics, reason);
            } else {
              const bound = bindDecisionResult(outcome.stdout, descriptor);
              if (!bound.ok) {
                addSkip(metrics, "spur-decision", bound.reason);
                setCapabilityGap(metrics, bound.reason);
              } else if (firstIndex !== undefined) {
                const verdictValue = bound.binding.value === "supports" ? "supported" : bound.binding.value === "contradicts" ? "contradicted" : "insufficient";
                verdicts[firstIndex] = {
                  claimId: verdicts[firstIndex]?.claimId ?? "",
                  value: verdictValue,
                  reason: verdictValue === "supported" ? "supported-exact" : verdictValue === "contradicted" ? "contradicted-exact" : "missing-proof",
                  evidenceIds: [`spur:decision:${bound.binding.evidenceDigest.slice(0, 19)}`],
                  method: "spur-decision"
                };
              }
            }
          } finally {
            if (tempDir !== undefined)
              rmSync(tempDir, { recursive: true, force: true });
          }
        }
      }
    }
    if (mode === "strict") {
      metrics.researchCalls = 0;
      addSkip(metrics, "agent-research", "read-only-unproven");
    }
  }
  if (monotonic() > deadline) {
    metrics.budgetExhausted = true;
    for (const index of blockingVerdictIndexes()) {
      const verdict = verdicts[index];
      if (!verdict || verdict.value === "supported")
        continue;
      verdicts[index] = {
        ...verdict,
        value: "insufficient",
        reason: "budget",
        evidenceIds: [],
        method: "none"
      };
    }
  }
  const blocked = blockingVerdictIndexes().some((index) => verdicts[index]?.value !== "supported");
  return finish(blocked ? 1 : 0);
}
function canonicalCwd() {
  try {
    return realpathSync3(process.cwd());
  } catch {
    return process.cwd();
  }
}

// plugins/cc/scripts/anti-hallucination/validate_response.ts
function validateResponseText(text, mode = resolveAhMode(getEnvVar2(AH_MODE_ENV))) {
  if (!text || text.trim().length === 0) {
    return { ok: true, reason: "No response text provided" };
  }
  return evaluateResponse(text, mode);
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
async function main(argv = process.argv.slice(2), readRequest) {
  if (argv.includes("--verify-evidence")) {
    const rawMode = getEnvVar2(AH_MODE_ENV);
    const mode = resolveAhMode(rawMode);
    const diagnostic = ahModeDiagnostic(rawMode);
    if (diagnostic)
      logger2.error(diagnostic);
    const rawRequest = await (readRequest ?? readStdinText)() ?? "";
    const parsed = parseVerifyEvidenceRequest(rawRequest);
    if (!parsed.ok) {
      logger2.log(JSON.stringify(parsed.error));
      return 1;
    }
    const outcome = await runVerifyEvidence(parsed.request, { mode });
    logger2.log(JSON.stringify(outcome.result));
    return outcome.exitCode;
  }
  const rawMode = getEnvVar2(AH_MODE_ENV);
  const mode = resolveAhMode(rawMode);
  const responseText = getEnvVar2("RESPONSE_TEXT") ?? await readStdinText();
  const result = validateResponseText(responseText, mode);
  const diagnostic = ahModeDiagnostic(rawMode);
  if (diagnostic)
    logger2.error(diagnostic);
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
