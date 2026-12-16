import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performCodeReview } from './codeReview';
import { exitCodeForResult } from './headlessReview';

let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
const write = (name: string, value: string | Buffer) => writeFileSync(join(root, name), value);
const review = () => performCodeReview({ root } as Parameters<typeof performCodeReview>[0]);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codeep-review-git-'));
  git('init');
  write('.gitignore', '*.ignored.js\n');
  write('old.js', 'const original = 1;\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('fails CI on a finding inside a new untracked directory even when Git normally hides it', () => {
  git('config', 'status.showUntrackedFiles', 'no');
  mkdirSync(join(root, 'src/new'), { recursive: true });
  write('src/new/cart.js', 'console.log(42);\n');
  write('src/new/debug.ignored.js', 'console.log(43);\n');
  write('old.js', 'const original = 2;\n');
  const result = review();
  expect(result.files).toEqual(['old.js', 'src/new/cart.js']);
  expect(result.issues.some(i => i.file === 'src/new/cart.js' && i.line === 1)).toBe(true);
  expect(exitCodeForResult(result, 'info')).toBe(1);
});

it('uses the rename destination and preserves unusual path characters', () => {
  const name = ' čaj -> test.js';
  git('mv', 'old.js', name);
  write(name, 'console.log(1);\n');
  const result = review();
  expect(result.files).toEqual([name]);
  expect(result.issues[0]?.file).toBe(name);
});

it('does not count deleted, invalid UTF-8 or oversized files as reviewed', () => {
  unlinkSync(join(root, 'old.js'));
  write('bad.js', Buffer.from([255]));
  write('large.js', Buffer.alloc(2_000_001, 32));
  expect(review().files).toEqual([]);
});
