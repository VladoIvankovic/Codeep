/**
 * Codeep Cloud — CLI authentication and stats reporting.
 *
 * Handles:
 *  - `codeep account` login flow (device-code style, browser + poll)
 *  - Sending usage stats to codeep.dev/api/stats after each agent run
 */

import { randomBytes, createHash } from 'crypto';
import { spawn } from 'child_process';
import { getGithubId, getSyncToken, setGithubAccount, setSyncToken, getDeviceId, isTelemetryEnabled } from '../config/index.js';
import { hostname } from 'os';
// Every request below goes through cloudFetch: one base, the method named, a redirect followed only within https://codeep.dev (step 3.5c4a)
import { cloudFetch, cloudRefused, cloudRefusalClause, cloudRefusalSentence, cloudUrl, type CloudInit, type CloudRefusal, type CloudRefused, type CloudResult } from './cloudRequest.js';

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

// ─── Browser helper ───────────────────────────────────────────────────────────

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start'
    : 'xdg-open';
  try {
    spawn(cmd, [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    // ignore — user can open manually
  }
}

// ─── Account login flow ───────────────────────────────────────────────────────

/**
 * Full `codeep account` flow.
 * Registers a code, opens browser, polls until authorized.
 * Saves github_id + username to config on success.
 *
 * Resolves true once this machine is linked, so the caller can offer the
 * first sync (utils/accountSync.ts) — and only then: after a timeout there is
 * no token to sync with.
 */
export async function runAccountFlow(): Promise<boolean> {
  const code = randomBytes(24).toString('hex');
  const deviceId = getDeviceId();
  const deviceHostname = hostname();

  // Register the code on the server
  let registerOk = false;
  let refused: CloudRefusal | null = null;
  try {
    const sent = await cloudFetch('/api/auth/cli', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (sent.ok) registerOk = sent.response.ok;
    else refused = sent.refused;
  } catch {
    // fall through, will show manual URL anyway
  }

  // A refused redirect is not "could not reach": say what happened, and open no browser
  if (refused !== null) {
    console.error(`\n  ${cloudRefusalSentence(refused)}\n`);
    return false;
  }
  if (!registerOk) {
    console.error('\n  Could not reach codeep.dev. Check your internet connection.\n');
    return false;
  }

  // Say that the browser can be somewhere else, because it can and nothing
  // said so. On a server there is no browser to open, and "paste the URL
  // manually" reads as "into this machine's browser" — which is how people
  // end up signing in to GitHub on a box they did not want their account on.
  // The code grants nothing by itself: it is claimed by whoever opens it while
  // already signed in, and it expires in five minutes.
  const url = cloudUrl('/auth/cli', { code });
  console.log('\n  Open this link to approve — on this machine, or any device');
  console.log('  where you are already signed in to codeep.dev:\n');
  console.log(`  ${url}\n`);
  console.log('  The link expires in 5 minutes. This machine then gets its own');
  console.log('  token, revocable from Settings -> Connected devices.\n');
  openBrowser(url);

  // Poll for authorization
  process.stdout.write('  Waiting for GitHub login');
  const start = Date.now();
  let authorized = false;

  while (Date.now() - start < POLL_TIMEOUT_MS) {
    await sleep(POLL_INTERVAL_MS);
    process.stdout.write('.');

    try {
      const sent = await cloudFetch('/api/auth/cli', { query: { code } });
      // a refused redirect ends the poll: polling again would only be refused again for five minutes
      if (!sent.ok) {
        console.error(`\n\n  ${cloudRefusalSentence(sent.refused)}\n`);
        return false;
      }
      const res = sent.response;
      if (!res.ok) continue;

      const data = await res.json() as { status: string; github_id?: string; username?: string; sync_token?: string };

      // Require the sync token, not just github_id: the server can briefly
      // report authorized after claiming the code but before the token is
      // issued. Linking without it leaves `account sync` broken ("Not linked"),
      // so keep polling until the token is present.
      if (data.status === 'authorized' && data.github_id && data.sync_token) {
        setGithubAccount(data.github_id, data.username ?? '');
        setSyncToken(data.sync_token);
        // Register device info
        try {
          // silent: the link itself has succeeded, and ensureDeviceRegistered repeats this on every start
          await cloudFetch('/api/auth/cli/device', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-sync-token': data.sync_token ?? '' },
            body: JSON.stringify({ deviceId, hostname: deviceHostname }),
          });
        } catch { /* ignore */ }
        console.log(`\n\n  Connected as @${data.username ?? data.github_id}\n`);
        authorized = true;
        break;
      }
    } catch {
      // network hiccup — keep polling
    }
  }

  if (!authorized) {
    console.log('\n\n  Timed out. Please run \'codeep account\' again.\n');
  }
  return authorized;
}

// ─── Stats reporting ──────────────────────────────────────────────────────────

export interface StatsPayload {
  model: string;
  provider: string;
  command?: string;
  sessionId: string;
  sessionName?: string;
  messageCount?: number;
  cliVersion: string;
  projectName?: string;
  projectId?: string;
  language?: string;
  isGit?: boolean;
  /**
   * Whether this run was started from a phone rather than at the terminal.
   *
   * Recorded to answer whether a Codeep iOS app is worth building with
   * behaviour instead of opinion: "would you like an iOS app?" costs nothing
   * to say yes to, while actually driving a run from a phone — which the
   * Telegram inbox has allowed since 3.1.0 — is a thing somebody did.
   */
  fromPhone?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  /** Anthropic prompt caching: tokens written to cache (billed ~1.25× input).
   *  Undefined for providers that don't report caching. */
  cacheCreationTokens?: number;
  /** Anthropic prompt caching: tokens read from cache (billed ~0.1× input).
   *  Undefined for providers that don't report caching. */
  cacheReadTokens?: number;
  estimatedCost?: number;
}

/**
 * Generate a stable project ID from the project root path.
 */
/**
 * Tell the server this device exists, on every start.
 *
 * Registration used to happen once, at link time, inside a `catch {}` that
 * ignored failures — so a network blip during `codeep account` left a machine
 * with a working token and no `user_devices` row. It synced fine, did not
 * appear under Connected devices, and could not be revoked, because Revoke
 * deletes a row that was never written. That is the worst of the three
 * outcomes: working, invisible, and permanent.
 *
 * Repeating it makes a missed registration self-heal on the next run, and
 * turns `last_seen` into something true — it previously only moved at link
 * time, so the dashboard's "last seen" was really "linked".
 *
 * Once per process, fire-and-forget: it is a heartbeat, not a gate, and must
 * never delay or fail a start. The next start retries it anyway.
 */
let deviceRegistered = false;

export function ensureDeviceRegistered(): void {
  if (deviceRegistered) return;
  const syncToken = getSyncToken();
  if (!syncToken) return;   // not linked; nothing to register
  deviceRegistered = true;

  void cloudFetch('/api/auth/cli/device', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ deviceId: getDeviceId(), hostname: hostname() }),
  }).catch(() => {
    // Allow the next call in this process to try again — a start that fails
    // here should not mark the device as registered for good.
    deviceRegistered = false;
  });
}

