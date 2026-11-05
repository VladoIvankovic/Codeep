/**
 * Writes src/config/legacyTemplates/<id>.json for the 24 legacy providers (step 3.2 of the 4.0 plan) and bundle.ts, the
 * same texts as a module the compiled package carries (step 3.3a).
 * The logic is in src/config/legacyTemplates/generate.ts (inside tsc's rootDir, so the test can import it).
 *
 * Run as a CHILD process whose HOME and XDG_* already point into a scratch directory (the module graph reaches
 * code that can write under the home directory):
 *   python3 <evidence>/iso.py -- ./node_modules/.bin/tsx scripts/generate-legacy-templates.ts          write the files
 *   python3 <evidence>/iso.py -- ./node_modules/.bin/tsx scripts/generate-legacy-templates.ts --check  compare only
 * The script refuses to run when HOME is the real home directory.
 * package.json has no entry for it on purpose (step 3.2 leaves package.json untouched).
 * Deleted with the templates in 4.1.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (homedir() === userInfo().homedir) {
  console.error('refusing to run with the real home directory; start this script through iso.py (HOME and XDG_* in the child environment)');
  process.exit(2);
}

const { generateLegacyTemplates } = await import('../src/config/legacyTemplates/generate');

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'config', 'legacyTemplates');
const check = process.argv.includes('--check');
const result = generateLegacyTemplates();

let different = 0;
for (const file of [...result.files, result.bundle]) {
  const path = join(dir, file.name);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (current === file.text) continue;
  different++;
  if (check) {
    console.log(`DIFFERENT ${file.name}`);
  } else {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, file.text, { encoding: 'utf8' });
    console.log(`wrote ${file.name}`);
  }
}

console.log(`${result.files.length} templates and bundle.ts, ${different} ${check ? 'differ from' : 'written to'} ${dir}`);
console.log('id'.padEnd(18), 'models', 'visible', 'families', 'patterns', 'maxMatch');
for (const s of result.stats) {
  console.log(s.id.padEnd(18), String(s.models).padStart(6), String(s.visible).padStart(7), String(s.families).padStart(8), String(s.patterns).padStart(8), String(s.maxPatternsInFamily).padStart(8));
}
for (const a of result.approximations) console.log(`APPROXIMATED ${a.rule} | ${a.where} | ${a.how} | differs on ${a.differsOn}`);
process.exit(check && different > 0 ? 1 : 0);
