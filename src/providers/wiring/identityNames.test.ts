/**
 * The proof that a changed system prompt differs in the NAME and nothing else (step 3.5a N6), and the negative controls of the two allowances that use it
 * (allowlist.ts for corpus.json, usageAllowlist.ts for usage.json).
 */
import { describe, expect, it } from 'vitest';
import { canonValue, tokenOf } from './corpusMocks';
import { CHANGED_PROVIDERS, NEW_IDENTITY_NAMES, nameChanged, oldIdentityName, undoIdentityNames } from './identityNames';
import { ALLOWANCES, classify } from './allowlist';
import type { FieldDifference } from './corpus';
import { ALLOWANCES as USAGE_ALLOWANCES, classify as classifyUsage } from './usageAllowlist';
import type { CellDifference } from './usage';
import { providerFor } from '../../config/providerRegistry';
import { BUILT_IN_IDS } from './cloneSource';

/** A long prompt of the shape chat() builds, with `name` in the identity sentence. */
const prompt = (name: string, extra = ''): string =>
  `You are Codeep, an AI coding assistant. You are running on the \`m\` model via ${name}. If asked which model or provider you are, answer truthfully with these details — do not claim to be a different model. Always respond in English, regardless of what language the user writes in.${extra}`;
/** The recorded token of the prompt under the OLD name, and the live token (registered the way the fake network registers it) under the NEW one. */
const recorded = (provider: string, extra = ''): string => tokenOf(prompt(oldIdentityName(provider), extra));
const live = (provider: string, extra = '', name: string = NEW_IDENTITY_NAMES[provider]): string => canonValue(prompt(name, extra)) as string;

describe('the two tables', () => {
  it('the NEW names are the names of the 24 templates, written out here; the OLD names are the table of 3.4 and the raw id', () => {
    expect(Object.keys(NEW_IDENTITY_NAMES).sort()).toEqual([...BUILT_IN_IDS].sort());
    for (const id of BUILT_IN_IDS) expect(NEW_IDENTITY_NAMES[id], id).toBe(providerFor(id)!.name);
    expect(oldIdentityName('z.ai-cn-api')).toBe('Z.AI');
    expect(oldIdentityName('ollama')).toBe('Ollama (local)');
    expect(oldIdentityName('qwen-token-plan')).toBe('qwen-token-plan');
    expect(oldIdentityName('constructor')).toBe('constructor'); // the raw id, never a function of Object.prototype
  });

  it('18 of the 24 names changed, 6 did not', () => {
    expect(CHANGED_PROVIDERS).toHaveLength(18);
    expect(BUILT_IN_IDS.filter((id) => !nameChanged(id)).sort()).toEqual(['anthropic', 'deepseek', 'minimax', 'ollama', 'openai', 'openrouter']);
  });
});

describe('undoIdentityNames', () => {
  it('turns the live token of a prompt with the new name into the recorded token of the same prompt with the old one, for every changed provider', () => {
    for (const provider of CHANGED_PROVIDERS) {
      expect(live(provider)).not.toBe(recorded(provider));
      expect(undoIdentityNames(live(provider), provider), provider).toBe(recorded(provider));
    }
  });

  it('works inside cells (arrays and objects) and leaves everything else as it is', () => {
    const cells = { requests: [{ body: { messages: [{ role: 'system', content: live('z.ai') }, { role: 'user', content: 'hello' }] } }], n: 3 };
    expect(undoIdentityNames(cells, 'z.ai')).toEqual({ requests: [{ body: { messages: [{ role: 'system', content: recorded('z.ai') }, { role: 'user', content: 'hello' }] } }], n: 3 });
    expect(cells.requests[0].body.messages[0].content).toBe(live('z.ai')); // a copy: the input is not changed
  });

  it('does NOT excuse a prompt that differs in anything else: one more word, another language line, text before the sentence', () => {
    for (const extra of [' Be brief.', ' ']) expect(undoIdentityNames(live('z.ai', extra), 'z.ai')).not.toBe(recorded('z.ai'));
    expect(undoIdentityNames(live('z.ai', ' Be brief.'), 'z.ai')).not.toBe(recorded('z.ai', ''));
  });

  it('does NOT excuse another name: the new name of ANOTHER provider, a made-up name, the old name itself', () => {
    expect(undoIdentityNames(live('z.ai', '', NEW_IDENTITY_NAMES.qwen), 'z.ai')).toBe(live('z.ai', '', NEW_IDENTITY_NAMES.qwen));
    expect(undoIdentityNames(live('z.ai', '', 'Totally Z.AI'), 'z.ai')).toBe(live('z.ai', '', 'Totally Z.AI'));
    // the old name is what the recording holds: nothing to undo (and the token is not one that was registered under another name)
    expect(undoIdentityNames(recorded('z.ai'), 'z.ai')).toBe(recorded('z.ai'));
  });

  it('does nothing for a provider whose name did not change, for an unknown token and for a string that is no token', () => {
    expect(undoIdentityNames(live('openai'), 'openai')).toBe(live('openai'));
    expect(undoIdentityNames('<123:deadbeef>', 'z.ai')).toBe('<123:deadbeef>');
    expect(undoIdentityNames('hello', 'z.ai')).toBe('hello');
    expect(undoIdentityNames(live('z.ai'), 'no-such-provider')).toBe(live('z.ai'));
  });
});

