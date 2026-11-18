import { describe, it, expect, beforeEach, vi } from 'vitest';

// Step 3.5c3a A2: the mock behaves as conf 13 does. `set` with `undefined` THROWS (that is how `/openrouter clear` crashed in 3.14.0), and the key is removed with
// `delete`. The same on the real store: openrouterPrefs.store.test.ts.
const { configStore } = vi.hoisted(() => ({ configStore: new Map<string, unknown>() }));
vi.mock('../config/index.js', () => ({
  config: {
    get: (k: string) => configStore.get(k),
    set: (k: string, v: unknown) => {
      if (v === undefined) throw new TypeError('Use `delete()` to clear values');
      configStore.set(k, v);
    },
    delete: (k: string) => { configStore.delete(k); },
  },
}));

import {
  readOpenRouterPreferences,
  writeOpenRouterPreferences,
  setOpenRouterPreference,
} from './openrouterPrefs';

beforeEach(() => configStore.clear());

describe('readOpenRouterPreferences', () => {
  it('returns null when nothing stored', () => {
    expect(readOpenRouterPreferences()).toBeNull();
  });

  it('returns cleaned prefs when stored', () => {
    configStore.set('openrouterPreferences', {
      order: ['DeepInfra', 'Together'],
      ignore: ['OpenAI'],
      allow_fallbacks: true,
      data_collection: 'deny',
    });
    expect(readOpenRouterPreferences()).toEqual({
      order: ['DeepInfra', 'Together'],
      ignore: ['OpenAI'],
      allow_fallbacks: true,
      data_collection: 'deny',
    });
  });

  it('strips empty arrays so OpenRouter doesn\'t see "use nothing"', () => {
    configStore.set('openrouterPreferences', { order: [], ignore: ['X'] });
    expect(readOpenRouterPreferences()).toEqual({ ignore: ['X'] });
  });

  it('returns null when stored object has only empty arrays', () => {
    configStore.set('openrouterPreferences', { order: [], ignore: [] });
    expect(readOpenRouterPreferences()).toBeNull();
  });

  it('ignores unknown / malformed fields', () => {
    configStore.set('openrouterPreferences', {
      order: 'not-an-array',
      data_collection: 'maybe',  // invalid value
      foo: 'bar',
    });
    expect(readOpenRouterPreferences()).toBeNull();
  });
});

describe('writeOpenRouterPreferences', () => {
  it('stores prefs', () => {
    writeOpenRouterPreferences({ order: ['DeepInfra'], allow_fallbacks: false });
    expect(configStore.get('openrouterPreferences')).toEqual({ order: ['DeepInfra'], allow_fallbacks: false });
  });

  it('clears prefs when called with null', () => {
    configStore.set('openrouterPreferences', { order: ['X'] });
    writeOpenRouterPreferences(null);
    expect(configStore.has('openrouterPreferences')).toBe(false);
  });
});

describe('writeOpenRouterPreferences: no field left removes the key (step 3.5c3a A2)', () => {
  it.each([
    ['null', null],
    ['an empty object', {}],
    ['an object whose fields are all undefined', { order: undefined, allow_fallbacks: undefined }],
    ['an object of empty lists only', { order: [], ignore: [] }],
  ])('%s deletes the key', (_what, prefs) => {
    configStore.set('openrouterPreferences', { order: ['X'] });
    writeOpenRouterPreferences(prefs as never);
    expect(configStore.has('openrouterPreferences')).toBe(false);
  });

  it('stores the fields that are there, without the undefined ones or an empty list', () => {
    writeOpenRouterPreferences({ order: [], ignore: ['Y'], allow_fallbacks: undefined, require_parameters: false });
    expect(configStore.get('openrouterPreferences')).toEqual({ ignore: ['Y'], require_parameters: false });
    expect(Object.keys(configStore.get('openrouterPreferences') as object)).toEqual(['ignore', 'require_parameters']);
  });
});

describe('setOpenRouterPreference (step 3.5c3a A2)', () => {
  it('sets one field and keeps the others', () => {
    configStore.set('openrouterPreferences', { order: ['A'], data_collection: 'deny' });
    setOpenRouterPreference('allow_fallbacks', false);
    expect(configStore.get('openrouterPreferences')).toEqual({ order: ['A'], data_collection: 'deny', allow_fallbacks: false });
  });

  it('removes one field with undefined, and with an empty list, and keeps the others', () => {
    configStore.set('openrouterPreferences', { order: ['A'], ignore: ['B'], require_parameters: true });
    setOpenRouterPreference('order', undefined);
    expect(configStore.get('openrouterPreferences')).toEqual({ ignore: ['B'], require_parameters: true });
    setOpenRouterPreference('ignore', []);
    expect(configStore.get('openrouterPreferences')).toEqual({ require_parameters: true });
  });

  it('removes the key when the last field goes', () => {
    configStore.set('openrouterPreferences', { require_parameters: false });
    setOpenRouterPreference('require_parameters', undefined);
    expect(configStore.has('openrouterPreferences')).toBe(false);
  });

  it('starts from the CLEANED reading: an unknown key and an invalid field are dropped by the first write', () => {
    configStore.set('openrouterPreferences', { foo: 'bar', data_collection: 'maybe', allow_fallbacks: 'yes', order: 'not-a-list', ignore: ['K'] });
    setOpenRouterPreference('require_parameters', true);
    expect(configStore.get('openrouterPreferences')).toEqual({ ignore: ['K'], require_parameters: true });
  });

  it('writes a fresh object, so the stored value is not the one read', () => {
    const stored = { ignore: ['K'] };
    configStore.set('openrouterPreferences', stored);
    setOpenRouterPreference('order', ['A']);
    expect(stored).toEqual({ ignore: ['K'] });
    expect(configStore.get('openrouterPreferences')).toEqual({ ignore: ['K'], order: ['A'] });
  });
});
