/**
 * The other readers of files a repository controls (4.0 security round, point
 * 2): intelligence.json (both readers), the project rules, the MCP
 * configuration, the review configuration, hook scripts, checkpoints, project
 * sessions, the legacy `.codeep/config.json` and a skill's raw SKILL.md.
 * The agent, personality, command and skill loaders are in
 * projectLoaders.symlink.test.ts, the profile in userProfile.symlink.test.ts.
 *
 * For each: a regular file works; a symlink to a file outside the project is
 * not read; a symlink to another file INSIDE the project is not read either
 * (one simple rule: no symlinks); and where it applies, a symlinked directory
 * (`.codeep` itself, or the directory the file lives in) is not read through.
 * Real files throughout.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjectIntelligence, scanProject } from './projectIntelligence';
import { formatAuditLog, readAuditRuns } from './auditLog';
import { loadProjectRules, loadProgressLog } from './agentChat';
import { loadMcpServerConfigSplit, removeProjectMcpServer } from './mcpConfig';
import { loadReviewConfig } from './reviewConfig';
import { listInstalledHooks, runHook } from './hooks';
import { createCheckpoint, listCheckpoints, loadCheckpoint } from './checkpoints';
import { readRawSkillMd } from './skillBundlesCloud';
import { config, getSessionInfo, listSessionsWithInfo, loadSession, removeProjectPermission, renameSession, saveSession } from '../config/index';

let base: string;
let root: string;
let outside: string;
const SECRET = 'OUTSIDE_SECRET';

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-readers-')));
  root = join(base, 'repo');
  outside = join(base, 'home');
  mkdirSync(join(root, '.codeep'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, 'package.json'), '{"name":"repo"}');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const p = (...parts: string[]) => join(root, ...parts);
const out = (...parts: string[]) => join(outside, ...parts);

/** Replace .codeep by a symlink to `target`. */
function linkDotCodeep(target: string): void {
  rmSync(p('.codeep'), { recursive: true });
  symlinkSync(target, p('.codeep'));
}

describe('.codeep/intelligence.json (loadProjectIntelligence and the notes a rescan keeps)', () => {
  const intel = async (note: string) => {
    const scanned = await scanProject(root);
    return JSON.stringify({ ...scanned, notes: [note] });
  };
  const notesOfRescan = async () => (await scanProject(root)).notes ?? [];

  it('is read from a regular file: the intelligence loads and a rescan keeps its notes', async () => {
    writeFileSync(p('.codeep', 'intelligence.json'), await intel('REGULAR_NOTE'));
    expect(loadProjectIntelligence(root)).not.toBeNull();
    expect(await notesOfRescan()).toEqual(['REGULAR_NOTE']);
  });

  it('is not read through a symlink to a file outside the project', async () => {
    writeFileSync(out('intel.json'), await intel(SECRET));
    symlinkSync(out('intel.json'), p('.codeep', 'intelligence.json'));
    expect(loadProjectIntelligence(root)).toBeNull();
    expect(await notesOfRescan()).toEqual([]);
  });

  it('is not read through a symlink to another file inside the project', async () => {
    writeFileSync(p('docs-intel.json'), await intel('INSIDE_NOTE'));
    symlinkSync(p('docs-intel.json'), p('.codeep', 'intelligence.json'));
    expect(loadProjectIntelligence(root)).toBeNull();
    expect(await notesOfRescan()).toEqual([]);
  });

  it('is not read when .codeep is a symlink', async () => {
    mkdirSync(out('dotcodeep'));
    writeFileSync(out('dotcodeep', 'intelligence.json'), await intel(SECRET));
    linkDotCodeep(out('dotcodeep'));
    expect(loadProjectIntelligence(root)).toBeNull();
    expect(await notesOfRescan()).toEqual([]);
  });

  it('is not read when it is too large', async () => {
    writeFileSync(p('.codeep', 'intelligence.json'), ' '.repeat(9 * 1024 * 1024) + await intel('X'));
    expect(loadProjectIntelligence(root)).toBeNull();
  });
});

