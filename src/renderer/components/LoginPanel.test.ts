/**
 * Step 3.5c3b L2: the lines under the /login title, as pure functions (components/LoginPanel.ts). The App draws them (App.login.test.ts reads them back from the
 * Screen); here the words, the wrapping, the middle cut of a long origin and the http:// rule are pinned one by one.
 */
import { describe, expect, it } from 'vitest';
import { elideMiddle, loginNoteLines, wrapWords } from './LoginPanel';
import type { LoginProvider } from '../handlers';
import { stringWidth } from '../ansi';
import { templateOrigin } from '../../config/keyApproval';

const ELLIPSIS = String.fromCodePoint(0x2026);
const ESC = String.fromCharCode(27);
const WIDE = String.fromCodePoint(0x4e2d); // a CJK character: two cells

const keyed = (keyOrigin: string | null, extra: Partial<LoginProvider> = {}): LoginProvider => ({ id: 'gw', name: 'Gateway', noApiKey: false, keyOrigin, ...extra });
const texts = (lines: ReadonlyArray<{ text: string }>): string[] => lines.map((l) => l.text);
const joined = (lines: ReadonlyArray<{ text: string }>): string => texts(lines).join(' ');

describe('elideMiddle: a long origin keeps its start and, above all, its end', () => {
  it('fits: unchanged; too wide: start, one ellipsis, the end, exactly the room', () => {
    expect(elideMiddle('https://a.example', 40)).toBe('https://a.example');
    const host = 'https://login.secure.accounts.example-provider.attacker.example';
    const cut = elideMiddle(host, 30);
    expect(stringWidth(cut)).toBe(30);
    expect(cut.startsWith('https://')).toBe(true);
    expect(cut.endsWith('attacker.example')).toBe(true);
    expect(cut.split(ELLIPSIS).length).toBe(2);
    expect(cut).toBe(`https://l${ELLIPSIS}${host.slice(host.length - 20)}`);
  });

  it('the end gets two thirds of the room, the start the rest; one cell is only the ellipsis', () => {
    expect(elideMiddle('abcdefghijklmnopqrstuvwxyz', 10)).toBe(`abc${ELLIPSIS}uvwxyz`);
    expect(elideMiddle('abcdefghij', 1)).toBe(ELLIPSIS);
  });

  it('counts cells, not characters: a wide character takes two', () => {
    const wide = WIDE.repeat(20);
    const cut = elideMiddle(wide, 11);
    expect(stringWidth(cut)).toBeLessThanOrEqual(11);
    expect(cut.endsWith(WIDE)).toBe(true);
  });
});

