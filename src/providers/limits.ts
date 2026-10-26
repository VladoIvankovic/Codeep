/**
 * Output limits and timeouts (SCHEMA 13). Pure: every input is an argument.
 */
import type { ProtocolId, ResolvedModel, TierRequest } from './types';

/** Reasoning counts inside `max_output_tokens` on Responses, so those requests never ask for less (SCHEMA 13, B10). */
export const RESPONSES_OUTPUT_MINIMUM = 32768;
/** The same minimum when the user chose `max` (SCHEMA 13). */
export const RESPONSES_OUTPUT_MINIMUM_AT_MAX = 65536;

function count(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * `floor(model, T)` (SCHEMA 13) where T is the tier the user chose, not the
 * resolved one: 0 without `outputFloor`; for `max`: `max ?? default ?? 0`; else
 * `default ?? 0`.
 */
export function outputFloor(model: Pick<ResolvedModel, 'outputFloor'>, tier: TierRequest): number {
  const floor = model.outputFloor;
  if (!floor) return 0;
  if (tier === 'max') return count(floor.max ?? floor.default);
  return count(floor.default);
}

/** The cap step of SCHEMA 13 on its own: the smallest of the defined caps (provider quirk, model cap). */
export function applyOutputCaps(
  n: number,
  caps: { providerMax?: number | null; modelMax?: number | null },
): number {
  let out = n;
  if (typeof caps.providerMax === 'number' && Number.isFinite(caps.providerMax)) out = Math.min(out, caps.providerMax);
  if (typeof caps.modelMax === 'number' && Number.isFinite(caps.modelMax)) out = Math.min(out, caps.modelMax);
  return out;
}

export interface OutputLimitInput {
  /** The limit the client would send (R). */
  requested: number;
  /** Constants of the client, for example the CLI agent budget 16384 (B08). */
  clientMinimums?: readonly number[];
  protocol: ProtocolId;
  /** The tier the user chose. */
  tier: TierRequest;
  /** `quirks.maxOutputTokens` of the provider. */
  providerMax?: number | null;
  model: Pick<ResolvedModel, 'outputFloor' | 'maxOutputTokens'>;
}

/**
 * The output limit of a request (SCHEMA 13): `n = max(R, client constants,
 * floor)`, where on `openai-responses` the constants include 32768 (65536 for
 * `max`); then `n = min(n, quirks.maxOutputTokens, model.maxOutputTokens)` over
 * the caps that are defined. Applies to every request the client builds.
 */
export function outputLimit(input: OutputLimitInput): number {
  const minimums = [count(input.requested), outputFloor(input.model, input.tier)];
  for (const c of input.clientMinimums ?? []) minimums.push(count(c));
  if (input.protocol === 'openai-responses') {
    minimums.push(input.tier === 'max' ? RESPONSES_OUTPUT_MINIMUM_AT_MAX : RESPONSES_OUTPUT_MINIMUM);
  }
  return applyOutputCaps(Math.max(...minimums), { providerMax: input.providerMax, modelMax: input.model.maxOutputTokens });
}

/** The model's minimum timeout for plain requests, ms, 0 = none (SCHEMA 11 `requestTimeoutMs`, 13). */
export function minRequestTimeoutMs(model: Pick<ResolvedModel, 'requestTimeoutMs'>): number {
  return count(model.requestTimeoutMs);
}

/**
 * Timeout of a request (SCHEMA 13): plain (non-agent) requests use
 * `max(clientTimeout, requestTimeoutMs)`; agent turns keep their own timeout.
 */
export function requestTimeoutMs(
  clientTimeoutMs: number,
  model: Pick<ResolvedModel, 'requestTimeoutMs'>,
  options: { agentTurn?: boolean } = {},
): number {
  if (options.agentTurn) return clientTimeoutMs;
  return Math.max(clientTimeoutMs, minRequestTimeoutMs(model));
}
