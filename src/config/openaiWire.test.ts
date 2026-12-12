import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_OPENAI_WIRE_API, openAIWireSetting } from './openaiWire';
// the oracle: the 3.x functions this file replaced stay in the old catalogue until step 3.7 and are compared with here
import * as legacy from '../providers/__fixtures__/legacyCatalogue';

const saved = process.env.CODEEP_OPENAI_WIRE_API;
afterEach(() => {
  if (saved === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
  else process.env.CODEEP_OPENAI_WIRE_API = saved;
});

const ENVS: Array<string | undefined> = [undefined, '', ' ', 'auto', 'chat', 'responses', ' RESPONSES ', 'Chat', 'AUTO', 'junk', 'chat\n', 'respons', 'responses2'];
const CONFIGS: unknown[] = [undefined, null, '', ' ', 'auto', 'chat', 'responses', ' Chat ', 'RESPONSES', 'junk', 0, 5, true, false, {}, [], ['chat'], 'chat\t'];

describe('openAIWireSetting (H1: the switch moved out of the old catalogue)', () => {
  it('is the old function on every combination of environment value and config value', () => {
    let compared = 0;
    for (const env of ENVS) {
      for (const cfg of CONFIGS) {
        if (env === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
        else process.env.CODEEP_OPENAI_WIRE_API = env;
        expect(openAIWireSetting(cfg), `env ${JSON.stringify(env)} config ${JSON.stringify(cfg)}`).toBe(legacy.openAIWireSetting(cfg));
        compared += 1;
      }
    }
    expect(compared).toBe(ENVS.length * CONFIGS.length);
  });

  it('is the same function when called with no argument at all', () => {
    for (const env of ENVS) {
      if (env === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
      else process.env.CODEEP_OPENAI_WIRE_API = env;
      expect(openAIWireSetting()).toBe(legacy.openAIWireSetting());
    }
  });

  it('the default is auto, as before', () => {
    expect(DEFAULT_OPENAI_WIRE_API).toBe('auto');
    expect(DEFAULT_OPENAI_WIRE_API).toBe(legacy.DEFAULT_OPENAI_WIRE_API);
    delete process.env.CODEEP_OPENAI_WIRE_API;
    expect(openAIWireSetting(undefined)).toBe('auto');
  });

  it('the environment wins over the config value, trims and lower-cases; an unknown value at either level is ignored', () => {
    process.env.CODEEP_OPENAI_WIRE_API = '  RESPONSES ';
    expect(openAIWireSetting('chat')).toBe('responses');
    process.env.CODEEP_OPENAI_WIRE_API = 'junk';
    expect(openAIWireSetting(' Chat ')).toBe('chat');
    expect(openAIWireSetting('junk')).toBe('auto');
    delete process.env.CODEEP_OPENAI_WIRE_API;
    expect(openAIWireSetting(5)).toBe('auto');
    expect(openAIWireSetting(null)).toBe('auto');
  });

  it('reads the environment on every call (no caching)', () => {
    process.env.CODEEP_OPENAI_WIRE_API = 'chat';
    expect(openAIWireSetting()).toBe('chat');
    process.env.CODEEP_OPENAI_WIRE_API = 'responses';
    expect(openAIWireSetting()).toBe('responses');
  });
});
