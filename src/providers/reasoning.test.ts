import { describe, expect, it } from 'vitest';
import {
  availableTiers,
  defaultShape,
  displayTier,
  isReasoningShape,
  reasoningFields,
  reasoningShape,
  resolveModel,
  resolveTier,
  selectableTiers,
  wireValue,
} from './index';
import type { ProtocolId, ProviderKind, ReasoningSpec, Tier, TierRequest } from './index';

const model = (reasoning: ReasoningSpec | undefined) =>
  resolveModel({ families: reasoning ? [{ match: '*', reasoning }] : [] }, 'm');

describe('tier resolution (SCHEMA 12.1)', () => {
  const cases: Array<[Tier[], TierRequest, Tier | null]> = [
    // the four examples of the text
    [['low', 'high', 'max'], 'medium', 'high'],
    [['high', 'max'], 'low', 'high'],
    [['low', 'medium', 'high'], 'max', 'high'],
    [['low', 'medium', 'high', 'max'], 'max', 'max'],
    // a tier the model has is used as is
    [['low', 'high', 'max'], 'low', 'low'],
    [['low', 'high', 'max'], 'high', 'high'],
    [['low', 'high', 'max'], 'max', 'max'],
    // next higher, else the highest
    [['low', 'max'], 'medium', 'max'],
    [['low', 'max'], 'high', 'max'],
    [['low'], 'max', 'low'],
    [['low'], 'high', 'low'],
    [['medium'], 'low', 'medium'],
    [['max'], 'low', 'max'],
    // auto sends nothing
    [['low', 'high'], 'auto', null],
    [[], 'high', null],
    [[], 'auto', null],
  ];
  it.each(cases)('tiers %j, requested %s gives %s', (tiers, requested, expected) => {
    expect(resolveTier(tiers, requested)).toBe(expected);
  });

  it('does not depend on the order the tiers are listed in', () => {
    expect(resolveTier(['max', 'low', 'high'], 'medium')).toBe('high');
    expect(resolveTier(['high', 'low'], 'max')).toBe('high');
  });

  // Review B2: a tier that is not one of the four names must read as `auto` (send nothing), never as the highest tier.
  // The 3.x code returns no parameter for it (`!REASONING_TIERS.includes(tier)`); a hand-edited or older config
  // ("xhigh", "MAX", a missing value) would otherwise run at maximum effort and maximum cost.
  const garbled: unknown[] = ['bogus', 'MAX', 'Low', 'xhigh', '', ' high', 'high ', 'constructor', '__proto__', 'toString', 'hasOwnProperty', undefined, null, 5, 0, true, {}, ['high']];
  it.each(garbled.map((g) => [g]))('a garbled requested tier (%j) is auto: nothing resolves', (value) => {
    expect(resolveTier(['low', 'high'], value as TierRequest)).toBeNull();
    expect(resolveTier(['low', 'medium', 'high', 'max'], value as TierRequest)).toBeNull();
  });

  it('a garbled requested tier shows as auto and sends nothing', () => {
    const m = model({ tiers: ['low', 'high'], maxSentAs: 'max' });
    for (const value of garbled) {
      expect(displayTier(m, value as TierRequest)).toBe('auto');
      for (const protocol of ['anthropic', 'openai-chat', 'openai-responses', 'gemini'] as const) {
        expect(reasoningFields(m, protocol, 'generic', value as TierRequest, false)).toEqual({});
        expect(reasoningFields(m, protocol, 'generic', value as TierRequest, true)).toEqual({});
      }
    }
  });

  it('a garbled tier still gets the offWithTools value: that rule ignores the tier, auto included (12.2 step 1)', () => {
    const m = model({ tiers: ['low', 'high'], offWithTools: true });
    expect(reasoningFields(m, 'openai-chat', 'generic', 'bogus' as TierRequest, true)).toEqual({ reasoning_effort: 'none' });
    expect(reasoningFields(m, 'openai-chat', 'generic', undefined as unknown as TierRequest, false)).toEqual({});
  });

  it('the four tier names still resolve (the guard does not shut out real tiers)', () => {
    for (const t of ['low', 'medium', 'high', 'max'] as const) {
      expect(resolveTier(['low', 'medium', 'high', 'max'], t)).toBe(t);
    }
  });

  it('the file may list tiers in any order: the resolved model sorts them', () => {
    expect(availableTiers(model({ tiers: ['max', 'low', 'high'] }))).toEqual(['low', 'high', 'max']);
  });

  it('wire value: maxSentAs for max, the name otherwise', () => {
    expect(wireValue({ maxSentAs: 'xhigh' }, 'max')).toBe('xhigh');
    expect(wireValue({ maxSentAs: 'high' }, 'max')).toBe('high');
    expect(wireValue({ maxSentAs: 'xhigh' }, 'high')).toBe('high');
    expect(wireValue({ maxSentAs: 'max' }, 'low')).toBe('low');
  });
});

