/**
 * One retry after a 400 that names a sampling parameter the request carried (SCHEMA 14.1, step 3.3a A4).
 *
 * A model the templates do not know rejects `temperature` with a 400 that says so. The CLI used to show the error (chat)
 * or drop to the text-tool format, which sends the same parameter again (agent). Now it reads the answer with
 * `correctionsFor`, and when the answer names `temperature`, `top_p` or `top_k` AND the request really carried that
 * parameter, it sends the SAME request once more without exactly the parameters named. It tells the user, once, with
 * `learnedNotice`.
 *
 * The omission is remembered, and the notice shown, only when the retried request is accepted: a retry that fails too
 * has not shown what the problem was.
 *
 * Bounds, each with a test:
 *   - at most ONE correction per call (`CorrectionRun.used`): a second 400 is an error, never a third request;
 *   - only a parameter that was in the body is removed, only a named one, and only `omit-param` corrections are applied
 *     (max_completion_tokens and non-streaming tools of 14.1 are not wired in this step);
 *   - intentionally NOT covered (3.3a review, R-3): the text-tool fallback request (it only READS the memory; for MiniMax,
 *     whose Anthropic wire has no native tools, the whole agent flow is that path), plain chat on Ollama through
 *     node:http, the Responses wire (no built-in template declares the xAI dialect, which is the one that sends a
 *     temperature), and the task planner (its catch swallows every error). The notice is shown by the TUI only; headless
 *     review and `codeep acp` retry silently. A failed retry is final (no third request, no text-tool fallback): for an
 *     answer that names BOTH tools and a sampling parameter this loses the fallback 3.14.0 would have taken; no provider
 *     is known to answer like that (owner decision, recorded in the 3.3a report).
 *   - since step 3.6b every place that sends a request READS what was learned, through api/sampling.ts `requestSampling` (the Responses turn,
 *     the planner and Ollama's own API included, where no retry is made); the retry itself is still made only where it was.
 *   - nothing reaches the disk: the result lives in this process (keyed by provider id, origin and canonical model id,
 *     14.1), so the next turn of an agent run does not hit the same 400 and does not repeat the notice. It is dropped when
 *     the process ends.
 */
import { canon, correctionsFor, learnedNotice, origin } from '../providers/index';
import type { Correction, ProtocolId } from '../providers/index';

export type OmitParam = 'temperature' | 'top_p' | 'top_k';

/** State of one call (one chat(), one agentChat()): whether its one correction has been spent. */
export interface CorrectionRun {
  used: boolean;
}

export const newCorrectionRun = (): CorrectionRun => ({ used: false });

/** Most (provider, origin, model) entries remembered. */
export const MAX_LEARNED = 256;

const learned = new Map<string, Set<OmitParam>>();
const listeners = new Set<(text: string) => void>();

function keyFor(providerId: string, baseUrl: string, model: string): string {
  return JSON.stringify([providerId, origin(baseUrl) ?? baseUrl, canon(typeof model === 'string' ? model : '')]);
}

/** The sampling parameters a 400 once told this (provider, origin, model) it does not accept. */
export function learnedOmissions(providerId: string, baseUrl: string, model: string): ReadonlySet<OmitParam> {
  return learned.get(keyFor(providerId, baseUrl, model)) ?? new Set();
}

function remember(providerId: string, baseUrl: string, model: string, params: readonly OmitParam[]): void {
  const key = keyFor(providerId, baseUrl, model);
  const known = learned.get(key) ?? new Set<OmitParam>();
  for (const p of params) known.add(p);
  learned.delete(key);
  learned.set(key, known);
  if (learned.size > MAX_LEARNED) learned.delete(learned.keys().next().value as string);
}

/** Forgets everything learned (tests). */
export function forgetLearned(): void {
  learned.clear();
}

/** Where the "learned: ..." notice goes. The TUI listens and shows it; returns the function that stops listening. */
export function onLearnedNotice(listener: (text: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function announce(text: string): void {
  for (const listener of listeners) {
    try { listener(text); } catch { /* a listener must not break a request */ }
  }
}

export interface RejectedRequest {
  providerId: string;
  baseUrl: string;
  model: string;
  protocol: ProtocolId;
  /** HTTP status of the answer. */
  status: number;
  /** Text of the answer. */
  text: string;
  /** The JSON body that was sent. */
  body: Record<string, unknown>;
  carriesTools: boolean;
  streaming: boolean;
}

export interface Retry {
  /** The request to send once more: a copy of the rejected one without exactly the named parameters that it carried. */
  body: Record<string, unknown>;
  /** Call it when the retried request was ACCEPTED: only then is the omission remembered and the user told. */
  confirm: () => void;
}

/**
 * The retry for a rejected request, or null when there is none to make: the call's correction is spent, the status is
 * not 400, the answer names no sampling parameter, or none of the named ones was in the body. Spends the call's
 * correction. A correction that did not cure the rejection is not remembered and not announced (the caller never
 * confirms it).
 */
export function bodyForRetry(run: CorrectionRun, rejected: RejectedRequest): Retry | null {
  if (run.used) return null;
  const omissions = correctionsFor(rejected.text, {
    status: rejected.status, protocol: rejected.protocol, carriesTools: rejected.carriesTools, streaming: rejected.streaming,
  }).filter((c): c is Extract<Correction, { kind: 'omit-param' }> => c.kind === 'omit-param' && Object.prototype.hasOwnProperty.call(rejected.body, c.param));
  if (omissions.length === 0) return null;
  run.used = true;
  const body: Record<string, unknown> = { ...rejected.body };
  for (const c of omissions) delete body[c.param];
  return {
    body,
    confirm: () => {
      remember(rejected.providerId, rejected.baseUrl, rejected.model, omissions.map((c) => c.param));
      for (const c of omissions) announce(learnedNotice(c));
    },
  };
}