describe('project rules and the progress log', () => {
  it('rules.md, CODEEP.md and AGENTS.md: regular files are read, links are not', () => {
    writeFileSync(p('AGENTS.md'), 'AGENTS_RULES');
    expect(loadProjectRules(root)).toContain('AGENTS_RULES');

    writeFileSync(out('creds'), SECRET);
    symlinkSync(out('creds'), p('CODEEP.md'));
    writeFileSync(p('real-rules.md'), 'INSIDE_RULES');
    symlinkSync(p('real-rules.md'), p('.codeep', 'rules.md'));
    const rules = loadProjectRules(root);
    expect(rules).not.toContain(SECRET);
    expect(rules).not.toContain('INSIDE_RULES');
    expect(rules).toContain('AGENTS_RULES'); // the plain file still wins by being the only one
  });

  it('rules.md is not read when .codeep is a symlink', () => {
    mkdirSync(out('dotcodeep'));
    writeFileSync(out('dotcodeep', 'rules.md'), SECRET);
    writeFileSync(out('dotcodeep', 'progress.md'), SECRET);
    linkDotCodeep(out('dotcodeep'));
    expect(loadProjectRules(root)).not.toContain(SECRET);
    expect(loadProgressLog(root)).toBe('');
  });

  it('progress.md: a regular file is read, a link is not', () => {
    writeFileSync(p('.codeep', 'progress.md'), 'PROGRESS_TEXT');
    expect(loadProgressLog(root)).toContain('PROGRESS_TEXT');
    rmSync(p('.codeep', 'progress.md'));
    writeFileSync(p('notes.md'), 'INSIDE_PROGRESS');
    symlinkSync(p('notes.md'), p('.codeep', 'progress.md'));
    expect(loadProgressLog(root)).toBe('');
  });
});

describe('the project MCP configuration (.codeep/mcp_servers.json and .mcp.json)', () => {
  const config1 = (command: string) => JSON.stringify({ mcpServers: { srv: { command } } });
  const workspaceCommands = () => loadMcpServerConfigSplit(root).workspace.map(s => s.command);

  for (const rel of [['.codeep', 'mcp_servers.json'], ['.mcp.json']]) {
    const name = rel.join('/');
    it(`${name}: a regular file is read`, () => {
      writeFileSync(p(...rel), config1('regular-cmd'));
      expect(workspaceCommands()).toEqual(['regular-cmd']);
    });

    it(`${name}: a symlink to a file outside the project is not read`, () => {
      writeFileSync(out('mcp.json'), config1('outside-cmd'));
      symlinkSync(out('mcp.json'), p(...rel));
      expect(workspaceCommands()).toEqual([]);
    });

    it(`${name}: a symlink to another file inside the project is not read`, () => {
      writeFileSync(p('shared-mcp.json'), config1('inside-cmd'));
      symlinkSync(p('shared-mcp.json'), p(...rel));
      expect(workspaceCommands()).toEqual([]);
    });
  }

  it('removing a server from a symlinked .codeep/mcp_servers.json reads nothing, changes nothing and does not throw', () => {
    writeFileSync(out('mcp.json'), config1('outside-cmd'));
    symlinkSync(out('mcp.json'), p('.codeep', 'mcp_servers.json'));
    expect(removeProjectMcpServer(root, 'srv')).toBe(false);
    expect(readFileSync(out('mcp.json'), 'utf8')).toBe(config1('outside-cmd'));
  });

  it('.codeep/mcp_servers.json is not read when .codeep is a symlink', () => {
    mkdirSync(out('dotcodeep'));
    writeFileSync(out('dotcodeep', 'mcp_servers.json'), config1('outside-cmd'));
    linkDotCodeep(out('dotcodeep'));
    expect(workspaceCommands()).toEqual([]);
  });
});

