import { describe, expect, it } from 'vitest';
import {
  RESPONSES_OUTPUT_MINIMUM,
  RESPONSES_OUTPUT_MINIMUM_AT_MAX,
  applyOutputCaps,
  minRequestTimeoutMs,
  outputFloor,
  outputLimit,
  requestTimeoutMs,
} from './index';

describe('floor(model, T) (SCHEMA 13)', () => {
  const both = { outputFloor: { default: 32768, max: 65536 } };
  it('is 0 without outputFloor', () => {
    expect(outputFloor({}, 'max')).toBe(0);
    expect(outputFloor({}, 'auto')).toBe(0);
  });
  it('max uses outputFloor.max, every other tier (auto included) uses outputFloor.default', () => {
    expect(outputFloor(both, 'max')).toBe(65536);
    for (const t of ['auto', 'low', 'medium', 'high'] as const) expect(outputFloor(both, t)).toBe(32768);
  });
  it('max falls back to default; default falls back to 0', () => {
    expect(outputFloor({ outputFloor: { default: 100 } }, 'max')).toBe(100);
    expect(outputFloor({ outputFloor: { max: 200 } }, 'max')).toBe(200);
    expect(outputFloor({ outputFloor: { max: 200 } }, 'high')).toBe(0);
    expect(outputFloor({ outputFloor: {} }, 'max')).toBe(0);
  });
  it('uses the tier the user chose, not the resolved one', () => {
    // a model with tiers [low, high] gets "medium" resolved to high; the floor still looks at "medium"
    expect(outputFloor(both, 'medium')).toBe(32768);
  });
});

describe('caps (SCHEMA 13)', () => {
  it('the smallest of the defined caps', () => {
    expect(applyOutputCaps(200000, { providerMax: 131072, modelMax: 128000 })).toBe(128000);
    expect(applyOutputCaps(200000, { providerMax: 100, modelMax: 128000 })).toBe(100);
    expect(applyOutputCaps(200000, { providerMax: 131072 })).toBe(131072);
    expect(applyOutputCaps(200000, { modelMax: 5 })).toBe(5);
  });
  it('undefined and null caps do not apply; a cap above the request does not raise it', () => {
    expect(applyOutputCaps(10, {})).toBe(10);
    expect(applyOutputCaps(10, { providerMax: null, modelMax: undefined })).toBe(10);
    expect(applyOutputCaps(10, { providerMax: 999 })).toBe(10);
  });
});

