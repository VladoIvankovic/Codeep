/**
 * The file as the source of the providers (step 3.5b1 V4, O1, O2).
 *
 * O2 is the proof that the source "the file" is not another world: a real file in a temporary folder holding the 24 templates, read through `loadProvidersFile`, must give the
 * registry everything the built-in set gives it, the order of the pickers excepted.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { serialize } from '../providers/index';
import { BUILT_IN_IDS } from '../providers/wiring/cloneSource';
import { factsOf, modelsFor } from '../providers/wiring/cloneSuite';
import { defaultProvidersPath, providerFileNotice, providerFileState, selectProviderSource } from './providerFile';
import { BUILT_IN_SOURCE, declaredProviders, defaultStoredProtocol, listProviders, offeredStoredProtocols, providerFor, providerIds, providerInfo, providerKind, resetProviderSource, setProviderSource } from './providerRegistry';
import { DECLARATION_ORDER, DISPLAY_ORDER } from '../providers/__fixtures__/legacySource';
import { legacyTemplateElement as templateElement, seedElements } from '../providers/__fixtures__/legacySource';

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-pfile-'));
  roots.push(dir);
  return dir;
}
afterAll(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }); });
afterEach(() => { resetProviderSource(); });

const minimal = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, name: id.toUpperCase(), protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example/v1` }], ...extra,
});

function fileWith(...providers: unknown[]): string {
  const file = join(tempDir(), 'providers.json');
  writeFileSync(file, serialize({ schemaVersion: 1, providers }));
  return file;
}

describe('ProviderFileState.sha256 (step 3.5b2 O4c): the digest of the bytes the state was read from', () => {
  it('is the sha256 of the raw bytes for a file that loads (a byte order mark included), null without a file', async () => {
    const { createHash } = await import('crypto');
    const { readFileSync } = await import('fs');
    const file = fileWith(minimal('a'));
    expect(selectProviderSource(file).state.sha256).toBe(createHash('sha256').update(readFileSync(file)).digest('hex'));
    const bom = join(tempDir(), 'providers.json');
    writeFileSync(bom, `\ufeff${serialize({ schemaVersion: 1, providers: [minimal('b')] })}`);
    expect(selectProviderSource(bom).state.sha256).toBe(createHash('sha256').update(readFileSync(bom)).digest('hex'));
    expect(selectProviderSource(join(tempDir(), 'providers.json')).state.sha256).toBeNull();
  });
});

describe('selectProviderSource (O1): what the registry reads', () => {
  it('a file that does not exist: the built-in set, state built-in, nothing in the diagnostics', () => {
    const file = join(tempDir(), 'providers.json');
    const { source, state } = selectProviderSource(file);
    expect(source).toBe(BUILT_IN_SOURCE);
    expect(state).toMatchObject({ kind: 'built-in', path: file, readOnly: false, disabled: [], stat: null });
    expect(state.diagnostics).toEqual([]);
  });

  it('a file that loads: its usable providers, in the order of the FILE; no displayOrder', () => {
    const file = fileWith(minimal('zeta'), minimal('alpha'), minimal('mid'));
    const { source, state } = selectProviderSource(file);
    expect(state.kind).toBe('file');
    expect(source.ids()).toEqual(['zeta', 'alpha', 'mid']);
    expect(source.displayOrder).toBeUndefined();
    expect(source.get('alpha')?.name).toBe('ALPHA');
    expect(source.get('nope')).toBeNull();
    expect(source.get('constructor')).toBeNull();
    expect(source.get('__proto__')).toBeNull();
    expect(state.stat?.size).toBeGreaterThan(0);
    setProviderSource(source);
    expect(providerIds()).toEqual(['zeta', 'alpha', 'mid']);
    expect(listProviders().map((p) => p.id)).toEqual(['zeta', 'alpha', 'mid']);
    expect(providerInfo('alpha')?.name).toBe('ALPHA');
    expect(providerInfo('z.ai')).toBeNull(); // the built-in set is NOT mixed in
  });

  it('disabled providers stay in the state (with the reason), not in ids(); a duplicate id is disabled, the first one is used', () => {
    const file = fileWith(minimal('a'), { id: 'dead', name: 'D', apiKey: 'sk-test-0001', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://d.example/v1' }] }, minimal('a', { name: 'second' }), 7, minimal('g', { protocols: [{ protocol: 'gemini', baseUrl: 'https://g.example' }] }));
    const { source, state } = selectProviderSource(file);
    expect(source.ids()).toEqual(['a']);
    expect(source.get('a')?.name).toBe('A');
    expect(state.disabled.map((d) => d.id)).toEqual(['dead', 'a', null, 'g']);
    expect(state.disabled.map((d) => d.index)).toEqual([1, 2, 3, 4]);
    expect(JSON.stringify(state)).not.toContain('sk-test-0001');
    expect(state.disabled.every((d) => d.reason.length > 0)).toBe(true);
    expect(state.diagnostics.some((d) => d.level === 'error')).toBe(true);
  });

  it('an empty list is a deliberate empty setup: an empty file source, not the built-in set (SCHEMA 1)', () => {
    const file = fileWith();
    const { source, state } = selectProviderSource(file);
    expect(state.kind).toBe('file');
    expect(source.ids()).toEqual([]);
    expect(source).not.toBe(BUILT_IN_SOURCE);
  });

  it('an unreadable file gives an EMPTY source and the reason; the built-in set is not used instead', () => {
    const dir = tempDir();
    const bad: Array<[string, Buffer | string]> = [
      ['broken json', '{ "schemaVersion": 1, "providers": [ '],
      ['array root', '[1,2,3]'],
      ['no schemaVersion', '{"providers":[]}'],
      ['providers not an array', '{"schemaVersion":1,"providers":{}}'],
      ['not UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
      ['empty', ''],
      ['101 providers', serialize({ schemaVersion: 1, providers: Array.from({ length: 101 }, (_, i) => minimal(`p${i}`)) })],
      ['over 1 MiB', ' '.repeat(1024 * 1024 + 1)],
    ];
    for (const [label, content] of bad) {
      const file = join(dir, `${label.replace(/\W/g, '-')}.json`);
      writeFileSync(file, content);
      const { source, state } = selectProviderSource(file);
      expect(state.kind, label).toBe('unreadable');
      expect(source.ids(), label).toEqual([]);
      expect(source.get('z.ai'), label).toBeNull();
      expect(state.diagnostics.some((d) => d.level === 'error'), label).toBe(true);
      expect(source).not.toBe(BUILT_IN_SOURCE);
      setProviderSource(source);
      expect(providerIds(), label).toEqual([]);
      expect(declaredProviders(), label).toEqual([]);
      expect(providerFor('z.ai'), label).toBeNull();
      resetProviderSource();
    }
  });

  it('a folder, a link to nothing: unreadable too, never "missing" (the writer would create a file over it)', () => {
    const dir = tempDir();
    const folder = join(dir, 'a-folder');
    mkdirSync(folder);
    expect(selectProviderSource(folder).state.kind).toBe('unreadable');
    const link = join(dir, 'dangling.json');
    symlinkSync(join(dir, 'not-there', 'providers.json'), link);
    const { state } = selectProviderSource(link);
    expect(state.kind).toBe('unreadable');
    expect(state.diagnostics[0].message).toContain('link');
  });

  it('a file nobody may read is unreadable, with a reason', () => {
    if (process.getuid && process.getuid() === 0) return; // root reads everything
    const file = fileWith(minimal('a'));
    chmodSync(file, 0o000);
    try {
      const { state } = selectProviderSource(file);
      expect(state.kind).toBe('unreadable');
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it('schemaVersion above 1: read as well as possible, readOnly true, state file', () => {
    const file = join(tempDir(), 'providers.json');
    writeFileSync(file, JSON.stringify({ schemaVersion: 2, providers: [minimal('a')], future: true }));
    const { source, state } = selectProviderSource(file);
    expect(state).toMatchObject({ kind: 'file', readOnly: true });
    expect(source.ids()).toEqual(['a']);
  });

  it('never throws, also when the reader does', () => {
    const { source, state } = selectProviderSource('/x', () => { throw new Error('boom'); });
    expect(state.kind).toBe('unreadable');
    expect(source.ids()).toEqual([]);
  });

  it('the state of a source nobody selected is built-in, at the default path (CODEEP_CONFIG_DIR or ~/.codeep)', () => {
    expect(providerFileState().kind).toBe('built-in');
    expect(defaultProvidersPath({ CODEEP_CONFIG_DIR: '/tmp/cfg' }, '/home/u')).toBe(join('/tmp/cfg', 'providers.json'));
    expect(defaultProvidersPath({}, '/home/u')).toBe(join('/home/u', '.codeep', 'providers.json'));
  });
});

describe('O2: a real file with the 24 templates gives the registry the same as the built-in set (the order of the pickers excepted)', () => {
  /** Everything the registry and the wire/address/auth/notes answer for one provider, for the models of the clone proof. */
  function everything(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const id of BUILT_IN_IDS) {
      const perModel: Record<string, unknown> = {};
      for (const model of modelsFor(id, 8)) perModel[model] = factsOf(id, model);
      out[id] = {
        info: providerInfo(id), kind: providerKind(id), offered: offeredStoredProtocols(id), start: defaultStoredProtocol(id) ?? null,
        config: providerFor(id), perModel,
      };
    }
    out['<declared order>'] = declaredProviders().map((p) => p.id);
    return out;
  }

  it('is the same for all 24 providers and the models of each family', () => {
    const file = fileWith(...seedElements([...BUILT_IN_IDS]));
    resetProviderSource();
    const builtIn = JSON.parse(JSON.stringify(everything())) as Record<string, unknown>;
    const order = { picker: listProviders().map((p) => p.id), ids: providerIds() };

    const { source, state } = selectProviderSource(file);
    expect(state).toMatchObject({ kind: 'file', readOnly: false, disabled: [] });
    expect(state.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    setProviderSource(source);
    const fromFile = JSON.parse(JSON.stringify(everything())) as Record<string, unknown>;
    const fileOrder = { picker: listProviders().map((p) => p.id), ids: providerIds() };

    for (const id of BUILT_IN_IDS) expect(fromFile[id], `provider ${id}`).toEqual(builtIn[id]);
    expect(fromFile['<declared order>']).toEqual(builtIn['<declared order>']);
    // the one permitted difference, named: the pickers
    expect(order.ids).toEqual([...DECLARATION_ORDER]);
    expect(fileOrder.ids).toEqual([...DECLARATION_ORDER]);
    expect(order.picker).toEqual([...DISPLAY_ORDER]);
    expect(fileOrder.picker).toEqual([...DECLARATION_ORDER]);
    expect(fileOrder.picker).not.toEqual(order.picker);
    expect(Object.keys(builtIn)).toHaveLength(25);
  });

  it('the file really holds the templates: each element equals the template element', () => {
    const elements = seedElements([...BUILT_IN_IDS]);
    expect(elements).toHaveLength(24);
    for (const element of elements) expect(element).toEqual(templateElement((element as { id: string }).id));
  });

  it('a file with only some of the templates lists only those, and the rest are unknown to the registry', () => {
    const file = fileWith(...seedElements(['openai', 'anthropic']));
    setProviderSource(selectProviderSource(file).source);
    expect(providerIds()).toEqual(['openai', 'anthropic']);
    expect(providerInfo('deepseek')).toBeNull();
  });
});

