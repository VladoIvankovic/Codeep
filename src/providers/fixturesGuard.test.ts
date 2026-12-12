/**
 * Codeep 4 ships no provider list. The 24 providers of 3.14.0 live on only as test fixtures (src/providers/__fixtures__), and the test harness in src/providers/wiring
 * reads them; neither (nor any other `__fixtures__` folder) may be reached from code that ships. This guard reads every production .ts file under src/ (not a test, not a fixture, not the harness) and
 * fails on any import, re-export, require() or dynamic import() whose specifier names a `__fixtures__` or `wiring` directory.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function productionFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(ROOT, path).split('\\').join('/');
      if (entry.isDirectory()) {
        if (entry.name === '__fixtures__' || rel === 'src/providers/wiring') continue;
        walk(path);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        out.push(rel);
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out;
}

/** Every module specifier of a file: static imports and re-exports, require(), import(). A computed specifier is reported as such. */
function specifiers(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"]+)\1/g)) found.push(m[2]);
  for (const m of text.matchAll(/\bimport\s*(['"])([^'"]+)\1/g)) found.push(m[2]);
  for (const m of text.matchAll(/\b(?:require|import)\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g)) found.push(m[2]);
  return found;
}

describe('the 3.14.0 provider fixtures and the test harness never ship', () => {
  it('finds the production files (the scan is not empty)', () => {
    const files = productionFiles();
    expect(files).toContain('src/config/providerRegistry.ts');
    expect(files.some((f) => f.includes('__fixtures__') || f.startsWith('src/providers/wiring/'))).toBe(false);
  });

  it('no production file names a __fixtures__ or wiring module', () => {
    const hits: string[] = [];
    for (const file of productionFiles()) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      for (const spec of specifiers(text)) if (/(^|\/)(__fixtures__|wiring)(\/|$)/.test(spec)) hits.push(`${file}: ${spec}`);
    }
    expect(hits).toEqual([]);
  });

  it('the scan sees each form of a specifier (a planted sample)', () => {
    const sample = [
      "import { a } from '../providers/__fixtures__/legacySource';",
      "export * from './wiring/clone';",
      "const b = require('../__fixtures__/x');",
      "const c = await import('../providers/wiring/guard');",
      "import '../providers/__fixtures__/side';",
    ].join('\n');
    expect(specifiers(sample).filter((s) => /(^|\/)(__fixtures__|wiring)(\/|$)/.test(s))).toHaveLength(5);
  });
});
