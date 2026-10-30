/**
 * Every private path Codeep writes (4.0 security round, point 1.3): the file is
 * 0600 and each directory Codeep owns on the way to it is 0700, under the usual
 * umask 022 — and under 077 and 002, where the umask must neither widen nor
 * narrow anything. Real files in a throwaway HOME and project; no fs mocks.
 *
 * The inventory this walks is in snapshots/v4/security/writer-report.txt. The
 * paths that other test files already pin with their own writers (the audit log
 * in auditLog.test.ts, the usage ledger in usageLedger.test.ts, the Omarchy
 * status file in omarchyStatus.test.ts, the config file and its directory in
 * configStore.test.ts) are not repeated here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

vi.mock('../api/index.js', () => ({ chat: vi.fn(async () => '- Deploys with rsync') }));

import { logger, setLogProjectPath } from './logger';
import { endSession, recordCommand, startSession } from './history';
import { saveGlobalPreferences, saveProjectPreferences, loadGlobalPreferences } from './learning';
import { saveContext } from './context';
import { saveCustomSkill, trackSkillUsage } from './skills';
import { createCheckpoint } from './checkpoints';
import { writeProgressLog } from './agentChat';
import { scaffoldProfile, updateLearnedProfile } from './userProfile';
import { _writeFileBundleForTest, _writePulledPersonalityBundleForTest, pullUserProfileResult } from './codeepCloud';
import { config, renameSession, saveProfile, saveSession, setSyncToken } from '../config/index';

const mode = (path: string) => statSync(path).mode & 0o777;
const codeepHome = () => join(homedir(), '.codeep');

/** The one file in a directory. */
function only(dir: string): string {
  const names = readdirSync(dir).filter(n => !n.startsWith('.'));
  expect(names, `${dir} should hold exactly one file`).toHaveLength(1);
  return join(dir, names[0]);
}

