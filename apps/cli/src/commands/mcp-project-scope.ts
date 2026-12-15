import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { getEnvVar, pathIsOrUnder } from '@gobing-ai/superskill-core';

/** Environment variable holding the operator-permitted MCP project roots as a JSON string array. */
export const MCP_PROJECT_ROOTS_ENV = 'SUPERSKILL_MCP_PROJECT_ROOTS';

/** Canonical scope for one MCP skill request (ADR-043). */
export interface McpSkillScope {
    /** Canonical operator-permitted project root. */
    root: string;
    /** Canonical `SKILL.md` path inside the root. */
    skillPath: string;
    /** `SKILL.md` path relative to the root, POSIX separators. */
    relativePath: string;
}

/** Build an error that `runOperation` maps to exit 1 (usage/scope rejection). */
function scopeError(message: string): Error {
    return Object.assign(new Error(message), { code: 1 });
}

/** Parse and canonicalize the operator's permitted project roots; reject anything malformed. */
function permittedRoots(): string[] {
    const raw = getEnvVar(MCP_PROJECT_ROOTS_ENV);
    if (raw === undefined || raw.trim() === '') {
        throw scopeError(`${MCP_PROJECT_ROOTS_ENV} is not configured`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw scopeError(`${MCP_PROJECT_ROOTS_ENV} must be a JSON array of absolute paths`);
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
        throw scopeError(`${MCP_PROJECT_ROOTS_ENV} must be a non-empty JSON array of absolute paths`);
    }
    return parsed.map((entry) => {
        if (typeof entry !== 'string' || entry.trim() === '' || !isAbsolute(entry)) {
            throw scopeError(`${MCP_PROJECT_ROOTS_ENV} entries must be absolute path strings`);
        }
        return existsSync(entry) ? realpathSync(entry) : resolve(entry);
    });
}

/**
 * Resolve and authorize an MCP skill request against the operator's permitted project roots.
 *
 * Requires an absolute `projectRoot` matching the canonical allowlist and an absolute `path`
 * resolving to a regular `SKILL.md` file inside that root (symlinks are canonicalized first, so
 * in-root aliases pass and escaping symlinks fail). Rejects relative paths and malformed
 * configuration before any source read or store access.
 *
 * @param projectRoot  Absolute project root supplied by the caller.
 * @param path         Absolute skill directory or `SKILL.md` path inside the project.
 * @returns            Canonical root, skill path and root-relative path.
 */
export function resolveMcpSkillScope(projectRoot: string | undefined, path: string | undefined): McpSkillScope {
    if (!projectRoot || !path) {
        throw scopeError('projectRoot and path are required');
    }
    if (!isAbsolute(projectRoot)) {
        throw scopeError(`projectRoot must be absolute: ${projectRoot}`);
    }
    if (!isAbsolute(path)) {
        throw scopeError(`path must be absolute: ${path}`);
    }
    const allowed = permittedRoots();
    if (!existsSync(projectRoot)) {
        throw scopeError(`projectRoot not found: ${projectRoot}`);
    }
    const root = realpathSync(projectRoot);
    if (!statSync(root).isDirectory()) {
        throw scopeError(`projectRoot must be a directory: ${projectRoot}`);
    }
    if (!allowed.includes(root)) {
        throw scopeError(`projectRoot is not permitted: ${projectRoot}`);
    }
    if (!existsSync(path)) {
        throw scopeError(`File not found: ${path}`);
    }
    const canonicalPath = realpathSync(path);
    let skillPath: string;
    if (statSync(canonicalPath).isDirectory()) {
        const candidate = join(canonicalPath, 'SKILL.md');
        if (!existsSync(candidate)) {
            throw scopeError(`SKILL.md not found in ${path}`);
        }
        skillPath = realpathSync(candidate);
    } else {
        skillPath = canonicalPath;
    }
    if (!statSync(skillPath).isFile() || basename(skillPath) !== 'SKILL.md') {
        throw scopeError(`path must resolve to a regular SKILL.md file: ${path}`);
    }
    if (!pathIsOrUnder(root, skillPath)) {
        throw scopeError(`path escapes project root: ${path}`);
    }
    return {
        root,
        skillPath,
        relativePath: relative(root, skillPath).split(sep).join('/'),
    };
}
