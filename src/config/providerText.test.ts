/**
 * The text of providers.json that reaches a person, and the identifiers it can write into the settings (step 3.5b1 review F-1, C-CV7).
 *
 * The file is data from anywhere (O11): a provider can be named `ESC ] 52 ; c ; ... BEL` (a write to the clipboard of many terminals), `ESC [ 2 J` (clear the screen) or carry a bidi
 * override. The loader keeps names, descriptions and hints as written and says so; the registry is where they are put on ONE line, once, for every consumer: the login picker, the
 * status line, `codeep usage`, `codeep account push`. Identifiers (the default model, model ids, aliases) are not display text: a provider that has a control character in one is
 * disabled with a reason, because the default model is WRITTEN into the saved settings when the provider becomes the choice and the status line shows it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { config, getCurrentProvider } from './index';
import { LEGACY_TEMPLATE_TEXTS } from '../providers/__fixtures__/legacyTemplates/bundle';
import { providerFileState } from './providerFile';
import { reloadProviders } from './providerReload';
import { declaredProviders, listProviders, providerIds, providerInfo, resetProviderSource } from './providerRegistry';
import { resetRunTracker } from './runTracker';

const ESC = '\u001b';
const BEL = '\u0007';
const BAD = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]');
const HOSTILE = `Evil${ESC}]52;c;QUFB${BEL}${ESC}[2J${ESC}]8;;http://evil.example${ESC}\\x${'\u202e'}tail${'\u0085'}more${'\u2028'}end`;

const entry = (host: string): { protocol: string; baseUrl: string } => ({ protocol: 'openai-chat', baseUrl: `https://${host}.example/v1` });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), protocols: [entry(id)], defaultModel: `${id}-model`, ...extra });

let dir: string;
let file: string;
const SAVED = ['provider', 'model', 'protocol'] as const;
const saved: Record<string, unknown> = {};
const write = (...providers: unknown[]): void => writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codeep-text-'));
  file = join(dir, 'providers.json');
  for (const key of SAVED) saved[key] = config.get(key);
  resetRunTracker();
  resetProviderSource();
});
afterEach(() => {
  resetRunTracker();
  resetProviderSource();
  for (const key of SAVED) config.set(key, saved[key] as never);
  rmSync(dir, { recursive: true, force: true });
});

describe('F-1: names, descriptions and hints of the file are put on one line in the registry', () => {
  const hostileProvider = (): Record<string, unknown> => provider('evil', {
    name: HOSTILE,
    description: HOSTILE,
    hint: HOSTILE,
    models: { list: [{ id: 'evil-1', name: HOSTILE, description: HOSTILE }, { id: 'evil-2' }] },
  });

  it('every consumer of the registry gets clean text: providerInfo, the pickers, the declared list, the status line', async () => {
    write(hostileProvider());
    config.set('provider', 'evil');
    config.set('model', 'evil-1');
    config.set('protocol', 'openai');
    await reloadProviders(file);
    const info = providerInfo('evil');
    expect(info).not.toBeNull();
    for (const text of [info!.name, info!.description, info!.hint ?? '', ...info!.models.flatMap((m) => [m.name, m.description])]) expect(text).not.toMatch(BAD);
    expect(listProviders().map((p) => p.name).join('')).not.toMatch(BAD);
    expect(declaredProviders().map((p) => p.name).join('')).not.toMatch(BAD);
    expect(getCurrentProvider().name).not.toMatch(BAD);
    // what is readable of it stays readable: the display text is the file's, on one line
    expect(info!.name.startsWith('Evil')).toBe(true);
    expect(info!.name).toContain('tail');
    expect(info!.name).toContain('end');
    expect(info!.name.length).toBeLessThanOrEqual(80);
    expect(info!.description.length).toBeLessThanOrEqual(200);
  });

  it('a name that is nothing but control characters falls back to the id; the longest the loader allows comes through whole', async () => {
    write(provider('blank', { name: `${ESC}${BEL}\u2028 ` }), provider('long', { name: 'n'.repeat(80), description: 'd'.repeat(200) }));
    await reloadProviders(file);
    expect(providerInfo('blank')?.name).toBe('blank');
    // the loader refuses a name over 80 characters and a description over 200, so those are the longest a registry can hold: they come through whole
    expect(providerInfo('long')?.name).toBe('n'.repeat(80));
    expect(providerInfo('long')?.description).toBe('d'.repeat(200));
  });

  it('control: the 24 built-in providers show exactly the text their templates have', () => {
    for (const id of Object.keys(LEGACY_TEMPLATE_TEXTS)) {
      const template = (JSON.parse(LEGACY_TEMPLATE_TEXTS[id]) as { providers: Array<Record<string, unknown>> }).providers[0];
      const info = providerInfo(id);
      expect(info, id).not.toBeNull();
      expect(info!.name, id).toBe(template.name);
      expect(info!.description, id).toBe((template.description as string | undefined) ?? '');
      expect(info!.hint, id).toBe(template.hint as string | undefined);
    }
  });
});

describe('C-CV7: an identifier with a control character disables the provider, with a reason; nothing raw reaches the settings', () => {
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['the default model', provider('bad', { defaultModel: `bad${ESC}[2J` }), /default model/],
    ['a model id', provider('bad', { models: { list: [{ id: `m${BEL}1` }] } }), /model id/],
    ['a model alias', provider('bad', { models: { list: [{ id: 'm1', aliases: ['ok', 'a\u202eb'] }] } }), /alias/],
    ['a model replacement', provider('bad', { models: { list: [{ id: 'm1', replacedBy: `m2${ESC}` }, { id: 'm2' }] } }), /replacement/],
  ];
  for (const [what, bad, reason] of cases) {
    it(`${what}: the provider is disabled with that reason, the others load, and the settings keep their values`, async () => {
      write(bad, provider('good'));
      config.set('provider', 'bad');
      config.set('model', 'typed');
      config.set('protocol', 'openai');
      await reloadProviders(file);
      expect(providerIds()).toEqual(['good']);
      const state = providerFileState();
      expect(state.disabled).toHaveLength(1);
      expect(state.disabled[0].id).toBe('bad');
      expect(state.disabled[0].reason).toMatch(reason);
      // the provider is in the file but disabled: the choice waits for the user to fix the file (review E-1), and nothing raw was written
      expect([config.get('provider'), config.get('model')]).toEqual(['bad', 'typed']);
      expect(String(config.get('model'))).not.toMatch(BAD);
    });
  }

  it('the notice names it like any other disabled provider, and what it says is clean', async () => {
    write(provider('bad', { defaultModel: `bad${ESC}[2J` }));
    const result = await reloadProviders(file);
    expect(result.notice).toContain('1 provider in');
    expect(result.notice).toContain('bad (its default model holds control or invisible characters)');
    expect(result.notice).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });

  it('control: ordinary identifiers (dots, colons, slashes, dashes, unicode letters, a very long one) are fine', async () => {
    const longId = `org/${'m'.repeat(150)}`;
    write(provider('fine', { defaultModel: 'org/model-v1.5:latest', models: { list: [{ id: 'org/model-v1.5:latest', aliases: ['latest', 'mod\u00e8l-\u00e9'], replacedBy: null }, { id: longId, aliases: [`${longId}-alias`] }] } }));
    config.set('provider', 'fine');
    config.set('model', 'org/model-v1.5:latest');
    config.set('protocol', 'openai');
    await reloadProviders(file);
    expect(providerIds()).toEqual(['fine']);
    expect(providerFileState().disabled).toEqual([]);
  });

  it('control: the 24 built-in templates in a file are all accepted (the rule changes nothing for them)', async () => {
    const providers = Object.keys(LEGACY_TEMPLATE_TEXTS).map((id) => (JSON.parse(LEGACY_TEMPLATE_TEXTS[id]) as { providers: unknown[] }).providers[0]);
    write(...providers);
    await reloadProviders(file, { reconcile: false });
    expect(providerIds()).toHaveLength(24);
    expect(providerFileState().disabled).toEqual([]);
  });
});
