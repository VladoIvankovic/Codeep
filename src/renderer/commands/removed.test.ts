/**
 * The list of slash commands Codeep 4.0 removed, and the sentence each one gets.
 * The names are written out here a second time on purpose: the table in
 * removed.ts is the thing under test, so it cannot also be the oracle.
 */

import { describe, it, expect } from 'vitest';
import { REMOVED_COMMANDS, REMOVED_ALIASES, removedCommandMessage } from './removed';
import { ALL_COMMAND_NAMES, COMMANDS } from './registry';

/**
 * The 70 commands of the 4.0 cut (SPEC "UKLONITI", minus agent-dry, hooks and lang, which the review put back; plus `protocol`, which step 3.5c1 removed: the
 * protocol is part of the provider, PHASE-3 SPEC section 5; plus `openrouter`, which step 3.5c3a removed: its routing preferences are rows of /settings; plus the six
 * that talked to codeep.dev, which 4.0 shut down (O16, O17): account, cloud, keysync, sync, tasks, telemetry), by hand.
 */
const SPEC_REMOVED = `
add amend api api-docs apply branch build changelog ci cleanup commands component context-clear
context-load context-save copy cost coverage crud debug deploy docker drop e2e env explain fix form git-commit
hook insights k8s log migrate mock modernize monitor nginx openrouter optimize page paste pr profile protocol publish
pull push readme refactor release search security service split stash stats terraform test test-fix translate
types unstash web-cache
account cloud keysync sync tasks telemetry
`.split(/\s+/).filter(Boolean);

/** The 51 commands the cut keeps (SPEC "ZADRZATI" plus agent-dry, hooks and lang; without `protocol` since step 3.5c1, without `openrouter` since step 3.5c3a,
 *  without account, cloud, keysync, sync, tasks and telemetry since O16), by hand. */
const SPEC_KEPT = `
agent agent-dry agents audit changes checkpoint checkpoints clear commit compact diff docs exit export go grant
help history hooks init lang learn login logout mcp me memory model multiline new personality plan
provider recall rename review rewind scan sessions settings skill skills status stop telegram
thinking undo undo-all update usage version
`.split(/\s+/).filter(Boolean);

/** Shortcuts the removed commands owned in 3.x. */
const SPEC_REMOVED_ALIASES: Record<string, string> = {
  p: 'push', t: 'test', r: 'refactor', f: 'fix', e: 'explain', o: 'optimize', b: 'debug', webcache: 'web-cache',
};

describe('the removed-commands table', () => {
  // re-pinned in step 3.5c1 (O4): 62 -> 63, `protocol` moved from the kept list to this one; the total of 121 stays
  // re-pinned in step 3.5c3a (A1): 63 -> 64, `openrouter` moved from the kept list to this one; the total of 121 stays
  // re-pinned in 4.0 (O16): 64 -> 70, the six codeep.dev commands moved from the kept list to this one; the total of 121 stays
  it('is exactly the 70 commands of the 4.0 cut', () => {
    expect(SPEC_REMOVED).toHaveLength(70);
    expect(new Set(SPEC_REMOVED).size).toBe(70);
    expect([...REMOVED_COMMANDS].sort()).toEqual([...SPEC_REMOVED].sort());
  });

  it('names the shortcuts that went with them, and what each pointed at', () => {
    expect(REMOVED_ALIASES).toEqual(SPEC_REMOVED_ALIASES);
    for (const target of Object.values(REMOVED_ALIASES)) expect(REMOVED_COMMANDS).toContain(target);
  });

  it('shares no name with a registered command or alias', () => {
    const shared = [...REMOVED_COMMANDS, ...Object.keys(REMOVED_ALIASES)].filter(n => ALL_COMMAND_NAMES.has(n));
    expect(shared, `registered AND listed as removed: ${shared.join(', ')}`).toEqual([]);
  });

  it('plus the registry covers the 121 commands 3.x had', () => {
    expect(COMMANDS.length + REMOVED_COMMANDS.length).toBe(121);
  });

  it('leaves the registry with exactly the 51 commands of the 4.0 cut, and the aliases of those', () => {
    expect(SPEC_KEPT).toHaveLength(51);
    expect(COMMANDS.map(c => c.name).sort()).toEqual([...SPEC_KEPT].sort());
    expect([...ALL_COMMAND_NAMES].filter(t => !SPEC_KEPT.includes(t)).sort()).toEqual(['apikey', 'c', 'd', 'effort', 'session']);
  });
});

describe('removedCommandMessage', () => {
  it('answers every removed name with one sentence that names it and says 4.0', () => {
    for (const name of REMOVED_COMMANDS) {
      const message = removedCommandMessage(name);
      expect(message, `/${name}`).not.toBeNull();
      expect(message, `/${name}`).toContain(`/${name}`);
      expect(message, `/${name}`).toMatch(/Codeep 4\.0/);
      expect(message, `/${name}`).not.toMatch(/Unknown command/i);
      expect(message, `/${name}`).not.toContain('\n');
    }
  });

  it('answers a removed shortcut, and says which command it was a shortcut for', () => {
    for (const [alias, target] of Object.entries(REMOVED_ALIASES)) {
      const message = removedCommandMessage(alias)!;
      expect(message, `/${alias}`).toContain(`/${alias} was removed in Codeep 4.0`);
      expect(message, `/${alias}`).toContain(`/${target}`);
    }
  });

  it('points /protocol at /provider use, with an example, on one line (step 3.5c1 O4)', () => {
    expect(removedCommandMessage('protocol')).toBe('/protocol was removed in Codeep 4.0: the protocol is part of the provider. Run /provider use <id> <protocol>, for example /provider use z.ai anthropic.');
  });

  it('points /openrouter at the rows of /settings, on one line (step 3.5c3a A1)', () => {
    expect(removedCommandMessage('openrouter')).toBe("/openrouter was removed in Codeep 4.0: OpenRouter's routing preferences are rows of /settings while an OpenRouter provider is in use.");
  });

  it('points /cost and /stats at /usage, and /search at /recall', () => {
    expect(removedCommandMessage('cost')).toMatch(/merged into \/usage/);
    expect(removedCommandMessage('stats')).toMatch(/\/usage --detail/);
    expect(removedCommandMessage('search')).toMatch(/\/recall/);
  });

  it('leaves a typo, a registered command and an empty name alone', () => {
    for (const token of ['psuh', 'pus', 'pushh', 'notacommand', 'tset', '', 'agent', 'commit', 'usage', 'c']) {
      expect(removedCommandMessage(token), `/${token}`).toBeNull();
    }
  });

  it('is not fooled by the names every object has', () => {
    for (const token of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
      expect(removedCommandMessage(token), token).toBeNull();
    }
  });
});
