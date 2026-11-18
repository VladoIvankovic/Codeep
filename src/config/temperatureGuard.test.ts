/**
 * Step 3.6b O1 and O2, the guard (after src/providers/wiring/guard.ts): the temperature setting has ONE reader, config/index.ts `userTemperature()`,
 * and every place that sends a model request takes its sampling fields from ONE rule, api/sampling.ts `requestSampling`. Read with the TypeScript
 * parser over every production file under src/ (the oracle files and the harness of providers/wiring are not production: guard.ts decides that).
 *
 * What counts as a READ of the setting: `<anything>.get('temperature')` (a string or a template without substitutions), `<x>['temperature']` on a
 * name ending in `config` or `store`, `<x>.store.temperature`. Allowed only in config/index.ts, inside `function userTemperature` and inside the
 * one-shot migration (`if (currentMigrationVersion < 5)`). What it does NOT see (known, contrived): a key built at run time (`config.get(k)` with
 * k = 'temper' + 'ature'); so the sending files may call `config.get` with literal keys only, which is checked below. `renderer/components/
 * Settings.ts` `currentOf` calls `config.get(setting.key)` for SELECT rows only; the temperature row is a number row (checked below too).
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHarness, isOracle, isProductionFile } from '../providers/wiring/guard';
import { ALL_SETTING_ROWS } from '../renderer/components/Settings';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Hit { file: string; line: number; text: string; allowed: boolean }

const literalText = (node: ts.Node | undefined): string | null =>
  node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

/** Whether `node` lies inside the reader or the migration of config/index.ts. */
function inAllowedPlace(node: ts.Node, sf: ts.SourceFile): boolean {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name?.text === 'userTemperature') return true;
    if (ts.isIfStatement(at) && at.expression.getText(sf).replace(/\s+/g, ' ') === 'currentMigrationVersion < 5') return true;
  }
  return false;
}

/** Every read of the temperature setting in one file. */
export function temperatureReads(file: string, text: string): Hit[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits: Hit[] = [];
  const add = (node: ts.Node) => hits.push({
    file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf),
    allowed: file === 'src/config/index.ts' && inAllowedPlace(node, sf),
  });
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'get' && literalText(node.arguments[0]) === 'temperature') add(node);
    if (ts.isElementAccessExpression(node) && literalText(node.argumentExpression) === 'temperature' && /(config|store)$/i.test(node.expression.getText(sf))) add(node);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'temperature' && /(^|\.)store$/.test(node.expression.getText(sf))) add(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** `config.get(<not a literal>)` calls: a key computed at run time the read scan cannot follow. */
function computedConfigGets(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'get'
      && /(^|\.)config$/.test(node.expression.expression.getText(sf)) && literalText(node.arguments[0]) === null) out.push(node.getText(sf));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Calls of a function named `name` (a plain call `name(...)`), per file. */
function callsOf(text: string, name: string): number {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) n += 1;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
}

function productionFiles(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) { if (entry !== 'node_modules') walk(full); continue; }
      const rel = relative(REPO, full).split('\\').join('/');
      if (!isProductionFile(rel) || isOracle(rel) || isHarness(rel)) continue;
      out.push({ file: rel, text: readFileSync(full, 'utf8') });
    }
  };
  walk(join(REPO, 'src'));
  return out;
}

/** The files that send a model request, and how many requests each builds through the one rule. */
const SENDING_FILES: Readonly<Record<string, number>> = {
  'src/api/index.ts': 2, // chatOpenAI (its body and Ollama's own API), chatAnthropic
  'src/utils/agentChat.ts': 3, // agentChat (Chat Completions, Anthropic, Ollama's own API), agentChatResponses, agentChatFallback
  'src/utils/taskPlanner.ts': 1, // both branches (utils/taskPlannerBody.ts spreads what it is given)
};

