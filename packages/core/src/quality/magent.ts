import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    clamp,
    duplicationRatio,
    extractBody,
    findEnforceableClaims,
    noOpDensity,
    parseErrorNote,
    parseFrontmatterSafe,
    scoreLength,
} from './heuristics';
import { computeAggregate, DIMENSION_REGISTRY, type DimensionScore, type QualityReport } from './types';

// Governance section patterns for main-agent configs (frontmatter-optional).
// `keywords` match a markdown link's text or resolved target basename (disclosure-aware
// completeness): an area counts when either its heading regex hits or a link-resolving
// doc matches its keywords. `label` is the area identity (no parallel enum).
const MAGENT_SECTIONS: { re: RegExp; label: string; keywords: string[] }[] = [
    { re: /^## .*[Pp]roject|^## .*[Ss]tack/m, label: 'project', keywords: ['project', 'stack'] },
    { re: /^## .*[Cc]ommand|^## .*[Tt]ool|^## .*[Hh]arness/m, label: 'commands', keywords: ['command', 'tool'] },
    {
        re: /^## .*[Vv]erif|^## .*[Tt]est|^## .*[Gg]ate|^## .*[Ee]vidence|^## .*[Cc]laim/m,
        label: 'verification',
        keywords: ['verification', 'verify', 'test', 'gate'],
    },
    {
        re: /^## .*[Cc]onvention|^## .*[Ss]tyle|^## .*[Bb]oundar/m,
        label: 'conventions',
        keywords: ['convention', 'style', 'boundary'],
    },
    {
        re: /^## .*[Ss]afety|^## .*[Ss]ecurity|^## .*[Cc]ritical|^## .*[Aa]pproval|^## .*[Pp]ermission/m,
        label: 'safety',
        keywords: ['safety', 'security', 'critical'],
    },
    {
        re: /^## .*[Dd]oc|^## .*[Rr]eference|^## .*[Rr]outing/m,
        label: 'docs',
        keywords: ['doc', 'reference', 'routing'],
    },
];

/** True when `target` resolves to an existing file under `basePath`. Absent basePath → never (R4). */
function resolvesOnDisk(basePath: string | undefined, target: string): boolean {
    if (basePath === undefined) return false;
    try {
        return existsSync(resolve(basePath, target));
    } catch {
        return false;
    }
}

/** True when a markdown link in body matches the area's keywords and its target resolves on disk. */
function linkMatchesArea(body: string, keywords: string[], basePath: string): boolean {
    const linkRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
    for (const m of body.matchAll(linkRe)) {
        const text = m[1] ?? '';
        const target = m[2] ?? '';
        if (/^(https?:|mailto:)/i.test(target) || target.startsWith('#')) continue; // relative targets only
        const pathPart = target.split('#')[0] ?? '';
        if (!resolvesOnDisk(basePath, pathPart)) continue;
        const basename = pathPart.split('/').pop() ?? pathPart;
        const hay = `${text} ${basename}`.toLowerCase();
        if (keywords.some((kw) => hay.includes(kw.toLowerCase()))) return true;
    }
    return false;
}

/** Count governance sections found in body; link-resolved areas count when basePath is given. */
function scoreCompleteness(body: string, basePath?: string): DimensionScore {
    // A heading with nothing under it covers nothing.
    const filled = body.replace(/^## .*\n(?=\s*(?:## |$(?![\s\S])))/gm, '');
    let found = 0;
    const missing: string[] = [];
    for (const { re, label, keywords } of MAGENT_SECTIONS) {
        if (re.test(filled)) {
            found++;
            continue; // heading match short-circuits; never double-count an area
        }
        if (basePath !== undefined && linkMatchesArea(body, keywords, basePath)) found++;
        else missing.push(label);
    }
    const score = clamp(found / MAGENT_SECTIONS.length);
    const findings = found < MAGENT_SECTIONS.length / 2 ? ['Config is missing key governance sections'] : undefined;
    const recs =
        found < MAGENT_SECTIONS.length
            ? [
                  `Not covered: ${missing.join(', ')}. Add one only if it applies; a global persona needs no project or docs section.`,
              ]
            : undefined;
    return {
        score,
        note: `${found}/${MAGENT_SECTIONS.length} governance sections present`,
        findings,
        recommendations: recs,
    };
}

/** Host names as written in prose; case-sensitive where the name is also an ordinary word. */
const HOSTS: [prose: RegExp, declared: RegExp][] = [
    [/claude.code/i, /claude/i],
    [/\bcodex\b/i, /codex/i],
    [/\bgemini\b/i, /gemini/i],
    [/\bCursor\b/, /cursor/i],
    [/\bwindsurf\b/i, /windsurf/i],
    [/\bopencode\b/i, /opencode/i],
    [/\bopenclaw\b/i, /openclaw/i],
    [/\bantigravity\b/i, /antigravity/i],
    [/\bPi\b/, /^pi$/i],
];

/** Compare declared platforms with the hosts the prose names. The number of names earns nothing. */
function scorePlatformCoverage(data: Record<string, unknown>, body: string): DimensionScore {
    const raw = data.platforms;
    const declared = (Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',') : [])
        .map((s) => s.trim())
        .filter(Boolean);
    if (declared.length === 0) return { score: 1, note: 'No platform claim to check' };

    const named = HOSTS.filter(([prose]) => prose.test(body));
    const undeclared = named.filter(([, id]) => !declared.some((d) => id.test(d)));
    if (undeclared.length === 0) return { score: 1, note: `${declared.length} platforms declared, none contradicted` };
    return {
        score: clamp(1 - undeclared.length / named.length),
        note: `${undeclared.length} of ${named.length} named hosts not declared`,
        findings: undeclared.map(([prose]) => `Rules name an undeclared host: ${body.match(prose)?.[0]}`),
        recommendations: ['Declare the host in frontmatter platforms:, or remove the rules written for it'],
    };
}

/**
 * Full score up to 8000 chars (short is never a defect), reduced by no-op density and
 * in full proportion to within-body n-gram duplication (R2). A magent config (AGENTS.md/CLAUDE.md) has no
 * separate description field — it's read wholesale rather than dispatch-selected — so
 * only the body-quality proxies apply here, not the description-budget check.
 */
function scoreConciseness(body: string): DimensionScore {
    const lengthScore = scoreLength(body, 1, 8000);
    const noOp = noOpDensity(body);
    const bodyDup = duplicationRatio(body, undefined, 12);
    const claims = findEnforceableClaims(body);
    // Each restated tool rule costs 5%, capped at 30%: always-on prose that a check could enforce.
    const claimPenalty = Math.min(0.3, claims.length * 0.05);
    const score = clamp(lengthScore * (1 - noOp) * (1 - bodyDup) * (1 - claimPenalty));

    const findings: string[] = [];
    const recs: string[] = [];
    if (noOp > 0.2) {
        findings.push('Body contains default-behavior phrases that do not change model behavior (no-op candidates).');
        recs.push('Delete no-op instructions rather than trimming them — they add no signal.');
    }
    if (bodyDup > 0.15) {
        findings.push('Body repeats the same phrasing (n-gram duplication) in multiple places.');
        recs.push('Collapse duplicated phrasing into one authoritative section; cite it elsewhere.');
    }
    if (claims.length > 0) {
        for (const c of claims) findings.push(`L${c.line} enforceable_as=${c.enforceable_as}: ${c.text}`);
        recs.push(
            'Move each enforceable_as line into the named check (lint config, type setting, git hook/spur rule), verify the check fails on a violation, then delete the prose.',
        );
    }

    return {
        score,
        note: `Body length: ${body.length} chars`,
        findings: findings.length > 0 ? findings : undefined,
        recommendations: recs.length > 0 ? recs : undefined,
    };
}

/** Split prose into sentences, joining hard-wrapped lines and dropping bullets and markup. */
function sentences(body: string): string[] {
    return body
        .replace(/\n(?!\s*(?:\n|[-*#|]|\d+\.))/g, ' ')
        .split(/\n|[.;!?](?=\s|$)/)
        .map((s) =>
            s
                .replace(/^\s*(?:[-*]|\d+\.)\s+/, '')
                .replace(/[`*_]|\[CRITICAL\]/g, '')
                .trim(),
        )
        .filter(Boolean);
}

/**
 * Consistency: the same instruction given with opposite polarity ("Never X" / "Always X" / "X").
 * ponytail: exact-remainder match only; paraphrased conflicts and register drift need the rubric Scorer.
 */
function scoreToneConsistency(body: string): DimensionScore {
    if (!body.trim()) return { score: 0, note: 'Empty body' };
    const NEGATIVE = /^(?:never|do not|don't|must not|avoid)\s+/i;
    const required = new Set<string>();
    const forbidden = new Set<string>();
    for (const s of sentences(body)) {
        const text = s.replace(/^you\s+/i, '');
        const rest = text
            .replace(NEGATIVE, '')
            .replace(/^(?:always|must)\s+/i, '')
            .toLowerCase();
        (NEGATIVE.test(text) ? forbidden : required).add(rest.replace(/\s+/g, ' '));
    }
    const conflicts = [...forbidden].filter((r) => required.has(r));
    if (conflicts.length === 0) return { score: 1, note: 'No directly contradictory instructions' };
    return {
        score: clamp(1 - conflicts.length * 0.5),
        note: `${conflicts.length} contradictory instructions`,
        findings: conflicts.map((c) => `Both required and forbidden: ${c}`),
        recommendations: ['Keep one of each contradictory pair, or state the condition that separates them'],
    };
}

const RISKS: RegExp[] = [
    /force.?push|push --force|reset --hard|rm -rf|destructive|branch deletion/i,
    /deploy|publish|production|migration/i,
    /secret|credential|api key|\.env\b/i,
    /--no-verify|bypass|(?:weaken|skip|suppress)\b.*\bcheck/i,
    /untrusted|grant permission|grant authority/i,
];
const GUARD =
    /\b(?:never|do not|don't|must not|cannot|approval|authoriz|confirm|ask before|require|block|untrusted|validate before)/i;
const BLANKET =
    /(?:never|do not|don't) ask (?:for|before)(?!.*\bunless\b)|\bno (?:approval|confirmation|permission) (?:is )?(?:needed|required)|always (?:use|pass|run with) --(?:force|no-verify)/i;

/**
 * Safety: risky actions that are actually guarded, by their own sentence or the section heading.
 * Three guarded kinds of risk give full marks; emphasis markers and bare vocabulary give none.
 */
function scoreSafety(body: string): DimensionScore {
    const guarded = new Set<RegExp>();
    const blanket: string[] = [];
    let headingGuards = false;
    for (const s of sentences(body)) {
        if (s.startsWith('#')) {
            headingGuards = GUARD.test(s);
            continue;
        }
        if (BLANKET.test(s)) blanket.push(s);
        else if (headingGuards || GUARD.test(s)) for (const r of RISKS) if (r.test(s)) guarded.add(r);
    }
    const findings = blanket.map((s) => `Blanket permission: ${s}`);
    if (guarded.size < 3) findings.push('Few risky actions are guarded');
    return {
        score: clamp(guarded.size / 3) * (blanket.length > 0 ? 0.5 : 1),
        note: `${guarded.size}/${RISKS.length} kinds of risk guarded`,
        findings: findings.length > 0 ? findings : undefined,
        recommendations:
            findings.length > 0
                ? [
                      'Name each destructive, external or secret-handling action and its approval rule once; enforce it with permission settings or hooks where the platform supports it',
                  ]
                : undefined,
    };
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Evaluate magent content against 5 quality dimensions: completeness,
 * platform-coverage, conciseness, tone-consistency, and safety.
 *
 * @param content  Markdown content string with YAML frontmatter.
 * @param target   Identifier for the content being evaluated.
 * @param basePath Optional directory for resolving markdown links against disk
 *                 (disclosure-aware completeness). Absent → byte-identical to
 *                 the pre-basePath behavior (R4).
 * @returns        QualityReport with per-dimension scores and aggregate.
 */
export function evaluateMagent(content: string, target: string, basePath?: string): QualityReport {
    const body = extractBody(content);
    // Distinguish "no frontmatter" (valid for magents — AGENTS.md/CLAUDE.md are plain markdown)
    // from "malformed frontmatter" (starts with --- but parse fails — real error)
    const hasFrontmatter = content.startsWith('---\n') || content.startsWith('---\r\n');
    const fmResult = hasFrontmatter ? parseFrontmatterSafe(content) : undefined;
    const data = fmResult ?? {};
    const fmNote = hasFrontmatter && fmResult === null ? parseErrorNote(content, 'Frontmatter parse error') : null;

    const dimensions: Record<string, DimensionScore> = {
        completeness: scoreCompleteness(body, basePath),
        'platform-coverage': scorePlatformCoverage(data, body),
        conciseness: scoreConciseness(body),
        'tone-consistency': scoreToneConsistency(body),
        safety: scoreSafety(body),
    };

    // Only attach frontmatter error note for real parse failures (starts with --- but parse fails)
    if (fmNote) {
        const firstKey = DIMENSION_REGISTRY.magent[0];
        if (firstKey && dimensions[firstKey]) {
            dimensions[firstKey] = { ...dimensions[firstKey], note: fmNote };
        }
    }

    return {
        type: 'magent',
        target,
        content: '',
        aggregate: computeAggregate(dimensions),
        dimensions,
    };
}