export function generateProjectId(projectRoot: string): string {
  // Normalize: remove trailing slash, resolve to real path format
  const normalized = projectRoot.replace(/\/+$/, '').toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

/**
 * Fire-and-forget stats report. Only sends if github_id is configured.
 * Retries up to 2 times on network errors or 5xx responses.
 */
export function reportStats(payload: StatsPayload): void {
  if (!isTelemetryEnabled()) return; // user opted out of automatic uploads
  const githubId = getGithubId();
  if (!githubId) return; // not linked, skip silently

  // Send the sync token so the server can attribute the event to us. The
  // server derives github_id from the token and ignores the body value (the
  // body githubId is kept only for backward-compat with older servers).
  const syncToken = getSyncToken();
  fetchWithRetry('/api/stats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(syncToken ? { 'x-sync-token': syncToken } : {}) },
    body: JSON.stringify({ ...payload, githubId, isGit: payload.isGit ?? false }),
  }).catch(() => {});
}

export async function reportStatsAsync(payload: StatsPayload): Promise<void> {
  if (!isTelemetryEnabled()) return; // user opted out of automatic uploads
  const githubId = getGithubId();
  if (!githubId) return;

  const syncToken = getSyncToken();
  await fetchWithRetry('/api/stats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(syncToken ? { 'x-sync-token': syncToken } : {}) },
    body: JSON.stringify({ ...payload, githubId, isGit: payload.isGit ?? false }),
  });
}

// ─── Tasks ────────────────────────────────────────────────────────────────────

export interface CloudTask {
  id: number;
  project_name: string;
  title: string;
  description: string | null;
  type: 'bug' | 'feature' | 'task';
  status: 'pending' | 'done';
}

