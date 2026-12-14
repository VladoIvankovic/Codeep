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
  /** Colour indices that are green (2, 10) or cyan (6, 14) in a 256-colour escape or `fg.color256(n)`. */
  const GREEN_CYAN_INDEX = '(?:2|6|10|14)';

  it('scans the renderer (and finds it)', () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.some(f => f.endsWith('App.ts'))).toBe(true);
  });

  it('uses neither fg.green, fg.cyan nor their bright variants, in any spelling, nor a literal escape for them', () => {
    const bad: string[] = [];
    const names = '(?:green|cyan|brightGreen|brightCyan)';
    const pattern = new RegExp([
      `\\b(?:fg|bg)\\.${names}\\b`,                                   // fg.green
      `\\b(?:fg|bg)\\[\\s*['"]${names}['"]\\s*\\]`,                     // fg['green']
      `\\{[^}]*\\b${names}\\b[^}]*\\}\\s*=\\s*(?:fg|bg)\\b`,           // const { green } = fg
      `\\b(?:fg|bg)\\.color256\\(\\s*${GREEN_CYAN_INDEX}\\s*\\)`,        // fg.color256(2)
      `\\\\(?:x1b|u001b|e)\\[(?:[0-9]+;)*(?:3[26]|9[26]|10[26]|4[0-9]*;5;${GREEN_CYAN_INDEX}|[34]8;5;${GREEN_CYAN_INDEX})m`, // \x1b[32m, \x1b[1;32m, \x1b[38;5;2m
    ].join('|'));
    for (const file of files) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (pattern.test(line)) bad.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe('which role each place reads', () => {
  const files = sources(root);
  const count = (text: string, role: 'success' | 'path'): number => text.match(new RegExp(`\\bpalette\\.${role}\\b`, 'g'))?.length ?? 0;

  /**
   * How many times each file reads `palette.success` and `palette.path`. In the 4.0 defaults the two are the same
   * teal, so no colour test can tell a swap from the original; a swapped role shows here as a changed count. When a
   * place is legitimately added, moved or removed, change the table with it.
   */
  const ROLE_USES: Record<string, [success: number, path: number]> = {
    'App.ts': [15, 12], // Includes Agent Run, provider setup, current model and settings editor.
    'components/ActionFormatting.ts': [1, 2],
    'components/CommandAutocomplete.ts': [0, 1],
    'components/Export.ts': [4, 0],
    'components/Intro.ts': [0, 1], // Tagline beneath the pixel signature.
    'components/Logout.ts': [2, 3],
    'components/MentionPicker.ts': [0, 1],
    'components/PasteDialog.ts': [1, 1],
    'components/SelectScreen.ts': [1, 0],
    'components/SessionPicker.ts': [0, 1],
    'components/Status.ts': [2, 0],
    'components/WelcomeFormatter.ts': [1, 1],
  };

  it('reads success and path exactly where the sweep put them, and nowhere else', () => {
    const found: Record<string, [number, number]> = {};
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const uses: [number, number] = [count(text, 'success'), count(text, 'path')];
      if (uses[0] || uses[1]) found[relative(root, file)] = uses;
    }
    expect(found).toEqual(ROLE_USES);
  });

  it('never reads a palette role into a module-level constant, which would bake it at import and ignore a theme switch', () => {
    // Only a constant declared at column 0 is seen; a role read inside a module-level object literal is not.
    const bad: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const lazy = /=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(line);   // `const f = () => palette.x` reads it when called
        if (!lazy && /^(?:export\s+)?(?:const|let|var)\s[^=]*=.*\bpalette\.[a-zA-Z]/.test(line)) bad.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
