/**
 * The sampling fields of a request (step 3.6b O2; SCHEMA 14 and 14.1): ONE rule for every place that sends a model request (chat() on
 * Chat Completions, on the Anthropic protocol and on Ollama's own API; the agent turn on Chat Completions, on the Anthropic protocol, on
 * Ollama's own API and on the Responses API; the text-tool turn; the task planner).
 *
 * - The temperature is the one the USER set (config/index.ts `userTemperature()`), never a client default: Default (null) sends none.
 * - providers/sampling.ts `samplingFields` decides what may go: nothing for a model whose entry says `supports.temperature: false`, nothing on
 *   the Responses API in the `openai` dialect, otherwise the user's value clamped to the protocol maximum (`anthropic` 1.0, the others 2.0).
 * - A parameter a 400 once told this (provider, origin, model) it does not take (api/selfCorrection.ts `learnedOmissions`) is left out from
 *   the start, on every one of those places.
 */
import { userTemperature } from '../config/index';
import { samplingFields } from '../providers/index';
import type { ProtocolId, ResolvedModel, ResponsesDialect, SamplingFields } from '../providers/index';
import { learnedOmissions } from './selfCorrection';

export interface SamplingSite {
  providerId: string;
  /** The address the request goes to (the origin keys what a 400 taught). */
  baseUrl: string;
  model: string;
  /** The model's rules (`resolveFor(providerId, model).model`). */
  resolved: Pick<ResolvedModel, 'supports'>;
  /** The protocol of THIS request (not the stored one: an agent turn may go over the Responses API). */
  protocol: ProtocolId;
  /** On `openai-responses` only. */
  dialect?: ResponsesDialect;
}

/** The sampling fields to spread into the body of this request (empty when none may go). */
export function requestSampling(site: SamplingSite): SamplingFields {
  const fields = samplingFields({ model: site.resolved, protocol: site.protocol, dialect: site.dialect, temperature: userTemperature() });
  for (const param of learnedOmissions(site.providerId, site.baseUrl, site.model)) delete fields[param];
  return fields;
}
