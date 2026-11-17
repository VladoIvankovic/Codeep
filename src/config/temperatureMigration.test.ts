/**
 * Step 3.6b O3: the one-shot migration of the temperature as it runs for real, at the import of config/index.ts over a config.json already on disk
 * (each case loads the module fresh over a folder of its own, CODEEP_CONFIG_DIR). And the fact it rests on, measured: `conf` writes its defaults into
 * config.json, so every 3.x configuration holds the 3.x default 0.7 whether or not the user ever chose it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import Conf from 'conf';

const originalDir = process.env.CODEEP_CONFIG_DIR;
const dirs: string[] = [];

afterEach(() => {
  process.env.CODEEP_CONFIG_DIR = originalDir;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.resetModules();
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-temperature-'));
  dirs.push(dir);
  return dir;
}

/** config/index.ts loaded fresh over `dir` (holding `stored` in config.json when given), as a launch loads it. */
async function launch(dir: string, stored?: Record<string, unknown>) {
  if (stored !== undefined) writeFileSync(join(dir, 'config.json'), JSON.stringify(stored));
  process.env.CODEEP_CONFIG_DIR = dir;
  vi.resetModules();
  return import('./index');
}
const onDisk = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as Record<string, unknown>;

describe('the fact O3 rests on (conf 13, as Codeep opens it)', () => {
  it('a first start writes the defaults into config.json: a 3.x configuration holds 0.7 though nobody chose it', () => {
    const dir = folder();
    expect(existsSync(join(dir, 'config.json'))).toBe(false);
    const store = new Conf<Record<string, unknown>>({ projectName: 'codeep', cwd: dir, defaults: { temperature: 0.7, maxTokens: 32768 }, configFileMode: 0o600 });
    expect(store.get('temperature')).toBe(0.7);
    expect(onDisk(dir)).toEqual({ temperature: 0.7, maxTokens: 32768 });
  });

  it('a fresh 4.0 configuration holds null (Default) and records migration 5', async () => {
    const dir = folder();
    const { config, userTemperature } = await launch(dir);
    expect(config.get('temperature')).toBeNull();
    expect(userTemperature()).toBeNull();
    expect(onDisk(dir).temperature).toBeNull();
    expect(onDisk(dir).migrationVersion).toBe(5);
  });
});

describe('the one-shot migration of the temperature (MIGRATION_VERSION 5)', () => {
  it('a 3.x configuration with 0.7 starts 4.0 with Default, once, and stays Default on the next starts', async () => {
    const dir = folder();
    const first = await launch(dir, { migrationVersion: 4, temperature: 0.7, maxTokens: 32768 });
    expect(first.config.get('temperature')).toBeNull();
    expect(first.userTemperature()).toBeNull();
    expect(onDisk(dir).temperature).toBeNull();
    expect(onDisk(dir).migrationVersion).toBe(5);
    const again = await launch(dir);
    expect(again.config.get('temperature')).toBeNull();
    expect(onDisk(dir).migrationVersion).toBe(5);
  });

  it('a 3.x value other than 0.7 is kept', async () => {
    for (const t of [0.4, 0, 1, 1.5, 2, 0.69, 0.71]) {
      const dir = folder();
      const { config, userTemperature } = await launch(dir, { migrationVersion: 4, temperature: t });
      expect(config.get('temperature'), String(t)).toBe(t);
      expect(userTemperature(), String(t)).toBe(t);
    }
  });

  it('a user who sets 0.7 after the migration keeps it: the migration never runs again', async () => {
    const dir = folder();
    const first = await launch(dir, { migrationVersion: 4, temperature: 0.7 });
    expect(first.config.get('temperature')).toBeNull();
    first.config.set('temperature', 0.7);
    const second = await launch(dir);
    expect(second.config.get('temperature')).toBe(0.7);
    expect(second.userTemperature()).toBe(0.7);
    const third = await launch(dir);
    expect(third.userTemperature()).toBe(0.7);
  });

  it('a configuration already at 5 is not touched, a 0.7 in it included; an older one (version 0) is migrated too', async () => {
    const at5 = folder();
    expect((await launch(at5, { migrationVersion: 5, temperature: 0.7 })).userTemperature()).toBe(0.7);
    const old = folder();
    const { config } = await launch(old, { migrationVersion: 0, temperature: 0.7 });
    expect(config.get('temperature')).toBeNull();
    expect(onDisk(old).migrationVersion).toBe(5);
    const none = folder();
    expect((await launch(none, { temperature: 0.7 })).config.get('temperature')).toBeNull(); // no migrationVersion at all: a 3.x file from before the gate
  });

  it('a configuration at 5 whose file has no temperature reads Default: the default is null, not the 3.x 0.7', async () => {
    const dir = folder();
    const { config, userTemperature } = await launch(dir, { migrationVersion: 5, maxTokens: 32768 });
    expect(config.get('temperature')).toBeNull();
    expect(userTemperature()).toBeNull();
    expect(onDisk(dir).temperature).toBeNull();
  });

  it('only exactly 0.7 moves: a text "0.7" or junk stays as it is on disk and reads as no temperature', async () => {
    for (const junk of ['0.7', 'hot', -1, 3]) {
      const dir = folder();
      const { config, userTemperature } = await launch(dir, { migrationVersion: 4, temperature: junk });
      expect(config.get('temperature'), String(junk)).toBe(junk);
      expect(userTemperature(), String(junk)).toBeNull();
    }
  });
});