describe('what the UI shows (SCHEMA 12.1, 12.2)', () => {
  it('displayTier is the resolved tier, or auto', () => {
    const m = model({ tiers: ['low', 'high', 'max'], maxSentAs: 'xhigh' });
    expect(displayTier(m, 'medium')).toBe('high');
    expect(displayTier(m, 'max')).toBe('max'); // the tier, not the wire value
    expect(displayTier(m, 'auto')).toBe('auto');
    expect(displayTier(model(undefined), 'high')).toBe('auto');
  });

  it('selectableTiers is auto plus the tiers, or empty when there is no control', () => {
    expect(selectableTiers(model({ tiers: ['high', 'low'] }))).toEqual(['auto', 'low', 'high']);
    expect(selectableTiers(model(undefined))).toEqual([]);
    expect(selectableTiers(model({ tiers: [] }))).toEqual([]);
    expect(selectableTiers(model({ default: 'low' }))).toEqual([]);
  });
});

describe('request shapes (SCHEMA 12.2)', () => {
  const m = model({ tiers: ['low', 'medium', 'high', 'max'], maxSentAs: 'xhigh' });
  const fields = (protocol: ProtocolId, kind: ProviderKind, tier: TierRequest, tools = false, mm = m) =>
    reasoningFields(mm, protocol, kind, tier, tools);

  it('anthropic: output_config.effort', () => {
    expect(fields('anthropic', 'generic', 'high')).toEqual({ output_config: { effort: 'high' } });
  });
  it('openai-chat: flat reasoning_effort; nested reasoning.effort for kind openrouter', () => {
    expect(fields('openai-chat', 'generic', 'low')).toEqual({ reasoning_effort: 'low' });
    expect(fields('openai-chat', 'google', 'low')).toEqual({ reasoning_effort: 'low' });
    expect(fields('openai-chat', 'ollama', 'low')).toEqual({ reasoning_effort: 'low' });
    expect(fields('openai-chat', 'openrouter', 'low')).toEqual({ reasoning: { effort: 'low' } });
  });
  it('openai-responses: reasoning.effort, also for openrouter', () => {
    expect(fields('openai-responses', 'generic', 'medium')).toEqual({ reasoning: { effort: 'medium' } });
    expect(fields('openai-responses', 'openrouter', 'medium')).toEqual({ reasoning: { effort: 'medium' } });
  });
  it('gemini: generationConfig.thinkingConfig.thinkingLevel', () => {
    expect(fields('gemini', 'google', 'high')).toEqual({ generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } });
  });
  it('the top tier is sent as maxSentAs', () => {
    expect(fields('anthropic', 'generic', 'max')).toEqual({ output_config: { effort: 'xhigh' } });
    expect(fields('gemini', 'google', 'max')).toEqual({ generationConfig: { thinkingConfig: { thinkingLevel: 'xhigh' } } });
  });
  it('defaultShape table', () => {
    expect(defaultShape('anthropic', 'generic')).toBe('output_config.effort');
    expect(defaultShape('openai-chat', 'generic')).toBe('reasoning_effort');
    expect(defaultShape('openai-chat', 'openrouter')).toBe('reasoning.effort');
    expect(defaultShape('openai-responses', 'generic')).toBe('reasoning.effort');
    expect(defaultShape('gemini', 'generic')).toBe('thinkingConfig.thinkingLevel');
  });

  it('auto sends nothing, and so does a model without tiers or without reasoning', () => {
    expect(fields('anthropic', 'generic', 'auto')).toEqual({});
    expect(fields('anthropic', 'generic', 'high', false, model(undefined))).toEqual({});
    expect(fields('anthropic', 'generic', 'high', false, model({ tiers: [] }))).toEqual({});
  });

  it('a tier the model lacks is resolved first (next higher, else the highest)', () => {
    const lowHighMax = model({ tiers: ['low', 'high', 'max'] });
    expect(fields('openai-chat', 'generic', 'medium', false, lowHighMax)).toEqual({ reasoning_effort: 'high' });
    const lowMedHigh = model({ tiers: ['low', 'medium', 'high'] });
    expect(fields('openai-chat', 'generic', 'max', false, lowMedHigh)).toEqual({ reasoning_effort: 'high' });
  });

  it('never sends a disabled value for any tier, auto included (SCHEMA 12.2 last paragraph)', () => {
    for (const tier of ['auto', 'low', 'medium', 'high', 'max'] as TierRequest[]) {
      for (const protocol of ['anthropic', 'openai-chat', 'openai-responses', 'gemini'] as ProtocolId[]) {
        expect(JSON.stringify(fields(protocol, 'generic', tier, true))).not.toMatch(/none|off|disabled/);
      }
    }
  });
});

