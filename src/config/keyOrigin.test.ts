import { describe, it, expect } from 'vitest';
import { idOfSlot, isSlotId, originOf, parseSlot, slotOf } from './keyOrigin';

describe('originOf (decision L1)', () => {
  const origins: [string, string][] = [
    ['https://api.z.ai/api/anthropic', 'https://api.z.ai'],
    ['https://api.z.ai', 'https://api.z.ai'],
    ['HTTPS://API.Z.AI/V1', 'https://api.z.ai'],
    ['http://localhost:11434/v1', 'http://localhost:11434'],
    ['http://localhost:11434', 'http://localhost:11434'],
    ['https://api.openai.com:443/v1', 'https://api.openai.com'],
    ['http://proxy.example.test:80/v1', 'http://proxy.example.test'],
    ['https://proxy.example.test:8443/v1', 'https://proxy.example.test:8443'],
    ['http://proxy.example.test:443/v1', 'http://proxy.example.test:443'],
    ['https://proxy.example.test:80/v1', 'https://proxy.example.test:80'],
    ['http://[::1]:11434/v1', 'http://[::1]:11434'],
    ['http://[2001:DB8::1]/v1', 'http://[2001:db8::1]'],
    ['http://127.0.0.1:8000/v1?x=1#frag', 'http://127.0.0.1:8000'],
    ['https://user:secret@api.example.test/v1', 'https://api.example.test'],
    ['https://api.z.ai@evil.example/v1', 'https://evil.example'],
    ['https://api.z.ai:443@evil.example/v1', 'https://evil.example'],
    ['https://ÄPI.example/v1', 'https://xn--pi-uia.example'],
    ['https://xn--pi-uia.example', 'https://xn--pi-uia.example'],
    // the WHATWG parser skips extra slashes after a special scheme: this goes to the host `v1`, which fetch would also reach, so the origin is the truth
    ['https:///v1', 'https://v1'],
  ];
  it.each(origins)('%s -> %s', (address, expected) => {
    expect(originOf(address)).toBe(expected);
  });

  it('a trailing dot is a SEPARATE origin (conservative: it carries no key of the dotless host)', () => {
    expect(originOf('https://api.z.ai./v1')).toBe('https://api.z.ai.');
    expect(originOf('https://api.z.ai./v1')).not.toBe(originOf('https://api.z.ai/v1'));
  });

  it('the path, the query, the fragment and the credentials are never part of the origin', () => {
    for (const address of ['https://a.test/v1/x', 'https://a.test/?k=v', 'https://a.test/#f', 'https://u:p@a.test/']) {
      expect(originOf(address)).toBe('https://a.test');
    }
  });

  const none: unknown[] = [
    '', ' ', 'not a url', 'api.z.ai', '//api.z.ai', '/v1', 'javascript:alert(1)', 'data:text/plain,x', 'file:///etc/passwd', 'ftp://a.test', 'ws://a.test',
    'https://', 'http://:80', ' https://a.test', 'https://a.test ', 'https://a.test\n', 'https://a.\nb.test', 'https://a\t.test', 'https://a.test\u0000',
    'https://a b.test', 'https://a.test\u007f', 'http://a.test:99999', 'http://a.test:abc', 'https://[::1', 'x'.repeat(5000),
    null, undefined, 0, 1, {}, [], ['https://a.test'], true,
  ];
  it.each(none.map((v, i) => [i, v]))('has NO origin: case %i', (_i, value) => {
    expect(originOf(value)).toBeNull();
  });

  it('a string the parser would silently repair (tabs and line breaks inside, spaces around) is refused, not repaired', () => {
    expect(new URL('https://a\t.test').host).toBe('a.test');
    expect(originOf('https://a\t.test')).toBeNull();
    expect(new URL(' https://a.test ').host).toBe('a.test');
    expect(originOf(' https://a.test ')).toBeNull();
  });
});

describe('slots', () => {
  it('slotOf joins an id and a canonical origin', () => {
    expect(slotOf('openai', 'https://api.openai.com')).toBe('openai@https://api.openai.com');
    expect(slotOf('z.ai-cn', 'http://localhost:11434')).toBe('z.ai-cn@http://localhost:11434');
    expect(slotOf('constructor', 'https://x.test')).toBe('constructor@https://x.test');
  });
  it('an id with @, a space or a control character has no slot; neither has an empty one', () => {
    for (const id of ['a@b', '@', ' ', 'a b', 'a\tb', 'a\nb', 'a\u0000', 'a\u007f', '', 'x'.repeat(201),
      // C1 controls and the invisible or direction-changing characters (review A-2): an id that looks like another one on a screen
      'a\u0080b', 'a\u009bb', 'a\u009f', 'a\u200bb', 'a\u200eb', 'a\u202eb', 'a\u2028b', 'a\u2060b', 'a\u2066b', 'a\u2069b', '\ufeffa']) {
      expect(isSlotId(id), JSON.stringify(id)).toBe(false);
      expect(slotOf(id, 'https://x.test'), JSON.stringify(id)).toBeNull();
    }
    for (const id of [1, null, undefined, {}, []]) expect(slotOf(id, 'https://x.test')).toBeNull();
    // ordinary ids with letters of other scripts, dots, dashes and digits stay fine
    for (const id of ['openai', 'z.ai-cn', 'moj-pružatelj', 'プロバイダ', 'a_b.c-1']) expect(isSlotId(id), id).toBe(true);
  });
  it('an origin that is not exactly what originOf returns has no slot (a path, a user name, capitals, a missing origin)', () => {
    for (const origin of ['https://x.test/', 'https://x.test/v1', 'https://u@x.test', 'HTTPS://X.TEST', 'https://x.test:443', 'x.test', '', null, undefined, 5]) {
      expect(slotOf('openai', origin), String(origin)).toBeNull();
    }
  });
  it('parseSlot is the inverse of slotOf, and answers null for everything else', () => {
    for (const [id, origin] of [['openai', 'https://api.openai.com'], ['custom', 'http://[::1]:8000'], ['__proto__', 'https://x.test'], ['z.ai-cn', 'https://open.bigmodel.cn']]) {
      const slot = slotOf(id, origin)!;
      expect(parseSlot(slot)).toEqual({ id, origin });
    }
    for (const bad of ['openai', '@https://x.test', 'openai@', 'openai@x.test', 'openai@https://x.test/v1', 'a@b@https://x.test', 'openai@HTTPS://X.TEST', null, undefined, 4]) {
      expect(parseSlot(bad), String(bad)).toBeNull();
    }
  });
  it('the origin half never contains a second @ (a user name is dropped, so an id cannot be spliced)', () => {
    const slot = slotOf('openai', originOf('https://api.openai.com@evil.example/v1'))!;
    expect(slot).toBe('openai@https://evil.example');
    expect(parseSlot(slot)).toEqual({ id: 'openai', origin: 'https://evil.example' });
  });
  it('idOfSlot gives the id of a slot and of a bare old-style entry', () => {
    expect(idOfSlot('openai@https://api.openai.com')).toBe('openai');
    expect(idOfSlot('openai')).toBe('openai');
  });
});
