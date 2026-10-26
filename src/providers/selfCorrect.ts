/**
 * Self-correction for providers whose entry says nothing (SCHEMA 14.1, "The
 * error names" table): from the text of an HTTP 400 answer to the correction a
 * client may retry ONCE with. Only the reading of the text is here; the retry
 * and the memory of the correction (keyed by provider id, origin and canonical
 * model id, in the client's own state, never in providers.json) are step 3.3.
 *
 * The three texts below were written from what the APIs are known to say, not
 * recorded: the live check of the real 400 texts (Anthropic, OpenAI, Qwen) is
 * owner decision Q16 and has not been done. The matching is therefore
 * conservative: a parameter name AND an "unsupported / deprecated" phrase close
 * to it.
 */
import type { ProtocolId } from './types';

export type Correction =
  | { kind: 'omit-param'; param: 'temperature' | 'top_p' | 'top_k' }
  | { kind: 'use-max-completion-tokens' }
  | { kind: 'no-stream-with-tools' };

export interface CorrectionContext {
  /** HTTP status of the answer; only 400 is corrected. */
  status: number;
  /** The protocol the rejected request used. */
  protocol: ProtocolId;
  /** The rejected request carried tool definitions. */
  carriesTools: boolean;
  /** The rejected request was streamed. */
  streaming: boolean;
}

/** Longest part of an error text that is read. */
const MAX_TEXT = 4000;
const WINDOW_BEFORE = 120;
const WINDOW_AFTER = 160;

const UNSUPPORTED = /\b(?:unsupported|not supported|does not support|do not support|doesn't support|no longer supported|deprecated|not allowed|only the default)\b/;
const STREAM_BLOCKED = /\b(?:unsupported|not supported|does not support|do not support|doesn't support|not allowed|cannot|can't|incompatible|not available)\b/;

/** Whether `phrase` occurs near an occurrence of `anchor` in `text`. */
function nearby(text: string, anchor: RegExp, phrase: RegExp): boolean {
  const global = new RegExp(anchor.source, 'g');
  let hit: RegExpExecArray | null;
  while ((hit = global.exec(text)) !== null) {
    const from = Math.max(0, hit.index - WINDOW_BEFORE);
    if (phrase.test(text.slice(from, hit.index + hit[0].length + WINDOW_AFTER))) return true;
    if (hit[0].length === 0) global.lastIndex++;
  }
  return false;
}

/**
 * The corrections an HTTP 400 text asks for (SCHEMA 14.1), possibly several
 * (one answer can name `temperature` and `top_p`); empty when there is none.
 *
 * - `temperature`, `top_p` or `top_k` named as unsupported or deprecated: omit that parameter;
 * - `max_tokens` named together with `max_completion_tokens` on `openai-chat`: send `max_completion_tokens`;
 * - tools together with streaming rejected: send `stream:false` for requests with tools.
 */
export function correctionsFor(errorText: string, context: CorrectionContext): Correction[] {
  if (context.status !== 400 || typeof errorText !== 'string') return [];
  const text = errorText.slice(0, MAX_TEXT).toLowerCase();
  const out: Correction[] = [];
  for (const param of ['temperature', 'top_p', 'top_k'] as const) {
    if (nearby(text, new RegExp(`(?<![a-z0-9_])${param}(?![a-z0-9_])`), UNSUPPORTED)) {
      out.push({ kind: 'omit-param', param });
    }
  }
  if (
    context.protocol === 'openai-chat' &&
    /(?<![a-z0-9_])max_tokens(?![a-z0-9_])/.test(text) &&
    /(?<![a-z0-9_])max_completion_tokens(?![a-z0-9_])/.test(text)
  ) {
    out.push({ kind: 'use-max-completion-tokens' });
  }
  if (
    context.carriesTools &&
    context.streaming &&
    /\b(?:tools?|tool calls?|function calls?|function calling)\b/.test(text) &&
    nearby(text, /\bstream(?:ing|ed|s)?\b/, STREAM_BLOCKED) &&
    nearby(text, /\bstream(?:ing|ed|s)?\b/, /\b(?:tools?|tool calls?|function calls?|function calling)\b/)
  ) {
    out.push({ kind: 'no-stream-with-tools' });
  }
  return out;
}

/** The providers.json field that makes a correction permanent (SCHEMA 14.1, last paragraph). */
export function correctionField(correction: Correction): string {
  switch (correction.kind) {
    case 'omit-param':
      return 'supports.temperature: false';
    case 'use-max-completion-tokens':
      return 'quirks.useMaxCompletionTokens: true';
    case 'no-stream-with-tools':
      return 'quirks.noStreamWithTools: true';
  }
}

/** The one notice shown after a correction (SCHEMA 14.1, last paragraph): "learned: <what>; add <field> to providers.json to make it permanent". Built from the kind of correction, never from the error text. */
export function learnedNotice(correction: Correction): string {
  let what: string;
  switch (correction.kind) {
    case 'omit-param':
      what = `this model does not accept ${correction.param}`;
      break;
    case 'use-max-completion-tokens':
      what = 'this model wants max_completion_tokens instead of max_tokens';
      break;
    case 'no-stream-with-tools':
      what = 'this endpoint cannot stream requests that carry tools';
      break;
  }
  return `learned: ${what}; add ${correctionField(correction)} to providers.json to make it permanent`;
}
