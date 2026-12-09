import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureAlwaysOnDescriptions } from '../../src/quality/context-budget';

const root = mkdtempSync(join(tmpdir(), 'superskill-context-budget-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(rel: string, content: string): void {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), content);
}

describe('measureAlwaysOnDescriptions', () => {
    it('sums model-invocable skill/agent/command descriptions and excludes user-invoked ones', () => {
        write('skills/a/SKILL.md', '---\nname: a\ndescription: hello\n---\nbody');
        write('skills/b/SKILL.md', '---\nname: b\ndescription: ignored\ndisable-model-invocation: true\n---\nbody');
        write('agents/x.md', '---\nname: x\ndescription: abc\n---\nbody');
        write('commands/c.md', '---\ndescription: de\n---\nbody');
        write('commands/notes.txt', 'not markdown');
        write('skills/broken/SKILL.md', '---\n: [unclosed\n---\nbody');

        expect(measureAlwaysOnDescriptions(root)).toEqual({ chars: 10, entries: 3, userInvoked: 1 });
    });

    it('returns zeros for a plugin root with no capability folders', () => {
        expect(measureAlwaysOnDescriptions(join(root, 'missing'))).toEqual({ chars: 0, entries: 0, userInvoked: 0 });
    });
});