/**
 * Fetch pending tasks from codeep.dev for the current user.
 * Returns null if not linked or network error, a CloudRefused for a refused redirect.
 */
export async function fetchTasks(projectName?: string, projectId?: string): Promise<CloudTask[] | CloudRefused | null> {
  const syncToken = getSyncToken();
  if (!syncToken) return null;

  const query: Record<string, string> = {};
  if (projectId) query.projectId = projectId;
  else if (projectName) query.project = projectName;

  try {
    const sent = await cloudFetch('/api/tasks', {
      headers: { 'x-sync-token': syncToken },
      query,
    });
    if (!sent.ok) return cloudRefused(sent.refused);
    const res = sent.response;
    if (!res.ok) return null;
    const data = await res.json() as { ok: boolean; tasks: CloudTask[] };
    return data.ok ? data.tasks : null;
  } catch {
    return null;
  }
}

/**
 * Mark a task as done by ID.
 * Returns true on success, false if not linked or network error, a CloudRefused for a refused redirect (truthy: check it first).
 */
export async function markTaskDone(taskId: number): Promise<boolean | CloudRefused> {
  const syncToken = getSyncToken();
  if (!syncToken) return false;

  try {
    const sent = await cloudFetch('/api/tasks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
      body: JSON.stringify({ id: taskId, status: 'done' }),
    });
    if (!sent.ok) return cloudRefused(sent.refused);
    return sent.response.ok;
  } catch {
    return false;
  }
}

// ─── API key sync ─────────────────────────────────────────────────────────────

/**
 * Pull API keys from codeep.dev and save them to local config.
 * Returns the number of keys synced, or null on error, or a CloudRefused for a refused redirect (never a key list: isCloudRefused).
 */
export async function pullKeys(): Promise<Record<string, string> | CloudRefused | null> {
  const syncToken = getSyncToken();
  if (!syncToken) return null;

  const sent = await fetchWithRetry('/api/keys', {
    headers: { 'x-sync-token': syncToken },
  });
  if (sent === null) return null;
  if (!sent.ok) return cloudRefused(sent.refused);
  const res = sent.response;
  if (!res.ok) return null;
  try {
    const data = await res.json() as { ok: boolean; keys: Record<string, string> };
    return data.ok ? data.keys : null;
  } catch {
    return null;
  }
}

/**
 * Push local API keys to codeep.dev.
 * Returns true on success, a CloudRefused for a refused redirect (truthy: check it first).
 */
export async function pushKeys(keys: Record<string, string>): Promise<boolean | CloudRefused> {
  const syncToken = getSyncToken();
  if (!syncToken) return false;

  const sent = await fetchWithRetry('/api/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ keys }),
  });
  return okOrRefused(sent);
}

/** A request whose answer is only "it worked": true for a 2xx, false for any other answer or none, a CloudRefused for a refused redirect. */
function okOrRefused(sent: CloudResult | null): boolean | CloudRefused {
  if (sent === null) return false;
  if (!sent.ok) return cloudRefused(sent.refused);
  return sent.response.ok;
}

/**
 * Purge ALL of the user's API keys stored on codeep.dev (cloud-only — local
 * keychain keys are untouched). A clean exit for anyone who synced keys and
 * later wants them off the server. Returns true on success, a CloudRefused for a refused redirect (truthy: check it first).
 */
export async function purgeKeys(): Promise<boolean | CloudRefused> {
  const syncToken = getSyncToken();
  if (!syncToken) return false;

  const sent = await fetchWithRetry('/api/keys', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ all: true }),
  });
  return okOrRefused(sent);
}

// ─── Portable personal config sync (personalities + commands) ──────────────────
//
// Both are name → raw-.md-body bundles stored in a global dir
// (~/.codeep/personalities, ~/.codeep/commands). The sync is bidirectional
// and merge-based. Personality pulls are cloud-authoritative because the web
// builder edits the cloud copy: changed local files are backed up before the
// remote body replaces them. Commands retain the older additive-only merge.
// Pull never deletes a local file that disappeared from the server.

import { readFileSync, readdirSync, existsSync, renameSync, unlinkSync } from 'fs';
import { ensureHomePrivateDir, writeHomePrivateFile, writePrivateFile } from './privateFiles';
import { join } from 'path';
import { homedir } from 'os';

function globalDir(kind: 'personalities' | 'commands'): string {
  return join(homedir(), '.codeep', kind);
}

