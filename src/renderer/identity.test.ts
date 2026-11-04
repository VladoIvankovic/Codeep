/**
 * The 4.0 identity is three colours, red, amber and teal, and teal is also what "ok" looks like: no ANSI green and
 * no ANSI cyan anywhere in the renderer. Every place that wanted one reads a palette role instead (`palette.success`,
 * `palette.path`), so an Omarchy theme can still give it the theme's own green or cyan.
 *
 * A scan of the sources, because most of those call sites draw to a Screen that no test looks at.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path);
  }
  return out;
}

describe('the renderer paints no ANSI green or cyan', () => {
  const files = sources(root).filter(f => relative(root, f) !== 'ansi.ts');

  it('scans the renderer (and finds it)', () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.some(f => f.endsWith('App.ts'))).toBe(true);
  });

  it('uses neither fg.green, fg.cyan nor their bright variants, nor a literal escape for them', () => {
    const bad: string[] = [];
    const pattern = /\bfg\.(green|cyan|brightGreen|brightCyan)\b|\\x1b\[(3[26]|9[26])m|\\u001b\[(3[26]|9[26])m|\bbg\.(green|cyan|brightGreen|brightCyan)\b/;
    for (const file of files) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (pattern.test(line)) bad.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
