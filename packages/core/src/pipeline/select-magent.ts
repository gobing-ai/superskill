import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Target } from '../targets';
import { rewriteSkillReferences } from './rewrite-references';

/**
 * Per-target candidate filename priority for main-agent manifests. Most
 * specific first: `<base>.<target>.md` wins over a generic `<base>.md`. Claude
 * additionally accepts the historical `CLAUDE.md` / `CLAUDE.claude.md` names.
 *
 * Bases (`AGENTS`, `CLAUDE`) are tried in order — `AGENTS.md` is the
 * cross-platform default; `CLAUDE.md` is the Claude-specific fallback.
 */
const TARGET_CANDIDATES: Record<Target, ReadonlyArray<readonly [base: string, suffix: string]>> = {
    claude: [
        ['AGENTS', '.claude.md'],
        ['CLAUDE', '.claude.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.md'],
    ],
    codex: [
        ['AGENTS', '.codex.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.codex.md'],
        ['CLAUDE', '.md'],
    ],
    pi: [
        ['AGENTS', '.pi.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.pi.md'],
        ['CLAUDE', '.md'],
    ],
    omp: [
        ['AGENTS', '.omp.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.omp.md'],
        ['CLAUDE', '.md'],
    ],
    opencode: [
        ['AGENTS', '.opencode.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.opencode.md'],
        ['CLAUDE', '.md'],
    ],
    'antigravity-cli': [
        ['AGENTS', '.antigravity-cli.md'],
        ['AGENTS', '.antigravity.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.antigravity-cli.md'],
        ['CLAUDE', '.md'],
    ],
    'antigravity-ide': [
        ['AGENTS', '.antigravity-ide.md'],
        ['AGENTS', '.antigravity.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.antigravity-ide.md'],
        ['CLAUDE', '.md'],
    ],
    hermes: [
        ['AGENTS', '.hermes.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.hermes.md'],
        ['CLAUDE', '.md'],
    ],
    grok: [
        ['AGENTS', '.grok.md'],
        ['AGENTS', '.md'],
        ['CLAUDE', '.grok.md'],
        ['CLAUDE', '.md'],
    ],
};

/**
 * Multi-file modular magent layers, concatenated in this order at install time
 * (modular multi-file magent contract). Session memory is not a magent layer —
 * use spur indexed context (`.spur/context/`) or the host agent’s own memory.
 * Plugin rules live under `plugins/<plugin>/rules/`, not in the magent tree.
 */
export const MAGENT_LAYER_FILES = ['IDENTITY.md', 'SOUL.md', 'AGENTS.md', 'USER.md'] as const;

/**
 * Legacy override-directory aliases (`overrides/codexcli/`, `overrides/geminicli/`, …).
 * Tried after the canonical target id so new trees can use `overrides/codex/`
 * while older trees still work.
 */
const OVERRIDE_DIR_ALIASES: Record<Target, readonly string[]> = {
    claude: ['claude', 'claude-code'],
    codex: ['codex', 'codexcli'],
    pi: ['pi'],
    omp: ['omp'],
    opencode: ['opencode'],
    'antigravity-cli': ['antigravity-cli', 'antigravity', 'geminicli'],
    'antigravity-ide': ['antigravity-ide', 'antigravity'],
    hermes: ['hermes'],
    grok: ['grok'],
};

/**
 * Select the best-matching magent manifest file for `target` from a staged
 * magent directory. Returns the absolute path to the selected file, or `null`
 * when no candidate exists — callers MUST handle the null (skip emission,
 * log in verbose mode) rather than fabricating one.
 *
 * Resolution order is most-specific-first per {@link TARGET_CANDIDATES}. The
 * function is pure (only `existsSync` reads) and side-effect free — no content
 * rewriting happens here.
 *
 * Prefer {@link assembleMagentContent} when the tree may be multi-file
 * (IDENTITY/SOUL/AGENTS/USER + overrides/); this function only picks a single
 * top-level variant file.
 */