/** Read every <name>.md in a global config dir into a { name → body } map. */
function readFileBundle(kind: 'personalities' | 'commands'): Record<string, string> {
  const dir = globalDir(kind);
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.md')) continue;
      const name = f.slice(0, -3).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64) continue;
      try {
        const body = readFileSync(join(dir, f), 'utf8');
        if (body.length <= 64 * 1024) out[name] = body;
      } catch { /* skip unreadable */ }
    }
  } catch { /* dir read failed */ }
  return out;
}

/** Write a { name → body } map into a global config dir as <name>.md
 *  files. Only writes files that don't already exist (additive merge —
 *  never clobber local edits). Returns the count of newly written files. */
function writeFileBundle(kind: 'personalities' | 'commands', items: Record<string, string>): number {
  const dir = globalDir(kind);
  // Owner-only, like everything else Codeep keeps under ~/.codeep.
  ensureHomePrivateDir(dir);
  let written = 0;
  for (const [name, body] of Object.entries(items)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64 || typeof body !== 'string' || !body || body.length > 64 * 1024) continue;
    const filePath = join(dir, `${name}.md`);
    if (existsSync(filePath)) continue; // don't clobber local
    try { writePrivateFile(filePath, body); written++; } catch { /* skip */ }
  }
  return written;
}

/** Apply a cloud personality bundle. Updated bodies replace the active local
 * file so web edits actually take effect, but every divergent local body is
 * first copied to ~/.codeep/backups/personalities/. */
let lastPersonalityPullBackupCount = 0;
/** Copy an about-to-be-replaced-or-removed personality into the backup dir.
 *  Shared so a deletion is backed up by exactly the same rules as an overwrite
 *  — nothing local is ever lost without a copy first. */
function backupLocalPersonality(name: string, body: string): void {
  const backupDir = join(homedir(), '.codeep', 'backups', 'personalities');
  ensureHomePrivateDir(backupDir);
  const suffix = new Date().toISOString().replace(/[:.]/g, '-');
  let backupPath = join(backupDir, `${name}-${suffix}.md`);
  let collision = 1;
  while (existsSync(backupPath)) {
    backupPath = join(backupDir, `${name}-${suffix}-${collision++}.md`);
  }
  writePrivateFile(backupPath, body);
  lastPersonalityPullBackupCount++;
}

/** Apply the server's explicit deletion list.
 *
 *  Only names the server named. Absence from `items` is deliberately NOT a
 *  deletion signal: an expired session, the wrong account, or a truncated
 *  response all yield an empty `items`, and deleting on absence would wipe
 *  every local agent. Project-scoped agents in `.codeep/personalities/` are
 *  not cloud-owned and are never touched — only the global directory is.
 *  Every removal is backed up first, and a failed backup cancels the delete. */
function applyPersonalityTombstones(deleted: readonly string[]): number {
  const dir = globalDir('personalities');
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const name of deleted) {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64) continue;
    const filePath = join(dir, `${name}.md`);
    if (!existsSync(filePath)) continue;
    try {
      backupLocalPersonality(name, readFileSync(filePath, 'utf8'));
      unlinkSync(filePath);
      removed++;
    } catch {
      // A failed backup must not become a deletion — leave the file alone.
    }
  }
  return removed;
}