describe('the notice (O1): one text about the file, or nothing', () => {
  const stateOf = (file: string) => selectProviderSource(file).state;

  it('nothing for the built-in set and for a clean file', () => {
    expect(providerFileNotice(selectProviderSource(join(tempDir(), 'providers.json')).state)).toBeNull();
    expect(providerFileNotice(stateOf(fileWith(minimal('a'), minimal('b'))))).toBeNull();
  });

  it('unreadable: the path, the reason, and that nothing was loaded and the file will not be changed', () => {
    const file = join(tempDir(), 'providers.json');
    writeFileSync(file, '{ "schemaVersion": 1, "providers": [ ');
    const text = providerFileNotice(stateOf(file)) ?? '';
    expect(text).toContain(file);
    expect(text).toContain('invalid JSON at line 1');
    expect(text).toContain('No providers were loaded; Codeep will not change the file.');
  });

  it('read only: says it will not be changed', () => {
    const file = join(tempDir(), 'providers.json');
    writeFileSync(file, JSON.stringify({ schemaVersion: 7, providers: [minimal('a')] }));
    expect(providerFileNotice(stateOf(file))).toMatch(/newer version.*will not change it/);
  });

  it('disabled providers: counted and named, a long list is cut, no value from the file', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `bad${i}`, name: 'B', apiKey: 'sk-test-0002', protocols: [] }));
    const text = providerFileNotice(stateOf(fileWith(minimal('ok'), ...many))) ?? '';
    expect(text).toContain('8 providers');
    expect(text).toContain('bad0');
    expect(text).toContain('and 3 more');
    expect(text).not.toContain('bad7');
    expect(text).not.toContain('sk-test-0002');
    expect((providerFileNotice(stateOf(fileWith(minimal('ok'), 5))) ?? '')).toContain('1 provider in');
  });

  // Re-pinned in step 3.6a O6: until then a provider of the file whose address a 3.x setting (OPENAI_BASE_URL, ollamaUrl, customBaseUrl) decided was named here. No setting decides an
  // address any more (the migration wrote them into the file), so the notice never says it; a different OPENAI_BASE_URL is config/providerReload.ts `openaiBaseUrlNotice`.
  it('a file with openai, ollama and custom gets no sentence about a 3.x setting (nothing overrides the file any more)', () => {
    const state = stateOf(fileWith(minimal('openai'), minimal('ollama'), minimal('custom'), minimal('other')));
    expect(providerFileNotice(state)).toBeNull();
    expect(providerFileNotice(selectProviderSource(join(tempDir(), 'providers.json')).state)).toBeNull();
  });

  it('a malformed id (control characters) is reported by its position, never by its text (one line each)', () => {
    const state = stateOf(fileWith(minimal('ok'), { id: 'ev\u001b[31mil', name: 'x', protocols: [] }));
    const text = providerFileNotice(state) ?? '';
    expect(text).not.toContain('\u001b');
    expect(text.split('\n').length).toBeLessThanOrEqual(3);
  });

  it('control, escape and bidi characters in the PATH are shown as ? in every line that names it (review K-2)', () => {
    // ESC colour and clear-screen sequences, a right-to-left override, a bidi isolate, a zero-width space, BEL and a line separator: one character each becomes one '?'
    const odd = '/tmp/x\u001b[31m\u001b[2J\u202e\u2066\u200b\u0007\u2028y/providers.json';
    const shownPath = '/tmp/x?[31m?[2J?????y/providers.json';
    const unreadable = selectProviderSource(odd, () => ({ status: 'unreadable', path: odd, diagnostics: [{ level: 'error', path: '', message: 'the file cannot be read', code: 'invalid-json' }] })).state;
    const real = join(tempDir(), 'providers.json');
    writeFileSync(real, JSON.stringify({ schemaVersion: 7, providers: [minimal('ok'), { id: 'bad', name: 'B', protocols: [] }] }));
    const loaded = { ...stateOf(real), path: odd }; // read only + one disabled provider: every line of the notice names the path (the third line of 3.5b1, an overridden address, is gone: 3.6a)
    for (const [state, lineCount] of [[unreadable, 2], [loaded, 2]] as const) {
      const text = providerFileNotice(state) ?? '';
      expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/);
      expect(text.split('\n')).toHaveLength(lineCount);
      expect(text.split('\n').filter((line) => line.includes(shownPath))).toHaveLength(state === unreadable ? 1 : 2);
    }
  });
});
