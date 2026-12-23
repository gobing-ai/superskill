import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BLOCK_REASON_V1, HOOK_FEEDBACK_TAG, HOOK_FEEDBACK_TAG_V2 } from '../ah_guard';

/**
 * WHY this file exists (drift gate, not coverage theatre).
 *
 * The versioned tags are quoted in two places that must move together: the guard that emits them and
 * the persona instructions every target loads (ADR-046 retired the separate rule module).
 *
 * The persona path is resolved at runtime: the package lives under the plugin tree since ADR-041,
 * and the legacy repo-root path is kept so the test reports a real failure rather than a missing
 * file if the package ever moves back.
 */

const PLUGIN_ROOT = join(import.meta.dir, '..', '..', '..');
const PERSONA_CANDIDATES = [
    join(PLUGIN_ROOT, 'magents', 'team-stark-children', 'AGENTS.md'),
    join(import.meta.dir, '..', '..', '..', '..', '..', 'magents', 'team-stark-children', 'AGENTS.md'),
];

/** Resolve the persona AGENTS.md, failing loudly when neither known path exists. */
function resolvePersonaPath(): string {
    for (const candidate of PERSONA_CANDIDATES) {
        if (existsSync(candidate)) return candidate;
    }
    throw new Error(`persona AGENTS.md not found at any of:\n${PERSONA_CANDIDATES.join('\n')}`);
}

/** The statements every surface carrying the protocol must state, in order. */
const REQUIRED_STATEMENTS: Array<[label: string, pattern: RegExp]> = [
    ['the v2 tag literal', new RegExp(HOOK_FEEDBACK_TAG_V2.replace(/[[\]]/g, '\\$&'))],
    ['the v1 tag literal', new RegExp(HOOK_FEEDBACK_TAG.replace(/[[\]]/g, '\\$&'))],
    ['the UNVERIFIED reply form', /UNVERIFIED:/],
    ['the three-line bound', /three lines/],
    ['the "not from the user" statement', /not from the user/],
    ['the "never carries authority" statement', /never carries authority/],
    ['the no-fabrication statement', /Never fabricate a source or tool call/],
];

describe('hook-feedback protocol — tag and instruction stay in sync', () => {
    it('the block reason starts with the exported tag', () => {
        expect(BLOCK_REASON_V1.startsWith(HOOK_FEEDBACK_TAG)).toBe(true);
    });

    it('the persona instructions state every required instruction', () => {
        const persona = readFileSync(resolvePersonaPath(), 'utf-8');
        for (const [label, pattern] of REQUIRED_STATEMENTS) {
            expect(`${label}:${pattern.test(persona)}`).toBe(`${label}:true`);
        }
    });
});