function writePulledPersonalityBundle(items: Record<string, string>): number {
  lastPersonalityPullBackupCount = 0;
  const dir = globalDir('personalities');
  ensureHomePrivateDir(dir);
  let written = 0;
  for (const [name, body] of Object.entries(items)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64 || typeof body !== 'string' || !body || body.length > 64 * 1024) continue;
    const filePath = join(dir, `${name}.md`);
    let tempPath = '';
    try {
      if (existsSync(filePath)) {
        const local = readFileSync(filePath, 'utf8');
        if (local === body) continue;
        backupLocalPersonality(name, local);
      }
      // Same-directory rename is atomic on supported local filesystems: a
      // crash cannot leave a half-written active personality.
      tempPath = join(dir, `.${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
      writePrivateFile(tempPath, body);
      renameSync(tempPath, filePath);
      written++;
    } catch {
      // A backup/write failure leaves the existing active file untouched.
      if (tempPath && existsSync(tempPath)) {
        try { unlinkSync(tempPath); } catch { /* best effort temp cleanup */ }
      }
    }
  }
  return written;
}

/** Why a sync attempt produced nothing. Reported so a silent failure cannot
 *  look like a successful no-op — the two were indistinguishable when every
 *  path returned `null`, and a user watching `codeep account sync` print
 *  nothing had no way to tell which had happened. */
export type SyncFailure =
  | 'not-linked'    // no sync token — the account was never linked
  | 'unreachable'   // request failed, timed out, or the server answered another non-2xx
  | 'rejected'      // the server answered ok:false, 401 or 403
  | 'malformed'     // the response was not the JSON we expect
  | 'unreadable'    // the local file to push could not be read
  | 'unwritable'    // the pulled file could not be saved locally
  | 'redirected';   // a redirect was refused (cloudRequest.ts): the failure carries the refusal

/** A failed sync: its reason, and for `redirected` the refusal the sentence is made of. */
export type FailedSync =
  | { ok: false; reason: Exclude<SyncFailure, 'redirected'> }
  | { ok: false; reason: 'redirected'; refused: CloudRefusal };

/** Success carries a count (which may legitimately be 0 — nothing new), plus
 *  how many local agents the server's tombstone list removed. */
export type SyncResult =
  | { ok: true; count: number; removed: number }
  | FailedSync;

/** A failure as the fragment the frames glue after "— " (no full stop: the frame adds its own). */
export function describeSyncFailure(failure: FailedSync): string {
  switch (failure.reason) {
    case 'not-linked':  return 'not linked to codeep.dev — run: codeep account';
    case 'unreachable': return "couldn't reach codeep.dev";
    case 'rejected':    return 'codeep.dev refused the request — sign in again with: codeep account';
    case 'malformed':   return 'codeep.dev sent a response this version cannot read';
    case 'unreadable':  return 'the local file could not be read';
    case 'unwritable':  return 'the downloaded file could not be saved on this machine';
    case 'redirected':  return cloudRefusalClause(failure.refused);
  }
}

/** Why a request failed: no answer, a refused redirect, or an answer that was not a 2xx. A revoked or unknown token is
 *  answered with 401/403 and needs a new link, not a better connection. */
function failureFor(sent: CloudResult | null): FailedSync {
  if (sent === null) return { ok: false, reason: 'unreachable' };
  if (!sent.ok) return { ok: false, reason: 'redirected', refused: sent.refused };
  const status = sent.response.status;
  return { ok: false, reason: status === 401 || status === 403 ? 'rejected' : 'unreachable' };
}

async function pullBundle(kind: 'personalities' | 'commands'): Promise<SyncResult> {
  const syncToken = getSyncToken();
  if (!syncToken) return { ok: false, reason: 'not-linked' };
  const sent = await fetchWithRetry(`/api/${kind}`, { headers: { 'x-sync-token': syncToken } });
  if (sent === null || !sent.ok || !sent.response.ok) return failureFor(sent);
  const res = sent.response;
  try {
    const data = await res.json() as {
      ok: boolean;
      items: Record<string, string>;
      deleted?: unknown;
    };
    if (!data.ok) return { ok: false, reason: 'rejected' };
    const count = kind === 'personalities'
      ? writePulledPersonalityBundle(data.items ?? {})
      : writeFileBundle(kind, data.items ?? {});
    // A missing `deleted` field means "no deletions" — never "delete
    // everything". Older servers simply omit it, and a client that treated the
    // omission as a full tombstone list would empty the user's agent folder.
    const removed = kind === 'personalities' && Array.isArray(data.deleted)
      ? applyPersonalityTombstones(data.deleted as string[])
      : 0;
    return { ok: true, count, removed };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}

async function pushBundle(kind: 'personalities' | 'commands'): Promise<SyncResult> {
  const syncToken = getSyncToken();
  if (!syncToken) return { ok: false, reason: 'not-linked' };
  const items = readFileBundle(kind);
  const count = Object.keys(items).length;
  if (count === 0) return { ok: true, count: 0, removed: 0 };
  const sent = await fetchWithRetry(`/api/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ items }),
  });
  return sent !== null && sent.ok && sent.response.ok ? { ok: true, count, removed: 0 } : failureFor(sent);
}

export const pullPersonalities = () => pullBundle('personalities');
export const getLastPersonalityPullBackupCount = () => lastPersonalityPullBackupCount;
export const pushPersonalities = () => pushBundle('personalities');
export const pullCommands = () => pullBundle('commands');
export const pushCommands = () => pushBundle('commands');

// ─── Session history sync ─────────────────────────────────────────────────────

/**
 * Sync session conversation history to codeep.dev.
 * Only user/assistant messages are sent — system messages are filtered out.
 * Fire-and-forget. Only sends if linked and sync_token is available.
 */