describe('wrapWords: lines of at most the room, broken at spaces', () => {
  it('breaks at spaces, and a word wider than a line is broken where the line is full', () => {
    expect(wrapWords('one two three four', 9)).toEqual(['one two', 'three', 'four']);
    expect(wrapWords('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapWords('a', 1)).toEqual(['a']);
    for (const line of wrapWords('word '.repeat(40), 17)) expect(stringWidth(line)).toBeLessThanOrEqual(17);
  });
});

describe('loginNoteLines: what is drawn under the title for one item (step 3.5c3b L2)', () => {
  it('a provider that takes a key: where it is bound and that requests send it only there, one info line when it fits', () => {
    const lines = loginNoteLines(keyed('https://gw.example.test'), false, 200);
    expect(lines).toEqual([{ text: 'Key for Gateway: bound to https://gw.example.test, and requests send it only there.', role: 'info' }]);
  });

  // Re-pinned after the review (C-2, C-4): the note said the key "is also stored in your Codeep account" whenever key sync was on. Nothing uploads a key by itself;
  // `codeep account push` uploads it, and only a key bound to the origin of the provider's built-in template (utils/accountSync.ts runAccountPush).
  it('when push uploads keys (key sync on, linked) and the key is bound to the origin of the built-in template, the sentence names codeep account push', () => {
    const deepseek = (keyOrigin: string): LoginProvider => ({ id: 'deepseek', name: 'DeepSeek', noApiKey: false, keyOrigin });
    expect(joined(loginNoteLines(deepseek('https://api.deepseek.com'), true, 300))).toBe(
      'Key for DeepSeek: bound to https://api.deepseek.com, and requests send it only there. codeep account push also uploads it to your Codeep account (Sync API Keys to Cloud).');
    expect(joined(loginNoteLines(deepseek('https://api.deepseek.com'), false, 300))).toBe('Key for DeepSeek: bound to https://api.deepseek.com, and requests send it only there.');
    // another origin of the same id (a proxy), and an id with no built-in template: push does not upload them, so no note
    expect(joined(loginNoteLines(deepseek('https://proxy.example.test'), true, 300))).toBe('Key for DeepSeek: bound to https://proxy.example.test, and requests send it only there.');
    expect(joined(loginNoteLines(keyed('https://gw.example.test'), true, 300))).toBe('Key for Gateway: bound to https://gw.example.test, and requests send it only there.');
    // custom: push uploads the key bound to its template's address (templateOrigin), and no other
    const custom = (keyOrigin: string): LoginProvider => ({ id: 'custom', name: 'Custom', noApiKey: true, keyOptional: true, keyOrigin });
    expect(templateOrigin('custom')).toBe('http://localhost:8000');
    expect(joined(loginNoteLines(custom('http://localhost:8000'), true, 300))).toContain('codeep account push also uploads it');
    expect(joined(loginNoteLines(custom('http://gpu-box.example.test:8000'), true, 300))).not.toContain('codeep account push');
  });

  it('an optional key (bearer-optional) has the same line as a required one', () => {
    expect(texts(loginNoteLines(keyed('https://gw.example.test', { noApiKey: true, keyOptional: true }), false, 200))).toEqual(['Key for Gateway: bound to https://gw.example.test, and requests send it only there.']);
  });

  it('auth none: the provider takes no key, and the address in brackets', () => {
    expect(loginNoteLines(keyed('https://gw.example.test', { noApiKey: true }), true, 200)).toEqual([{ text: 'Gateway takes no key (https://gw.example.test).', role: 'info' }]);
  });

  it('a refused item: the refusal alone, in the warning role, and no http:// warning under it', () => {
    const lines = loginNoteLines(keyed('http://gw.example.test', { refusal: 'Gateway cannot be selected: no.' }), false, 200);
    expect(lines).toEqual([{ text: 'Gateway cannot be selected: no.', role: 'warning' }]);
    expect(loginNoteLines(keyed(null, { refusal: 'Gateway has no address.' }), false, 200)).toEqual([{ text: 'Gateway has no address.', role: 'warning' }]);
  });

  it('http:// to a host that is not this computer: a warning line after the address, in the words of codeep provider; never for loopback or https', () => {
    const lines = loginNoteLines(keyed('http://gpu.example.test:9000'), false, 200);
    expect(lines).toEqual([
      { text: 'Key for Gateway: bound to http://gpu.example.test:9000, and requests send it only there.', role: 'info' },
      { text: 'warning: http://gpu.example.test:9000 is http:// and not on this computer: a key sent there travels unencrypted.', role: 'warning' },
    ]);
    expect(texts(loginNoteLines(keyed('http://gpu.example.test', { noApiKey: true }), false, 200))[1]).toContain('is http:// and not on this computer');
    for (const local of ['http://localhost:8000', 'http://127.0.0.1:11434', 'http://[::1]:8080', 'https://gpu.example.test']) {
      expect(loginNoteLines(keyed(local), false, 200).map((l) => l.role), local).toEqual(['info']);
    }
  });

  it('nothing for the Telegram token item (no keyOrigin field), and nothing for an item with no origin and no refusal', () => {
    expect(loginNoteLines({ id: 'secret', name: 'Paste your token' }, true, 80)).toEqual([]);
    expect(loginNoteLines(keyed(null), true, 80)).toEqual([]);
  });

  it('wraps at the room, and the origin is never broken across lines; one wider than a line is cut in the middle, its end in view', () => {
    const long = `https://${'a'.repeat(30)}.${'b'.repeat(30)}.end-of-the-host.example`;
    const lines = loginNoteLines(keyed(long), false, 40);
    for (const line of lines) expect(stringWidth(line.text), line.text).toBeLessThanOrEqual(40);
    const withOrigin = lines.find((l) => l.text.includes(ELLIPSIS));
    expect(withOrigin?.text).toContain('end-of-the-host.example,');
    expect(lines.filter((l) => l.text.includes('https://')).length).toBe(1);
    const fits = loginNoteLines(keyed('https://gw.example.test'), false, 30);
    expect(texts(fits)).toEqual(['Key for Gateway: bound to', 'https://gw.example.test, and', 'requests send it only there.']);
  });

  it('a hostile origin or name is drawn through safeText: no escape reaches the terminal', () => {
    const lines = loginNoteLines({ id: 'gw', name: `Gate${ESC}[2Jway`, noApiKey: false, keyOrigin: `https://gw.example.test${ESC}[31m` }, false, 200);
    expect(joined(lines).includes(ESC)).toBe(false);
    expect(joined(lines)).toContain('Gate?[2Jway');
    expect(joined(lines)).toContain('https://gw.example.test?[31m');
  });
});
