/**
 * Codeep skill marketplace — CLI ↔ codeep.dev/api/skills bridge.
 *
 * Talks to the REST endpoints in `Codeep-web/src/app/api/skills/`:
 *   GET  /api/skills?q=&mine=1         → browse
 *   POST /api/skills                   → publish (auth required)
 *   GET  /api/skills/:owner/:slug      → fetch one (auth req for private)
 *   DELETE /api/skills/:owner/:slug    → unpublish (owner only)
 *
 * Auth uses the same `x-sync-token` header `codeepCloud.ts` already sends
 * for /api/tasks and friends.
 */

import { existsSync, rmSync } from 'fs';
import { isSafeProjectDir, readProjectFile, writeProjectFile } from './projectPaths.js';
import { join } from 'path';
import { homedir } from 'os';
import { getSyncToken } from '../config/index.js';
import { findSkillBundle, type SkillBundle } from './skillBundles.js';
// Every request below goes through cloudFetch: one base, the method named, a redirect followed only within https://codeep.dev (step 3.5c4a)
import { cloudFetch, cloudRefusalSentence, type CloudRefusal } from './cloudRequest.js';

/** A failure of a marketplace call: `error` to show, and `refused` when a redirect was refused (the caller shows that whole, as a system message). */
type Refusable = { refused?: CloudRefusal };

/** The failure of a refused redirect: the sentence as the error, and the refusal. */
const refusedResult = (refused: CloudRefusal) => ({ ok: false as const, error: cloudRefusalSentence(refused), refused });

export interface RemoteSkill {
  id: number;
  github_id: string;
  owner_username: string | null;
  slug: string;
  name: string;
  description: string;
  body: string;
  version: string | null;
  visibility: 'public' | 'private';
  install_count: number;
  updated_at: string;
}

/**
 * Publish a skill bundle to codeep.dev. The bundle may be project-scoped
 * (`<workspaceRoot>/.codeep/skills/<slug>/SKILL.md`) or global
 * (`~/.codeep/skills/<slug>/SKILL.md` or `~/.agents/skills/<slug>/SKILL.md`)
 * — any is publishable. The `--public` flag (translated into
 * `opts.isPublic`) is the user's explicit consent gate; we don't gate
 * further on bundle scope. If more than one exists with the same slug,
 * the one loadSkillBundles keeps wins (project, then `~/.codeep/skills`,
 * then `~/.agents/skills`).
 */
export async function publishBundle(
  workspaceRoot: string,
  slug: string,
  opts: { isPublic?: boolean } = {},
): Promise<{ ok: boolean; skill?: RemoteSkill; error?: string } & Refusable> {
  const token = getSyncToken();
  if (!token) return { ok: false, error: 'Not linked to codeep.dev — run `codeep account` first.' };

  const bundle = findSkillBundle(slug, workspaceRoot);
  if (!bundle) {
    return {
      ok: false,
      error: `Skill bundle "${slug}" not found in \`.codeep/skills/${slug}/\` (project), \`~/.codeep/skills/${slug}/\` or \`~/.agents/skills/${slug}/\` (global). Run \`/skills create-bundle ${slug}\` to scaffold one, or check \`/skills bundles\` to see what's available.`,
    };
  }

  // Build the SKILL.md text we'll publish. We re-serialise from the loaded
  // bundle rather than reading the file again — that way frontmatter
  // normalisation (e.g. defaulted name from dir) is reflected on the
  // server and the next install round-trips correctly.
  const skillMd = serialiseSkillMd(bundle);

  try {
    const sent = await cloudFetch('/api/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sync-token': token },
      body: JSON.stringify({
        slug: bundle.name,
        name: bundle.name,
        description: bundle.description,
        body: skillMd,
        version: bundle.version ?? null,
        visibility: opts.isPublic ? 'public' : 'private',
      }),
    });
    if (!sent.ok) return refusedResult(sent.refused);
    const res = sent.response;
    const data = await res.json().catch(() => ({})) as { ok?: boolean; skill?: RemoteSkill; error?: string };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    }
    return { ok: true, skill: data.skill };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Install a skill from the marketplace into the project's
 * `.codeep/skills/<slug>/SKILL.md`. `idOrPath` may be either
 * `<owner>/<slug>` (preferred) or a numeric id.
 */
