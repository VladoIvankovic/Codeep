/**
 * The user's temperature (step 3.6b; SCHEMA 14.1: a client sends `temperature` only when the user has set one). Pure: no configuration store,
 * no key store, so the packed form can execute it.
 *
 * Three rules, each used by exactly one place of the program:
 *   validTemperature     what a stored value means: a finite number in [0, 2] is the user's temperature, anything else (null = Default, a text,
 *                        NaN, -1, 5) is no temperature at all. config/index.ts `userTemperature()` is the one reader of the setting and applies it.
 *   migratedTemperature  the one-shot migration of 4.0 (config/index.ts, MIGRATION_VERSION 5): the 3.x default 0.7 becomes null (not sent). Only
 *                        exactly 0.7: `conf` wrote the defaults into every 3.x config.json at its first start, so a 0.7 there cannot be told apart
 *                        from "never set" (owner decision Q1); every other value is kept as it is (an invalid one still reads as no temperature).
 *   profileTemperature   what a saved profile restores: a profile written by 3.x (no `profileVersion` of 2 or more) with exactly 0.7 restores
 *                        Default; every value goes through validTemperature (owner decision Q2).
 */

/** The highest temperature the setting takes (the widest protocol maximum, SCHEMA 14: `anthropic` sends at most 1.0, providers/sampling.ts). */
export const TEMPERATURE_MAX = 2;

/** The 3.x default that 4.0 no longer sends. */
export const LEGACY_DEFAULT_TEMPERATURE = 0.7;

/** The `profileVersion` written by 4.0 (`saveProfile`); a profile without it, or with a lower one, was written by 3.x. */
export const PROFILE_VERSION = 2;

/** The user's temperature in a stored value, or null (= Default: no temperature is sent). */
export function validTemperature(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= TEMPERATURE_MAX ? value : null;
}

/** The value the one-shot 4.0 migration leaves in the configuration: null for exactly the 3.x default 0.7, the stored value otherwise. */
export function migratedTemperature(stored: unknown): unknown {
  return stored === LEGACY_DEFAULT_TEMPERATURE ? null : stored;
}

/** Whether a profile was written by 4.0 or later (`profileVersion` is a number of at least PROFILE_VERSION). */
export function isCurrentProfile(profile: { profileVersion?: unknown }): boolean {
  return typeof profile.profileVersion === 'number' && profile.profileVersion >= PROFILE_VERSION;
}

/** The temperature a profile restores: Default for a 3.x profile's 0.7, otherwise the profile's value if it is a valid one, else Default. */
export function profileTemperature(profile: { profileVersion?: unknown; temperature?: unknown }): number | null {
  if (!isCurrentProfile(profile) && profile.temperature === LEGACY_DEFAULT_TEMPERATURE) return null;
  return validTemperature(profile.temperature);
}
