/**
 * Sampling parameters (SCHEMA 14 and 14.1). Pure.
 */
import type { ProtocolId, ResolvedModel, ResponsesDialect } from './types';

/** Protocol maximum of the temperature (SCHEMA 14). */
export function maxTemperature(protocol: ProtocolId): number {
  return protocol === 'anthropic' ? 1.0 : 2.0;
}

export interface SamplingInput {
  model: Pick<ResolvedModel, 'supports'>;
  protocol: ProtocolId;
  /** Only on `openai-responses`; defaults to `openai`. */
  dialect?: ResponsesDialect;
  /** What the USER set. Never pass a client default: 14.1 sends nothing the user did not choose. */
  temperature?: number | null;
  topP?: number | null;
  topK?: number | null;
}

export interface SamplingFields {
  temperature?: number;
  top_p?: number;
  top_k?: number;
}

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Which sampling parameters a request may carry. `supports.temperature: false`
 * removes temperature, top_p and top_k on every protocol; `openai-responses` in
 * dialect `openai` never sends sampling parameters (14); otherwise only what the
 * user set is sent, the temperature clamped to the protocol maximum (14.1).
 */
export function samplingFields(input: SamplingInput): SamplingFields {
  if (!input.model.supports.temperature) return {};
  if (input.protocol === 'openai-responses' && (input.dialect ?? 'openai') === 'openai') return {};
  const out: SamplingFields = {};
  if (finite(input.temperature)) out.temperature = Math.min(input.temperature, maxTemperature(input.protocol));
  if (finite(input.topP)) out.top_p = input.topP;
  if (finite(input.topK)) out.top_k = input.topK;
  return out;
}