describe('outputLimit (SCHEMA 13)', () => {
  const claude = { outputFloor: { default: 32768, max: 65536 }, maxOutputTokens: 128000 };

  it('n = max(R, client constants, floor)', () => {
    expect(outputLimit({ requested: 8192, protocol: 'anthropic', tier: 'auto', model: {} })).toBe(8192);
    expect(outputLimit({ requested: 8192, protocol: 'anthropic', tier: 'auto', model: claude })).toBe(32768);
    expect(outputLimit({ requested: 8192, clientMinimums: [16384], protocol: 'anthropic', tier: 'auto', model: {} })).toBe(16384);
    expect(outputLimit({ requested: 8192, clientMinimums: [16384], protocol: 'anthropic', tier: 'auto', model: claude })).toBe(32768);
    expect(outputLimit({ requested: 100000, clientMinimums: [16384], protocol: 'anthropic', tier: 'max', model: claude })).toBe(100000);
  });

  it('the floor of max applies when the user chose max', () => {
    expect(outputLimit({ requested: 1000, protocol: 'anthropic', tier: 'max', model: claude })).toBe(65536);
  });

  it('openai-responses adds 32768 (65536 at max) because reasoning counts inside max_output_tokens', () => {
    expect(RESPONSES_OUTPUT_MINIMUM).toBe(32768);
    expect(RESPONSES_OUTPUT_MINIMUM_AT_MAX).toBe(65536);
    expect(outputLimit({ requested: 4096, protocol: 'openai-responses', tier: 'high', model: {} })).toBe(32768);
    expect(outputLimit({ requested: 4096, protocol: 'openai-responses', tier: 'max', model: {} })).toBe(65536);
    expect(outputLimit({ requested: 4096, protocol: 'openai-responses', tier: 'auto', model: {} })).toBe(32768);
    expect(outputLimit({ requested: 90000, protocol: 'openai-responses', tier: 'max', model: {} })).toBe(90000);
    // other protocols do not get it
    expect(outputLimit({ requested: 4096, protocol: 'openai-chat', tier: 'max', model: {} })).toBe(4096);
  });

  it('then the caps: provider quirk and model cap, each only when defined', () => {
    expect(outputLimit({ requested: 200000, protocol: 'openai-chat', tier: 'auto', providerMax: 131072, model: {} })).toBe(131072);
    expect(outputLimit({ requested: 200000, protocol: 'anthropic', tier: 'auto', model: claude })).toBe(128000);
    expect(outputLimit({ requested: 200000, protocol: 'anthropic', tier: 'auto', providerMax: 64000, model: claude })).toBe(64000);
  });

  it('a cap below the floor wins: the floor is a wish, the cap is a limit', () => {
    expect(outputLimit({ requested: 1000, protocol: 'anthropic', tier: 'auto', providerMax: 4000, model: claude })).toBe(4000);
    expect(outputLimit({ requested: 1000, protocol: 'openai-responses', tier: 'max', providerMax: 8192, model: {} })).toBe(8192);
  });

  it('ignores nonsense inputs instead of returning NaN', () => {
    expect(outputLimit({ requested: NaN, protocol: 'anthropic', tier: 'auto', model: claude })).toBe(32768);
    expect(outputLimit({ requested: -5, clientMinimums: [NaN, -1], protocol: 'anthropic', tier: 'auto', model: {} })).toBe(0);
    expect(outputLimit({ requested: Infinity, protocol: 'anthropic', tier: 'auto', model: {} })).toBe(0);
  });
});

// Review B43: a negative number from a hand-built model must read as "none", not be used as a limit or a floor.
describe('negative numbers are no limit and no floor', () => {
  it('a negative floor, requested limit, client minimum and timeout count as 0', () => {
    expect(outputFloor({ outputFloor: { default: -3 } }, 'auto')).toBe(0);
    expect(outputFloor({ outputFloor: { default: -3, max: -9 } }, 'max')).toBe(0);
    expect(outputLimit({ requested: -5, clientMinimums: [-7], protocol: 'anthropic', tier: 'auto', model: { outputFloor: { default: -2 } } })).toBe(0);
    expect(outputLimit({ requested: 100, clientMinimums: [-7], protocol: 'anthropic', tier: 'auto', model: { outputFloor: { default: -2 } } })).toBe(100);
    expect(minRequestTimeoutMs({ requestTimeoutMs: -5 })).toBe(0);
    expect(requestTimeoutMs(10, { requestTimeoutMs: -5 })).toBe(10);
  });
});

describe('timeouts (SCHEMA 13)', () => {
  it('minRequestTimeoutMs is the model value or 0', () => {
    expect(minRequestTimeoutMs({ requestTimeoutMs: 300000 })).toBe(300000);
    expect(minRequestTimeoutMs({ requestTimeoutMs: 0 })).toBe(0);
  });
  it('plain requests use max(client timeout, model minimum)', () => {
    expect(requestTimeoutMs(60000, { requestTimeoutMs: 300000 })).toBe(300000);
    expect(requestTimeoutMs(600000, { requestTimeoutMs: 300000 })).toBe(600000);
    expect(requestTimeoutMs(60000, { requestTimeoutMs: 0 })).toBe(60000);
  });
  it('agent turns ignore the model value', () => {
    expect(requestTimeoutMs(60000, { requestTimeoutMs: 300000 }, { agentTurn: true })).toBe(60000);
    expect(requestTimeoutMs(60000, { requestTimeoutMs: 300000 }, { agentTurn: false })).toBe(300000);
  });
});
