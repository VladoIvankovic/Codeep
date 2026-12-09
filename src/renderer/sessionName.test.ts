import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * A run must report itself by its task, not by its session id.
 *
 * makeCtx() copies sessionDisplayName by value, so calling
 * ctx.setSessionDisplayName() updates the module's variable while the ctx
 * object in hand keeps the undefined it was built with. Reading it back on the
 * next line therefore always returned nothing, and every consumer of the name
 * fell back to "session-2026-09-02-ddc1f13c". Since 4.0 (O16) the only consumers
 * are the session list and the Telegram notice, which is named after the run.
 *
 * Guarded at the source level: the failure is a stale read on an object built
 * elsewhere, which no unit of this function can reproduce in isolation.
 */
const source = readFileSync('src/renderer/agentExecution.ts', 'utf8');

describe('session display name', () => {
  it('does not read the name back off ctx after setting it', () => {
    expect(source).not.toContain('const displayName = ctx.sessionDisplayName ||');
  });

  it('names a session that has no name yet after the task that opened it, unless the run switched sessions', () => {
    expect(source).toContain('if (!ctx.sessionDisplayName && !switched) ctx.setSessionDisplayName?.(shortLabel(task));');
  });

  it('names the notice after this run, not after the session', () => {
    // sessionDisplayName is the FIRST task's and stays put — right for a
    // session, wrong for one run inside it. The second task in a session
    // announced itself on Telegram under the first one's name.
    expect(source).toContain('const runLabel = shortLabel(task)');
    expect(source).toContain('task: runLabel,');
    expect(source).not.toContain('task: displayName,');
  });

  it('nothing reports the session by name to codeep.dev any more (4.0, O16)', () => {
    expect(source).not.toMatch(/\bsessionName:|\bsyncSession\b|\breportStats\b/);
  });
});