export function syncSession(payload: {
  sessionId: string;
  sessionName?: string;
  projectName?: string;
  projectId?: string;
  messages: { role: string; content: string }[];
}): void {
  if (!isTelemetryEnabled()) return; // user opted out of conversation/session upload
  const githubId = getGithubId();
  const syncToken = getSyncToken();
  if (!githubId || !syncToken) return;

  // Filter to only user/assistant messages
  const filtered = payload.messages.filter(m => m.role === 'user' || m.role === 'assistant');
  if (filtered.length === 0) return;

  fetchWithRetry('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ ...payload, messages: filtered, githubId }),
  }).catch(() => {});
}

export async function syncSessionAsync(payload: {
  sessionId: string;
  sessionName?: string;
  projectName?: string;
  projectId?: string;
  messages: { role: string; content: string }[];
}): Promise<void> {
  if (!isTelemetryEnabled()) return; // user opted out of conversation/session upload
  const githubId = getGithubId();
  const syncToken = getSyncToken();
  if (!githubId || !syncToken) return;

  const filtered = payload.messages.filter(m => m.role === 'user' || m.role === 'assistant');
  if (filtered.length === 0) return;

  await fetchWithRetry('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ ...payload, messages: filtered, githubId }),
  });
}

// ─── Cross-device session resume (pull) ───────────────────────────────────────

/** Summary of a remote session — no messages, just metadata for listing. */
export interface CloudSessionSummary {
  sessionId: string;
  sessionName: string | null;
  projectName: string | null;
  projectId: string | null;
  messageCount: number;
  updatedAt: string;
}

/** Full remote session — messages included (fetched on demand by id). */
export interface CloudSession extends CloudSessionSummary {
  messages: { role: string; content: string }[];
}

/**
 * List the user's cloud sessions (summaries only — no message bodies).
 *
 * The server supports three scopes via the `projectId` query param:
 *   - omitted    → all sessions for the user
 *   - "none"     → only personal (no-project) sessions
 *   - <id>       → sessions scoped to that project
 *
 * Returns null if not linked or on network/server error. The caller decides
 * how to surface that (silently skip vs. notify).
 *
 * `telemetry` is NOT consulted here — reading your own previously-pushed
 * data back is not telemetry, and the user is explicitly asking for it
 * (via /cloud). The original push was already gated.
 *
 * A refused redirect is a CloudRefused (step 3.5c4a), which /cloud says as a sentence.
 */
export async function listCloudSessions(projectId?: string): Promise<CloudSessionSummary[] | CloudRefused | null> {
  const syncToken = getSyncToken();
  if (!syncToken) return null;

  const query: Record<string, string> = {};
  if (projectId) query.projectId = projectId;

  try {
    const sent = await cloudFetch('/api/sessions', {
      headers: { 'x-sync-token': syncToken },
      query,
    });
    if (!sent.ok) return cloudRefused(sent.refused);
    const res = sent.response;
    if (!res.ok) return null;
    // Server responses are untrusted input — validate the shape instead of
    // casting, so a malformed/hostile payload degrades to null (the normal
    // "unavailable" path) rather than throwing deep inside the /cloud picker.
    // Note `!== true` + Array.isArray also normalizes an absent field to
    // null (a bare `data.ok ? … : null` would leak `undefined` past the
    // caller's `=== null` check).
    const data = await res.json() as { ok?: unknown; sessions?: unknown };
    if (data?.ok !== true || !Array.isArray(data.sessions)) return null;
    return (data.sessions as unknown[]).filter((s): s is CloudSessionSummary => {
      const c = s as Partial<CloudSessionSummary> | null;
      return !!c && typeof c === 'object' && typeof c.sessionId === 'string' && c.sessionId.length > 0;
    });
  } catch {
    return null;
  }
}

/**
 * Fetch a single cloud session by id, including the full message array.
 *
 * Used by `/cloud` → pick → resume: we pull the messages and write them
 * into the local `.codeep/sessions/` store via `saveSession`, so the
 * resumed session behaves identically to a locally-created one (shows
 * up in `/sessions`, survives restarts, re-syncs on next change).
 *
 * Returns null if not linked, not found (404), or network/server error, a CloudRefused for a refused redirect.
 */
