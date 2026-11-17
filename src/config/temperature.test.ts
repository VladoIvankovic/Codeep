/**
 * The three rules of config/temperature.ts (step 3.6b O1, O3, O4), pure.
 */
import { describe, expect, it } from 'vitest';
import { isCurrentProfile, LEGACY_DEFAULT_TEMPERATURE, migratedTemperature, PROFILE_VERSION, profileTemperature, TEMPERATURE_MAX, validTemperature } from './temperature';

describe('validTemperature (O1): what a stored value means', () => {
  it('a finite number in [0, 2] is the user\'s temperature, the ends included', () => {
    for (const t of [0, 0.1, 0.7, 1, 1.5, 1.99, 2]) expect(validTemperature(t), String(t)).toBe(t);
    expect(TEMPERATURE_MAX).toBe(2);
  });
  it('anything else is no temperature: Default, a text, a number out of range or not finite, other types', () => {
    for (const junk of [null, undefined, '0.7', '1', '', -0.0001, -1, 2.0001, 3, 5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, false, {}, [0.7], [1]]) {
      expect(validTemperature(junk), String(junk)).toBeNull();
    }
  });
});

describe('migratedTemperature (O3): the one-shot 4.0 migration', () => {
  it('turns exactly the 3.x default 0.7 into null', () => {
    expect(LEGACY_DEFAULT_TEMPERATURE).toBe(0.7);
    expect(migratedTemperature(0.7)).toBeNull();
  });
  it('keeps every other value as it is, valid or not (an invalid one still reads as no temperature)', () => {
    for (const v of [0, 0.4, 0.69999, 0.70001, 1, 1.5, 2, 3, -1, '0.7', 'hot', null, undefined, true]) expect(migratedTemperature(v), String(v)).toBe(v);
    expect(Number.isNaN(migratedTemperature(Number.NaN) as number)).toBe(true);
  });
});

describe('profileTemperature (O4): what a saved profile restores', () => {
  it('a 3.x profile (no profileVersion, or one below 2, or not a number) with exactly 0.7 restores Default', () => {
    expect(PROFILE_VERSION).toBe(2);
    for (const version of [undefined, 0, 1, 1.9, '2', '3', null, true]) {
      expect(profileTemperature({ profileVersion: version, temperature: 0.7 }), String(version)).toBeNull();
      expect(isCurrentProfile({ profileVersion: version }), String(version)).toBe(false);
    }
  });
  it('a 3.x profile keeps any other valid value; a 4.0 profile keeps its 0.7', () => {
    expect(profileTemperature({ temperature: 1.2 })).toBe(1.2);
    expect(profileTemperature({ temperature: 0.4 })).toBe(0.4);
    expect(profileTemperature({ temperature: 0 })).toBe(0);
    for (const version of [2, 3, 2.5]) {
      expect(profileTemperature({ profileVersion: version, temperature: 0.7 }), String(version)).toBe(0.7);
      expect(isCurrentProfile({ profileVersion: version }), String(version)).toBe(true);
    }
    expect(profileTemperature({ profileVersion: 2, temperature: null })).toBeNull();
  });
  it('a value that is not a valid temperature restores Default, from either kind of profile', () => {
    for (const junk of ['0.5', 'hot', -1, 5, 2.5, Number.NaN, true, undefined, {}]) {
      expect(profileTemperature({ temperature: junk }), String(junk)).toBeNull();
      expect(profileTemperature({ profileVersion: 2, temperature: junk }), String(junk)).toBeNull();
    }
    expect(profileTemperature({})).toBeNull();
  });
});