describe.skipIf(process.platform === 'win32')('private paths', () => {
  let base: string;
  let root: string;
  let savedUmask: number;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-modes-')));
    root = join(base, 'proj');
    mkdirSync(root);
    writeFileSync(join(root, 'package.json'), '{"name":"proj"}');
    savedUmask = process.umask(0o022);
  });
  afterEach(() => {
    process.umask(savedUmask);
    setLogProjectPath(null);
    rmSync(base, { recursive: true, force: true });
    // What the tests made under ~/.codeep, but not `logs`: that directory is made
    // when the logger is imported, once, and a log line written after it is gone
    // has nowhere to go.
    for (const name of readdirSync(codeepHome())) {
      const path = join(codeepHome(), name);
      if (name === 'logs') for (const log of readdirSync(path)) rmSync(join(path, log), { force: true });
      else rmSync(path, { recursive: true, force: true });
    }
    // Sessions and profiles live in the worker's config directory.
    for (const sub of ['sessions', 'profiles']) {
      const dir = join(dirname(config.path), sub);
      try { for (const f of readdirSync(dir)) rmSync(join(dir, f), { force: true }); } catch { /* not made */ }
    }
  });

  /** ~/.codeep and every directory down to `dir` are owner-only. */
  function expectOwnedChain(dir: string): void {
    for (let d = dir; ; d = dirname(d)) {
      expect(mode(d), d).toBe(0o700);
      if (d === codeepHome()) break;
    }
  }

  // Each writer, the file it makes (found after the write), and the directory
  // chain that must be owner-only.
  const writers: Array<{ name: string; run: () => string | Promise<string>; owned: (file: string) => void }> = [
    {
      name: '~/.codeep/logs/codeep-<date>.log',
      run: () => { logger.info('a line'); return only(join(codeepHome(), 'logs')); },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '<project>/.codeep/logs/codeep-<date>.log',
      run: () => { setLogProjectPath(root); logger.info('a line'); return only(join(root, '.codeep', 'logs')); },
      owned: f => expect(mode(dirname(f))).toBe(0o700),
    },
    {
      name: '~/.codeep/history/<session>.json',
      run: () => {
        startSession('a task', root);
        recordCommand('echo', ['hi']);
        endSession();
        return only(join(codeepHome(), 'history'));
      },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/learning/preferences.json',
      run: () => { saveGlobalPreferences({ ...loadGlobalPreferences(), customRules: ['r'] }); return join(codeepHome(), 'learning', 'preferences.json'); },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/learning/project-<id>.json',
      run: () => { saveProjectPreferences(root, { customRules: ['r'] }); return only(join(codeepHome(), 'learning')); },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/contexts/<id>.json',
      run: () => { saveContext(root, [{ role: 'user', content: 'hello' }]); return only(join(codeepHome(), 'contexts')); },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/skills/<name>.json',
      run: () => {
        saveCustomSkill({ name: 'mine', description: 'd', prompt: 'p', category: 'custom' } as never);
        return join(codeepHome(), 'skills', 'mine.json');
      },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/skill-history.json',
      run: () => { trackSkillUsage('mine'); return join(codeepHome(), 'skill-history.json'); },
      owned: () => expect(mode(codeepHome())).toBe(0o700),
    },
    {
      name: '~/.codeep/profile.md',
      run: () => { scaffoldProfile('global'); return join(codeepHome(), 'profile.md'); },
      owned: () => expect(mode(codeepHome())).toBe(0o700),
    },
    {
      name: '~/.codeep/profile.learned.md',
      run: async () => { await updateLearnedProfile([{ role: 'user', content: 'I deploy with rsync' }], 'global'); return join(codeepHome(), 'profile.learned.md'); },
      owned: () => expect(mode(codeepHome())).toBe(0o700),
    },
    {
      name: '<project>/.codeep/profile.md (in the shared .codeep)',
      run: () => { scaffoldProfile('project', root); return join(root, '.codeep', 'profile.md'); },
      owned: () => { /* .codeep holds shared files: made as any directory is */ },
    },
    {
      name: '<project>/.codeep/profile.learned.md (in the shared .codeep)',
      run: async () => { await updateLearnedProfile([{ role: 'user', content: 'I deploy with rsync' }], 'project', root); return join(root, '.codeep', 'profile.learned.md'); },
      owned: () => { /* as above */ },
    },
    {
      name: '<project>/.codeep/checkpoints/ck-*.json',
      run: () => {
        const cp = createCheckpoint({ workspaceRoot: root, sessionId: 's', provider: 'p', model: 'm', messages: [{ role: 'user', content: 'x' }], filesTouched: [] });
        return join(root, '.codeep', 'checkpoints', `${cp.id}.json`);
      },
      owned: f => expect(mode(dirname(f))).toBe(0o700),
    },
    {
      name: '<project>/.codeep/progress.md (in the shared .codeep)',
      run: () => {
        mkdirSync(join(root, '.codeep'), { recursive: true });
        writeProgressLog(root, 'a task', { success: true, iterations: 1, actions: [], finalResponse: 'done' });
        return join(root, '.codeep', 'progress.md');
      },
      owned: () => { /* as above */ },
    },
    {
      name: '<project>/.codeep/sessions/<name>.json',
      run: () => { saveSession('s1', [{ role: 'user', content: 'hello' }], root); return join(root, '.codeep', 'sessions', 's1.json'); },
      owned: f => expect(mode(dirname(f))).toBe(0o700),
    },
    {
      name: '<config dir>/sessions/<name>.json',
      run: () => { saveSession('g1', [{ role: 'user', content: 'hello' }]); return join(dirname(config.path), 'sessions', 'g1.json'); },
      owned: f => { expect(mode(dirname(f))).toBe(0o700); expect(mode(dirname(config.path))).toBe(0o700); },
    },
    {
      name: '<config dir>/sessions/<renamed>.json',
      run: () => {
        saveSession('g2', [{ role: 'user', content: 'hello' }]);
        expect(renameSession('g2', 'g2-renamed')).toBe(true);
        return join(dirname(config.path), 'sessions', 'g2-renamed.json');
      },
      owned: f => expect(mode(dirname(f))).toBe(0o700),
    },
    {
      name: '<config dir>/profiles/<name>.json',
      run: () => { expect(saveProfile('work')).toBe(true); return join(dirname(config.path), 'profiles', 'work.json'); },
      owned: f => expect(mode(dirname(f))).toBe(0o700),
    },
    {
      name: '~/.codeep/profile.md pulled from the dashboard',
      run: async () => {
        setSyncToken('made-up-sync-token-0001');
        vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, content: '# About me' }), { status: 200 }));
        try {
          expect(await pullUserProfileResult()).toMatchObject({ ok: true, count: 1 });
        } finally {
          vi.unstubAllGlobals();
          setSyncToken('');
        }
        return join(codeepHome(), 'profile.md');
      },
      owned: () => expect(mode(codeepHome())).toBe(0o700),
    },
    {
      name: '~/.codeep/personalities|commands/<name>.md (cloud sync)',
      run: () => { _writeFileBundleForTest('personalities', { helper: 'Be brief.' }); return join(codeepHome(), 'personalities', 'helper.md'); },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/commands/<name>.md (cloud sync)',
      run: () => { _writeFileBundleForTest('commands', { ship: 'Ship it.' }); return join(codeepHome(), 'commands', 'ship.md'); },
      owned: f => expectOwnedChain(dirname(f)),
    },
    {
      name: '~/.codeep/personalities/<name>.md replaced by a pull, and its backup',
      run: () => {
        _writeFileBundleForTest('personalities', { helper: 'Local edit.' });
        _writePulledPersonalityBundleForTest({ helper: 'From the dashboard.' });
        const backups = join(codeepHome(), 'backups', 'personalities');
        expectOwnedChain(backups);
        expect(mode(only(backups))).toBe(0o600);
        return join(codeepHome(), 'personalities', 'helper.md');
      },
      owned: f => expectOwnedChain(dirname(f)),
    },
  ];

  for (const umask of [0o022, 0o077, 0o002]) {
    describe(`under umask ${umask.toString(8).padStart(3, '0')}`, () => {
      for (const w of writers) {
        it(`${w.name}: 0600, in owner-only directories`, async () => {
          process.umask(umask);
          const file = await w.run();
          process.umask(0o022);
          expect(mode(file), file).toBe(0o600);
          w.owned(file);
        });
      }
    });
  }

  it('~/.codeep itself is 0700 from the first thing written into it', () => {
    logger.info('first');
    expect(mode(codeepHome())).toBe(0o700);
  });

  it('tightens what an earlier version left wide, wherever it was (history, a project profile, a session)', () => {
    // Two files and a directory made the way 3.x made them.
    mkdirSync(join(codeepHome(), 'history'), { recursive: true });
    chmodSync(codeepHome(), 0o755);
    chmodSync(join(codeepHome(), 'history'), 0o755);
    mkdirSync(join(root, '.codeep', 'sessions'), { recursive: true });
    chmodSync(join(root, '.codeep', 'sessions'), 0o755);
    writeFileSync(join(root, '.codeep', 'sessions', 's1.json'), '{"name":"s1","history":[],"createdAt":""}');
    chmodSync(join(root, '.codeep', 'sessions', 's1.json'), 0o644);

    startSession('a task', root);
    recordCommand('echo', []);
    endSession();
    saveSession('s1', [{ role: 'user', content: 'hello' }], root);

    expectOwnedChain(join(codeepHome(), 'history'));
    expect(mode(only(join(codeepHome(), 'history')))).toBe(0o600);
    expect(mode(join(root, '.codeep', 'sessions'))).toBe(0o700);
    expect(mode(join(root, '.codeep', 'sessions', 's1.json'))).toBe(0o600);
  });
});