describe('param (SCHEMA 12)', () => {
  const tiers: Tier[] = ['low', 'high', 'max'];

  it('a map keyed by protocol: Z.AI on the Anthropic wire sends the flat field', () => {
    const m = model({ tiers, param: { anthropic: 'reasoning_effort' } });
    expect(reasoningFields(m, 'anthropic', 'generic', 'high', true)).toEqual({ reasoning_effort: 'high' });
    // a protocol the map does not name keeps its default
    expect(reasoningFields(m, 'openai-chat', 'generic', 'high', true)).toEqual({ reasoning_effort: 'high' });
    expect(reasoningFields(m, 'openai-responses', 'generic', 'high', true)).toEqual({ reasoning: { effort: 'high' } });
  });

  it('a string applies to every protocol', () => {
    const m = model({ tiers, param: 'reasoning.effort' });
    expect(reasoningFields(m, 'anthropic', 'generic', 'low', false)).toEqual({ reasoning: { effort: 'low' } });
    expect(reasoningFields(m, 'openai-chat', 'generic', 'low', false)).toEqual({ reasoning: { effort: 'low' } });
    expect(reasoningFields(m, 'gemini', 'generic', 'low', false)).toEqual({ reasoning: { effort: 'low' } });
  });

  it('an unknown shape name is ignored: the default applies', () => {
    const asString = model({ tiers, param: 'bogus' });
    expect(reasoningFields(asString, 'anthropic', 'generic', 'low', false)).toEqual({ output_config: { effort: 'low' } });
    const asMap = model({ tiers, param: { anthropic: 'bogus' } });
    expect(reasoningFields(asMap, 'anthropic', 'generic', 'low', false)).toEqual({ output_config: { effort: 'low' } });
  });

  it('a map key that is a property of Object.prototype is not a protocol', () => {
    const m = model({ tiers, param: { constructor: 'reasoning.effort' } });
    expect(reasoningFields(m, 'anthropic', 'generic', 'low', false)).toEqual({ output_config: { effort: 'low' } });
    expect(reasoningShape({ param: { constructor: 'reasoning.effort' } }, 'anthropic', 'generic')).toBe('output_config.effort');
  });

  it('reasoningShape and isReasoningShape', () => {
    expect(reasoningShape(undefined, 'gemini', 'generic')).toBe('thinkingConfig.thinkingLevel');
    expect(reasoningShape({ param: { gemini: 'reasoning_effort' } }, 'gemini', 'generic')).toBe('reasoning_effort');
    expect(isReasoningShape('reasoning_effort')).toBe(true);
    expect(isReasoningShape('nope')).toBe(false);
    expect(isReasoningShape(5)).toBe(false);
  });
});

describe('offWithTools (SCHEMA 12, 12.2 step 1)', () => {
  const m = model({ tiers: ['low', 'medium', 'high', 'max'], offWithTools: true });

  it('on openai-chat with tools the value is none, whatever the tier, auto included', () => {
    for (const tier of ['auto', 'low', 'medium', 'high', 'max'] as TierRequest[]) {
      expect(reasoningFields(m, 'openai-chat', 'generic', tier, true)).toEqual({ reasoning_effort: 'none' });
    }
  });

  it('uses the shape of the request: nested for openrouter', () => {
    expect(reasoningFields(m, 'openai-chat', 'openrouter', 'high', true)).toEqual({ reasoning: { effort: 'none' } });
    const withParam = model({ tiers: ['low'], offWithTools: true, param: { 'openai-chat': 'reasoning.effort' } });
    expect(reasoningFields(withParam, 'openai-chat', 'generic', 'auto', true)).toEqual({ reasoning: { effort: 'none' } });
  });

  it('never on openai-responses', () => {
    expect(reasoningFields(m, 'openai-responses', 'generic', 'high', true)).toEqual({ reasoning: { effort: 'high' } });
    expect(reasoningFields(m, 'openai-responses', 'generic', 'auto', true)).toEqual({});
  });

  it('not without tools: the normal rule applies', () => {
    expect(reasoningFields(m, 'openai-chat', 'generic', 'high', false)).toEqual({ reasoning_effort: 'high' });
    expect(reasoningFields(m, 'openai-chat', 'generic', 'auto', false)).toEqual({});
  });

  it('not on other protocols', () => {
    expect(reasoningFields(m, 'anthropic', 'generic', 'auto', true)).toEqual({});
    expect(reasoningFields(m, 'anthropic', 'generic', 'high', true)).toEqual({ output_config: { effort: 'high' } });
  });

  it('acts even when the model has no tiers', () => {
    const noTiers = model({ offWithTools: true });
    expect(reasoningFields(noTiers, 'openai-chat', 'generic', 'auto', true)).toEqual({ reasoning_effort: 'none' });
  });

  it('is off by default', () => {
    expect(reasoningFields(model({ tiers: ['low'] }), 'openai-chat', 'generic', 'auto', true)).toEqual({});
  });
});

describe('result objects', () => {
  it('are fresh on every call', () => {
    const m = model({ tiers: ['low'] });
    const a = reasoningFields(m, 'anthropic', 'generic', 'low', false) as any;
    a.output_config.effort = 'changed';
    expect(reasoningFields(m, 'anthropic', 'generic', 'low', false)).toEqual({ output_config: { effort: 'low' } });
  });
});
