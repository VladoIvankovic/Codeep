/**
 * The two small answers about an Ollama address (step 3.5a N5): where its native API is, and whether the server runs on THIS machine.
 */
import { describe, expect, it } from 'vitest';
import { isLocalOllamaAddress, ollamaRootOf } from './ollamaAddress';

describe('ollamaRootOf', () => {
  it.each([
    ['http://localhost:11434/v1', 'http://localhost:11434'],
    ['http://localhost:11434/v1/', 'http://localhost:11434'],
    ['http://localhost:11434/v1//', 'http://localhost:11434'],
    ['http://localhost:11434', 'http://localhost:11434'],
    ['http://localhost:11434/', 'http://localhost:11434'],
    ['http://host:1/base/v1', 'http://host:1/base'],
    ['http://host:1/v1/v1', 'http://host:1/v1'],
    ['http://host:1/v10', 'http://host:1/v10'],
    ['http://host:1/xv1', 'http://host:1/xv1'],
    ['', ''],
  ])('%j -> %j', (address, root) => {
    expect(ollamaRootOf(address)).toBe(root);
  });
});

describe('isLocalOllamaAddress: the HOST of the parsed address decides, never a word in the text', () => {
  it.each([
    'http://localhost:11434',
    'http://localhost',
    'https://localhost:11434/v1',
    'http://LOCALHOST:11434',
    'http://127.0.0.1:11434',
    'http://127.0.0.1',
    'http://[::1]:11434',
    'http://[::1]',
    'http://localhost:11434/path/with/anything',
    'http://user:pass@localhost:11434',
    // the URL parser itself reads these numeric forms as 127.0.0.1: the same machine, and what fetch would connect to
    'http://127.1:11434',
    'http://2130706433:11434',
    'http://0x7f.1:11434',
  ])('%j is local', (address) => {
    expect(isLocalOllamaAddress(address)).toBe(true);
  });

  it.each([
    // the word is in the text but is not the host
    'http://evil.example/localhost',
    'http://evil.example/127.0.0.1',
    'http://evil.example/[::1]',
    'http://evil.example/?host=localhost',
    'http://evil.example/#localhost',
    // the host merely STARTS or ENDS like a local one
    'http://localhost.evil.example',
    'http://127.0.0.1.evil.example',
    'http://evil-localhost.example',
    'http://notlocalhost:11434',
    'http://localhost.:11434',
    // userinfo: the host is what comes after the @
    'http://localhost@evil.example',
    'http://localhost:11434@evil.example',
    'http://127.0.0.1@evil.example:11434',
    // other loopback and private addresses, other forms of the same machine: told to run the pull where the server is
    'http://127.0.0.2:11434',
    'http://0.0.0.0:11434',
    'http://192.168.1.10:11434',
    'http://[::ffff:127.0.0.1]:11434',
    // not http or https, not a URL
    'ftp://localhost',
    'file://localhost/x',
    'localhost:11434',
    'localhost',
    '127.0.0.1',
    '//localhost',
    '',
    '   ',
    'not a url',
    'javascript:alert(1)//localhost',
    // a space or a control character anywhere (review E-1 of 3.5a): the URL parser strips leading and trailing ones, but the address is used as TEXT
    // (`<address>/api/tags`), where a trailing blank makes another, invalid URL; so such an address is not vouched for
    '  http://localhost:11434  ',
    'http://localhost:11434 ',
    ' http://localhost:11434',
    'http://localhost:11434\u0000',
    'http://localhost:11434\n',
    'http://localhost:11434\t',
    'http://local\thost:11434',
    '\u00a0http://localhost:11434',
    '\ufeffhttp://localhost:11434',
  ])('%j is NOT local', (address) => {
    expect(isLocalOllamaAddress(address)).toBe(false);
  });

  it('the old substring test would have taken the dangerous ones for local (the control)', () => {
    const substring = (address: string): boolean => {
      const lower = address.toLowerCase();
      return lower.includes('localhost') || lower.includes('127.0.0.1') || lower.includes('[::1]');
    };
    for (const address of ['http://evil.example/localhost', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'http://localhost@evil.example']) {
      expect(substring(address), address).toBe(true);
      expect(isLocalOllamaAddress(address), address).toBe(false);
    }
  });
});
