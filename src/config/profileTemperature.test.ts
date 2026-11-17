/**
 * Step 3.6b O4: profiles and the temperature. `saveProfile` writes the user's temperature (null = Default) and `profileVersion: 2`; `applyProfile`
 * restores Default for a 3.x profile's 0.7 and for any value that is not a valid temperature, and every other value as it is. Real configuration
 * (the worker's own folder, vitest.setup.ts) and the real profile files.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { applyProfile, config, deleteProfile, loadProfile, saveProfile, userTemperature, type Profile } from './index';

const base = (extra: Record<string, unknown>): Profile => ({
  name: 'p', createdAt: '2026-11-17T00:00:00.000Z', provider: 'z.ai', model: 'glm-5.3', protocol: 'openai', maxTokens: 4096, language: 'en',
  agentMode: 'on', agentConfirmation: 'dangerous', agentAutoCommit: false, temperature: null, ...extra,
} as Profile);

beforeEach(() => { config.set('temperature', 1.1); });
afterEach(() => { deleteProfile('t36b'); config.set('temperature', null); });

describe('applyProfile and the temperature (O4)', () => {
  it('a 3.x profile (no profileVersion) with 0.7 restores Default', () => {
    applyProfile(base({ temperature: 0.7 }));
    expect(config.get('temperature')).toBeNull();
    expect(userTemperature()).toBeNull();
  });

  it('a 3.x profile with another value restores it', () => {
    applyProfile(base({ temperature: 1.2 }));
    expect(config.get('temperature')).toBe(1.2);
    applyProfile(base({ temperature: 0 }));
    expect(config.get('temperature')).toBe(0);
  });

  it('a 4.0 profile (profileVersion 2) restores its 0.7, and its Default', () => {
    applyProfile(base({ profileVersion: 2, temperature: 0.7 }));
    expect(config.get('temperature')).toBe(0.7);
    applyProfile(base({ profileVersion: 2, temperature: null }));
    expect(config.get('temperature')).toBeNull();
  });

  it('a value that is not a valid temperature restores Default (a text, -1, 5), whatever the version', () => {
    for (const junk of ['0.5', 'hot', -1, 5]) {
      config.set('temperature', 1.1);
      applyProfile(base({ temperature: junk }));
      expect(config.get('temperature'), String(junk)).toBeNull();
      config.set('temperature', 1.1);
      applyProfile(base({ profileVersion: 2, temperature: junk }));
      expect(config.get('temperature'), `v2 ${String(junk)}`).toBeNull();
    }
  });

  it('a profileVersion that is not a number of 2 or more is a 3.x profile: its 0.7 restores Default', () => {
    for (const version of ['2', 1, null]) {
      config.set('temperature', 1.1);
      applyProfile(base({ profileVersion: version, temperature: 0.7 }));
      expect(config.get('temperature'), String(version)).toBeNull();
    }
  });
});

describe('saveProfile writes version 2 and the user\'s temperature (O4)', () => {
  const fileOf = () => JSON.parse(readFileSync(join(dirname(config.path), 'profiles', 't36b.json'), 'utf8')) as Record<string, unknown>;

  it('Default is saved as null, a value as it is, and the profile says profileVersion 2', () => {
    config.set('temperature', null);
    expect(saveProfile('t36b')).toBe(true);
    expect(fileOf().temperature).toBeNull();
    expect(fileOf().profileVersion).toBe(2);
    config.set('temperature', 0.7);
    expect(saveProfile('t36b')).toBe(true);
    expect(fileOf().temperature).toBe(0.7);
    expect(fileOf().profileVersion).toBe(2);
  });

  it('a junk stored value is saved as Default (the one reader decides what is saved)', () => {
    config.set('temperature', 'hot' as unknown as number);
    expect(saveProfile('t36b')).toBe(true);
    expect(fileOf().temperature).toBeNull();
  });

  it('a 4.0 profile with 0.7 survives the round trip; Default does too', () => {
    config.set('temperature', 0.7);
    saveProfile('t36b');
    config.set('temperature', 1.9);
    applyProfile(loadProfile('t36b')!);
    expect(config.get('temperature')).toBe(0.7);
    config.set('temperature', null);
    saveProfile('t36b');
    config.set('temperature', 1.9);
    applyProfile(loadProfile('t36b')!);
    expect(config.get('temperature')).toBeNull();
  });
});