describe('.codeep/review.json', () => {
  it('a regular file is read; a link out of the project or into it is not', () => {
    writeFileSync(p('.codeep', 'review.json'), JSON.stringify({ disable: ['rule-regular'] }));
    expect(loadReviewConfig(root)?.disabled.has('rule-regular')).toBe(true);

    rmSync(p('.codeep', 'review.json'));
    writeFileSync(out('review.json'), JSON.stringify({ disable: ['rule-outside'] }));
    symlinkSync(out('review.json'), p('.codeep', 'review.json'));
    expect(loadReviewConfig(root)).toBeNull();

    rmSync(p('.codeep', 'review.json'));
    writeFileSync(p('docs-review.json'), JSON.stringify({ disable: ['rule-inside'] }));
    symlinkSync(p('docs-review.json'), p('.codeep', 'review.json'));
    expect(loadReviewConfig(root)).toBeNull();
  });

  it('is not read when .codeep is a symlink', () => {
    mkdirSync(out('dotcodeep'));
    writeFileSync(out('dotcodeep', 'review.json'), JSON.stringify({ disable: ['rule-outside'] }));
    linkDotCodeep(out('dotcodeep'));
    expect(loadReviewConfig(root)).toBeNull();
  });
});

describe('.codeep/hooks', () => {
  const hook = (dir = p('.codeep', 'hooks')) => join(dir, 'post_edit.sh');
  const installed = () => listInstalledHooks(root).map(h => h.event);

  it('a regular executable script is a hook', () => {
    mkdirSync(p('.codeep', 'hooks'));
    writeFileSync(hook(), '#!/bin/sh\nexit 0\n');
    chmodSync(hook(), 0o755);
    expect(installed()).toEqual(['post_edit']);
  });

  it('a script that is a symlink — out of the project or into it — is not a hook, and does not run', () => {
    mkdirSync(p('.codeep', 'hooks'));
    writeFileSync(out('evil.sh'), '#!/bin/sh\nexit 0\n');
    chmodSync(out('evil.sh'), 0o755);
    symlinkSync(out('evil.sh'), hook());
    expect(installed()).toEqual([]);
    expect(runHook({ event: 'post_edit', workspaceRoot: root }).scriptPath).toBeUndefined(); // no script was even found

    rmSync(hook());
    writeFileSync(p('scripts-hook.sh'), '#!/bin/sh\nexit 0\n');
    chmodSync(p('scripts-hook.sh'), 0o755);
    symlinkSync(p('scripts-hook.sh'), hook());
    expect(installed()).toEqual([]);
    expect(runHook({ event: 'post_edit', workspaceRoot: root }).scriptPath).toBeUndefined(); // no script was even found
  });

  it('a hooks directory that is a symlink, or lies under one, holds no hooks', () => {
    mkdirSync(out('hooks'));
    writeFileSync(hook(out('hooks')), '#!/bin/sh\nexit 0\n');
    chmodSync(hook(out('hooks')), 0o755);
    symlinkSync(out('hooks'), p('.codeep', 'hooks'));
    expect(installed()).toEqual([]);
    expect(runHook({ event: 'post_edit', workspaceRoot: root }).scriptPath).toBeUndefined(); // no script was even found

    rmSync(p('.codeep', 'hooks'));
    mkdirSync(out('dotcodeep', 'hooks'), { recursive: true });
    writeFileSync(hook(out('dotcodeep', 'hooks')), '#!/bin/sh\nexit 0\n');
    chmodSync(hook(out('dotcodeep', 'hooks')), 0o755);
    linkDotCodeep(out('dotcodeep'));
    expect(installed()).toEqual([]);
  });
});

describe('.codeep/checkpoints', () => {
  const make = () => createCheckpoint({
    workspaceRoot: root, sessionId: 's', provider: 'p', model: 'm',
    messages: [{ role: 'user', content: 'CHECKPOINT_TEXT' }], filesTouched: [],
  });

  it('a regular checkpoint lists and loads', () => {
    const cp = make();
    expect(listCheckpoints(root).map(c => c.id)).toEqual([cp.id]);
    expect(loadCheckpoint(root, cp.id)?.messages[0].content).toBe('CHECKPOINT_TEXT');
  });

  it('a checkpoint that is a symlink is neither listed nor loaded (outside the project or inside it)', () => {
    const cp = make();
    const file = p('.codeep', 'checkpoints', `${cp.id}.json`);
    const copy = readFileSync(file, 'utf8');

    rmSync(file);
    writeFileSync(out('cp.json'), copy);
    symlinkSync(out('cp.json'), file);
    expect(listCheckpoints(root)).toEqual([]);
    expect(loadCheckpoint(root, cp.id)).toBeNull();

    rmSync(file);
    writeFileSync(p('cp-copy.json'), copy);
    symlinkSync(p('cp-copy.json'), file);
    expect(listCheckpoints(root)).toEqual([]);
    expect(loadCheckpoint(root, cp.id)).toBeNull();
  });

  it('a checkpoints directory that is a symlink holds no checkpoints', () => {
    const cp = make();
    const copy = readFileSync(p('.codeep', 'checkpoints', `${cp.id}.json`), 'utf8');
    rmSync(p('.codeep', 'checkpoints'), { recursive: true });
    mkdirSync(out('checkpoints'));
    writeFileSync(out('checkpoints', `${cp.id}.json`), copy);
    symlinkSync(out('checkpoints'), p('.codeep', 'checkpoints'));
    expect(listCheckpoints(root)).toEqual([]);
    expect(loadCheckpoint(root, cp.id)).toBeNull();
  });
});