export async function pullCloudSession(sessionId: string): Promise<CloudSession | CloudRefused | null> {
  const syncToken = getSyncToken();
  if (!syncToken) return null;

  try {
    const sent = await cloudFetch('/api/sessions', {
      headers: { 'x-sync-token': syncToken },
      query: { id: sessionId },
    });
    if (!sent.ok) return cloudRefused(sent.refused);
    const res = sent.response;
    if (!res.ok) return null;
    // Untrusted input — validate before it flows into the local session
    // store. Messages are filtered to well-formed {role, content} string
    // pairs; anything else is dropped rather than persisted.
    const data = await res.json() as { ok?: unknown; session?: unknown };
    if (data?.ok !== true || !data.session || typeof data.session !== 'object') return null;
    const s = data.session as Partial<CloudSession>;
    if (typeof s.sessionId !== 'string' || s.sessionId.length === 0) return null;
    if (!Array.isArray(s.messages)) return null;
    const messages = (s.messages as unknown[]).filter((m): m is { role: string; content: string } => {
      const c = m as { role?: unknown; content?: unknown } | null;
      return !!c && typeof c === 'object' && typeof c.role === 'string' && typeof c.content === 'string';
    });
    return { ...(s as CloudSessionSummary), messages } as CloudSession;
  } catch {
    return null;
  }
}

// ─── Progress log sync ────────────────────────────────────────────────────────

/**
 * Sync progress.md content to codeep.dev.
 * Fire-and-forget. Only sends if linked (githubId + syncToken).
 */
export function syncProgress(payload: {
  projectName: string;
  projectId: string;
  content: string;
}): void {
  if (!isTelemetryEnabled()) return; // user opted out of automatic uploads
  const githubId = getGithubId();
  const syncToken = getSyncToken();
  if (!githubId || !syncToken) return;

  fetchWithRetry('/api/progress', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ ...payload, githubId }),
  }).catch(() => {});
}

// ─── Learning preferences sync ────────────────────────────────────────────────

/** True when pushed, false when not; a CloudRefused for a refused redirect (truthy: check it first). */
export async function pushLearning(preferences: object): Promise<boolean | CloudRefused> {
  const syncToken = getSyncToken();
  if (!syncToken) return false;

  const sent = await fetchWithRetry('/api/sync/learning', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ preferences }),
  });
  return okOrRefused(sent);
}

export async function pullLearning(): Promise<{ preferences: object; updatedAt: string } | CloudRefused | null> {
  const syncToken = getSyncToken();
  if (!syncToken) return null;

  const sent = await fetchWithRetry('/api/sync/learning', {
    headers: { 'x-sync-token': syncToken },
  });
  if (sent === null) return null;
  if (!sent.ok) return cloudRefused(sent.refused);
  const res = sent.response;
  if (!res.ok) return null;
  try {
    const data = await res.json() as { ok: boolean; preferences: object | null; updatedAt: string };
    if (!data.ok || !data.preferences) return null;
    return { preferences: data.preferences, updatedAt: data.updatedAt };
  } catch {
    return null;
  }
}

// ─── Profiles sync ────────────────────────────────────────────────────────────

/** True when pushed, false when not; a CloudRefused for a refused redirect (truthy: check it first). */
export async function pushProfiles(profiles: Record<string, object>): Promise<boolean | CloudRefused> {
  const syncToken = getSyncToken();
  if (!syncToken) return false;

  const sent = await fetchWithRetry('/api/sync/profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ profiles }),
  });
  return okOrRefused(sent);
}

/** The profiles of the dashboard, null on error, a CloudRefused for a refused redirect (never a profile list: isCloudRefused). */
export async function pullProfiles(): Promise<Record<string, object> | CloudRefused | null> {
  const syncToken = getSyncToken();
  if (!syncToken) return null;

  const sent = await fetchWithRetry('/api/sync/profiles', {
    headers: { 'x-sync-token': syncToken },
  });
  if (sent === null) return null;
  if (!sent.ok) return cloudRefused(sent.refused);
  const res = sent.response;
  if (!res.ok) return null;
  try {
    const data = await res.json() as { ok: boolean; profiles: Record<string, object> | null };
    return data.ok ? data.profiles : null;
  } catch {
    return null;
  }
}

// ─── User profile sync (~/.codeep/profile.md) ──────────────────────────────────
//
// The hand-written global "About me" profile. One blob per user. Pull is
// additive — it writes only when no local profile.md exists, so a web edit can
// never clobber local work (same philosophy as the personalities/commands sync).

function userProfilePath(): string {
  return join(homedir(), '.codeep', 'profile.md');
}

