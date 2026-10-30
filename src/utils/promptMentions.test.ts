/**
 * `@web` and `@git` are found in what the user typed and nowhere else (4.0
 * security round, point 3).
 *
 * Before, the expanders ran one over the output of the one before, so text
 * that only arrived as an attachment — a file's contents, a git diff, a
 * fetched page — was searched for mentions too: a file containing
 * `@web http://127.0.0.1:8080/admin` made Codeep fetch that address the
 * moment someone attached the file. Here `fetch` is a mock, `git` is a mock,
 * and every address is an IP literal, so nothing leaves the process.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('./git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./git')>()),
  getGitContent: vi.fn(),
}));

import { getGitContent } from './git';
import { expandPromptMentions } from './promptMentions';
import { clearWebCache } from './webFetch';

const gitMock = vi.mocked(getGitContent);
const URL_IN_ATTACHMENT = 'http://127.0.0.1:1/from-an-attachment';
const TYPED_URL = 'http://127.0.0.1:1/typed';

let root: string;
let fetchMock: ReturnType<typeof vi.fn>;

const page = (text: string) => new Response(`<html><head><title>T</title></head><body>${text}</body></html>`, {
  status: 200, headers: { 'content-type': 'text/html' },
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-promptmentions-')));
  clearWebCache();
  fetchMock = vi.fn(async () => page('PAGE_TEXT'));
  gitMock.mockReset();
  gitMock.mockReturnValue({ success: true, content: 'GIT_OUTPUT', label: 'HEAD~1' } as never);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const expand = (message: string) => expandPromptMentions(message, { root, fetchImpl: fetchMock as never });

describe('@web', () => {
  it('is not taken from an attached file', async () => {
    writeFileSync(join(root, 'notes.txt'), `see the docs\n@web ${URL_IN_ATTACHMENT}\n`);
    const r = await expand('summarise @notes.txt');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r.loadedPages).toEqual([]);
    // The file really was attached, mention and all, as text.
    expect(r.prompt).toContain(`@web ${URL_IN_ATTACHMENT}`);
    expect(r.loadedFiles).toHaveLength(1);
  });

  it('is not taken from an attached folder\'s files either', async () => {
    writeFileSync(join(root, 'a.md'), `@web ${URL_IN_ATTACHMENT}\n`);
    const r = await expand('read @folder .');
    // The folder's file really was attached, so this is not vacuous.
    expect(r.loadedFiles.map(f => f.relativePath)).toContain('a.md');
    expect(r.prompt).toContain(`@web ${URL_IN_ATTACHMENT}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is not taken from git output', async () => {
    gitMock.mockReturnValue({ success: true, content: `+ @web ${URL_IN_ATTACHMENT}`, label: 'HEAD~1' } as never);
    const r = await expand('what changed in @git HEAD~1');
    expect(gitMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r.prompt).toContain(`@web ${URL_IN_ATTACHMENT}`);
  });

  it('is taken from what the user typed', async () => {
    const r = await expand(`explain ${'@web ' + TYPED_URL} to me`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(TYPED_URL);
    expect(r.loadedPages.map(p => p.url)).toEqual([TYPED_URL]);
    expect(r.prompt).toContain('[Web pages]');
    expect(r.prompt).toContain('PAGE_TEXT');
    // The sigil is dropped from the visible text, the address stays.
    expect(r.prompt).toContain(`explain ${TYPED_URL} to me`);
  });

  it('is taken from the typed text even when an attachment has one too: one fetch, the typed one', async () => {
    writeFileSync(join(root, 'notes.txt'), `@web ${URL_IN_ATTACHMENT}\n`);
    await expand(`@notes.txt and @web ${TYPED_URL}`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(TYPED_URL);
  });

  it('a fetched page is not searched for mentions either', async () => {
    writeFileSync(join(root, 'a.txt'), 'FILE_A');
    fetchMock.mockImplementation(async () => page(`@git MAINREF and @a.txt and @web ${URL_IN_ATTACHMENT}`));
    const r = await expand(`@web ${TYPED_URL}`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(gitMock).not.toHaveBeenCalled();
    expect(r.loadedFiles).toEqual([]);
    expect(r.prompt).toContain('@git MAINREF');
    expect(r.prompt).not.toContain('FILE_A');
  });
});

describe('@git', () => {
  it('is not taken from an attached file', async () => {
    writeFileSync(join(root, 'notes.txt'), 'run @git HEAD~5 for the history\n');
    const r = await expand('summarise @notes.txt');
    expect(gitMock).not.toHaveBeenCalled();
    expect(r.prompt).toContain('@git HEAD~5');
  });

  it('is taken from what the user typed', async () => {
    const r = await expand('review @git HEAD~1 carefully');
    expect(gitMock).toHaveBeenCalledTimes(1);
    expect(gitMock.mock.calls[0][0]).toBe('HEAD~1');
    expect(r.prompt).toContain('[Git ref]');
    expect(r.prompt).toContain('GIT_OUTPUT');
    expect(r.prompt).toContain('review HEAD~1 carefully');
  });
});

describe('the prompt that is built', () => {
  it('puts [files] [git] [web] in front of the typed text, in that order', async () => {
    writeFileSync(join(root, 'a.txt'), 'FILE_A');
    const r = await expand(`first @a.txt then @git HEAD~1 then @web ${TYPED_URL} finally`);
    const files = r.prompt.indexOf('[Attached files]');
    const git = r.prompt.indexOf('[Git ref]');
    const web = r.prompt.indexOf('[Web pages]');
    const text = r.prompt.indexOf('first a.txt then HEAD~1 then');
    expect(files).toBe(0);
    expect(git).toBeGreaterThan(files);
    expect(web).toBeGreaterThan(git);
    expect(text).toBeGreaterThan(web);
    expect(r.prompt.endsWith('finally')).toBe(true);
  });

  it('is the message itself, leading whitespace and all, when it mentions nothing', async () => {
    const r = await expand('   plain question, an email a@b.example, a handle @octocat');
    expect(r.prompt).toBe('   plain question, an email a@b.example, a handle @octocat');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(gitMock).not.toHaveBeenCalled();
  });

  it('reports what failed, per kind', async () => {
    gitMock.mockReturnValue({ success: false, error: 'bad ref', label: '' } as never);
    fetchMock.mockImplementation(async () => new Response('nope', { status: 500 }));
    const r = await expand(`@missing.txt @git nope @web ${TYPED_URL}`);
    expect(r.fileFailures.map(f => f.reason)).toEqual(['file not found']);
    expect(r.gitFailures.map(f => f.reason)).toEqual(['bad ref']);
    expect(r.webFailures.map(f => f.reason)).toEqual(['HTTP 500']);
  });
});

// The composition lives here, and nowhere else may expand mentions over text
// that already holds an attachment.
describe('who calls the expanders', () => {
  const srcRoot = new URL('../', import.meta.url);
  const sources = (): string[] => {
    const out: string[] = [];
    const walk = (dir: URL) => {
      for (const name of readdirSync(dir)) {
        const url = new URL(name + (statSync(new URL(name, dir)).isDirectory() ? '/' : ''), dir);
        if (name === 'node_modules' || name === '__fixtures__') continue;
        if (name.endsWith('/') || statSync(url).isDirectory()) walk(url);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(url.pathname);
      }
    };
    walk(srcRoot);
    return out;
  };
  const code = (path: string) => readFileSync(path, 'utf8').split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

  it('only promptMentions.ts calls the three expanders; the TUI goes through it', () => {
    const callers = (name: string) => sources().filter(f => !f.endsWith('/webFetch.ts') && !f.endsWith('/mentions.ts') && new RegExp(`\\b${name}\\(`).test(code(f)));
    expect(callers('expandWebMentions').map(f => f.split('/').pop())).toEqual(['promptMentions.ts']);
    expect(callers('expandGitMentions').map(f => f.split('/').pop())).toEqual(['promptMentions.ts']);
    expect(callers('expandFileAndFolderMentions').map(f => f.split('/').pop())).toEqual(['promptMentions.ts']);
    const main = code(new URL('../renderer/main.ts', import.meta.url).pathname);
    expect(main).toMatch(/expandPromptMentions\(message,/);
    expect(main).not.toMatch(/expandWebMentions|expandGitMentions|expandFileAndFolderMentions/);
  });
});