describe('the temperature has one reader (step 3.6b O1)', () => {
  const files = productionFiles();

  it('scans the production tree (and the reader is in it)', () => {
    expect(files.length).toBeGreaterThan(150);
    expect(files.map((f) => f.file)).toContain('src/config/index.ts');
  });

  it('no production code reads the setting except userTemperature() and the one-shot migration of config/index.ts', () => {
    const hits = files.flatMap((f) => temperatureReads(f.file, f.text));
    expect(hits.filter((h) => !h.allowed).map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
    // exactly the two allowed reads
    expect(hits.map((h) => h.text)).toEqual(["config.get('temperature')", "config.get('temperature')"]);
  });

  it('userTemperature() is called by the sampling rule, the settings row and saveProfile, nobody else', () => {
    const calls = Object.fromEntries(files.map((f) => [f.file, callsOf(f.text, 'userTemperature')]).filter(([, n]) => (n as number) > 0));
    expect(calls).toEqual({ 'src/api/sampling.ts': 1, 'src/config/index.ts': 1, 'src/renderer/components/Settings.ts': 1 });
  });

  it('the temperature row of /settings is a number row (Settings.ts currentOf reads `config.get(setting.key)` for select rows only)', () => {
    // the rows of every kind (step 3.5c3a A6)
    expect(ALL_SETTING_ROWS.find((s) => s.key === 'temperature')?.type).toBe('number');
  });

  it('sees a planted read in every form, and allows only the two places', () => {
    const planted = [
      "const t = config.get('temperature');",
      'const t = Number(config.get("temperature"));',
      'const t = config.get(`temperature`);',
      "const t = this.store.get('temperature');",
      "const t = config['temperature'];",
      'const t = config.store.temperature;',
    ];
    for (const line of planted) {
      expect(temperatureReads('src/utils/x.ts', line).map((h) => h.allowed), line).toEqual([false]);
      expect(temperatureReads('src/config/index.ts', line).map((h) => h.allowed), `index ${line}`).toEqual([false]);
    }
    expect(temperatureReads('src/config/index.ts', "export function userTemperature() { return v(config.get('temperature')); }").map((h) => h.allowed)).toEqual([true]);
    expect(temperatureReads('src/config/index.ts', "if (currentMigrationVersion < 5) { const s = config.get('temperature'); }").map((h) => h.allowed)).toEqual([true]);
    expect(temperatureReads('src/config/index.ts', "if (currentMigrationVersion < 6) { const s = config.get('temperature'); }").map((h) => h.allowed)).toEqual([false]);
    expect(temperatureReads('src/utils/x.ts', "export function userTemperature() { return config.get('temperature'); }").map((h) => h.allowed)).toEqual([false]);
    expect(temperatureReads('src/utils/x.ts', "resolved.supports.temperature; body.temperature; config.get('maxTokens');")).toEqual([]);
  });
});

describe('every sending place takes its sampling fields from the one rule (step 3.6b O2)', () => {
  const files = new Map(productionFiles().map((f) => [f.file, f.text]));

  it('the three sending files call requestSampling once per request they build, and read the configuration with literal keys only', () => {
    for (const [file, n] of Object.entries(SENDING_FILES)) {
      const text = files.get(file)!;
      expect(callsOf(text, 'requestSampling'), file).toBe(n);
      expect(computedConfigGets(file, text), file).toEqual([]);
    }
  });

  it('samplingFields (providers/sampling.ts) is called by production code only through api/sampling.ts, and requestSampling only by the sending files', () => {
    const sampling = Object.fromEntries([...files].map(([f, t]) => [f, callsOf(t, 'samplingFields')]).filter(([, n]) => (n as number) > 0));
    expect(sampling).toEqual({ 'src/api/sampling.ts': 1 });
    const requests = Object.fromEntries([...files].map(([f, t]) => [f, callsOf(t, 'requestSampling')]).filter(([, n]) => (n as number) > 0));
    expect(requests).toEqual(SENDING_FILES);
  });

  it('no sending file keeps a temperature of its own (a number literal next to `temperature`, as the planner\'s 0.3 was)', () => {
    for (const file of [...Object.keys(SENDING_FILES), 'src/utils/taskPlannerBody.ts', 'src/api/sampling.ts']) {
      expect(/temperature\s*:\s*[0-9.]/.test(files.get(file)!), file).toBe(false);
    }
  });
});
