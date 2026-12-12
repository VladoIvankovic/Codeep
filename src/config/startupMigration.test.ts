/**
 * The stored-model migration as it runs for real, against a config file already
 * on disk: since step 3.6a O9 right after the source of the providers is chosen
 * (`reloadProviders`, which every launch that asks the registry calls), no
 * longer at module load, so that the `replacedBy` of the user's providers.json
 * decides. Re-pinned: `loadWith` now loads the module AND reloads the providers.
 *
 * It used to sit inside `migrationVersion < 4`, and every config written since
 * 2026-08-15 records 4 — so each RETIRED_MODEL_REPLACEMENTS entry added after
 * that reached new installs only, and a test of replacementModelFor() passed
 * throughout. Only loading the module over an existing config shows it.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const originalDir = process.env.CODEEP_CONFIG_DIR;
const dirs: string[] = [];

afterEach(() => {
  process.env.CODEEP_CONFIG_DIR = originalDir;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.resetModules();
});

/** Load config/index.ts fresh over a config.json holding `stored` (and a providers.json holding `providers`, when given), and choose the source as a launch does. */
async function loadWith(stored: Record<string, unknown>, providers?: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-migrate-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'config.json'), JSON.stringify(stored));
  if (providers !== undefined) writeFileSync(join(dir, 'providers.json'), JSON.stringify({ schemaVersion: 1, providers }));
  process.env.CODEEP_CONFIG_DIR = dir;
  vi.resetModules();
  const mod = await import('./index');
  const { reloadProviders } = await import('./providerReload');
  await reloadProviders(join(dir, 'providers.json'), { reconcile: false });
  return mod;
}

describe('stored model migration at startup', () => {
  it('runs AFTER the source is chosen: the import alone changes nothing; the replacedBy of the providers file decides (step 3.6a O9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-migrate-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ migrationVersion: 4, provider: 'z.ai', model: 'glm-5.2' }));
    process.env.CODEEP_CONFIG_DIR = dir;
    vi.resetModules();
    const { config } = await import('./index');
    expect(config.get('model')).toBe('glm-5.2');
    // a file in which the user took glm-5.2 back (no replacedBy): it stays
    const { legacyTemplateElement: templateElement } = await import('../providers/__fixtures__/legacySource');
    const zai = templateElement('z.ai') as { models: { list: Array<{ id: string; replacedBy?: string }> } };
    for (const entry of zai.models.list) if (entry.id === 'glm-5.2') delete entry.replacedBy;
    const kept = await loadWith({ migrationVersion: 4, provider: 'z.ai', model: 'glm-5.2' }, [zai]);
    expect(kept.config.get('model')).toBe('glm-5.2');
    // the built-in set (no file) and a file with the template as it is: replaced
    expect((await loadWith({ migrationVersion: 4, provider: 'z.ai', model: 'glm-5.2' })).config.get('model')).toBe('glm-5.3');
    expect((await loadWith({ migrationVersion: 4, provider: 'z.ai', model: 'glm-5.2' }, [templateElement('z.ai')])).config.get('model')).toBe('glm-5.3');
  });

  it('rewrites a retired id in a config that already recorded migrationVersion 4', async () => {
    const { config } = await loadWith({ migrationVersion: 4, provider: 'qwen-token-plan', model: 'qwen3.8-max-preview' });
    expect(config.get('model')).toBe('qwen3.8-max');
    expect(config.get('provider')).toBe('qwen-token-plan');
  });

  it('applies the entries added after the gate closed', async () => {
    const cases: [string, string, string][] = [
      ['z.ai', 'glm-5.2', 'glm-5.3'],
      ['google', 'gemini-3-flash-preview', 'gemini-3.6-flash'],
      // Deprecated by Google on 2026-10-08, each with a named replacement.
      ['google', 'gemini-3.7-flash', 'gemini-3.8-flash'],
      ['google', 'gemini-3.5-flash', 'gemini-3.6-flash'],
      ['openai', 'gpt-5.5', 'gpt-5.6-sol'],
    ];
    for (const [provider, from, to] of cases) {
      const { config } = await loadWith({ migrationVersion: 4, provider, model: from });
      expect(config.get('model'), `${provider}/${from}`).toBe(to);
    }
  });

  // The map runs on every load, so a model Codeep offers must never be in it:
  // a pick of Argon, or of the Flash models that stay, has to survive a launch.
  it('leaves a Google config on a model that is still offered alone', async () => {
    for (const model of ['gemini-4-argon', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']) {
      const { config } = await loadWith({ migrationVersion: 4, provider: 'google', model });
      expect(config.get('model'), model).toBe(model);
    }
  });

  // Alibaba names 3.7 Max for bare qwen3-max, but the Coding Plans do not list
  // it, so the plans land on 3.7 Plus and pay-per-use keeps the named model.
  it('moves bare qwen3-max to a model each Qwen surface accepts', async () => {
    const cases: [string, string][] = [
      ['qwen', 'qwen3.7-plus'],
      ['qwen-cn', 'qwen3.7-plus'],
      ['qwen-api', 'qwen3.7-max'],
      ['qwen-cn-api', 'qwen3.7-max'],
    ];
    for (const [provider, to] of cases) {
      const { config } = await loadWith({ migrationVersion: 4, provider, model: 'qwen3-max' });
      expect(config.get('model'), provider).toBe(to);
    }
  });

  // Codeep's own former fallback, which ModelScope no longer serves.
  it('moves a config still on the old ModelScope fallback', async () => {
    const { config } = await loadWith({ migrationVersion: 4, provider: 'modelscope', model: 'Qwen/Qwen3-Coder-480B-A35B-Instruct' });
    expect(config.get('model')).toBe('Qwen/Qwen3.5-397B-A17B');
  });

  // GPT-6 Astra was moved to Sol here while Chat Completions was the only
  // transport. It is offered again (Responses API, 2026-09-26), and this runs
  // on every load: a leftover entry would undo the pick at every launch.
  it('leaves current, user-controlled and un-retired ids alone', async () => {
    const cases: [string, string][] = [
      ['openai', 'gpt-6-astra'],
      ['openai', 'gpt-6-sol'],
      ['openrouter', 'openai/gpt-6-astra'],
      ['deepseek', 'deepseek-v4-pro'],
      ['z.ai-api', 'glm-5.2'],
      ['anthropic', 'claude-opus-5'],
      ['modelscope', 'Qwen/Qwen3-Coder-30B-A3B-Instruct'],
    ];
    for (const [provider, model] of cases) {
      const { config } = await loadWith({ migrationVersion: 4, provider, model });
      expect(config.get('model'), `${provider}/${model}`).toBe(model);
    }
  });

  // Decided on the stored provider, by the raw id, in one step (registry, step 3.3b). 3.x looked the id up in a plain object:
  // `constructor` found Object, and conf refused to store a function, so the whole module failed to load.
  it('does not take a name of Object.prototype for a retired id, and does not rewrite a canonical spelling', async () => {
    for (const [provider, model] of [['z.ai', 'constructor'], ['z.ai', '__proto__'], ['modelscope', 'toString'], ['z.ai', 'GLM-5.2'], ['z.ai', 'z-ai/glm-5.2']]) {
      const { config } = await loadWith({ migrationVersion: 4, provider, model });
      expect(config.get('model'), `${provider}/${model}`).toBe(model);
    }
  });
});