export function selectMagentVariant(sourceDir: string, target: Target): string | null {
    const candidates = TARGET_CANDIDATES[target];
    for (const [base, suffix] of candidates) {
        const candidate = join(sourceDir, `${base}${suffix}`);
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

/**
 * True when `sourceDir` is a multi-file modular magent (has at least one of
 * IDENTITY/SOUL/USER alongside or instead of a lone AGENTS.md). Multi-file
 * trees are assembled via {@link assembleMagentContent}.
 */
export function isMultiFileMagent(sourceDir: string): boolean {
    return (
        existsSync(join(sourceDir, 'IDENTITY.md')) ||
        existsSync(join(sourceDir, 'SOUL.md')) ||
        existsSync(join(sourceDir, 'USER.md'))
    );
}

/**
 * Resolve one layer file for `target`: prefer `overrides/<alias>/<file>`, then
 * (for AGENTS.md only) the single-file target variant (`AGENTS.codex.md`, …),
 * then the base layer file. Returns absolute path or null.
 */
export function resolveMagentLayerFile(
    sourceDir: string,
    target: Target,
    layerFile: (typeof MAGENT_LAYER_FILES)[number],
): string | null {
    for (const alias of OVERRIDE_DIR_ALIASES[target]) {
        const override = join(sourceDir, 'overrides', alias, layerFile);
        if (existsSync(override)) return override;
    }
    // Per-target single-file variants only apply to the AGENTS layer (and CLAUDE
    // legacy names via selectMagentVariant when assembling a non-layered tree).
    if (layerFile === 'AGENTS.md') {
        const variant = selectMagentVariant(sourceDir, target);
        // selectMagentVariant also returns base AGENTS.md — only treat as layer
        // override when it is *not* the plain base path (i.e. a more specific hit).
        if (variant && variant !== join(sourceDir, 'AGENTS.md') && variant !== join(sourceDir, 'CLAUDE.md')) {
            return variant;
        }
    }
    const base = join(sourceDir, layerFile);
    return existsSync(base) ? base : null;
}

/** Result of assembling a magent for one target (content + provenance paths). */
export interface MagentAssembly {
    /** Concatenated (or single-file) body ready for {@link adaptMagentForTarget}. */
    content: string;
    /** Absolute paths of the layer/variant files that contributed, in order. */
    sources: string[];
}

/**
 * Assemble installable main-agent content for `target` from a magent source dir.
 *
 * - **Multi-file** (`IDENTITY`/`SOUL`/`USER` present): concatenate layers in
 *   {@link MAGENT_LAYER_FILES} order, each layer resolved via
 *   {@link resolveMagentLayerFile} (overrides win). Blank-line separators.
 * - **Single-file**: read the path from {@link selectMagentVariant}, or null.
 *
 * Callers still apply {@link adaptMagentForTarget} for shimming.
 */
export function assembleMagentContent(sourceDir: string, target: Target): MagentAssembly | null {
    if (isMultiFileMagent(sourceDir)) {
        const parts: string[] = [];
        const sources: string[] = [];
        for (const layer of MAGENT_LAYER_FILES) {
            const path = resolveMagentLayerFile(sourceDir, target, layer);
            if (!path) continue;
            const body = readFileSync(path, 'utf-8').replace(/\s+$/, '');
            if (body.length > 0) {
                parts.push(body);
                sources.push(path);
            }
        }
        if (parts.length === 0) return null;
        return { content: `${parts.join('\n\n')}\n`, sources };
    }
    const single = selectMagentVariant(sourceDir, target);
    if (!single) return null;
    return { content: readFileSync(single, 'utf-8'), sources: [single] };
}

/**
 * Apply magent shimming: rewrite plugin-scoped references (`plugin:foo` →
 * `plugin-foo`) so installed magent content resolves identically to the
 * skills/commands/subagents path. Codex also strips bare `@file` import lines
 * that Claude Code understands but Codex does not (legacy magents.sh parity).
 */
export function adaptMagentForTarget(content: string, pluginName: string, target: Target): string {
    let out = rewriteSkillReferences(content, pluginName);
    if (target === 'codex') {
        // Drop lines that are only Claude-style @file imports (optional trailing comment).
        out = out.replace(/^\s*@[\w./-]+\s*(?:#.*)?$/gm, '');
        out = out.replace(/\n{3,}/g, '\n\n');
    }
    return out;
}

/**
 * Output filename for a shimmed magent on `target`. Claude Code reads
 * `CLAUDE.md`; every other project-scope host reads `AGENTS.md`. Hermes has no
 * global `AGENTS.md` slot: its per-user instruction file is `~/.hermes/SOUL.md`.
 */
export function magentOutputFilename(target: Target, scope: { global?: boolean } = {}): string {
    if (target === 'claude') return 'CLAUDE.md';
    if (target === 'hermes' && scope.global === true) return 'SOUL.md';
    return 'AGENTS.md';
}

/**
 * List rule markdown files in a directory (e.g. `plugins/<plugin>/rules/`).
 * Empty when the directory is missing or has no `.md` files.
 */
export function listRuleMarkdownFiles(rulesDir: string): string[] {
    if (!existsSync(rulesDir)) return [];
    return readdirSync(rulesDir)
        .filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md')
        .map((f) => join(rulesDir, f))
        .sort();
}

/**
 * Destination directory for modular rules for `target`, relative to the magent
 * dest root. Returns null when the target has no known auto-loading rules folder
 * in superskill's target set.
 *
 * Project scope (`global` omitted/false) is relative to the project root.
 * Global scope is relative to {@link magentGlobalDir} — that directory already
 * *is* the tool config root, so the relative dir is `rules/` and must not repeat
 * the project prefix (which used to emit `~/.claude/.claude/rules/`).
 *
 * | Target | Project | Global (under magentGlobalDir) |
 * | --- | --- | --- |
 * | claude | `.claude/rules/` | `rules/` → `~/.claude/rules/` |
 * | antigravity-cli | `.agents/rules/` | `rules/` under `~/.gemini/config` |
 * | antigravity-ide | `.agents/rules/` | `rules/` under `~/.gemini/config` |
 * | codex, pi, opencode, hermes, omp, grok | — | — |
 *
 * Claude user rules: https://code.claude.com/docs/en/claude-md
 * Antigravity global modular rules: https://antigravity.google/docs/rules/
 * Cursor (`.cursor/rules/*.mdc`) and Windsurf (`.windsurf/rules`) support
 * rules folders but are **not** superskill install targets today.
 */
export function magentRulesRelDir(target: Target, scope: { global?: boolean } = {}): string | null {
    const global = scope.global === true;
    switch (target) {
        case 'claude':
            return global ? 'rules' : join('.claude', 'rules');
        case 'antigravity-cli':
        case 'antigravity-ide':
            return global ? 'rules' : join('.agents', 'rules');
        default:
            return null;
    }
}

/**
 * Per-user config directory `target` loads global instructions from. Never the
 * home directory itself: Pi and OpenCode walk up from the cwd, so a file at
 * `~/AGENTS.md` is loaded a second time by hosts it was not written for (ADR-046).
 *
 * Project scope does not use this: every host discovers the project root.
 */
export function magentGlobalDir(target: Target, homeDir: string): string {
    switch (target) {
        case 'claude':
            return join(homeDir, '.claude');
        case 'codex':
            return join(homeDir, '.codex');
        case 'pi':
            return join(homeDir, '.pi', 'agent');
        case 'omp':
            return join(homeDir, '.omp', 'agent');
        case 'opencode':
            return join(homeDir, '.config', 'opencode');
        case 'antigravity-cli':
        case 'antigravity-ide':
            return join(homeDir, '.gemini', 'config');
        case 'hermes':
            return join(homeDir, '.hermes');
        case 'grok':
            return join(homeDir, '.grok');
    }
}