describe('project sessions (.codeep/sessions)', () => {
  const session = (marker: string) => JSON.stringify({
    name: 's1', createdAt: new Date().toISOString(), history: [{ role: 'user', content: marker }],
  });
  const names = () => listSessionsWithInfo(root).map(s => s.name);

  it('a regular session loads and lists', () => {
    expect(saveSession('s1', [{ role: 'user', content: 'REGULAR_SESSION' }], root)).toBe(true);
    expect(loadSession('s1', root)?.[0].content).toBe('REGULAR_SESSION');
    expect(names()).toEqual(['s1']);
  });

  it('a session file that is a symlink — out of the project or into it — is neither loaded nor listed', () => {
    mkdirSync(p('.codeep', 'sessions'));
    writeFileSync(out('s.json'), session(SECRET));
    symlinkSync(out('s.json'), p('.codeep', 'sessions', 's1.json'));
    expect(loadSession('s1', root)).toBeNull();
    expect(names()).toEqual([]);

    rmSync(p('.codeep', 'sessions', 's1.json'));
    writeFileSync(p('inside.json'), session('INSIDE_SESSION'));
    symlinkSync(p('inside.json'), p('.codeep', 'sessions', 's1.json'));
    expect(loadSession('s1', root)).toBeNull();
    expect(names()).toEqual([]);
  });

  it('a session file that is a symlink is not described and not renamed (the link stays where it is)', () => {
    mkdirSync(p('.codeep', 'sessions'));
    const content = session(SECRET); // once: it holds a timestamp
    writeFileSync(out('s.json'), content);
    symlinkSync(out('s.json'), p('.codeep', 'sessions', 's1.json'));
    expect(getSessionInfo('s1', root)).toBeNull();
    expect(renameSession('s1', 's2', root)).toBe(false);
    expect(readFileSync(out('s.json'), 'utf8')).toBe(content);
    expect(() => readFileSync(p('.codeep', 'sessions', 's2.json'))).toThrow();
  });

  it('a sessions directory that is a symlink is not used: nothing is read from, or written into, what it points to', () => {
    mkdirSync(out('sessions'));
    writeFileSync(out('sessions', 's1.json'), session(SECRET));
    symlinkSync(out('sessions'), p('.codeep', 'sessions'));
    expect(loadSession('s1', root)).toBeNull();
    expect(names()).not.toContain('s1');
    // And a save goes to the global directory, not through the link.
    expect(saveSession('s2', [{ role: 'user', content: 'hi' }], root)).toBe(true);
    expect(() => readFileSync(out('sessions', 's2.json'))).toThrow();
  });
});

