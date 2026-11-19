/**
 * Step 3.5c1 O10 (review F03): the oracle of the protocol choice stays after the protocol picker left the command set.
 *
 * wire.json (recorded from the 3.14.0 code, never recorded again) holds, in its `proto` cells, the protocols 3.14.0 offered for every built-in provider and the one it started
 * on: e.g. z.ai `{default: openai, offered: [anthropic, openai]}`. They are the ORACLE here, read from the recorded corpus, never from the code under test:
 *   - `/provider use <id> <protocol>` accepts EXACTLY the offered set (the stored names mapped to the names of the file: openai -> openai-chat, anthropic -> anthropic) and
 *     refuses every other protocol name of the file;
 *   - `/provider use <id>` without a protocol, from another provider, stores the recorded `default` (O3: "no difference for the 24");
 *   - every probe id of the corpus (unknown, prototype-named) is refused and writes nothing.
 * Only the cells of class `catalogue` give a set (one per provider); the probe ids gave z.ai's menu in 3.14.0 through the fallback of getCurrentProvider, which is not a
 * set that `use <probe id>` may accept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleCommand, type AppCommandContext } from '../../renderer/commands';
import { config } from '../../config/index';
import { resetProviderSource } from '../../config/providerRegistry';

interface Corpus { shapes: Array<Record<string, unknown>>; cases: Record<string, number> }
const corpus = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'wire.json'), 'utf8')) as Corpus;

/** The stored name of 3.14.0 -> the name of the file (SCHEMA 3). */
const FILE_NAME_OF = (stored: string): string => (stored === 'openai' ? 'openai-chat' : stored);
const FILE_PROTOCOLS = ['openai-chat', 'anthropic', 'openai-responses', 'gemini'];

const recorded = Object.entries(corpus.cases)
  .map(([key, at]) => ({ spec: JSON.parse(key) as [string, string, string, string, string], cells: corpus.shapes[at] }))
  .filter((c) => c.spec[0] === 'proto');
const oracle = recorded
  .filter((c) => c.spec[3] === 'catalogue')
  .map((c) => ({ id: c.spec[1], start: FILE_NAME_OF(String(c.cells.default)), offered: (c.cells.offered as string[]).map(FILE_NAME_OF) }));
const probes = [...new Set(Object.keys(corpus.cases).map((key) => JSON.parse(key) as string[]).filter((s) => s[0] === 'protocol' && s[3] !== 'catalogue').map((s) => s[1]))];

function makeCtx() {
  const notices: string[] = [];
  /** The system messages (step 3.5c4b B1: a sentence of /provider wider than 72 cells goes there instead of the toast). */
  const messages: string[] = [];
  const app = { notify: (m: string) => { notices.push(m); }, notifyWarn: (m: string) => { notices.push(m); }, addMessage: (m: { content: string }) => { messages.push(m.content); }, showSelect: vi.fn(), getMessages: () => [], setMessages: () => {} };
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, notices, messages };
}

const SAVED = ['provider', 'model', 'protocol'] as const;
const saved: Record<string, unknown> = {};
beforeEach(() => { for (const k of SAVED) saved[k] = config.get(k); resetProviderSource(); });
afterEach(() => { resetProviderSource(); for (const k of SAVED) config.set(k, saved[k] as never); });

/** Starts every case from another provider than the one under test, on its first protocol. */
const startElsewhere = (id: string): void => {
  const other = id === 'grok' ? 'kimi' : 'grok';
  config.set('provider', other);
  config.set('protocol', 'openai');
  config.set('model', 'before');
};

describe('the recorded proto cells are the oracle of /provider use (3.14.0, wire.json)', () => {
  it('the oracle has the 24 built-in providers and the 12 probe ids', () => {
    expect(oracle).toHaveLength(24);
    expect(probes).toHaveLength(12);
    expect(oracle.find((o) => o.id === 'z.ai')).toEqual({ id: 'z.ai', start: 'openai-chat', offered: ['anthropic', 'openai-chat'] });
  });

  for (const { id, start, offered } of oracle) {
    it(`${id}: accepts exactly ${[...offered].sort().join(', ')}; without a protocol it starts on ${start}`, async () => {
      for (const protocol of FILE_PROTOCOLS) {
        startElsewhere(id);
        const { ctx, notices } = makeCtx();
        await handleCommand('provider', ['use', id, protocol], ctx);
        if (offered.includes(protocol)) {
          expect(notices[0], `${id} ${protocol}`).toMatch(new RegExp(`^Provider: .+ \\(${protocol}\\)$`));
          expect(config.get('provider'), `${id} ${protocol}`).toBe(id);
          expect(FILE_NAME_OF(config.get('protocol')), `${id} ${protocol}`).toBe(protocol);
        } else {
          expect(notices, `${id} ${protocol}`).toHaveLength(1);
          expect(notices[0], `${id} ${protocol}`).toMatch(new RegExp(`: "${protocol}" is not one of them\\.$`));
          expect(config.get('provider'), `${id} ${protocol}`).not.toBe(id);
        }
      }
      startElsewhere(id);
      const { ctx } = makeCtx();
      await handleCommand('provider', ['use', id], ctx);
      expect(config.get('provider')).toBe(id);
      expect(FILE_NAME_OF(config.get('protocol'))).toBe(start);
    });
  }

  it('every probe id of the corpus is refused and nothing is written', async () => {
    for (const id of probes) {
      for (const protocol of [undefined, 'openai-chat', 'anthropic']) {
        startElsewhere('z.ai');
        const { ctx, notices, messages } = makeCtx();
        await handleCommand('provider', protocol === undefined ? ['use', id] : ['use', id, protocol], ctx);
        // re-pinned in step 3.5c4b B1: the sentence is a toast up to 72 cells and a system message past it (an id of 11 cells or more): said once, either way
        const said = [...notices, ...messages];
        expect(said, JSON.stringify([id, protocol])).toHaveLength(1);
        expect(said[0], JSON.stringify([id, protocol])).toMatch(/^Unknown provider: /);
        expect([config.get('provider'), config.get('protocol'), config.get('model')], JSON.stringify([id, protocol])).toEqual(['grok', 'openai', 'before']);
      }
    }
  });
});
