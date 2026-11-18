/**
 * OpenRouter provider-routing preferences.
 *
 * OpenRouter lets the caller bias which upstream provider its router
 * picks for a given model — useful for cost, latency, geography, or
 * privacy reasons. The shape we send in the request body's `provider`
 * field follows the OpenRouter spec
 * (https://openrouter.ai/docs#provider-routing):
 *
 *   {
 *     "order":          ["DeepInfra", "Together"],   // try first in order
 *     "allow_fallbacks": true,                        // fall back to others if order fails
 *     "ignore":         ["OpenAI"],                   // never use these
 *     "data_collection": "deny" | "allow",            // privacy gate
 *     "require_parameters": true,                     // strict spec compliance
 *   }
 *
 * We store the user's preferences in `conf` so they persist across CLI
 * launches. Empty / unset means "let OpenRouter route freely".
 *
 * They are set in /settings, in five rows offered while the provider in use is
 * of kind openrouter (step 3.5c3a; the /openrouter command of 3.x is gone). One
 * value for every provider of that kind; a field that is absent is not sent.
 */

import { config } from '../config/index.js';

export interface OpenRouterPreferences {
  order?: string[];
  allow_fallbacks?: boolean;
  ignore?: string[];
  data_collection?: 'allow' | 'deny';
  require_parameters?: boolean;
}

/**
 * Return the user's stored preferences, or null if none set. Returning
 * null (vs empty object) lets `agentChat` omit the `provider` field
 * entirely — OpenRouter is happier with no field than with an empty one.
 */
export function readOpenRouterPreferences(): OpenRouterPreferences | null {
  const raw = config.get('openrouterPreferences');
  if (!raw || typeof raw !== 'object') return null;
  // Strip empty arrays — those would tell OpenRouter "use exactly nothing".
  const cleaned: OpenRouterPreferences = {};
  if (Array.isArray(raw.order) && raw.order.length > 0) cleaned.order = raw.order;
  if (Array.isArray(raw.ignore) && raw.ignore.length > 0) cleaned.ignore = raw.ignore;
  if (typeof raw.allow_fallbacks === 'boolean') cleaned.allow_fallbacks = raw.allow_fallbacks;
  if (raw.data_collection === 'allow' || raw.data_collection === 'deny') cleaned.data_collection = raw.data_collection;
  if (typeof raw.require_parameters === 'boolean') cleaned.require_parameters = raw.require_parameters;
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

/**
 * Store `prefs` as the whole value, or remove the key: `null`, and an object
 * with no field left, DELETE it (conf 13 refuses to set `undefined`: "Use
 * `delete()` to clear values", which is how `/openrouter clear` of 3.14.0
 * crashed). A member that is `undefined` or an empty list is no field (the
 * reader drops an empty list too); the other fields are stored as given, and
 * the reader checks them.
 */
export function writeOpenRouterPreferences(prefs: OpenRouterPreferences | null): void {
  const fields = prefs ? Object.entries(prefs).filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0)) : [];
  if (fields.length === 0) {
    config.delete('openrouterPreferences');
    return;
  }
  config.set('openrouterPreferences', Object.fromEntries(fields) as OpenRouterPreferences);
}

/**
 * Set one field (`undefined`, or an empty list, removes it) and keep the others. The others are
 * taken from the CLEANED reading (readOpenRouterPreferences), so an unknown
 * key or an invalid field written by hand is dropped by the first write. When
 * no field is left, the key goes.
 */
export function setOpenRouterPreference<K extends keyof OpenRouterPreferences>(field: K, value: OpenRouterPreferences[K] | undefined): void {
  const next: OpenRouterPreferences = { ...(readOpenRouterPreferences() ?? {}) };
  if (value === undefined) delete next[field];
  else next[field] = value;
  writeOpenRouterPreferences(next);
}