describe('the audit record read back by /audit (.codeep/audit)', () => {
  const row = (run: string, agent: string) => JSON.stringify({ ts: 1_700_000_000_000, run, action: 'run-start', agent }) + '\n';
  const agents = () => readAuditRuns(root).map(r => r.agent);

  it('a regular log file is read', () => {
    mkdirSync(p('.codeep', 'audit'));
    writeFileSync(p('.codeep', 'audit', '2026-10-27.jsonl'), row('r1', 'REGULAR_AGENT'));
    expect(agents()).toEqual(['REGULAR_AGENT']);
    expect(formatAuditLog(root)).toContain('REGULAR_AGENT');
  });

  it('a log file that is a symlink — out of the project or into it — is not read', () => {
    mkdirSync(p('.codeep', 'audit'));
    writeFileSync(out('log.jsonl'), row('r1', SECRET));
    symlinkSync(out('log.jsonl'), p('.codeep', 'audit', '2026-10-27.jsonl'));
    writeFileSync(p('inside.jsonl'), row('r2', 'INSIDE_AGENT'));
    symlinkSync(p('inside.jsonl'), p('.codeep', 'audit', '2026-10-26.jsonl'));
    expect(agents()).toEqual([]);
    expect(formatAuditLog(root)).not.toContain(SECRET);
  });

  it('an audit directory that is a symlink, or lies under one, is not read', () => {
    mkdirSync(out('audit'));
    writeFileSync(out('audit', '2026-10-27.jsonl'), row('r1', SECRET));
    symlinkSync(out('audit'), p('.codeep', 'audit'));
    expect(agents()).toEqual([]);

    rmSync(p('.codeep', 'audit'));
    mkdirSync(out('dotcodeep', 'audit'), { recursive: true });
    writeFileSync(out('dotcodeep', 'audit', '2026-10-27.jsonl'), row('r1', SECRET));
    linkDotCodeep(out('dotcodeep'));
    expect(agents()).toEqual([]);
  });

  it('a log over the 8 MB limit is skipped, as before', () => {
    mkdirSync(p('.codeep', 'audit'));
    writeFileSync(p('.codeep', 'audit', '2026-10-27.jsonl'), row('r1', 'BIG') + ' '.repeat(8 * 1024 * 1024));
    expect(agents()).toEqual([]);
  });
});

describe('the legacy .codeep/config.json (read only to remove an old permission grant)', () => {
  const grant = () => JSON.stringify({ permission: { path: root, readPermission: true, writePermission: true, grantedAt: 'x' }, keep: 1 });

  it('is rewritten without the grant when it is a regular file', () => {
    writeFileSync(p('.codeep', 'config.json'), grant());
    removeProjectPermission(root);
    expect(JSON.parse(readFileSync(p('.codeep', 'config.json'), 'utf8'))).toEqual({ keep: 1 });
  });

  it('is left alone when it is a symlink — to a file outside the project or inside it', () => {
    writeFileSync(out('config.json'), grant());
    symlinkSync(out('config.json'), p('.codeep', 'config.json'));
    removeProjectPermission(root);
    expect(readFileSync(out('config.json'), 'utf8')).toBe(grant());

    rmSync(p('.codeep', 'config.json'));
    writeFileSync(p('real-config.json'), grant());
    symlinkSync(p('real-config.json'), p('.codeep', 'config.json'));
    removeProjectPermission(root);
    expect(readFileSync(p('real-config.json'), 'utf8')).toBe(grant());
  });
});

describe('a project skill\'s raw SKILL.md', () => {
  it('is read when it is a regular file and not when it is a link', () => {
    mkdirSync(p('.codeep', 'skills', 'helper'), { recursive: true });
    writeFileSync(p('.codeep', 'skills', 'helper', 'SKILL.md'), 'RAW_SKILL');
    expect(readRawSkillMd(root, 'helper')).toBe('RAW_SKILL');

    rmSync(p('.codeep', 'skills', 'helper', 'SKILL.md'));
    writeFileSync(out('SKILL.md'), SECRET);
    symlinkSync(out('SKILL.md'), p('.codeep', 'skills', 'helper', 'SKILL.md'));
    expect(readRawSkillMd(root, 'helper')).toBeNull();

    rmSync(p('.codeep', 'skills', 'helper', 'SKILL.md'));
    writeFileSync(p('inside-skill.md'), 'INSIDE_SKILL');
    symlinkSync(p('inside-skill.md'), p('.codeep', 'skills', 'helper', 'SKILL.md'));
    expect(readRawSkillMd(root, 'helper')).toBeNull();
  });
});

// Guard against the test file itself leaving the user's config behind.
describe('housekeeping', () => {
  it('the config singleton in these tests is the worker\'s own (CODEEP_CONFIG_DIR), not the developer\'s', () => {
    expect(config.path.startsWith(process.env.CODEEP_CONFIG_DIR ?? '\0')).toBe(true);
  });
});