export async function installBundle(
  workspaceRoot: string,
  idOrPath: string,
): Promise<{ ok: boolean; name?: string; error?: string } & Refusable> {
  const token = getSyncToken(); // optional — public skills are readable without auth
  const headers: Record<string, string> = {};
  if (token) headers['x-sync-token'] = token;

  try {
    // ?install=1 so the server bumps install_count
    const sent = await cloudFetch(`/api/skills/${encodeURIComponent(idOrPath)}`, { headers, query: { install: '1' } });
    if (!sent.ok) return refusedResult(sent.refused);
    const res = sent.response;
    const data = await res.json().catch(() => ({})) as { ok?: boolean; skill?: RemoteSkill; error?: string };
    if (!res.ok || !data.ok || !data.skill) {
      return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    }
    const skill = data.skill;
    // The slug becomes a directory name. codeep.dev only issues this shape;
    // anything else from the server must not choose where files are written.
    if (!isBundleSlug(skill.slug)) {
      return { ok: false, error: `The server sent an invalid skill name: ${JSON.stringify(skill.slug)}` };
    }
    const dir = join(workspaceRoot, '.codeep', 'skills', skill.slug);
    if (existsSync(dir)) {
      return { ok: false, error: `A bundle already exists at .codeep/skills/${skill.slug}/ — remove it before re-installing.` };
    }
    // .codeep/ can come with a cloned repo: never write through a symlink.
    writeProjectFile(workspaceRoot, join(dir, 'SKILL.md'), skill.body);
    return { ok: true, name: skill.slug };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** List public skills (or own when `mine=true`). Returns up to 100. */
export async function browseSkills(
  opts: { query?: string; mine?: boolean } = {},
): Promise<{ ok: boolean; skills?: RemoteSkill[]; error?: string } & Refusable> {
  const token = getSyncToken();
  const headers: Record<string, string> = {};
  if (token) headers['x-sync-token'] = token;
  if (opts.mine && !token) return { ok: false, error: '`mine=1` requires `codeep account` login.' };

  try {
    const query: Record<string, string> = {};
    if (opts.query) query.q = opts.query;
    if (opts.mine) query.mine = '1';
    const sent = await cloudFetch('/api/skills', { headers, query });
    if (!sent.ok) return refusedResult(sent.refused);
    const res = sent.response;
    const data = await res.json().catch(() => ({})) as { ok?: boolean; skills?: RemoteSkill[]; error?: string };
    if (!res.ok || !data.ok) return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    return { ok: true, skills: data.skills ?? [] };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Unpublish a skill (owner only). */
export async function unpublishBundle(idOrPath: string): Promise<{ ok: boolean; error?: string } & Refusable> {
  const token = getSyncToken();
  if (!token) return { ok: false, error: 'Not linked to codeep.dev — run `codeep account` first.' };
  try {
    const sent = await cloudFetch(`/api/skills/${encodeURIComponent(idOrPath)}`, {
      method: 'DELETE',
      headers: { 'x-sync-token': token },
    });
    if (!sent.ok) return refusedResult(sent.refused);
    const res = sent.response;
    if (res.status === 404) return { ok: false, error: 'Skill not found (or not yours).' };
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Re-serialise a loaded SkillBundle back into the SKILL.md text format.
 * Used by publish so the round-trip is lossless (sort of — we drop
 * unknown frontmatter keys for now to keep the published format stable).
 */
export function serialiseSkillMd(bundle: SkillBundle): string {
  const meta: string[] = ['---'];
  meta.push(`name: ${bundle.name}`);
  meta.push(`description: ${bundle.description}`);
  if (bundle.version) meta.push(`version: ${bundle.version}`);
  if (bundle.author) meta.push(`author: ${bundle.author}`);
  if (bundle.codeepMinVersion) meta.push(`codeep-min-version: ${bundle.codeepMinVersion}`);
  if (bundle.requiresMcp.length) {
    meta.push(`codeep-requires-mcp:`);
    for (const s of bundle.requiresMcp) meta.push(`  - ${s}`);
  }
  if (bundle.allowedTools.length) {
    meta.push(`allowed-tools:`);
    for (const s of bundle.allowedTools) meta.push(`  - ${s}`);
  }
  if (bundle.triggers.length) {
    meta.push(`triggers:`);
    for (const s of bundle.triggers) meta.push(`  - ${s}`);
  }
  meta.push('---', '');
  return meta.join('\n') + bundle.body;
}

/** The bundle names codeep.dev issues (lowercase letters, digits, hyphens). */
function isBundleSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
}

/** Read raw SKILL.md from disk — used when we want the unmodified bytes. */
export function readRawSkillMd(workspaceRoot: string, slug: string): string | null {
  if (!isBundleSlug(slug)) return null;
  const file = join(workspaceRoot, '.codeep', 'skills', slug, 'SKILL.md');
  // A project file that came with the repo: not through a symlink of any kind.
  const read = readProjectFile(workspaceRoot, file, { maxBytes: 1024 * 1024 });
  return read ? read.text : null;
}

/** Delete the local copy of an installed skill bundle (for /skills uninstall). */
export function uninstallLocalBundle(workspaceRoot: string, slug: string): boolean {
  if (!isBundleSlug(slug)) return false;
  const dir = join(workspaceRoot, '.codeep', 'skills', slug);
  if (!existsSync(dir)) return false;
  // Through a symlinked .codeep/ (or skills/) this would delete a directory elsewhere.
  if (!isSafeProjectDir(workspaceRoot, dir)) return false;
  try { rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
}

// Silence unused-import warning when builds strip unused — homedir is here
// for future global-install support (planned 2.1).
void homedir;
