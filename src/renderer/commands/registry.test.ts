/**
 * Registry invariants — these guard against the drift this refactor was
 *  created to fix. If a future edit introduces a duplicate name/alias or
 *  references an unknown category, this file fails before the change ships.
 */

import { describe, it, expect } from 'vitest';
import {
  COMMANDS,
  CATEGORY_ORDER,
  COMMAND_DESCRIPTIONS,
  ALL_COMMAND_NAMES,
  ALL_ALIASES,
  HELP_LAYOUT,
  resolveCommand,
} from './registry';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { getBuiltInSkills } from '../../utils/skills';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const topLevelCases = (src: string) => new Set([...src.matchAll(/^ {4}case '([^']+)':/gm)].map(m => m[1]));

describe('command registry', () => {
  it('every command has a name, description, and valid category', () => {
    for (const cmd of COMMANDS) {
      expect(cmd.name, JSON.stringify(cmd)).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(cmd.description, cmd.name).toMatch(/\S/);
      expect(CATEGORY_ORDER, `category "${cmd.category}" of /${cmd.name}`).toContain(cmd.category);
    }
  });

  it('no two commands share a name', () => {
    const seen = new Map<string, number>();
    for (const cmd of COMMANDS) {
      seen.set(cmd.name, (seen.get(cmd.name) ?? 0) + 1);
    }
    const dupes = [...seen.entries()].filter(([, n]) => n > 1);
    expect(dupes, `duplicate command names: ${dupes.map(([n]) => n).join(', ')}`).toEqual([]);
  });

  it('no alias collides with a command name or another alias', () => {
    const taken = new Map<string, string>(); // token → owner command name
    for (const cmd of COMMANDS) {
      // Names first — they take priority.
      expect(taken.has(cmd.name), `/${cmd.name} already owned by /${taken.get(cmd.name)}`).toBe(false);
      taken.set(cmd.name, cmd.name);
      for (const a of cmd.aliases ?? []) {
        expect(taken.has(a), `/${a} (alias of /${cmd.name}) already owned by /${taken.get(a)}`).toBe(false);
        taken.set(a, cmd.name);
      }
    }
  });

  it('aliases are lowercase, no leading slash, no whitespace', () => {
    for (const cmd of COMMANDS) {
      for (const a of cmd.aliases ?? []) {
        expect(a, `alias of /${cmd.name}`).toMatch(/^[a-z0-9-]+$/);
      }
    }
  });

  it('COMMAND_DESCRIPTIONS omits hidden commands and unlisted aliases', () => {
    for (const cmd of COMMANDS) {
      if (cmd.hidden) {
        expect(COMMAND_DESCRIPTIONS, `hidden /${cmd.name} should not be listed`).not.toHaveProperty(cmd.name);
      } else {
        expect(COMMAND_DESCRIPTIONS, `/${cmd.name} should be listed`).toHaveProperty(cmd.name);
      }
      for (const a of cmd.aliases ?? []) {
        // Single-letter aliases (the c/t/d/… shortcuts) are excluded from the
        // autocomplete map even when aliasListed — bare one-letter rows clutter
        // the `/` dropdown. Only multi-letter listed aliases (effort) show.
        const shouldList = !cmd.hidden && cmd.aliasListed === true && a.length > 1;
        if (shouldList) {
          expect(COMMAND_DESCRIPTIONS, `/${a} (listed alias of /${cmd.name})`).toHaveProperty(a);
        } else {
          expect(COMMAND_DESCRIPTIONS, `/${a} should NOT be listed`).not.toHaveProperty(a);
        }
      }
    }
  });

  it('COMMAND_DESCRIPTIONS values match the source description', () => {
    for (const cmd of COMMANDS) {
      if (cmd.hidden) continue;
      expect(COMMAND_DESCRIPTIONS[cmd.name]).toBe(cmd.description);
      if (cmd.aliasListed) {
        for (const a of cmd.aliases ?? []) {
          if (a.length > 1) expect(COMMAND_DESCRIPTIONS[a]).toBe(cmd.description); // single-letter aliases excluded
        }
      }
    }
  });

  it('ALL_COMMAND_NAMES includes hidden + aliases; ALL_ALIASES only aliases', () => {
    for (const cmd of COMMANDS) {
      expect(ALL_COMMAND_NAMES.has(cmd.name)).toBe(true);
      for (const a of cmd.aliases ?? []) {
        expect(ALL_COMMAND_NAMES.has(a)).toBe(true);
        expect(ALL_ALIASES.has(a)).toBe(true);
      }
      // A bare command name is not in the alias-only set.
      if (!cmd.aliases?.includes(cmd.name)) {
        expect(ALL_ALIASES.has(cmd.name)).toBe(false);
      }
    }
  });

  it('resolveCommand maps names and aliases to the canonical def', () => {
    for (const cmd of COMMANDS) {
      expect(resolveCommand(cmd.name)?.name).toBe(cmd.name);
      for (const a of cmd.aliases ?? []) {
        expect(resolveCommand(a)?.name, `alias /${a}`).toBe(cmd.name);
      }
    }
    expect(resolveCommand('nonexistent')).toBeUndefined();
  });

  it('categories appear in CATEGORY_ORDER exactly once', () => {
    expect(new Set(CATEGORY_ORDER).size).toBe(CATEGORY_ORDER.length);
  });

  it('every category referenced by a command is represented in the order list', () => {
    const used = new Set(COMMANDS.map(c => c.category));
    for (const cat of used) {
      expect(CATEGORY_ORDER, `category ${cat} has commands but no entry in CATEGORY_ORDER`).toContain(cat);
    }
  });

  // ── Coverage of the existing dispatchers ─────────────────────────────────
  //
  // This pins the refactor's main guarantee: every case label in
  // renderer/commands.ts is a known registry token, so adding a `case 'foo':`
  // without a registry entry is a build-time failure.

  it('every command name is unique by case-insensitive comparison (no /FOO vs /foo traps)', () => {
    const lower = new Set<string>();
    for (const cmd of COMMANDS) {
      const n = cmd.name.toLowerCase();
      expect(lower.has(n), `case-insensitive duplicate: /${cmd.name}`).toBe(false);
      lower.add(n);
    }
  });

  // ── Dispatcher coverage ─────────────────────────────────────────────────
  //
  // The point of the registry is that a `case 'foo':` block can never be
  // added to renderer/commands.ts without a matching registry entry. This test
  // parses the dispatcher source at runtime (cheap) and asserts every case
  // label is a known token.

  it('every case label in renderer/commands.ts exists in the registry', async () => {
    const fs = await import('fs');
    const url = await import('url');
    const src = fs.readFileSync(
      url.fileURLToPath(new URL('../commands.ts', import.meta.url)),
      'utf8',
    );
    // Match only top-level case labels: the outer `switch (command)` is
    // indented 4 spaces, nested subcommand switches are deeper. Anchoring on
    // `^    case` excludes the nested ones (e.g. the `case 'create':` block
    // inside `case 'skill':`).
    const labels = new Set<string>();
    for (const m of src.matchAll(/^    case '([a-z][a-z0-9-]*)':/gm)) {
      labels.add(m[1]);
    }
    labels.delete('default');
    expect(labels.size, 'expected to find at least one top-level case label').toBeGreaterThan(0);
    const unknown = [...labels].filter(l => !ALL_COMMAND_NAMES.has(l));
    expect(unknown, `renderer/commands.ts has cases with no registry entry: ${unknown.join(', ')}`).toEqual([]);
  });

  /// The /account class of bug: offered in the autocomplete, answered "Unknown
  /// command" because nothing handled it. A command needs a `case` in the
  /// dispatcher, a `case` in App.ts (which intercepts /help, /clear…), or a
  /// built-in skill of the same name. Hidden commands too: a hidden entry with
  /// no handler is a name that answers "removed in 4.0" or "Unknown command"
  /// while the registry says it exists.
  it('every registered command, hidden ones included, has a handler', () => {
    const dispatcher = topLevelCases(read('../commands.ts'));
    const appSrc = read('../App.ts');
    const appBody = appSrc.slice(appSrc.indexOf('private handleCommand(input: string)'));
    const app = new Set([...appBody.slice(0, appBody.indexOf('default:')).matchAll(/case '([^']+)':/g)].map(m => m[1]));
    const skills = new Set(getBuiltInSkills().flatMap(sk => [sk.name, ...(sk.shortcut ? [sk.shortcut] : [])]));
    const unhandled = COMMANDS
      .map(c => c.name)
      .filter(n => !dispatcher.has(n) && !app.has(n) && !skills.has(n));
    expect(unhandled, `registered but nothing handles them: ${unhandled.join(', ')}`).toEqual([]);
  });

  /// The reverse: a `case` for a name the registry no longer has is a handler
  /// nobody can reach (the autocomplete does not offer it, and it would answer
  /// the "removed" sentence in the one place it must not).
  it('the App.ts intercepts are registered commands too', () => {
    const appSrc = read('../App.ts');
    const appBody = appSrc.slice(appSrc.indexOf('private handleCommand(input: string)'));
    const app = [...appBody.slice(0, appBody.indexOf('default:')).matchAll(/case '([^']+)':/g)].map(m => m[1]);
    // `quit` is the one intercept that was never registered; it is an alias
    // of /exit in everything but name.
    const orphans = app.filter(n => n !== 'quit' && !ALL_COMMAND_NAMES.has(n));
    expect(orphans, `App.ts handles names that are not registered: ${orphans.join(', ')}`).toEqual([]);
  });

  /// The dispatcher resolves aliases to their canonical name BEFORE the switch,
  /// so a `case` labelled with an alias can never run. That is how the
  /// detailed session view printed the short cost report for three months:
  /// `stats` was an alias of `cost`,
  /// and its own handler below was dead.
  it('no dispatcher case is labelled with an alias', () => {
    const labels = topLevelCases(read('../commands.ts'));
    const dead = [...labels].filter(l => ALL_ALIASES.has(l));
    expect(dead, `unreachable alias cases in renderer/commands.ts: ${dead.join(', ')}`).toEqual([]);
  });

  /// A command missing from HELP_LAYOUT is invisible in /help and on the
  /// website, which is generated from it. 40 had drifted out before this test.
  it('every visible command appears in /help', () => {
    const listed = new Set<string>();
    for (const cat of HELP_LAYOUT) for (const item of cat.items)
      for (const m of item.key.matchAll(/\/([\w-]+)/g)) listed.add(m[1]);
    const missing = COMMANDS.filter(c => !c.hidden)
      .filter(c => !listed.has(c.name) && !(c.aliases ?? []).some(a => listed.has(a)))
      .map(c => c.name);
    expect(missing, `visible commands missing from HELP_LAYOUT: ${missing.join(', ')}`).toEqual([]);
  });

  /// The reverse: /help must not document a command that does not exist. Rows
  /// that are not commands at all (an env var) are allowed; a row starting
  /// with "/" must name a real command or alias.
  // The welcome banner and /hooks tell the user to run `/hooks trust`; /help must show it too (4.0 task 2).
  it('/help shows how to trust and untrust a workspace\'s hooks', () => {
    const keys = HELP_LAYOUT.flatMap(cat => cat.items.map(item => item.key));
    expect(keys).toContain('/hooks trust');
    expect(keys).toContain('/hooks untrust');
  });

  it('/help documents no command that does not exist', () => {
    const ghosts: string[] = [];
    for (const cat of HELP_LAYOUT) for (const item of cat.items) {
      const m = item.key.match(/^\/([\w-]+)/);
      if (m && !ALL_COMMAND_NAMES.has(m[1])) ghosts.push(item.key);
    }
    expect(ghosts, `HELP_LAYOUT rows naming no real command: ${ghosts.join(', ')}`).toEqual([]);
  });

  /// A command and a built-in skill with the same name: the command wins and
  /// the skill can never run, while /skills still lists it. Four such skills
  /// (docs, model, rename, profile) existed until 4.0 cut the built-ins down to
  /// /commit; this keeps the next one from appearing silently.
  it('no built-in skill is shadowed by a command', () => {
    const dispatcher = topLevelCases(read('../commands.ts'));
    const dispatcherSrc = read('../commands.ts');
    const shadowed = getBuiltInSkills().map(sk => sk.name).filter(name => {
      if (!dispatcher.has(name)) return false;
      // A case that hands straight to runSkill runs the skill, so it is not shadowing it.
      const at = dispatcherSrc.search(new RegExp(`^ {4}case '${name}':`, 'm'));
      const body = dispatcherSrc.slice(at, dispatcherSrc.indexOf('\n    }\n', at));
      return !body.includes('runSkill(');
    });
    expect(shadowed, `skills made unreachable by a command of the same name: ${shadowed.join(', ')}`).toEqual([]);
  });
});