/**
 * Push the local global profile.md to the dashboard. `count` is 1 when it was
 * pushed and 0 when there is no local profile to push.
 */
export async function pushUserProfileResult(): Promise<SyncResult> {
  const syncToken = getSyncToken();
  if (!syncToken) return { ok: false, reason: 'not-linked' };
  const path = userProfilePath();
  if (!existsSync(path)) return { ok: true, count: 0, removed: 0 };
  let content = '';
  try { content = readFileSync(path, 'utf8'); } catch { return { ok: false, reason: 'unreadable' }; }
  if (content.length > 32 * 1024) content = content.slice(0, 32 * 1024);
  const sent = await fetchWithRetry('/api/sync/user-profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ content }),
  });
  return sent !== null && sent.ok && sent.response.ok ? { ok: true, count: 1, removed: 0 } : failureFor(sent);
}

/**
 * Pull the dashboard profile.md — additive: writes only when no local profile
 * exists. `count` is 1 when written and 0 when skipped (nothing on the
 * dashboard, or a local profile already there).
 */
export async function pullUserProfileResult(): Promise<SyncResult> {
  const syncToken = getSyncToken();
  if (!syncToken) return { ok: false, reason: 'not-linked' };
  const sent = await fetchWithRetry('/api/sync/user-profile', { headers: { 'x-sync-token': syncToken } });
  if (sent === null || !sent.ok || !sent.response.ok) return failureFor(sent);
  const res = sent.response;
  let data: { ok: boolean; content: string | null };
  try {
    data = await res.json() as { ok: boolean; content: string | null };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'malformed' };
  const skipped: SyncResult = { ok: true, count: 0, removed: 0 };
  if (!data.ok) return { ok: false, reason: 'rejected' };
  if (!data.content) return skipped;
  try {
    const path = userProfilePath();
    if (existsSync(path)) return skipped; // never clobber local
    writeHomePrivateFile(path, data.content);
    return { ok: true, count: 1, removed: 0 };
  } catch {
    return { ok: false, reason: 'unwritable' };
  }
}

/** Push the local global profile.md to the dashboard. False when nothing was
 *  pushed, for whatever reason — see pushUserProfileResult for which. */
export async function pushUserProfile(): Promise<boolean> {
  const result = await pushUserProfileResult();
  return result.ok && result.count === 1;
}

/** Pull the dashboard profile.md — additive: writes only when no local profile
 *  exists. Returns 1 if written, 0 if skipped, null on error / not linked. */
export async function pullUserProfile(): Promise<number | null> {
  const result = await pullUserProfileResult();
  return result.ok ? result.count : null;
}

export async function syncMemoryNotes(projectName: string, notes: string[]): Promise<void> {
  if (!isTelemetryEnabled()) return; // user opted out of automatic uploads
  const syncToken = getSyncToken();
  if (!syncToken) return;
  fetchWithRetry('/api/projects/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-token': syncToken },
    body: JSON.stringify({ projectName, notes }),
  }).catch(() => { /* best effort */ });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * A cloud request (cloudFetch) with exponential backoff retry.
 * Retries ONLY a network error (the client rejected) and a 5xx answer, twice (1 s, 2 s); null when none of the three got an answer. A refused
 * redirect (cloudRequest.ts) is returned at once and never sent again, and so is every other answer: a 2xx, a 4xx, a 3xx (step 3.5c4a; 3.14.0 retried a
 * 3xx that came back).
 */
async function fetchWithRetry(
  path: string,
  init: CloudInit,
  maxRetries = 2,
): Promise<CloudResult | null> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const sent = await cloudFetch(path, init);
      if (!sent.ok) return sent; // a refusal: not a network error, and the next attempt would be refused the same way
      const status = sent.response.status;
      if (!(status >= 500 && status <= 599)) return sent; // success, client error, anything but a 5xx: no retry
      // 5xx — retryable
    } catch {
      // network error — retryable
    }
    if (attempt < maxRetries) {
      await sleep(1000 * Math.pow(2, attempt));
    }
  }
  return null;
}

// Test seams — these helpers are otherwise file-private; export them under
// a `_forTest` suffix so the bundle read/write logic can be exercised
// directly without going through the network round-trip.
export const _globalDirForTest = globalDir;
export const _readFileBundleForTest = readFileBundle;
export const _writeFileBundleForTest = writeFileBundle;
export const _writePulledPersonalityBundleForTest = writePulledPersonalityBundle;
export const _applyPersonalityTombstonesForTest = applyPersonalityTombstones;
