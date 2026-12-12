/**
 * Codeep 4.0 (O16, O17): there is no codeep.dev dashboard, account, telemetry or skill marketplace, and Codeep sends nothing to codeep.dev.
 * codeep.dev is a static site now, so what is left of it in the production source is only text a person reads (docs links, the install line,
 * the help screen) and two identifying headers that go to OTHER hosts (OpenRouter's HTTP-Referer, the web_fetch User-Agent).
 * This guard reads every production file under src/ (not the tests, not the wiring harness) and lists each codeep.dev address it finds, by
 * file and address, with an exact count. A new one anywhere fails here, and so does an entry that no longer matches anything.
 * Any subdomain (api.codeep.dev, …) and any /api/ path fail whatever the list says.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** `https://…codeep.dev…` up to a quote, a space, a bracket, a backtick or a template's `${`. Escaped JSON quotes (`\"`) end it too. */
const ADDRESS = /https?:\/\/(?:[a-z0-9-]+\.)*codeep\.dev(?:[/?#][^\s'"`)\\$]*)?/gi;

/** file → address → how many times. Only these, and exactly these. */
const ALLOWED: Record<string, Record<string, number>> = {
  // /docs <command>: links a person opens in a browser
  'src/renderer/commands.ts': {
    'https://codeep.dev/docs/agent#personalities': 2,
    'https://codeep.dev/docs/agent#plan-mode': 2,
    'https://codeep.dev/docs/mcp': 1,
    'https://codeep.dev/docs/skills': 1,
    'https://codeep.dev/docs/commands#checkpoints': 2,
    'https://codeep.dev/docs/commands#hooks': 1,
    'https://codeep.dev/docs/providers#openrouter': 1,
    'https://codeep.dev/docs/commands#intelligence': 1,
    'https://codeep.dev/docs/agent#user-profile': 1,
    'https://codeep.dev/docs/agent#sub-agents': 2,
    'https://codeep.dev/docs/commands#session': 1,
    'https://codeep.dev/docs/commands#usage': 1,
    'https://codeep.dev/docs/commands?q=': 1, // a command with no entry above: the commands page, searched
    'https://codeep.dev/docs': 1, // /docs with no command
  },
  // the update hint: a line a person runs or a page they visit
  'src/utils/update.ts': {
    'https://codeep.dev/install.sh': 1,
    'https://codeep.dev': 1,
  },
  // the User-Agent of web_fetch, sent to the page being fetched
  'src/utils/webFetch.ts': { 'https://codeep.dev': 1 },
  // the provider recipes: Codeep 4 ships no provider list, these sentences say where the recipes are
  'src/config/providerMigration.ts': { 'https://codeep.dev/docs/providers/': 1 },
  'src/utils/providerCommand.ts': { 'https://codeep.dev/docs/providers/.': 1 },
  'src/renderer/commands/providerWizard.ts': { 'https://codeep.dev/docs/providers/': 1 },
};

function productionFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (relative(ROOT, path) === join('src', 'providers', 'wiring') || relative(ROOT, path) === join('src', 'providers', '__fixtures__')) continue;
        walk(path);
      } else if (/\.(m|c)?(ts|js|json)$/.test(entry.name) && !/\.test\.(m|c)?ts$/.test(entry.name)) {
        out.push(relative(ROOT, path).split('\\').join('/'));
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out;
}

/** Comment lines are skipped: they are read by people, not sent. */
function addressesIn(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split('\n')) {
    const code = line.trim();
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) continue;
    for (const match of line.matchAll(ADDRESS)) found.push(match[0]);
  }
  return found;
}

function scan(): Record<string, Record<string, number>> {
  const result: Record<string, Record<string, number>> = {};
  for (const file of productionFiles()) {
    for (const address of addressesIn(readFileSync(join(ROOT, file), 'utf8'))) {
      (result[file] ??= {})[address] = (result[file]?.[address] ?? 0) + 1;
    }
  }
  return result;
}

describe('codeep.dev in the production source (4.0, O16)', () => {
  it('is only the listed docs links, the install line and the two identifying headers, each exactly as often as listed', () => {
    expect(scan()).toEqual(ALLOWED);
  });

  it('is never a subdomain or an /api/ path, whatever the list says', () => {
    for (const [file, addresses] of Object.entries(ALLOWED)) {
      for (const address of Object.keys(addresses)) {
        expect(address, file).toMatch(/^https:\/\/codeep\.dev(\/|$)/);
        expect(address, file).not.toMatch(/\/api(\/|$)/);
      }
    }
  });

  it('the scanner finds what it is meant to find (negative controls)', () => {
    expect(addressesIn("const URL = 'https://codeep.dev/api/stats';")).toEqual(['https://codeep.dev/api/stats']);
    expect(addressesIn('fetch(`https://api.codeep.dev/v1/sync`)')).toEqual(['https://api.codeep.dev/v1/sync']);
    expect(addressesIn('"HTTP-Referer": "https://codeep.dev",')).toEqual(['https://codeep.dev']);
    expect(addressesIn('{\\"HTTP-Referer\\": \\"https://codeep.dev\\"}')).toEqual(['https://codeep.dev']);
    expect(addressesIn('  // see https://codeep.dev/api/old')).toEqual([]);
    expect(addressesIn('`https://codeep.dev/docs/commands?q=${encodeURIComponent(cmd)}`')).toEqual(['https://codeep.dev/docs/commands?q=']);
    expect(productionFiles()).toContain('src/renderer/main.ts');
    expect(productionFiles()).not.toContain('src/config/noCloudOrigin.guard.test.ts');
    expect(productionFiles().some((f) => f.startsWith('src/providers/wiring/'))).toBe(false);
  });
});