const fieldDiff = (path: string, provider: string, field: string, old: string, now: string): FieldDifference => ({
  key: 'k', spec: { path, provider, model: 'm', tier: 'auto', tools: 0, maxTokens: 1, temperature: 0.7, variant: '' } as never, field, old: JSON.stringify(old), new: JSON.stringify(now),
});

describe('allowlist.ts (corpus.json): the identity-name entry stays narrow', () => {
  const field = 'r[0].body.messages[0].content';

  it('explains the name change of the prompt of a plain chat(), for the provider whose name changed', () => {
    expect(ALLOWANCES.map((a) => a.id)).toContain('N6-identity-name');
    expect(classify(fieldDiff('chat-openai', 'z.ai', field, recorded('z.ai'), live('z.ai')))).toBe('N6-identity-name');
    expect(classify(fieldDiff('chat-anthropic', 'kimi', 'r[0].body.system[0].text', recorded('kimi'), live('kimi')))).toBe('N6-identity-name');
  });

  it('refuses everything near it: a prompt with another change, another provider, a provider whose name did not change, an agent path, another field, a made-up name', () => {
    expect(classify(fieldDiff('chat-openai', 'z.ai', field, recorded('z.ai'), live('z.ai', ' Be brief.')))).toBeNull();
    expect(classify(fieldDiff('chat-openai', 'z.ai', field, recorded('z.ai'), live('qwen')))).toBeNull();
    expect(classify(fieldDiff('chat-openai', 'openai', field, recorded('openai'), live('openai', ' Be brief.')))).toBeNull();
    expect(classify(fieldDiff('agent-openai', 'z.ai', field, recorded('z.ai'), live('z.ai')))).toBeNull();
    expect(classify(fieldDiff('chat-openai', 'z.ai', 'r[0].body.messages[1].content', recorded('z.ai'), live('z.ai')))).toBeNull();
    expect(classify(fieldDiff('chat-openai', 'z.ai', field, recorded('z.ai'), live('z.ai', '', 'Totally Z.AI')))).toBeNull();
    // the same token twice is no difference of the name
    expect(classify(fieldDiff('chat-openai', 'z.ai', field, recorded('z.ai'), recorded('z.ai')))).toBeNull();
    // a recorded token that is not the old-name form of this prompt
    expect(classify(fieldDiff('chat-openai', 'z.ai', field, '<697:00000000>', live('z.ai')))).toBeNull();
  });
});

describe('usageAllowlist.ts (usage.json): the identity-name entry stays narrow', () => {
  const cells = (token: string): Record<string, unknown> => ({ ended: 'ok', requests: [{ via: 'fetch', url: 'https://x/v1/chat/completions', body: { messages: [{ role: 'system', content: token }, { role: 'user', content: 'hello' }] } }] });
  const usageDiff = (provider: string, oldToken: string, newToken: string, mutate: (c: Record<string, unknown>) => void = () => {}): CellDifference => {
    const now = cells(newToken);
    mutate(now);
    return { key: 'k', spec: { kind: 'body', provider, model: 'm', cls: 'catalogue', scenario: 'chat|openai|none' }, field: 'requests[0].body.messages[0].content', old: oldToken, new: newToken, oldCells: cells(oldToken), newCells: now };
  };
  const map = new Map<string, Record<string, unknown>>();

  it('explains the name and nothing else', () => {
    expect(USAGE_ALLOWANCES.map((a) => a.id)).toContain('N6-identity-name');
    expect(classifyUsage(usageDiff('z.ai', recorded('z.ai'), live('z.ai')), map)).toBe('N6-identity-name');
  });

  it('refuses the name plus ONE more changed cell, another provider, an unchanged provider, a made-up name, a tampered prompt', () => {
    expect(classifyUsage(usageDiff('z.ai', recorded('z.ai'), live('z.ai'), (c) => { c.ended = 'throw: x'; }), map)).toBeNull();
    expect(classifyUsage(usageDiff('z.ai', recorded('z.ai'), live('z.ai'), (c) => { (c.requests as { url: string }[])[0].url = 'https://elsewhere/v1/chat/completions'; }), map)).toBeNull();
    expect(classifyUsage(usageDiff('z.ai', recorded('z.ai'), live('qwen')), map)).toBeNull();
    expect(classifyUsage(usageDiff('openai', recorded('openai'), live('openai', ' Be brief.')), map)).toBeNull();
    expect(classifyUsage(usageDiff('z.ai', recorded('z.ai'), live('z.ai', '', 'Totally Z.AI')), map)).toBeNull();
    expect(classifyUsage(usageDiff('z.ai', recorded('z.ai'), live('z.ai', ' Be brief.')), map)).toBeNull();
  });
});
