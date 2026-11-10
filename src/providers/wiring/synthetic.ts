/**
 * Providers written by hand for the tests of step 3.5a (N8), and a runner that drives the REAL `runAgent` (and the other callers) over them.
 *
 * A synthetic provider is the TEXT of a provider file (`providerText`), read by the same `parse` as a user's file (cloneSource.ts `sourceFromTexts`): never a
 * `ProviderConfig` patched by hand, which would skip the validation (the ban on `content-type`, the rules for `${NAME}`) that a file goes through.
 *
 * The runner puts the world in a known state (clone.ts `resetWorld`: a private configuration store, an empty fake keychain, the fake network of cloneMocks.ts),
 * installs what the test asks for (settings, environment variables, approvals, stored keys, the answers of the network) and returns what was put on the wire and
 * how the call ended, in the same shape as the clone proof.
 */
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { runAgent } from '../../utils/agent';
import { planTasks } from '../../utils/taskPlanner';
import { chat, validateApiKey } from '../../api/index';
import { approveEnvKey, setApiKey } from '../../config/index';
import { attempt, collect, dropProject, extraEnvNames, makeProject, projectRootForRuns, resetWorld } from './clone';
import type { Cells } from './clone';
import { net } from './cloneMocks';
import type { Asked } from './cloneMocks';
import { FAKE_KEY } from './corpusMocks';
import type { FakeResponse } from './corpusMocks';
import { usageState } from './usageState';
import { sourceFromTexts } from './cloneSource';
import type { TextSource } from './cloneSource';

export interface ProtocolDoc {
  protocol: string;
  baseUrl: string;
  auth?: string;
  nativeTools?: boolean;
  headers?: Record<string, string>;
  responsesDialect?: string;
  preferredBy?: string[];
}

export interface ProviderDoc {
  id: string;
  name?: string;
  kind?: string;
  envKey?: string | string[];
  flatFee?: boolean;
  protocols: ProtocolDoc[];
  quirks?: Record<string, unknown>;
  defaultModel?: string;
  models?: { list: unknown[]; endpoint?: string | null };
  families?: unknown[];
  request?: { body?: Record<string, unknown>; headers?: Record<string, string> };
  description?: string;
  [extra: string]: unknown;
}

/** The text of a provider file holding this one provider. */
export function providerText(doc: ProviderDoc): string {
  return JSON.stringify({ schemaVersion: 1, providers: [{ name: doc.name ?? `Synthetic ${doc.id}`, ...doc }] }, null, 2);
}

/** A source of synthetic providers. A text that does not load cleanly is in `problems` (and not served), unless `allowErrors`. */
export function syntheticSource(docs: readonly ProviderDoc[], options: { allowErrors?: boolean } = {}): TextSource {
  const texts: Record<string, string> = {};
  for (const doc of docs) {
    texts[doc.id] = providerText(doc);
    for (const name of Array.isArray(doc.envKey) ? doc.envKey : doc.envKey ? [doc.envKey] : []) extraEnvNames.add(name);
  }
  return sourceFromTexts(texts, undefined, undefined, options);
}

/** A model entry that lists nothing special: tools on, temperature on. */
export const MODEL_PLAIN = { id: 'm-plain' };

export type Responder = (asked: Asked, n: number) => FakeResponse | null;

export interface RunSpec {
  id: string;
  model: string;
  /** The stored protocol (the CLI's own name). Default `openai`. */
  stored?: 'openai' | 'anthropic';
  /** What to call. Default `run` (a whole runAgent). */
  path?: 'run' | 'agent' | 'agentS' | 'fallback' | 'chat' | 'chatS' | 'planner' | 'validate';
  /** A runAgent run with the task planner on (a second request, the planner's, before the agent's turn). */
  planning?: boolean;
  /** Settings of the client (the private configuration store). */
  settings?: Record<string, unknown>;
  /** Environment variables to set for the run. */
  env?: Record<string, string>;
  /** Triples the user approved: the provider id is the run's. */
  approve?: { origin: string; variable: string }[];
  /** Keys stored for an origin of the provider. */
  keys?: { origin: string; key?: string }[];
  /** The answers of the fake network (default: the plain 200 answers). */
  responder?: Responder;
  /** OpenRouter preferences the user set. */
  prefs?: Record<string, unknown>;
  /** The candidate key of validateApiKey (default: the invented key when the run has a stored key, else none). */
  candidate?: string;
  /** A refused connection. */
  down?: boolean;
}

export interface SyntheticRun { cells: Cells; ended: unknown }

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];

/** Runs one call over a synthetic provider and returns what it left behind. */
export async function runSynthetic(spec: RunSpec): Promise<Cells> {
  const stored = spec.stored ?? 'openai';
  await resetWorld([spec.id], { provider: spec.id, model: spec.model, protocol: stored, ...spec.settings });
  for (const [name, value] of Object.entries(spec.env ?? {})) { extraEnvNames.add(name); process.env[name] = value; }
  net.responder = spec.responder ?? null;
  usageState.failNetwork = spec.down === true;
  usageState.prefs = spec.prefs ?? null;
  for (const { origin, variable } of spec.approve ?? []) approveEnvKey({ id: spec.id, origin, variable });
  for (const { origin, key } of spec.keys ?? []) await setApiKey(key ?? FAKE_KEY, spec.id, origin);
  const runtime = { providerId: spec.id, model: spec.model, protocol: stored };
  const streamed: string[] = [];
  let ret: unknown = '<none>';
  let result: unknown = '<none>';
  const path = spec.path ?? 'run';
  const ended = await attempt(async () => {
    switch (path) {
      case 'chat': ret = await chat('hello', []); break;
      case 'chatS': ret = await chat('hello', [], (c) => { streamed.push(c); }); break;
      case 'agent': ret = await agentChat(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime); break;
      case 'agentS': ret = await agentChat(MESSAGES, 'SYS', (c) => { streamed.push(c); }, undefined, undefined, undefined, runtime); break;
      case 'fallback': ret = await agentChatFallback(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime); break;
      case 'planner': ret = await planTasks('task', { name: 'proj', type: 'node', structure: '' }, runtime); break;
      case 'validate': ret = await validateApiKey(spec.candidate ?? ((spec.keys ?? []).length > 0 ? FAKE_KEY : ''), spec.id); break;
      case 'run': {
        makeProject();
        try {
          const ctx = { root: projectRootForRuns(), name: 'p', type: 'node', structure: '', keyFiles: [], fileCount: 0, summary: '' } as never;
          const r = await runAgent(spec.planning ? 'tell me about cats today' : 'hi', ctx, {
            autoVerify: false, usePlanning: spec.planning === true, maxIterations: 3, onChunk: (c: string) => { streamed.push(c); }, modelOverride: runtime,
          });
          result = { success: r.success, iterations: r.iterations, final: r.finalResponse, error: r.error };
        } finally {
          dropProject();
        }
        break;
      }
    }
    return 'ok';
  });
  return collect(ended, ret, result, streamed);
}

/** The request records of a run, typed. */
export interface Req { via: string; method: string; url: string; headers: [string, string][]; body: string }
export const requestsOf = (cells: Cells): Req[] => cells.requests as Req[];
/** The header names of a request, lower-cased, in order. */
export const headerNames = (r: Req): string[] => r.headers.map(([name]) => name.toLowerCase());
/** The value of a header (first, case-insensitive), or undefined. */
export const headerOf = (r: Req, name: string): string | undefined => r.headers.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];
export const bodyOf = (r: Req): Record<string, unknown> => JSON.parse(r.body) as Record<string, unknown>;
