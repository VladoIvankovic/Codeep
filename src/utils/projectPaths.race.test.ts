/**
 * The reader looks at the file, opens it, and looks at the descriptor again
 * (4.0 security round, point 2): if the file it opened is not the file it
 * looked at — something replaced it in between — it reads nothing.
 *
 * The swap cannot be made to happen at the right moment on a real disk, so the
 * first look (lstat) is made to report another inode for one path; the
 * descriptor's own fstat then disagrees with it, exactly as it would after a
 * swap. The control case shows the same file is read when the two agree.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, lstatSync: vi.fn(actual.lstatSync) };
});

import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readProjectFile } from './projectPaths';

let base: string;
let root: string;
let target: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-race-')));
  root = join(base, 'repo');
  target = join(root, '.codeep', 'rules.md');
  mkdirSync(join(root, '.codeep'), { recursive: true });
  writeFileSync(target, 'RULES');
});
afterEach(() => {
  vi.mocked(lstatSync).mockClear();
  rmSync(base, { recursive: true, force: true });
});

describe('a file replaced between the look and the read', () => {
  it('is read when the file opened is the file looked at (control)', () => {
    expect(readProjectFile(root, target)?.text).toBe('RULES');
  });

  it('is not read when the descriptor shows a different file than the first look did', async () => {
    const actual = await vi.importActual<typeof import('fs')>('fs');
    vi.mocked(lstatSync).mockImplementation(((path: string, options?: unknown) => {
      const st = actual.lstatSync(path, options as never) as import('fs').Stats | undefined;
      if (st && String(path) === target) {
        return new Proxy(st, {
          get: (t, key) => {
            if (key === 'ino') return t.ino + 1;
            const value = (t as never)[key] as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(t) : value;
          },
        });
      }
      return st;
    }) as never);
    expect(readProjectFile(root, target)).toBeNull();
    vi.mocked(lstatSync).mockImplementation(actual.lstatSync as never);
  });
});
