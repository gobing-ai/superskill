import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Relative, not @gobing-ai/superskill-core: the root (not a workspace) cannot resolve the alias, and env.ts is a dependency-free leaf.
import { setEnvVar } from '../packages/core/src/env';

// Default-mode tests must be independent of the invoking agent's configured guard mode.
setEnvVar('SUPERSKILL_AH_MODE', undefined);

// WHY: one throwaway temp root per `bun test` run, removed afterwards, so fixtures that tests (or
// their child processes, which inherit TMPDIR) forget to delete never accumulate. Bun's resolver
// reads every ancestor directory of a module it imports; under a macOS $TMPDIR holding ~10^6 leaked
// entries a cold fixture import took ~4s and blew hook/test deadlines. /tmp is used on darwin
// because the per-user /var/folders/.../T is shared with every other tool's leaks.
const base = process.platform === 'darwin' ? '/tmp' : tmpdir();
const root = mkdtempSync(join(base, 'superskill-test-'));
setEnvVar('TMPDIR', root);
// A preload-level afterAll runs once after the last test file; process 'exit' never fires under bun test.
afterAll(() => rmSync(root, { recursive: true, force: true }));
