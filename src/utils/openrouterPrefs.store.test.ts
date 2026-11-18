/**
 * Step 3.5c3a A2 on the REAL store (conf 13, this worker's own CODEEP_CONFIG_DIR from vitest.setup.ts): clearing the OpenRouter preferences does not throw, and
 * the key is gone afterwards. In 3.14.0 `/openrouter clear` called `config.set(key, undefined)`, which conf refuses ("Use `delete()` to clear values"), so the
 * preferences stayed and the user saw "Background error". openrouterPrefs.test.ts runs the same functions over a mock that behaves the same way.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../config/index';
import { readOpenRouterPreferences, setOpenRouterPreference, writeOpenRouterPreferences } from './openrouterPrefs';

const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void; delete(key: string): void; has(key: string): boolean };
let saved: unknown;

beforeEach(() => { saved = store.get('openrouterPreferences'); });
afterEach(() => {
  if (saved === undefined) store.delete('openrouterPreferences');
  else store.set('openrouterPreferences', saved);
});

describe('the OpenRouter preferences on the real store', () => {
  it('conf itself refuses undefined, which is why the writer deletes', () => {
    store.set('openrouterPreferences', { order: ['A'] });
    expect(() => store.set('openrouterPreferences', undefined)).toThrow(/delete\(\)/);
    expect(store.get('openrouterPreferences')).toEqual({ order: ['A'] });
  });

  it('writeOpenRouterPreferences(null) does not throw, and the key is gone', () => {
    store.set('openrouterPreferences', { order: ['A'], allow_fallbacks: false });
    expect(() => writeOpenRouterPreferences(null)).not.toThrow();
    expect(store.has('openrouterPreferences')).toBe(false);
    expect(store.get('openrouterPreferences')).toBeUndefined();
    expect(readOpenRouterPreferences()).toBeNull();
    // and again, with nothing there
    expect(() => writeOpenRouterPreferences(null)).not.toThrow();
    expect(store.has('openrouterPreferences')).toBe(false);
  });

  it('removing the last field with setOpenRouterPreference removes the key', () => {
    store.set('openrouterPreferences', { ignore: ['B'] });
    setOpenRouterPreference('order', ['A']);
    expect(store.get('openrouterPreferences')).toEqual({ ignore: ['B'], order: ['A'] });
    setOpenRouterPreference('ignore', undefined);
    expect(store.get('openrouterPreferences')).toEqual({ order: ['A'] });
    expect(() => setOpenRouterPreference('order', undefined)).not.toThrow();
    expect(store.has('openrouterPreferences')).toBe(false);
  });
});
