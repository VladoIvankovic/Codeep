/**
 * The `@`-mentions of a typed chat message, expanded into the prompt that is
 * sent (4.0 security round, point 3).
 *
 * Three kinds of mention bring outside text into a prompt: `@file`/`@folder`
 * (a file's contents), `@git <ref>` (a diff or file at a ref) and
 * `@web <url>` (a fetched page). Each of them is found in WHAT THE USER
 * TYPED and nowhere else. Before this module they ran one after another over
 * the output of the one before — web expansion over text that already had the
 * attached files and the git output in it — so a file in the repository (or a
 * commit) containing `@web http://127.0.0.1:8080/admin` made Codeep fetch that
 * address, and one containing `@git <ref>` made it run git, the moment the
 * user attached the file, without typing either. Attached text is data; it is
 * never read for mentions.
 *
 * The blocks are assembled in a fixed order, `[files] [git] [web] <text>`,
 * where `<text>` is the typed message with each mention's `@` sigil removed
 * (the same text the individual expanders return as `strippedPrompt`).
 *
 * The only entry that expands mentions is the TUI chat in renderer/main.ts.
 * Agent mode, `codeep --prompt-file` and the phone all either end up there
 * (`submitAsTyped` → `handleSubmit`) or do not expand mentions at all.
 */

import { expandFileAndFolderMentions, expandGitMentions, formatFileBlock, type MentionExpansionResult } from './mentions';
import { expandWebMentions, type WebExpansionResult } from './webFetch';

export interface PromptMentionOptions {
  /** Root that relative file and git mentions resolve against. */
  root: string;
  /** The fetch for `@web`; defaults to the global one. Injected by tests. */
  fetchImpl?: typeof fetch;
}

export interface PromptMentionExpansion {
  /** `[Attached files]` + `[Git ref]` + `[Web pages]` blocks in that order, then the typed text. */
  prompt: string;
  loadedFiles: MentionExpansionResult['loaded'];
  fileFailures: MentionExpansionResult['failures'];
  gitFailures: MentionExpansionResult['failures'];
  loadedPages: WebExpansionResult['loaded'];
  webFailures: WebExpansionResult['failures'];
}

/**
 * Expand the mentions in `message`, which is exactly what the user typed.
 * Never throws for a failing mention; failures come back for the caller to show.
 */
export async function expandPromptMentions(message: string, opts: PromptMentionOptions): Promise<PromptMentionExpansion> {
  // Each step takes the TYPED text, with the sigils of the steps before it
  // already removed — `strippedPrompt` — never a text with a block in it.
  const files = expandFileAndFolderMentions(message, { root: opts.root });
  const git = await expandGitMentions(files.strippedPrompt, { root: opts.root });
  const web = await expandWebMentions(git.strippedPrompt, { fetchImpl: opts.fetchImpl });

  // As each expander does on its own: blocks in front of the text with its
  // leading whitespace dropped, or the text untouched when there is no block.
  const blocks = formatFileBlock(files.loaded) + (git.block ?? '') + web.block;
  return {
    prompt: blocks ? blocks + web.strippedPrompt.trimStart() : web.strippedPrompt,
    loadedFiles: files.loaded,
    fileFailures: files.failures,
    gitFailures: git.failures,
    loadedPages: web.loaded,
    webFailures: web.failures,
  };
}
