# Changelog

All notable changes to **Codeep CLI** are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) ·
Versioning: [Semantic Versioning](https://semver.org/).

For releases before v1.3.35, see [GitHub Releases](https://github.com/VladoIvankovic/Codeep/releases).

> **Authoring convention:** put a one-line `> TL;DR` under each
> `## [version]` heading. It's auto-extracted by `codeep.dev/releases/rss.xml`
> as the social-share summary (IFTTT → X/Bluesky), capped at 220 chars.
> If omitted, the feed falls back to the first paragraph.

## [4.0.1] — 2026-12-17

> TL;DR — Fixes the welcome screen in macOS Terminal: true brand red instead of pink, the picture's own colours, no seams through it, and the picture as designed again (no stray tent and fire).

### Fixed

- **Colours in macOS Terminal.** Node reports 256 colours for Apple's
  Terminal even when Terminal says `COLORTERM=truecolor`, which it does on
  macOS 26 and later. Codeep believed it and squeezed every colour into the
  256-colour palette: the red tile became pink, and the welcome picture's
  violet hills and night sky turned grey and black. Codeep now uses 24-bit
  colour in Terminal on macOS 26 and later when it sets `COLORTERM=truecolor`
  (or `24bit`). Older Terminal keeps 256 colours. `NO_COLOR` and
  `FORCE_COLOR` still win.
- **The welcome picture.** It is the same picture as on codeep.dev again: the
  tent and campfire are gone and Deep Bot stands where it did. Its rows no
  longer show thin dark lines in Terminal, which leaves a strip above each
  block character when the line is taller than the font.

## [4.0.0] — 2026-12-17

> TL;DR — Codeep 4.0: bring your own provider (no built-in list: you set up the provider and model you want in your own providers.json), every key is bound to the address it goes to, no account or telemetry, 51 commands instead of 121, and a new look.

Codeep 4.0 is a smaller Codeep that one person can keep current. It is a
breaking release: read **Upgrading from 3.x** first.

### Upgrading from 3.x

- **Codeep ships no list of providers.** You choose the provider and model,
  and they live in `~/.codeep/providers.json` (or
  `$CODEEP_CONFIG_DIR/providers.json`). The first start asks three questions
  (the kind of server, its address, a model) and then the key; `/provider add`
  asks them again for the next one. [Recipes](https://codeep.dev/docs/providers/)
  on codeep.dev show tested entries for common providers.
- **A 3.x Ollama or custom endpoint carries over.** If you used one, the first
  start writes it into `providers.json` with the address your 3.x settings gave
  it (`ollamaUrl`, `customBaseUrl`); from then on the file is the only source
  of an address.
- **Every other 3.x provider is set up again.** Codeep 4 says so once at the
  first start of the TUI. Your 3.x settings and keys are left as they were, so
  `npm install -g codeep@3` still works.
- **An environment variable is a key only where you approved it**: name it
  with `--env-key` when you add the provider, or run
  `codeep keys approve <provider> <address> <VARIABLE>`. `codeep keys list`
  shows what is approved. In CI, commit a `providers.json`, point
  `CODEEP_CONFIG_DIR` at its folder and approve the variable before the run.
- **Temperature is no longer sent unless you set one.** A 3.x config's 0.7
  (the 3.x default, which every 3.x config holds) becomes Default, nothing sent,
  once; any other value is kept. Set 0.7 again in `/settings` if you want it.
- **70 slash commands and 50 built-in skills are gone** (see Removed). Each
  removed name answers with one sentence instead of "Unknown command".
- **No codeep.dev account, sync or telemetry, and no editor integration**
  (VS Code, Zed, `codeep acp`). See Removed.
- The usage ledger, sessions, profiles, skills of your own, command files,
  skill bundles, hooks and MCP servers carry over unchanged.

### Added

- **`providers.json`: add, change and remove providers yourself.** Each
  provider has an id, a name, one or more protocols (`openai-chat`,
  `openai-responses`, `anthropic`, `gemini`) with their addresses, a default
  model and its models.
  - `codeep provider list | show | add | import | remove | set-url` changes the
    file from a shell or a script. Every change is shown first and asked about;
    `--yes` answers for a script but never moves a stored key (`--move-key`) or
    approves a variable you did not type. `codeep provider --help` has the rest.
  - In the TUI, `/provider add`, `/provider import <path>`, `/provider remove` and
    `/provider set-url <id> <address>` (or `/provider edit`) review the same
    changes before writing them, and moving a key to a new address is a
    question of its own.
  - Codeep rereads the file before a run starts from idle, and opening
    `/provider` reports any problem in it.
- **`codeep keys list | approve | revoke`**: which environment variables may
  supply a key, and for which address.
- **/login shows where a key goes.** Each item names the address its key is
  bound to, a provider whose key is optional says so, and a plain `http://`
  address that is not on this computer gets a warning.

### Changed

- **Every key is bound to its provider and the origin of the address.** A key
  is never sent to another origin: not after an edit to `providers.json`, not
  after a redirect, not on a retry. `/provider set-url` moves a key only when
  you say so.
- **A provider request that is redirected to another origin, or to another
  method, is refused** with one sentence, instead of being followed with your
  key and your prompt.
- **A request is bound to the provider it started with.** Switching with
  `/provider` while a request is being retried no longer sends the retry, with
  the first provider's key, to the new provider; a run refuses to start while a
  provider change is pending.
- **Temperature**: Default sends none. A value you set is clamped to what the
  protocol accepts (1.0 on Anthropic, 2.0 elsewhere) and left out for models
  that take none. A 400 that names `temperature`, `top_p` or `top_k` is retried
  once without it, and Codeep remembers that for the provider and model.
- **Price, cache rates and context window are per provider.** A model id the
  provider does not list has no price, and a custom or Ollama endpoint gets the
  128k default context. `/usage --detail` lists the active provider's models.
- **Ollama and a keyless custom endpoint send no key at all** (3.x sent a
  stand-in key), and a missing key is refused before any request leaves.
- **The Max response floor of Claude Opus, Sonnet and Haiku 5.5 is 128,000**
  (was 65,536), and a cut-off reply points at `/thinking`.
- **`/usage` shows what `/cost` and `/stats` showed**: the session's cost
  first, then the ledger; `/usage --detail` adds the per-model breakdown, cache
  figures and pricing table. `codeep usage` in the shell is unchanged.
- **`/provider use <id> [protocol]`** picks the protocol (it was `/protocol`),
  and OpenRouter's routing preferences are rows of `/settings` while an
  OpenRouter provider is in use (they were `/openrouter`).
- **New look.** A pixel mascot and wordmark drawn from the new logo, the logo's
  red, amber and teal in place of ANSI green and cyan, and a tile spinner. The
  colours are made for a dark terminal. On Omarchy, **Follow Omarchy theme**
  in `/settings` still draws in the theme's colours.
- **The TUI measures text in terminal cells**: wide characters and emoji no
  longer break a line or a panel, a long notice becomes a system message, and
  provider names and setting values are drawn without control characters.

### Security

- **The audit log no longer records your prompt.** `.codeep/audit/*.jsonl`
  holds who ran, what it was allowed to do and what it touched. Lines an earlier
  version wrote are still shown by `/audit`; delete the old files in
  `.codeep/audit/` if you do not want them kept.
- **Desktop notifications carry no word of your prompt**: `notify-send` takes
  its text as arguments, which other users of the machine can read.
- **Everything Codeep keeps private is readable by you alone**: files 0600,
  folders 0700, for `~/.codeep`, the config folder, the Omarchy status files,
  `/export` files and a project's sessions, audit, logs, checkpoints and
  profile. What is already there is tightened when Codeep next writes it.
- **Files that come with a repository are never read through a symlink**, to
  a file outside the project or inside it: project rules, `intelligence.json`,
  agents, personalities, commands, skill bundles, the MCP configuration, hooks,
  checkpoints, sessions, the audit log and the profile. `/scan` and the project
  context do not follow symlinks in the project root either, and the agent's
  smart context uses a linked file only when you named it yourself.
- **`@web` and `@git` are taken from what you type, never from an attached file,
  diff or page.**
- **Invisible format characters are removed from provider and model names**
  (soft hyphen, bidi marks, tag characters and the like).
- **`/skills create-bundle` refuses a symlinked `.codeep` or `.codeep/skills`,**
  and a `.codeep` that is a plain file no longer stops Codeep with "not a
  directory".

### Fixed

- **`/commit` shows the model what it will commit.** Its first step was
  `git diff --cached --stat || git diff --stat`, and with nothing staged the
  model got an empty diff. It now lists every file `git add -A` commits
  (staged, unstaged and new), also in a repository with no commit yet.
- **/help lists `/hooks trust` and `/hooks untrust`**, which the welcome screen
  and `/hooks` already told you to run.

### Removed

- **70 slash commands.** The code generators and wrappers (`/add`, `/apply`,
  `/build`, `/test`, `/fix`, `/explain`, `/refactor`, `/docker`, `/k8s`,
  `/push`, `/pr`, `/stash` and the rest), `/cost` and `/stats` (now `/usage`),
  `/protocol`, `/openrouter`, and the codeep.dev commands below, with the
  shortcuts `/p /t /r /f /e /o /b /webcache`. Ask the agent in plain words, or
  write a skill or a command file of your own. 51 commands remain; `/help`
  lists them.
- **50 of the 51 built-in skills.** Only `/commit` (`/c`) remains. Your own
  skills, command files and skill bundles are unchanged.
- **VS Code, Zed and `codeep acp`.** The editor integration is gone;
  `codeep acp` says so, points VS Code and Zed users to `npm install -g codeep@3`,
  and exits with status 2.
- The interactive hunk picker and the in-chat search panel (reachable only
  from `/apply -i` and `/search`).
- **The 24 built-in providers and `codeep provider add --template`.** Every
  provider is one you add (see Upgrading from 3.x).
- **The Z.AI and MiniMax web tools** (`web_search`, `web_read`, `github_read`,
  `minimax_web_search`, `zai_analyze_image`, `minimax_understand_image`) and
  image paste through them. Add an MCP server for search or images instead;
  `fetch_url` still reads a page.
- **The codeep.dev cloud.** Codeep 4.0 sends nothing to codeep.dev: there is no
  Codeep account, dashboard, telemetry, key sync or skill marketplace any more.
  Your prompts go only to the provider you chose, and your keys stay in your
  keychain.
  - `codeep account` (and `account sync`, `account push`, `account purge-keys`)
    prints one sentence saying it was removed and exits with status 2.
  - `/cloud`, `/tasks`, `/sync`, `/keysync`, `/telemetry` and `/account` answer
    that they were removed, like the other commands 4.0 retired.
  - `/me sync` and `/skills browse|install|publish|unpublish` answer that they
    were removed. A skill bundle is a folder: copy it into `.codeep/skills/<name>/`
    or `~/.codeep/skills/<name>/`, and `/skills create-bundle <name>` starts one.
  - The **Sync API Keys to Cloud** setting is gone, and the /login panel no longer
    speaks of an upload.
  - `/status` and the welcome screen have no Account line.
  - The agent no longer gets the codeep.dev task list in its context, and its
    prompt no longer mentions a dashboard.
  - The environment variables `CODEEP_NO_TELEMETRY`, `DO_NOT_TRACK` and
    `CODEEP_NO_KEY_SYNC` mean nothing now; there is nothing left to turn off.
  - On the first start, 4.0 deletes the 3.x account settings from the config
    file (`syncToken`, `githubId`, `githubUsername`, `deviceId`, `telemetry`,
    `syncKeysToCloud`). Keys you synced to codeep.dev in 3.x stay in your local
    keychain; the copies on the server are deleted with the dashboard.

## [3.14.0] — 2026-10-20

> TL;DR — MiniMax M3.1 Flash is the new MiniMax default ($0.15/$0.60, 1M context), and DeepSeek's `deepseek-flash` is now V4.1-Flash-1017 with no change to price or id.

### Added

- **MiniMax M3.1 Flash** (`MiniMax-M3.1-Flash`) on all three MiniMax providers
  (`minimax`, `minimax-api`, `minimax-cn`), first in the picker and the new
  default. 1M context; on the pay-per-use API it is $0.15 in / $0.60 out with
  cache reads at $0.015. **MiniMax M3 stays in the picker**, and a config that
  names it keeps it.
  - **`/thinking` now works on it.** Low, Medium, High and Max map to the five
    levels MiniMax documents (it also has `xhigh`, which no tier sends). Thinking
    cannot be switched off on this model, so no tier does. **`/thinking auto`
    sends nothing and the model runs at its own default, which is `max`**: the
    heaviest level, and the one that spends a subscription's 5-hour window
    fastest. Pick Low, Medium or High for everyday work. MiniMax M3 has no such
    control and gets none. The Mac app has the same control.
  - The retired `MiniMax-M3.1-Flash-Preview` name is served by this model.

### Changed

- **DeepSeek V4.1 Flash is now the 2026-10-17 release (V4.1-Flash-1017).**
  DeepSeek kept the id (`deepseek-flash`) and the price, so nothing changes in
  your config or your estimates; the picker description names the version.
  OpenRouter lists this snapshot as its own id, `deepseek/deepseek-v4.1-flash-1017`.

### Fixed

- **MiniMax M3 cache hits were estimated at half their price.** A cached token
  costs $0.06 against $0.30 for a miss (0.2×), and Codeep billed it at the 0.1×
  default. `/cost` and `/stats` for M3 sessions with a lot of caching were
  low by that difference. The Mac app had the same gap and is fixed alongside.

## [3.13.0] — 2026-10-16

> TL;DR — A terminal run can now tell your phone right away, or after 15 s, 30 s, 1 or 5 min (Telegram run notices after, in /settings). 1 minute stays the default.

### Added

- **A choice of how long a run must take before it tells your phone.**
  `/settings` has a new row, **Telegram run notices after**: Right away, 15
  seconds, 30 seconds, 1 minute or 5 minutes. A run started at the terminal
  sends its "Codeep finished" notice to Telegram once it has taken that long.
  Runs of about half a minute used to send nothing, for everyone, and this is
  the way to have them send.
  - **1 minute is still the default.** Nothing changes until you pick another;
    a phone is not buzzed about work you watched finish unless you ask for it.
  - **A run started from the phone is unaffected.** It is always answered,
    whatever the row says.
  - **It governs the notice itself** (what ran, how long, tokens and cost).
    Whether the notice also carries the agent's answer is still **Send
    terminal answers to Telegram**, as before.
  - **`/telegram`** shows the choice in its status line (`Notice after:`).
  - **A value in the config file that is not one of the five** (a hand edit)
    is read as 1 minute, and the row shows it as 1 minute.
  - **The Mac app gets the same choice,** as **Send answers after**, in its
    next release after 3.9.0.

## [3.12.1] — 2026-10-15

> TL;DR — A launcher can hand Codeep its prompt in a file with --prompt-file, so it stays out of the process list. The Omarchy bar widget's Ask field does that from plugin 1.1.0.

### Added

- **`codeep --prompt-file <path>`** (also `--prompt-file=<path>`) starts a new
  session with the file's text as its first message, exactly as
  `codeep -- <prompt>` would: a leading `/` is text, a prompt that says `review`
  stays a prompt, and `--yolo` means what it did. It exists for launchers. A
  word on the command line is public: any local user can read
  `/proc/<pid>/cmdline` on a system whose `/proc` is not mounted with
  `hidepid`, so `codeep -- "<prompt>"` shows the prompt in the process list for
  as long as Codeep runs. The Omarchy bar widget's Ask field did exactly that
  (reported against its first release, omacom/omarchy-plugin-marketplace
  #11499); from plugin 1.1.0 it writes the prompt to a private file and passes
  only the path. An environment variable would be private too, but does not
  arrive through a terminal that runs as a single instance (ghostty, kitty,
  foot's server), which starts the child from its own environment.
  - **It is strict about what it reads.** The path must be absolute (no `~`, no
    relative path). The file must be a regular file and not a symbolic link
    (opened without following one, and looked at again through the open
    descriptor), owned by you, and not writable by its group or by others, and
    at most 256 KiB of UTF-8 text. A BOM is dropped and the text trimmed; an
    empty file is an error. Anything else ends the launch with one line saying
    why and exit code 1, before any session starts. No message holds the
    prompt or the path.
  - **It removes the file after reading it, but only a launcher's own temp
    file:** a name of `codeep-prompt-` and at least six letters or digits (what
    `mktemp codeep-prompt-XXXXXXXXXX` makes). Any other file is read and left
    alone, and so is one that was refused. A failed removal is not an error.
  - **One prompt.** `-p`/`--prompt`, `--` and `--prompt-file` are three ways to
    give it; more than one is the existing "Give the prompt once" error, whose
    message now names all three. A missing, `--` or empty path is a
    missing-value error, as `-p`'s is.
  - **An older Codeep ignores it** (an unknown flag and a stray word), and
    starts without the prompt. A launcher asks `codeep --version` first; the
    plugin does.
  - **What it does not cover.** It keeps the prompt out of the process list,
    nothing more. The conversation is saved as a session as it always was (the
    whole prompt, in `.codeep/sessions` of the project or `~/.codeep/sessions`),
    the audit log keeps the first 400 characters of it
    (`.codeep/audit/<day>.jsonl`, on by default), and the live status file and
    the notification name the run by its first five plain words.

## [3.12.0] — 2026-10-14

> TL;DR — Gemini 4 Argon is the new Google default ($2/$10 until 1 December), tried against Google's API. Its thinking tokens are counted, streamed replies once, and 3.7 and 3.5 Flash move to 3.8 and 3.6.

### Added

- **Gemini 4 Argon** (`gemini-4-argon`), Google's flagship reasoning model,
  generally available since 13 October. It is first in the Google picker and
  the Google default: 3.1 Pro, still a preview, moves down one place, and a
  config that names it keeps it. The fresh-install provider is still Z.AI.
  Through OpenRouter it is `google/gemini-4-argon` (listed there on 14
  October, $2/$10). The owner ran it against Google's API on 14 October with
  their own key (below); the rest comes from Google's own pages, read the same
  day.
  - **A paid key only.** Google does not offer it on the free tier or on the
    Google AI Pro plan, so a key without billing cannot call it; the picker
    says so.
  - **One 1,048,576-token window**, shared by what you send, its thinking and
    its answer.
  - **`/thinking`** offers low, medium and high. Its own default is medium, so
    Auto runs it there; Max sends high, as there is nothing above it, and no
    level switches thinking off. (The gate was a `gemini-3` prefix, which
    `gemini-4-argon` fails, so it would have shipped with `/thinking` hidden.)
  - **Latency is uneven.** The same one-line requests took 3.7 s and 29 s at
    its default effort, and 59.7 s and 3.5 s at `reasoning_effort: "high"`, in
    two runs the same day (native: 9.7 s and 4.6 s). Effort did not decide
    it; allow for tens of seconds, and more for a prompt that needs real
    thinking.
  - **At least 32,768 reply tokens on every tier.** Its thinking counts inside
    `max_tokens`, a hard limit, and Google says to raise anything lower for it
    because it "can spend more of the limit on thinking than earlier models".
    This reaches the task planner, which sent 2,048.
  - **No `temperature`, `top_p` or `top_k`.** Google ignores them on it, so
    Codeep leaves them out.
  - **$2.00 in / $10.00 out per million tokens** (thinking counts as output),
    through 30 November; **$4.00 / $20.00 from 1 December**. Cached input is 95%
    off ($0.10, then $0.20), and there is no cache-write charge or long-prompt
    tier. Estimates use the rate billed now and do not anticipate the rise on 1
    December; revisit the row on that date, not before (docs/MODEL_MAINTENANCE.md).
- **`scripts/verify-gemini-argon.mjs`**, for the owner to run with their own key
  (`GOOGLE_API_KEY`, at most 12 requests, asks y/N first, `--dry-run` sends
  nothing). On the OpenAI-compatible endpoint the CLI uses: a plain turn, a
  tool call with its follow-up, one at `reasoning_effort: "high"`, and the same
  plain and tool-call requests STREAMED with usage requested in the stream (how
  the CLI really sends them). On the native `generateContent` API the macOS app
  uses: one at `thinkingLevel: high` with `usageMetadata` printed verbatim, and
  a function call replayed four ways: without its thought signature, with
  Google's documented placeholder, as returned, and rebuilt the way the app
  rebuilds it (which proves the signature sits where the app reads it). It
  prints status, finish reason, usage, timing and where each signature sits for
  each, and which replay Google accepted. **`--model <id>`** points every check at
  another model (`--model gemini-3.8-flash`), which is how to find out whether
  Gemini 3.x behaves like Argon.

### Changed

- **Gemini 3.7 Flash and 3.5 Flash are gone from the picker.** Google deprecated
  both on 8 October and routes requests for them to 3.8 Flash and 3.6 Flash,
  which it names as the replacements; an existing setting moves to that model
  at launch. Their price and context rows stay, so an old session export still
  reads. Gemini 3.5 Flash-Lite, a different model, is untouched.

### Fixed

- **A Google model's thinking tokens are now counted.** On Google's
  OpenAI-compatible endpoint (what Codeep uses for every Google model) the
  reply's `completion_tokens` leaves thinking out and there is no
  `completion_tokens_details`: the owner's test of Argon at high effort came
  back as `{"completion_tokens":7,"prompt_tokens":47,"total_tokens":207}`, so
  153 thinking tokens existed only as the gap in the total — and Google bills
  them as output. `/cost`, `/stats` and the usage ledger counted 7 output
  tokens where Google prices 160 (its pricing page: the output price includes
  thinking tokens; no bill was read). When a Google reply's total exceeds prompt
  plus completion, the difference now goes to the completion count. Nothing is
  added for any other provider (OpenRouter already folds reasoning into
  `completion_tokens`, and elsewhere a total may legitimately differ), and
  nothing twice if Google ever folds thinking in. This is Google-wide, not
  Argon-only: it applies to any Google model whose reply carries such a gap.
  **That gap was seen on non-streamed replies.** Streamed replies carry
  `total_tokens` too (the two streamed requests of the second run), but
  neither had any thinking in it, so a streamed reply WITH thinking was not
  seen; the fix reads the same field and its streamed tests use a shape
  written from the non-streamed one. How far back 3.x under-counted is not
  known either.
- **A streamed reply's usage is counted once.** Google's compat stream puts
  `usage` on every chunk (both chunks of both streamed requests of the second
  run, with the same totals), and `chat()` recorded every chunk that carried
  it, so a streamed chat reply — compaction summaries, session titles,
  `/plan`, `/recall` — counted twice on Google. It now keeps the last chunk's
  usage and records it once. (The agent-turn stream already kept the last;
  OpenAI sends usage on the final chunk only, so nothing changes there.)
- **Plain chat waits up to 5 minutes for Argon**, not 60 seconds. The chat
  mode of the TUI, `/plan`, compaction summaries, session titles and `/recall`
  all go through one `chat()` request on `apiTimeout`, a single timer for the
  whole reply; replies of 59.7 s and 29 s for a one-line prompt were seen on
  the same day, the first 0.3 seconds under it. Argon alone gets a 300-second
  floor there (a larger `apiTimeout` still wins). 300 seconds is the most a
  non-streamed reply can wait: Node's own fetch drops a connection that is
  silent for 5 minutes whatever Codeep sets. Agent turns already had 10 to 15
  minutes and are unchanged.

### Verified

By the owner, on 14 October, against `gemini-4-argon` with their own key
(`scripts/verify-gemini-argon.mjs`, two runs of 8 and 12 requests, key not in
the output; figures in docs/MODEL_MAINTENANCE.md):

- **The OpenAI-compatible endpoint accepts it**: a plain turn, a call of a
  function tool (`read_file`), its follow-up with the reply replayed as
  returned, `reasoning_effort: "high"` with `max_tokens: 4096` (391,
  `finish_reason: stop`, 153 and 120 thinking tokens outside
  `completion_tokens` in the two runs), and the plain and tool-call requests
  streamed with `stream_options.include_usage`. The streamed tool call
  assembles into valid JSON.
- **The native API reports thinking apart**: `{"promptTokenCount":47,
  "candidatesTokenCount":7,"totalTokenCount":205,"thoughtsTokenCount":151}`.
  Total is prompt plus candidates plus thoughts.
- **A function call replayed without its `thoughtSignature` is an HTTP 400**
  ("Function call is missing a thought_signature in functionCall parts"), on
  Argon **and on `gemini-3.8-flash`** in the same test, and it is a 200 when
  replayed as returned. The signature sits on the `functionCall` part
  (`content.parts[0].thoughtSignature`; 124 characters on a call with no
  thinking, 332 to 348 on 3.8 Flash). A call rebuilt the way the macOS app
  rebuilds it — the call and that part's own signature, nothing else — is
  answered too, on both models, so the placement the app reads is right.
- **Google's documented placeholder** (`skip_thought_signature_validator`) on
  the first call is accepted by both models, so history that carries no
  signature can be replayed.
- **Usage rides on every chunk of Google's compat stream** (both chunks of
  each streamed request, same totals) — the double counting fixed above.
- **A thought signature comes back on a plain answer too**, and on streamed
  chunks (`delta.extra_content.google.thought_signature`), not only on
  function calls.
- **Latency is uneven**: 2 to 60 s for one-line requests across the two runs,
  with no pattern by effort.
- **Not a run, but a reading of the code:** the CLI is not affected by the
  signature requirement, because it keeps history as plain text and never
  replays a function call (the agent loop in `src/utils/agent.ts` sends the
  model's own earlier turns as text and tool results as a user message).

### Not verified

Still open after those runs, and each is written down so it is not claimed:

- **A streamed reply WITH thinking**: whether its final chunk carries the
  same gap in `total_tokens`. The streamed requests had no thinking. The
  native `streamGenerateContent` `usageMetadata` the macOS app reads is not
  covered by any check, nor is where the signature sits in its chunks (the
  native checks used `generateContent`).
- **What `usage` reports for cached tokens.** Every request was far below the
  4,096 tokens implicit caching needs, so no cache hit was seen: the 95% rate
  is Google's published price, not a measurement.
- **Gemini 3.x other than 3.8 Flash** on the native path (3.6 Flash, 3.5
  Flash-Lite, 3.1 Pro): the same family and almost certainly the same, not
  tested.
- **How each client reports Google's refusal for a free-tier key**: the exact
  text and status were not seen.
- **Replays with parallel function calls**: every run made one call at a
  time. Google puts the signature on the first call of a parallel turn only;
  the macOS code follows that and it is untested live.
- **A signature replayed after a model switch** (Argon to another Gemini, or
  the reverse).
- **The macOS `response` shape** `{"content": …}` is what the rebuilt replay
  used and was accepted; other shapes were not compared.
- That 32,768 is the right cap in practice — it is Google's advice, not a
  measurement.

### Left alone

Google says hard prompts "can take several minutes" and to allow HTTP timeouts
of at least 15 minutes. Agent turns here get 10 minutes (12, then 15 later in
a run) as one timer that streaming does not reset, plain chat gets
`apiTimeout` (60 seconds; 300 for Argon, above), and Node's fetch gives up on a
connection silent for 5 minutes whatever Codeep allows — so 15 minutes would
need a new dependency, and a retry after a timeout bills the thinking again.
The task planner makes its own request with no timer of its own.

## [3.11.0] — 2026-10-13

> TL;DR — On Omarchy, Codeep now sends a desktop notification when a run ends or waits for you (opt-in on other Linux), `codeep usage --json` prints your usage, and bar plugins can see its status.

### Added

- **A desktop notification when Codeep needs you.** On Linux, through
  `notify-send`, Codeep tells you when a run you started in the terminal ends
  after 30 seconds or more (`Codeep finished — <task>` or `Codeep stopped —
  <task>`, and how long it took), when an approval has waited 10 seconds
  (`Codeep is waiting for your approval`, and the tool's name), and when a
  clarifying question has (`Codeep has a question`, and the task). "Stopped" is
  a run you stopped, one that paused at a safety limit, one that failed, and
  one the model declined. A run started with `codeep --yolo -- "<prompt>"`
  notifies the same way, with Agent Mode on. On Omarchy, whose shell is the notification daemon,
  it is on; elsewhere it is off until you turn it on. **Desktop notifications**
  in `/settings` (shown on Linux when `notify-send` is installed) sets it, and
  what you set wins over the default. When you are looking at it — on Hyprland,
  when the focused window is the terminal Codeep runs in — nothing is shown.
  A notification says only a fixed phrase, the first five words of what you
  typed (at most 48 characters, leaving out paths, URLs, names with an
  extension and the characters `<`, `>` and `&`), the duration and a tool's
  name — never an answer, a command or a path, because the desktop keeps what
  it shows: Omarchy writes every notification to files under
  `~/.local/state/omarchy/notifications/`. A skill's agent step is named by
  the skill (`commit skill`), since its text carries the step before it. The
  ACP server in an editor never sends one. Telegram's settings are unchanged.
- **`codeep usage [--json] [--days N]`, and `/usage`.** What Codeep used,
  from the local usage ledger and nothing else: today, the last 7 days, all
  time, and tokens by model, as a short table, or with `--json` as one JSON
  document (`schemaVersion` 1) for scripts and desktop widgets. `--days N`
  lists the last N days, zero-filled, counted by your local calendar day.
  No network, no API key, any platform; with an empty ledger it prints zeros
  and exits 0.
- **Live status for desktop integrations, on Omarchy.** Each Codeep process
  keeps a small file, `~/.local/state/codeep/sessions/<pid>.json` (under
  `$XDG_STATE_HOME` when that is set; readable by you only), saying whether
  it is idle, working, waiting for an approval or waiting for an answer, with
  the same short task label as a notification, the project, provider and
  model. A bar plugin reads it to show what Codeep is doing. The file is
  removed when Codeep ends, including when its terminal is closed on it or it
  is sent SIGTERM. One that is killed (SIGKILL) or crashes leaves it behind:
  a plugin treats a file whose process is gone as stale, and the next Codeep
  to start removes it. A relative `XDG_STATE_HOME` is ignored, as the XDG
  specification says.
  **Share live status with Omarchy plugins** in `/settings` (On by default,
  shown only on Omarchy) turns it off, and Off removes the file at once. The
  ACP server writes its own, with `kind` `acp`.

## [3.10.2] — 2026-10-09

> TL;DR — Claude Haiku 5.5 arrives at $0.10/$0.50 (five times that past 100K prompt tokens), far fewer runs end "without a summary", and Always Allow now lasts the whole chat.

### Added

- **Claude Haiku 5.5** (`claude-haiku-5-5`), Anthropic's new fast model for
  high-volume work: 1M context, 128K output, and thinking on by default at
  medium effort. `/thinking` offers low to max for it, and Auto leaves it at
  medium. Codeep leaves it at least 32K reply tokens (64K at Max), as for
  Opus 5.5 and Sonnet 5.5, because its thinking shares that limit, and sends it
  no `temperature`, `top_p` or `top_k`, which it rejects. Through OpenRouter it
  is `anthropic/claude-haiku-5.5`. Claude Haiku 4.5 stays in the picker, now
  named "Claude Haiku 4.5", and a setting pinned to it keeps it; Opus 5.5 stays
  the Anthropic default. The same text counts as about 30% more tokens than on
  Haiku 4.5, so the token counts you see rise by about that much; at a tenth of
  Haiku 4.5's rates up to 100K prompt tokens, and half of them above, the bill
  still falls.
- **A price that depends on the prompt.** Unlike the other Claude models
  Codeep offers, Haiku 5.5 is priced by prompt length: $0.10 in / $0.50 out per
  million tokens for a prompt of up to 100,000 tokens, and $0.50 / $2.50 for one
  over it — for every token of that request, with cache reads and writes counted
  in the prompt's length. `/cost` and `/stats` price each request on its own, so
  a long session of short prompts stays at the low rate. `/cost` says when a
  request was billed at the high rate, `/stats` lists both rates in its pricing
  table, and the cache savings use the rate each request paid. A cost that
  OpenRouter reports itself is used as it comes.

### Fixed

- **"Always Allow" is kept for the chat, and says what it covers.** It was
  forgotten when the run ended, so the next prompt asked about `php` again,
  and it covered the whole tool: answering it to one `php artisan migrate` let
  every other command through until the run ended. It now lasts until a new
  chat is started, another session is loaded or Codeep ends, and for a command
  it covers the program only: the button reads "Always Allow php (this
  session)", `php` runs with any arguments, and `npm` still asks. Any other
  tool is allowed by its name, as before. A Deny still lasts one run, so one
  misclick does not turn a tool off for the whole session; a write to a file
  that decides what runs later is still asked about every time; and a dry run
  keeps nothing it was told "always". Renaming a chat takes its answers along.
  In an editor over ACP the option reads the same and holds for the
  conversation: `/session new`, or loading another session, starts with nothing
  allowed, and a skill's shell line offers "Allow all of this skill's
  commands", which is what that answer does.
- **Far fewer runs end on "The model ended the run without writing a
  summary".** Some models, GLM-5.3 at max effort on Z.AI among them, answer
  where they mean to call a tool with `[tool call: read_file]` — the line Codeep
  keeps for each of their earlier turns that only called tools, so there is
  nothing in it to run. In a test run on Z.AI it was about one reply in four
  that made no call, and asked for the call or a summary, the model sometimes
  wrote the line again until the two requests were spent. Codeep now asks again
  without those turns in what it sends (the tool results stay, joined into one
  message), so the model has nothing to copy, and goes on that way for the rest
  of the run; the OpenAI Responses API, which replays the messages as they were,
  is left as it is. The nudge no longer calls the reply a "placeholder", the
  second one is shorter and firmer, and the two are counted from the last tool
  call, not from the start of the run: three recovered replies spread over a
  long one used them up, and the third ended it. A model that still answers
  with neither a call nor a summary after two such requests in a row ends the
  run as before.
- **Stopping `codeep acp` stops the MCP servers it started.** A SIGTERM,
  SIGINT or SIGHUP ended it with every MCP server it had started still
  running: the handler meant to stop them never attached, because the library
  behind the settings file had already claimed those signals. It now stops
  them, then exits with 143, 130 or 129 as a shell would show. SIGHUP is new
  to it. The settings library still cleans up its temporary files first.
- **A signal sent to the `codeep` command reaches the program it started.** The
  command npm installs only starts the real process, so a `kill`, a service
  stopping it or an editor ending `codeep acp` with a signal ended the command
  and left the real process running; and if the real process was ended by a
  signal, the command exited 0. It now passes SIGINT, SIGTERM and SIGHUP on,
  waits for the real process to finish, and ends with its exit code or the
  signal that ended it. Where stdin is a terminal, Ctrl+C is not passed on
  again — the terminal already sent it to both — so a `kill -INT` aimed at the
  command alone is not passed on there; with stdin elsewhere (an editor, a
  service, `> out.log`) it is.
- **A provider named like an object member no longer finds a key that was never
  stored.** Where the system keychain is not available, API keys are kept in a
  plain-text map in the config file, and a provider called `constructor`,
  `toString` or `__proto__` was answered with a function or an object, handed
  back as its key. Only keys that were stored are found now, a key can be stored
  under any provider name, and storing one cannot change what every object
  inherits.

## [3.10.1] — 2026-10-09

> TL;DR — A new machine gets its API keys with `codeep account sync --keys`, `account push` skips keys from environment variables, the welcome block follows the session, and agent runs no longer end on "Using write_file."

### Fixed

- **A new machine gets its API keys without typing one in first.**
  `codeep account sync` pulled API keys only once cloud key sync had been
  turned on with `/keysync on` — a command in the chat, which does not start
  without a key. `codeep account sync --keys` now turns cloud key sync on and
  pulls them, and on a terminal, on a machine with no API key yet, `codeep
  account sync` asks first ([y/N], No by default). Both say first that synced
  keys are stored server-readable on codeep.dev, and that with key sync on
  `codeep account push` uploads the API keys stored on this machine; key sync
  then stays on, as after `/keysync on`. Keys stay opt-in and off by default:
  a machine that already has a key, a script, a pipe and CI are never asked,
  only told the command to run, and `CODEEP_NO_KEY_SYNC` still keeps key sync
  off. Ctrl+C at the question cancels the whole sync, keys pressed before a
  question was shown never answer it, and an entry from codeep.dev that is not
  an API key is skipped and counted. Where there is no system keychain, the
  sync says that the keys were stored in plain text, and in which file.
- **The pulled keys pick the provider.** After a sync on a terminal, or with
  `--keys`, when the provider Codeep would start on has no key (one in the
  environment counts), it switches to the first of the pulled keys' providers
  in the order `/provider` lists them, and says so ("Using Anthropic — change
  it with /provider"). The next `codeep` opens the chat instead of the
  provider picker. A provider that has a key, or needs none, is left as it is.
- **`codeep account push` no longer uploads keys read from environment
  variables.** With cloud key sync on it sent every key Codeep could see, an
  exported `ANTHROPIC_API_KEY` included — and where a key was stored as well,
  it sent the exported one instead. It now uploads the API keys stored on this
  machine (the system keychain, or the plain-text fallback) and names the
  providers it left out because their key came from the environment.
- **`codeep account` offers the sync.** Once the machine is linked, it asks
  whether to pull your agents, commands and profile now ([Y/n]), and asks
  about keys next if key sync is off and the machine has no key. Outside a
  terminal it prints the commands to run. On a linked machine with no key
  yet, the first-run provider screen points at `codeep account sync --keys`,
  and its footer now says that Esc cancels setup, which it does — it said
  "skip (provider chosen later)".
- **An agent run no longer ends on a bare "Using write_file.".** After a
  long run of file writes, the model sometimes ended with that line instead
  of a summary — the text Codeep kept for each turn that only called tools,
  which the model had seen a few dozen times — and it was shown as the answer;
  the auto-review could end the same way ("Using read_file."). Such a turn is
  now kept as `[tool call: write_file]`, which no answer looks like. A run
  whose last reply is only that, or nothing, is asked once or twice for the
  missing call or a short summary of what it did, what changed and how to
  test it; if it still writes none, the answer says so in a plain line —
  "The model ended the run without writing a summary." — and the chat adds
  "What it did is listed below." above the steps and files it lists, as
  before. A placeholder echoed above a real answer is dropped from it, a
  reviewer that writes nothing is shown as "(the reviewer finished without
  writing a review)", and a short answer such as "ready" or "Using Redis." is
  kept as it is.
- **The terminal survives a closed window during `codeep account`.** A
  SIGTERM or SIGHUP — the terminal window closed, or a `kill` sent to the
  process that was asking — while `codeep account` was asking a question left
  the shell without echo or line editing. The terminal is now put back first,
  and the command ends with 143 or 129, as the signal would have. A Ctrl+C
  pressed just as a question appears cancels it like a Ctrl+C at the question,
  instead of being lost.
- **Ctrl+C outside the chat ends the command like any other.** In
  `codeep account`, `review`, `hook` and `acp`, Ctrl+C cleared the screen and
  the scrollback, printed "Goodbye!" and exited 0 — in `acp` into the editor's
  connection. They now stop quietly with exit code 130; in the chat, Ctrl+C
  still saves the conversation and says goodbye.
- **The welcome block follows the session.** It kept the provider, model,
  Agent Mode and account of the moment Codeep started. It now changes with
  `/provider`, `/model`, `/agent`, `/settings` and a loaded profile, and shows
  an account linked with `codeep account` in another terminal within a couple
  of seconds. It and `/status` now call a machine linked when it can sync, as
  `/account` and `codeep account sync` do: a GitHub id from an older link
  that never got its sync token showed as linked.

## [3.10.0] — 2026-10-05

> TL;DR — On Omarchy, Codeep now appears in the Agents panel with its plan, and its models count toward the panel's "Mostly …" line. A new local usage ledger in `~/.codeep/usage` keeps no prompt text or paths.

### Added

- **Codeep in Omarchy's Agents panel.** On Omarchy, Codeep writes its own
  record where the bar's Agents panel reads every agent's usage
  (`~/.local/state/omarchy/agents/usage/codeep.json`, or under
  `$XDG_STATE_HOME` when that is set). The panel lists Codeep with its plan
  — the provider it used last — and Codeep's models count toward the
  panel's "Mostly …" line. The record holds all-time counts (prompts,
  sessions, active days and tokens by model), the model names, the dates
  Codeep was used on and the provider's name, with no prompt text and no
  file paths. Today's and this week's numbers are not written: Codeep can
  update the record only while it runs, so on a day it does not run they
  would still show the last day it did. It is written a couple of seconds
  after Codeep is first used, then at most once a minute while Codeep
  keeps working. **Show in Omarchy's Agents panel** in `/settings` (On by
  default, shown only on Omarchy) turns it off, and Off removes the
  record. Omarchy's own `providers.codeep.enabled = false` hides it as
  well.
- **A local usage ledger.** Every model call `/cost` counts adds a line to
  `~/.codeep/usage/<year>-<month>.jsonl` with the time, the provider, the
  model and its token counts, and every prompt you send — a chat message or
  an agent task, typed or started by a command such as `/go`, in the
  terminal or from an editor — a line with the time and a hash of its
  session id. No prompt text, no file contents, no paths, no session names,
  and Codeep sends it nowhere. The Omarchy record is worked out from it.
  Counting starts with this release.

## [3.9.2] — 2026-10-03

> TL;DR — `codeep --help` and the README now say what `--yolo` leaves unchecked: a shell command runs without asking and can write the files the file tools still ask about.

### Fixed

- **`--yolo`'s help no longer overstates what still asks.** `codeep --help`,
  the README and the 3.9.0 notes said writes to files that decide what runs
  later (`.git/config`, git hooks, MCP server lists) are still confirmed under
  `--yolo`. That holds for the agent's file tools only. A shell command is not
  checked that way, and under `--yolo` it runs without asking, so it can write
  those same files. The help now says so. It also no longer says "nothing is
  saved": the folder access and the confirmation settings are not, but the
  conversation is saved as a session, as usual.

## [3.9.1] — 2026-10-03

> TL;DR — Fixes found on Omarchy: a one-word answer is no longer pushed to "continue", text and Enter typed together send, y/n answer safe questions at once, the header shows granted access, setup follows theme and size.

### Fixed

- **A short answer stays the answer.** Asked to "reply with the single word:
  ready", the agent said "ready", was told to carry on with tool calls it
  never meant to make, and its confused reply replaced the answer. Any reply
  under 120 characters without a full stop was taken as unfinished. Now an
  answer of one to three words, a number, a name, a path or a command is
  left alone. A model that announces the work and stops is still told to go
  on when its line ends in ":" or "…", or is a short announcement ending on
  a plain word ("I'll create everything now"); one ending on a file name
  ("I'll fix App.ts") now reads as an answer.
- **Text and Enter that arrive together are sent.** With `tmux send-keys
  "text" Enter`, a fast typist or a paste ending in a newline, the Enter
  went into the input as an invisible character, nothing was sent, and the
  input showed a stray letter after the text ("/skills bundlesm"). Each key
  in such a burst now counts on its own, also in a reply typed while the
  agent works, which used to lose the text. Several arrow keys or scroll steps
  in one burst all count too, and a long paste that the terminal delivers in
  pieces is kept whole; everything after the first piece used to be lost.
  If it stalls part-way for up to a few seconds, over a slow link, its line
  breaks still stay text instead of sending part of it.
- **Ctrl+C and Ctrl+D get you out of a stalled paste.** While Codeep waited
  for the rest of a paste that had stalled, they were taken as more of the
  paste, so there was no way out. Pressed on their own, they now end the
  paste and work as usual.
- **Ctrl+C and Ctrl+D leave the first-run setup.** On the "Welcome to
  Codeep" list and the API key screen they did nothing; only Esc on the list
  got out.
- **/settings fields take pasted text.** A pasted value, or one typed faster
  than the terminal is read, was dropped, and an Enter that came with it
  saved the old value. It now goes in whole (a number field keeps only its
  digits and points), and that Enter saves it.
- **The Enter after a long one-line paste sends it.** A paste of 100
  characters or more opened the "Paste Detected" dialog, so the first Enter
  only added it to the input. A single line now goes straight into the
  input; a paste of several lines still asks first, and its line breaks stay
  text rather than sending it.
- **y and n answer at once where that is safe**, as the "y/n quick" hint
  says: "Set as Project?", "Apply Changes" and "Confirm Agent Task". Before,
  they only moved the selection. Approving the agent's action ("Allow this
  action?"), a "Potentially Dangerous Task", trusting a workspace's MCP
  servers and a skill's confirm step still take Enter: there y and n only
  select, and the hint says so. So do "Apply Changes" when a file decides
  what runs later (a git hook, `.git/config`, an MCP or skill file) or lies
  outside the project, and "Confirm Agent Task" when the task reads as
  dangerous. A question takes no key until the keyboard has been quiet for
  a moment, so an Enter right after "y", or a sentence you are still typing
  when it appears, does not answer it.
- **`/apply -i` asks for Enter before changing a file that decides what runs
  later.** In the hunk picker, y or a accepted a hunk to a git hook,
  `.git/config`, an MCP or skill file, or a file outside the project. Now y,
  → or Enter selects such a hunk and a second Enter accepts it, as the hint
  and the file line say; "a" asks for that Enter too. Other hunks still take
  one key.
- **The welcome block shows the access you granted.** After "Set as Project?
  → Yes" and "Folder Access → Read & Write" it still said "Chat only · no
  project context". It now says "Waiting for folder access" while the
  question is open, then shows the answer, and follows `/grant`.
- **The first-run setup redraws on a theme switch and a resize.** The
  "Welcome to Codeep" provider list and the API key screen kept the old
  Omarchy theme's colours, and went blank after the terminal was resized,
  until a key was pressed.
- **The first-run setup fits a short terminal.** At 30 rows the provider
  list covered "Welcome to Codeep" and the key hints. It now scrolls with
  the selection and shows how many providers are above and below; the API
  key screen drops its blank rows before it covers its title.
- **Enter retries after "API key too short".** On the second try Enter did
  nothing and Esc ended setup. Now Enter takes the new key and Esc goes back
  to the provider list, as on the first try. A key that could not be saved
  now says why.

## [3.9.0] — 2026-10-03

> TL;DR — `codeep --yolo -- "<prompt>"` starts Codeep for a launcher with nothing left to answer, Omarchy's skills in `~/.agents/skills` load, and Codeep's colours follow the Omarchy theme.

### Added

- **`codeep -- <prompt>`** starts a new session with `<prompt>` as its first
  message (also `-p <prompt>` and `--prompt <prompt>`). Everything after `--`
  is the prompt, so `codeep -- review` asks the model and does not run
  `codeep review`, and a leading `/` is not run as a slash command either:
  `codeep -- /commit` sends "/commit" to the model. A missing or doubled
  prompt is an error rather than a guess.
- **`codeep --yolo`** starts without stopping to ask, for this launch only:
  agent actions run without confirmation, a vague task gets no clarifying
  questions, the folder is used as the project with read & write access, and
  a new session starts. Nothing is saved, so the next plain `codeep` asks as
  before; changing Agent Confirmation or Agent Interactive Mode in
  `/settings` ends `--yolo`'s hold on that setting, and so does loading a
  saved profile for Agent Confirmation. Writes to files that
  decide what runs later are still confirmed, and a workspace's own MCP
  servers still ask to be trusted. The status bar shows **YOLO** while
  confirmations are off.
- **Skills in `~/.agents/skills` load**, the directory agent tools share and
  where Omarchy links its skills. When two skills have the same name, the
  project's `.codeep/skills` wins, then `~/.codeep/skills`, then
  `~/.agents/skills`. `/skills bundles` names the directory each came from.
- **A skill can send the agent to the files beside it.** `invoke_skill` now
  gives the skill's directory and reads a file from it (a guide such as
  `reporting.md`), which `read_file` cannot reach for a skill outside the
  project. Only files inside that directory are read.
- **Codeep follows the Omarchy theme.** On Omarchy, the colours Codeep
  paints itself — the brand red, the greys of the chat, the code colours,
  the warning orange and the **YOLO** badge — come from the current theme's
  `colors.toml` and change when the theme does, in a session that is already
  open, the way Claude Code, OpenCode and Pi do. A theme colour too faint to
  read as text is darkened or lightened until it reads, so light themes stay
  legible. **Follow Omarchy theme** in `/settings` (On by default, shown
  only on Omarchy) turns it off. Codeep only reads Omarchy's state; it
  writes nothing to your Omarchy config. Elsewhere every colour is exactly
  what it was.

### Fixed

- **Startup asks its questions one at a time.** In a folder that is not a
  repository but has its own MCP servers, the question whether to trust them
  could replace "Set as Project?", leaving that one unanswered and the
  startup stopped. It now comes after the startup questions, and a launch
  prompt is sent after it.
- **Folded and literal descriptions.** A `SKILL.md` whose `description:` was
  written as a `>` or `|` block, as Omarchy's are, loaded with ">" as its
  description.
- **The agent sees a skill's whole description.** The catalog cut every entry
  at 200 characters, mid-word, which dropped the part of a long description
  that says when to use the skill.

### Security

- **Writing to `.agents/skills/` is confirmed in every mode**, as
  `.codeep/skills/` already was: every Codeep session loads the skills in
  `~/.agents/skills`.

## [3.8.1] — 2026-09-30

> TL;DR — While a thinking model works between steps, the agent screen now says it is waiting for the model and for how long, not "Listing" a tool that already finished. Auto-verify's checks show as checks.

### Fixed

- **The agent screen no longer shows a finished tool as the one running.**
  Between two steps the timeline kept the last tool under the active stage
  ("Listing: plugins", with the step bar) while the header said "Choosing the
  next step", for as long as the model took. At max effort that can be a
  quarter of an hour. It now says "Waiting for the model · 16:02", counted from
  when the model was asked; a retry does not restart the count. A tool's label
  shows only while the tool runs. The narrow agent panel says the same in its
  title and no longer highlights the finished call.
- **Auto-verify's checks show as checks.** While the build, typecheck or tests
  ran after a change, the screen said the model was being waited on and named
  the last edit. VERIFY is now the current stage, with "Running checks" and how
  long they have taken, until the results are in and the model is asked to fix
  what they found.
- **The step count no longer drops to 0 during the second tool of a reply.**
  Every tool result reset it, so a command that was the second call in one
  reply ran under "step 0/50" and an empty bar.

## [3.8.0] — 2026-09-30

> TL;DR — GPT-6.1 Sol arrives as the new OpenAI default: near-Astra quality at $2/$10, with cache reads at half GPT-6 Sol's price. A setting on GPT-6 Sol keeps it.

### Added

- **GPT-6.1 Sol** (`gpt-6.1-sol`), OpenAI's new Sol: "near-Astra performance"
  at $2/$10, the same as GPT-6 Sol, with cached input at half the price
  ($0.10), a 1.05M context and 128K output. Its thinking levels run from low
  to max; it has no "none", and Codeep never sends it one. Through OpenRouter
  it is `openai/gpt-6.1-sol`.
- **A run you start at the terminal can send its answer to Telegram.** Turn
  on "Send terminal answers to Telegram" in `/settings`, and the "Codeep
  finished" message carries the agent's reply, as it already did for a task
  sent from the phone. Off by default: an answer can include a file the agent
  read or a command line, and the chat is stored on Telegram's servers.

### Changed

- **The OpenAI default model is now GPT-6.1 Sol.** It applies when you switch
  to OpenAI. A setting already on GPT-6 Sol keeps it, including one that got
  GPT-6 Sol as the default in 3.6 or 3.7, so pick GPT-6.1 Sol with `/model`
  if you want it. GPT-6 Sol stays in the picker as the previous Sol.
- **Through a Chat Completions proxy, GPT-6.1 Sol has no native tool calls.** Like GPT-6
  Astra, it calls tools only over OpenAI's Responses API, which Codeep uses
  at OpenAI's own endpoint. With `OPENAI_BASE_URL` set (Azure, LiteLLM and
  the like) or `CODEEP_OPENAI_WIRE_API=chat`, its agent turns use Codeep's
  text tool format, and Codeep says so once. A proxy that serves
  `/v1/responses` gets native tool calls back with
  `CODEEP_OPENAI_WIRE_API=responses`. GPT-6 Sol still calls tools natively
  there, with reasoning off, and the notice names it.

## [3.7.0] — 2026-09-29

> TL;DR — Claude Sonnet 5.5 arrives (Opus 5.5 stays the default), Claude replies that start with thinking no longer come back empty, and a request Claude declines now says so instead of going quiet.

### Added

- **Claude Sonnet 5.5** (`claude-sonnet-5-5`), Anthropic's new Sonnet: $2/$10
  like Sonnet 5, 1M context, 128K output, and thinking on by default. Codeep
  leaves it at least 32K reply tokens (64K at Max), as it does for Opus 5.5,
  because its thinking shares that limit. Through OpenRouter it is
  `anthropic/claude-sonnet-5.5`. Sonnet 5 stays in the picker, and a setting
  pinned to it keeps it. Opus 5.5 stays the Anthropic default.

### Fixed

- **Claude replies that began with thinking could come back empty** wherever
  Codeep did not stream them: conversation summaries (compaction, `/recall`),
  session titles, the review hook, the text-tool fallback and the task planner,
  which then dropped its plan. Codeep read only the first block of the reply,
  and on Opus 5.5 and Sonnet 5/5.5 that is often the thinking. It now reads
  every text block.
- **A request Claude declines now says so**: "Claude declined this request
  (category: cyber)." It used to be an empty reply, and in agent mode the empty
  turn was sent again. A declined agent turn runs none of its tool calls.
  Where Codeep uses a reply itself rather than showing it, a decline counts as
  no reply: no session title, conversation summary or `/recall` recap is made
  from it, `/plan` fails instead of keeping it as the plan `/go` would run, a
  skill stops at that step instead of passing it on (`/stash` would have
  stashed under it), and an MCP server's sampling request gets an error
  instead of an empty answer.
- **`/compact` no longer throws the conversation away when the summary fails.**
  An empty summary replaced the earlier messages anyway, leaving the compaction
  marker over nothing. The history now stays as it was, and Codeep says why
  nothing was compacted.
- **The context meter sizes OpenRouter models by their own window.**
  `anthropic/claude-sonnet-5.5`, `anthropic/claude-opus-5.5`, `z-ai/glm-5.3`
  and the other OpenRouter ids of models Codeep knows were all sized at the
  128K default, so a long run warned "Context at 80% of 128k window" at about
  100K tokens of a 1M window. They now get the model's window, or OpenRouter's
  where it is smaller (GPT-5.5: 1.05M).

## [3.6.1] — 2026-09-27

> TL;DR — A project can no longer replace one of your own MCP servers, a failed MCP server now says why, and /mcp browse drops the servers that are no longer maintained.

### Security

- **A project's MCP server can no longer replace one of your own.** When
  `.codeep/mcp_servers.json` or `.mcp.json` names a server the same as one in
  your global config, your server runs — even in a trusted workspace — and a
  one-line notice names the project entry to rename if you want both.

### Fixed

- **A failed MCP server says why.** "exited (code 1)" now carries the last
  lines the server printed (npm's noise dropped, environment values masked).
  A missing `uvx` or `npx` says what to install. A server that keeps crashing
  shows its last reason in `/mcp`.
- **`/mcp browse` no longer offers servers that are no longer maintained**:
  GitHub, GitLab, Postgres and Slack (deprecated on npm) and SQLite (archived
  on PyPI). Brave Search now runs Brave's own `@brave/brave-search-mcp-server`.
  If you installed one of them, remove it with `/mcp remove <name>`.
- **`/mcp install` refuses an entry that is missing a required argument**
  (for example `filesystem` without a directory) instead of saving a server
  that cannot start; `/mcp install git` shows its repository as the optional
  `--repository <path>` the server actually takes.

## [3.6.0] — 2026-09-26

> TL;DR — OpenAI agent turns now use the Responses API: GPT-6 Astra is back with tool calls, GPT-6 Sol and Luna reason while they work, and GPT-6 Sol is the new OpenAI default.

3.5.0 had to work around GPT-6 on Chat Completions, the only OpenAI API Codeep
spoke: Astra could not call tools there at all, and Sol and Luna could only
with reasoning switched off. Codeep now talks to OpenAI's Responses API for
agent turns. Before turning it on, it was checked against OpenAI with real
requests: Astra calls tools, Sol reasons at `high` while calling two tools at
once, and the reasoning Codeep hands back between tool calls is accepted.

### Upgrade notes

- **This reverses two 3.5.0 upgrade notes.** GPT-6 Sol and Luna no longer run
  agent turns with reasoning off — `/thinking` applies to them again — and
  **GPT-6 Astra is back** in the OpenAI picker. If 3.5.0 moved you from Astra
  to Sol, you stay on Sol; pick Astra again with `/model` if you want it.
- **The OpenAI default model is now GPT-6 Sol** ($2/$10). It applies when you
  switch to OpenAI; a model you already picked is kept.
- **Proxies stay on Chat Completions.** With `OPENAI_BASE_URL` set (Azure,
  LiteLLM and the like) nothing changes, and there GPT-6 Astra still cannot
  call tools — Codeep says so once instead of quietly falling back to text
  tools.
- **Kill switch, for this release:** `CODEEP_OPENAI_WIRE_API=chat` (or the
  config key `openaiWireApi`) puts OpenAI agent turns back on Chat
  Completions.

### Added

- **OpenAI Responses API for agent turns** on the official endpoint. Codeep
  keeps its own history as before (`store: false`); the reasoning a model
  produced is handed back to it within one run and never written to your
  session files.
- A cut-off reply now says it hit the output limit, and a reply that reached
  it while still thinking tells you instead of ending silently.

### Changed

- Agent turns on OpenAI get at least 32K output tokens (64K at Max), because
  reasoning counts toward that limit on the Responses API.

### Internal

- The requests Codeep makes to the Responses API are pinned by tests built from
  recordings of the real exchange (`src/utils/__fixtures__/responses/recorded/`),
  made with `scripts/record-responses-fixture.mjs` — a script the maintainer
  runs with their own key, which asks before sending anything and never
  stores the key.

## [3.5.0] — 2026-09-25

> TL;DR — Claude Opus 5.5 is the new Anthropic default, Grok 4.7 and GPT-6 Sol and Luna arrive, DeepSeek V4 Pro is back, and saved settings on retired models now move to their replacements.

A full review of every provider's models on 2026-09-23, each change checked
against the provider's own pages.

### Upgrade notes

- **Opus 5.5 defaults to medium effort.** On `/thinking auto` it runs one level
  lower than Opus 5 did; set `/thinking high` for the old depth.
- **GPT-6 Sol and Luna run agent turns with reasoning off.** On the connection
  Codeep uses for OpenAI (Chat Completions), GPT-6 can call tools only that
  way, so agent turns send `reasoning_effort: "none"` whatever `/thinking`
  says; `/thinking` tells you so. Plain chat keeps your tier. Support for
  OpenAI's Responses API, which lifts this, is being built.
- **GPT-6 Astra is no longer offered on OpenAI**: it cannot call tools on that
  connection at all. Saved settings and custom bots on Astra move to GPT-6 Sol.
  Astra is still available through OpenRouter.
- **Saved settings on retired models now move to their replacements for
  everyone.** Earlier migrations only reached configs created before
  2026-08-15, so some of them run for you for the first time:
  - GLM Coding Plan: GLM-5.2, 5.1 and 5 move to GLM-5.3, GLM-5 Turbo to 5.3
    Flash — both plans now accept only those two models. GLM-5 Turbo also moves
    to 5.3 Flash on Z.AI international pay-per-use.
  - Qwen: the Token Plan's retired Qwen3.8-Max Preview moves to Qwen3.8-Max;
    Qwen3-Max and the Qwen3 coders (retiring 2026-10-10) move to Qwen 3.7 Plus
    or Max, whichever the plan offers.
  - Gemini 3 previews move to Gemini 3.6 Flash and 3.1 Pro.
  - ModelScope's old fallback, Qwen3-Coder-480B, is no longer served; it moves
    to Qwen3.5-397B.
  - Custom bots, `/rewind` checkpoints and editor settings pinned to a retired
    model now run on its replacement instead of failing.

### Added

- **Claude Opus 5.5** (`claude-opus-5-5`), now the Anthropic default: $4/$20,
  1M context, cache reads at 5% of input. Codeep leaves it at least 32K reply
  tokens (64K at Max), because its thinking shares that limit. Opus 5 stays in
  the picker.
- **Grok 4.7** (`grok-4.7`): $2/$6, 500K context. The Grok default stays Grok
  Build 0.1, which costs half as much.
- **GPT-6 Sol** ($2/$10) and **GPT-6 Luna** ($0.10/$0.50), 1.05M context.
- **DeepSeek V4 Pro is back** — DeepSeek cancelled its retirement. Users moved
  to Flash in 3.3.0 stay on Flash and can pick V4 Pro again.
- GLM-5.3 FlashX on Z.AI pay-per-use; Qwen 3.8 Max and Flash on Qwen China
  pay-per-use and on the Token Plan.
- `/thinking` on Kimi Code (`kimi-for-coding`, now K2.8 Preview with 1M
  context).

### Changed

- Max sends `max` on GPT-5.6 and GPT-6 (it sent `xhigh`), and `xhigh` on Grok
  4.6 and 4.7. Through OpenRouter, Max goes as high as each model supports
  instead of stopping at `high`.

### Fixed

- Cost estimates: OpenAI cache writes (GPT-5.6 on) count at 1.25x input
  instead of not at all; cache reads use each model's own rate for Opus 5.5,
  Kimi, every Grok model and GLM (per region); Qwen3.6-Plus is repriced.
- Agent runs on Claude models that call tools without writing text between
  calls no longer fail on their second step.
- Kimi Code plan limits (for example K3 past 256K on a Plus plan) come back as
  HTTP 401; the editor integration said "No API key configured". It now says
  the plan may not include that model or limit, and quotes Kimi's message.
- The task planner no longer sends a temperature to models that reject it.

## [3.4.1] — 2026-09-19

> TL;DR — Security release: a repository's own .git/config could make git run a program of its choosing, and opening the folder was enough. Codeep now neutralises those settings on every git call it makes.

A follow-up to 3.4.0, from the same review applied to the macOS app: git reads
settings from the repository it is run in, and several of them name a program
git then runs. Codeep runs git by itself — the status line alone runs
`git status` when a project opens — so a folder that arrived with its own
`.git` (a zip, a tarball, a shared drive) could execute code before anything
was typed. Reproduced, then closed, then attacked again over seven rounds of
adversarial review with real git 2.54.

### Security

- **A repository's own git config could run a program of its choosing.** Every
  git call Codeep makes now neutralises the settings that name a command —
  `core.fsmonitor`, content filters (`filter.<driver>.clean/smudge/process`),
  `diff.external` and diff drivers, textconv, merge drivers, the `gpg.*`
  cluster, `credential.helper`, `core.sshCommand`, `core.askPass`,
  `core.gitProxy`, `interactive.diffFilter`, trailer commands,
  `submodule.<name>.update`, `remote.<name>.uploadpack` and `receivepack`,
  `uploadpack.packObjectsHook`, `core.alternateRefsCommand`, every alias the
  repository defines, and the pager, editor and signature-display settings.
  Settings in **your own** global config are left alone.
- **It covers every path git is reached by**: the status line, `/commit`,
  `/diff`, `@git`, the review, `execute_command`, a skill's command steps, and
  the terminal an editor runs commands in over ACP.
- **The repository's submodules are read too** — a submodule keeps its config
  in `.git/modules/<name>/config`, which the superproject's own config listing
  never shows.
- **A config Codeep cannot read completely** (oversized, unparseable, timing
  out) now refuses the git call instead of running it unprotected, and
  `GIT_CONFIG_PARAMETERS` is removed from the environment so it cannot
  re-enable anything.
- **`execute_command` refuses git arguments that aim git elsewhere**:
  `--git-dir`, `--work-tree`, `--exec-path`, `--config-env`, `--attr-source`,
  and `-c` for `include.path`, `includeIf.*.path`, `attr.tree` or any key that
  names a program. `git -C` is allowed and the repository it points at is the
  one that gets checked.
- **Writing a file that decides what runs later now always asks**, in every
  confirmation mode, and fails when there is nobody to ask: anything under
  `.git/`, the hook directory the repository actually uses (including
  `.githooks` and `.husky`), `.codeep/hooks/`, `.codeep/skills/`,
  `.codeep/agents/`, `.codeep/mcp_servers.json`, `.mcp.json` and
  `.codeep/config.json`. The prompt says what the file controls. This covers
  the tools that take a path; it is not a boundary against a shell command you
  approved, which can write the same file with `node`, `cp` or `tee`.
- **The editor terminal no longer receives your whole environment.** Commands
  sent over ACP carried every variable of the Codeep process, including API
  keys, and the ACP debug log mirrored them. Only the settings the hardening
  needs and the ordinary shell variables are sent now.

### Upgrade notes

- **A repository that configures its own content filter stops Codeep's git
  calls**, unless the filter is one of the known integrations (git-lfs,
  git-crypt, nbstripout, git-annex, also when spelled with an absolute path).
  The message names the driver and the exact `git config --unset`. Turning off
  `filter.<driver>.required` is **not** a fix: it makes git store the file's
  contents unfiltered. The same applies to a repo-set
  `remote.<name>.uploadpack` or `receivepack`, which no override can reach.
- **A leftover filter config refuses the repository even if nothing is routed
  at it today.** Deciding that it is unused would mean re-implementing git's
  attribute lookup, which a security release is not the place for.
- **Codeep's own read-only git calls run with hooks disabled.** Hooks still run
  for the commits and checkouts you trigger, as they do in your terminal.
- **`@git`, `/diff` and the review no longer apply the repository's textconv or
  external diff drivers**, so a repo that renders binaries for display shows
  the raw diff.
- **Aliases the repository defines do not run through Codeep**; the refusal
  says so and names the alias.
- Checking a repository's config costs about 7 ms more per git call, and about
  14 ms in a repository with submodules.

### Fixed

- `/commit` and the review saw the first changed file with two characters
  missing from its name.
- Auto-commit said "No changes detected by git" when git had actually failed,
  and did nothing at all in a repository with no commits yet.
- The status line went blank with no explanation when Codeep refused to run
  git; it now says so once, with the setting and the command that clears it.
- `codeep hook install` said "not a git repository" when git had been refused.

### Internal

- 3850 tests. Every fix in this release was checked by putting the bug back and
  watching the test fail.
- The test suite can no longer ask a human for anything: a fixture that ran
  `git credential fill` reached the editor's askpass helper and waited for a
  password dialog, which stalled a release.

## [3.4.0] — 2026-09-17

> TL;DR — Security and reliability release: a repo can no longer grant itself access or start MCP servers, secrets stay out of prompts, MCP tools ask first, and /commit, /scan, /undo and sessions stop losing work.

A wide bug hunt across the CLI and the editor integration (VS Code, Zed): five
independent audits, every finding reproduced before it was fixed, and a
regression test for each fix that was shown to fail without it.

### Upgrade notes

- **You may be asked once more to allow access to a project.** Earlier versions
  also stored the grant in the project's own `.codeep/config.json`, a file a
  cloned repository can ship. Grants now live only in your own config.
- **MCP tools now ask before they run** in the default *Dangerous* confirmation
  mode (and in Manual mode in editors). Read-only resource and prompt lookups
  still run without asking. *Always* mode now asks before every write, edit,
  delete and command, as its description always said.
- **`pre_tool_call` hooks see MCP tool names as the server spells them**
  (`brave-search__brave_web_search`, not `brave_search__…`). Update a hook that
  matched the old form.
- **On Windows, editor Manual mode refuses skill command lines** that contain
  quotes, `^`, `%`, `!`, `&`, `|`, `<` or `>`: cmd.exe reads them differently
  from the check, so they cannot be checked.

### Security

- **A cloned repository could grant itself read and write access.** A
  `.codeep/config.json` in the repo was read as your permission grant, so the
  "Allow access?" question never appeared. Only grants you made count now.
- **`/mcp add`, `remove`, `reload`, `install` and `trust` started MCP servers
  from untrusted repositories**, in the terminal and in editors, although
  opening the project skipped them. They now apply the same trust rule, and a
  repo server can no longer stop or replace one of your own.
- **Commands sent to the editor's terminal skipped every command check** — the
  allow-list, blocked patterns and the network address guard — and in the
  default mode nobody was asked. They are now checked like local commands.
- **MCP tools never went through the permission prompt**, even in Manual or
  Dangerous mode, while a local file write in the same session did.
- **Secrets could reach the model without being attached on purpose.** Smart
  context put `.env.local` or `server.key` into the system prompt whenever the
  prompt mentioned them — even after the `@` mention was refused — and
  `@dir ~/.ssh` attached private keys. Now:
  - secrets files are never inlined implicitly;
  - private keys are recognised by content, whatever the file is called and
    however it is written (PEM, OpenSSH, PGP, PuTTY, on one line, in JSON or in
    string literals);
  - `.git-credentials`, `.pypirc` and the Docker, kube and gh credential files
    are refused;
  - a symlink is judged by the file it points at;
  - a refused `@.env.template` stays out of smart context too.
- **Repository files could pull your files into the prompt through a symlink.**
  A committed `CODEEP.md -> ~/.aws/credentials`, or an agent, personality,
  custom command, skill bundle, profile or progress file linked outside the
  project, is no longer read.
- **Codeep could write, append to or delete files outside the project through
  a symlinked `.codeep/`.** Sessions, project config, the audit log, logs,
  checkpoints, memory notes, the progress log, the project profile, the MCP
  config and installed skill bundles are never written through a symlink; a
  symlinked `.codeep` is announced and sessions go to `~/.codeep/sessions`.
- **A committed link to `/dev/zero` (or a FIFO)** in place of a rules file,
  `.gitignore`, `SKILL.md`, personality or context file hung every run.
- **Skill bundles and custom skills could reach outside their directory**:
  `/skill delete ../mcp_servers` deleted `~/.codeep/mcp_servers.json`, and a
  bundle name from the server chose where files were written.
- **The permission prompt could hide what it asked you to approve.** Escape and
  bidi characters are shown literally, long commands and MCP calls are shown
  from their first character, an exec tool's arguments are listed, and a
  credential is replaced only where it appears — not the whole value.
- **Delegated sub-agents ignored dry-run and the permission rules** of the run
  that started them.
- **Editor Manual mode** now asks before a skill runs a shell command and checks
  every command in the line, including after redirects such as `2>&1`.
- **On Windows**, model text placed into skill commands is made safe for
  cmd.exe.
- The address guard behind `fetch_url` and `@web` (3.3.3) is unchanged.

Tracked as [GHSA-q466-ch7g-2322](https://github.com/VladoIvankovic/Codeep/security/advisories/GHSA-q466-ch7g-2322).

### Fixed — lost or overwritten work

- **`/commit` committed with the message "confirmed"** instead of the generated
  one (and in editors without asking); `/commit <message>` is committed as typed
  and shown before it runs; `/branch` always failed.
- **`/scan` erased every `/memory` note.**
- **Sessions were saved under the wrong name.** Loading a session and chatting
  overwrote another conversation (terminal and editors), two editor threads
  wrote over each other's file, and a turn that finished after you switched
  conversations landed in the new one.
- **`/rename` and editor `/save` could replace another saved conversation**, and
  `/rename` right after a reply brought the old file back.
- **`/undo` could never undo a finished run.** It can now — and it refuses to
  overwrite a file you changed since, or a deleted file that exists again.
- **Leaving or crashing did not write the pending autosave.**
- **The installed CLI crashed where it used `require()`**: the write/edit diff
  preview, graceful shutdown and `/skill delete`.
- **A write the editor refused was written to disk behind it**, and a failed
  write was reported as a success.
- **`/memory` and `/scan` said "saved"** when the file could not be written.

### Fixed — the agent loop

- **Auto-verify reported success while checks were failing** (errors in files
  the run did not touch, output it could not parse, fix attempts used up), and
  a run that hit its iteration limit counted as a success.
- **A check that timed out after printing failures** — on stdout or stderr —
  counts as failed again; one that only timed out is reported as not run.
- **Stop now stops at once**: it kills a running command or check, skips the
  tool calls queued behind it, and cancels Ollama's native API requests.
  Processes a command started itself keep running, as they do when a command
  times out.
- **MCP tools with a hyphen or capital in their name** (for example
  `brave-search`) could not be called.
- **A skill kept going after its agent step failed** or was stopped, so a
  following commit or deploy step still ran.
- `codeep review --fix` lists the files it edited alongside the checks that
  still fail.

### Fixed — terminal

- Starting in a project with its own MCP servers stopped your global ones.
- `/review --staged` and `--static` were read as file names.
- `/go` threw away the approved plan when the run failed.
- `/learn rule` saved the project path instead of the rule.
- One malformed custom skill file broke every custom skill; failed files are
  now listed under "Not loaded".
- `/undo-all` lists what it restored and what it could not; `/changes` no
  longer lists undone changes.
- `@dir` says what it skipped and why, and works on folders whose contents are
  gitignored.
- Profile sync failures read as "Nothing to sync yet"; `codeep account push`
  and `sync` now say why a profile sync failed and exit non-zero.
- Session names containing `/` (or `\` on Windows) are refused with a reason.

### Fixed — VS Code and Zed

- Cancelling a prompt, including `/review`, `/diff` and skills, always ends the
  turn as cancelled.
- A permission question no longer times out after 30 seconds.
- A command that ran longer than 30 seconds in the editor's terminal was run a
  second time locally.
- Loading a session a second time showed an empty chat; a loaded session is
  registered under the id the editor asked for.
- The agent now receives the conversation history, and `/go` runs are part of
  it.
- Verification results, the auto-review section and closing notices are shown
  at the end of a reply.
- `/go` reported success when the run failed; each thread has its own pending
  `/plan`.
- `@./file` and `@dir .` resolve against the workspace.
- Errors inside a request reach the editor instead of being dropped.
- The `/review` menu entry describes what it does now.

### Internal

- Tests run with a throwaway home directory and an in-memory keychain, and
  importing the CLI entry module no longer starts the app.

## [3.3.3] — 2026-09-15

> TL;DR — Security release. A web page could redirect `fetch_url` into your own machine or network (localhost, cloud metadata, Tailscale), and the agent runs that tool without asking. Update now.

### Security

- **`fetch_url` followed redirects into private addresses.** The tool checked the URL
  the model asked for, then let curl follow redirects unchecked. A public page
  answering `302 Location: http://127.0.0.1:…` — or the cloud metadata endpoint, or a
  LAN or Tailscale address — had that target fetched and its response handed back to
  the model. `fetch_url` runs without a confirmation prompt, so a prompt injection in
  a file or web page the agent read was enough to trigger it. Codeep now follows
  redirects itself, checks every hop before requesting it, and pins each connection
  to the address it checked, so a second DNS answer can't swap in a private one. One
  30-second budget covers the whole redirect chain.

- **IPv6 spellings of private IPv4 addresses passed the address check.** The URL parser
  rewrites `[::ffff:127.0.0.1]` as `[::ffff:7f00:1]`, and the check only recognised the
  dotted form — so `http://[::ffff:127.0.0.1]:PORT/` reached local services directly.
  Addresses are now classified by their bytes, which covers every spelling as well as
  NAT64 and 6to4 wrappers. CGNAT `100.64.0.0/10` (where Tailscale lives), multicast and
  reserved ranges are now blocked too.

- **curl commands could slip past the same check.** `execute_command` asks before it
  runs by default, but the check it applies to curl was easy to sidestep: `--resolve`,
  `--connect-to`, `--unix-socket` and the proxy flags send curl somewhere other than
  the URL that was checked, and numeric hosts (`2130706433` and `0x7f000001` are both
  127.0.0.1), `localhost:8080` and httpie's `:3000` weren't recognised as hosts at all.
  All of these are now checked, or refused.

- **`@web` redirects were checked only at the end of the chain**, after every
  intermediate hop had already been requested. Each hop is now checked first. A URL you
  type on localhost or your own network can still redirect within it.

- **Dependencies.** js-yaml 4.3.2: a crafted `.codeep/review.yml` could pin a CPU core,
  which matters where the GitHub Action reviews pull requests from forks. fast-uri 3.1.8,
  pulled in by the config library.


Tracked as [GHSA-r5xg-83pj-f659](https://github.com/VladoIvankovic/Codeep/security/advisories/GHSA-r5xg-83pj-f659).

### Fixed

- **`/logout` reported success before the keychain answered.** A refused delete was
  ignored, so the key stayed in the system keychain while Codeep said you were logged
  out. It now waits, and if the key can't be removed it tells you and leaves you logged
  in, rather than reporting a logout that didn't happen.

## [3.3.2] — 2026-09-14

> TL;DR — DeepSeek cached tokens were billed at five times their price, and "saved via caching" was wrong for every provider not priced like Anthropic. Also a correction: 3.3.0 said Codeep could not read DeepSeek cache hits. It always could.

### Fixed

- **DeepSeek cache reads billed at 0.1× instead of 0.02×.** A cached DeepSeek V4.1
  Flash token costs $0.006 against $0.30 for a miss — 2%. DeepSeek had no entry in
  the cache-rate table, so it fell back to Anthropic's 0.1 and every cached token
  was estimated at five times its price. In a long session where most input is
  cached, that is most of the estimate. Historical V4 Pro records use its own
  ratio, 1/30.

- **"Estimated savings vs no caching" was wrong for most providers.** The cost of a
  cached token used each model's own rate; the savings figure hardcoded 0.1 for
  everyone. So the two numbers disagreed with each other: Kimi and Qwen (0.2)
  over-reported their savings, and DeepSeek (0.02) and Claude Fable 5.1 (0.025)
  under-reported them. Both now come from one lookup.

- **`/cost` and `/stats` said "billed at 0.1× input rate" whatever the model.**
  They now state the rate that actually applied — `0.02×` for DeepSeek — and a
  range when a session mixes providers, because any single number would be wrong
  for part of it.

### Correction to 3.3.0

The 3.3.0 notes, and a comment in the code, said DeepSeek reports cache hits in a
field Codeep does not read. **That was wrong.** DeepSeek sends the same number
twice — `prompt_tokens_details.cached_tokens` and `prompt_cache_hit_tokens` — and
Codeep has always read the first. The real fault was the rate above. It came from
trusting a summarised reading of DeepSeek's API reference, which had nested the
two fields incorrectly; the raw reference settled it. The top-level field is now
also read as a fallback, never added to the nested one.

### Now held by tests

Each of these was checked by putting the bug back: DeepSeek billed at 0.02×, V4
Pro at 1/30, savings at the billed rate, the rate stated in `/cost` and `/stats`,
and a DeepSeek hit count read once rather than summed from both fields.

## [3.3.1] — 2026-09-14

> TL;DR — `/account` answered "Unknown command", `/stats` has printed the `/cost` report since June, fresh installs started on an older model, and 40 commands were missing from `/help`. All fixed, and each is now held by a test.

A full audit of every slash command: whether it runs, and whether it is
documented. Every command was checked against its handler, and the read-only ones
were run through the real dispatcher.

### Fixed

- **`/account` answered "Unknown command".** The autocomplete offered it — "Link
  this machine to your codeep.dev account" — and nothing handled it. It now shows
  whether this machine is linked, and how to link it: linking runs in your shell
  as `codeep account`, because the flow prints to the terminal and exits when it
  is done, which cannot happen inside the TUI.

- **`/stats` has printed the `/cost` report since June.** In June `stats` became an
  alias of `/cost` in the command registry, and aliases are resolved before
  dispatch — so its own handler, with the per-model breakdown, plan-aware totals
  and the per-1M pricing table, never ran. `/stats` is its own command again.

- **A fresh install started on GLM-5.2.** Z.AI's default moved to GLM-5.3 in
  August, and the website says so; the config default did not follow. Nothing
  failed, because 5.2 still works.

- **40 commands were missing from `/help`**, including `/thinking`, `/telegram`,
  `/audit`, `/tasks`, `/sync`, `/keysync`, `/telemetry`, `/cloud`, `/pr` and
  `/changelog`. Three whole sections were absent — Cloud & Account, Code
  Generation and Thinking. `/help` now lists every command the autocomplete does,
  plus subcommands that were only on the website (`/tasks add`, `/profile load`,
  `/skills install`, …).

- The hint shown when a model has no thinking control listed DeepSeek V4, which
  DeepSeek has retired.

### Now held by tests

The same mistakes can no longer ship silently. `registry.test.ts` fails when:

- a command the autocomplete offers has **no handler** (`/account`);
- a dispatcher `case` is labelled with an **alias**, which can never run
  (`/stats`);
- a visible command is **missing from `/help`**, or `/help` documents one that
  **does not exist**;
- a built-in skill is **shadowed** by a command of the same name.

`index.test.ts` fails when the fresh-install default model is not the default
provider's own default.

Every test above was checked by putting the bug back and watching it fail.

### Known, not yet decided

Four built-in skills can never run, because a command takes the name first:
`docs` (`/docs` opens the web docs), `model`, `rename` and `profile`. `/skills`
still lists them. Which should own each name is an open decision; the website now
omits them, and a fifth cannot appear without failing the suite.

### For the website

`npm run export:commands` generates the command reference behind
codeep.dev/docs/commands from the same layout as `/help`. The hand-written page
had drifted: it was missing 19 commands, documented `/scan status` and
`/scan clear`, which do not exist, described `/agent` without a task as
"interactive mode", misdescribed `/openrouter`, and claimed "over 40" commands
against 114.

## [3.3.0] — 2026-09-11

> TL;DR — DeepSeek V4.1 Flash replaces both V4 models before DeepSeek routes V4 Pro to it on 14 September. Qwen 3.8 Max and Flash, GLM-5.3 in China, and four cost figures corrected — DeepSeek's by more than four times.

### Added

- **DeepSeek V4.1 Flash is the DeepSeek model, and the default.** Its API id is
  `deepseek-flash` — not `deepseek-v4.1-flash`, which is the id OpenRouter uses
  for the same model. DeepSeek's own pricing page names it the model to use and
  says it outperforms V4 Pro. `deepseek-v4-flash` is already retired and served by
  it, and **from 14 September, 12:00 Beijing time, every `deepseek-v4-pro` request
  is routed to V4.1 Flash and billed at its price** until a V4.1 Pro exists.

  So the picker now offers one DeepSeek model, and a config holding either V4 id
  moves to `deepseek-flash` automatically. Keeping a Pro entry would have meant a
  Pro label on a Flash model. `/thinking` on it now offers **Low** as well as High
  and Max — V4.1 tells the three apart; V4 did not.

- **Qwen3.8-Max and Qwen3.8-Flash** on Qwen API (pay-per-use), with 3.8-Max as the
  default. Both are generally available on Model Studio international, both have a
  1M window, and both cost **less** than what they sit above: 3.8-Max is $2/$6
  against 3.7-Max's $2.50/$7.50, and 3.8-Flash $0.15/$0.47 against 3.6-Flash's
  $0.25/$1.50. The 3.7 models stay beside them. Qwen China and the Coding Plan are
  unchanged — the Coding Plan's published allowlist does not include 3.8.

- **GLM-5.3 on Z.AI China**, on both the GLM Coding Plan and pay-per-use, now as
  the default there. **GLM-5.3 Flash** on China pay-per-use only — the China plan
  does not list it.

### Fixed

- **DeepSeek estimates were two to four and a half times too low.** The pricing
  rows no longer matched DeepSeek's peak rates — V4 Flash read $0.14/$0.28 against
  $0.30/$1.20, V4 Pro $0.435/$0.87 against $1.32/$3.96. Codeep carries the peak
  rate on purpose, so an estimate can run high but never low; this ran low, which
  is the one direction it must not. Cache hits are still billed at the miss rate:
  DeepSeek reports them in a field this does not read yet, so the error stays on
  the high side.

- **GPT-5.6 Sol is $4/$20**, a promotion OpenAI says runs at least through 21
  November, not the $5/$30 it was priced at. **Correction:** the 3.2.0 notes called
  GPT-6 Astra "twice the price" of Sol. Against what Sol is billed today, Astra is
  two and a half times.

- **MiniMax-M3 is $0.30/$1.20** for prompts up to 512K tokens. The $0.60/$2.40 it
  was priced at is the long-context tier, so nearly every estimate was doubled.

- **The OpenRouter fallback list offered a model that does not exist.**
  `qwen/qwen3.8-max` is not on OpenRouter — only the `qwen3.8-max-0902` snapshot
  is — so choosing it before the live catalogue loaded failed. Also: DeepSeek V4
  Pro there becomes V4.1 Flash, and GPT-6 Astra and Gemini 3.8 Flash, missing from
  this list since 3.2.0, are added.

- **GLM-5.3 Flash was described as "a twentieth of the price"** of GLM-5.3. At
  $0.15/$0.50 against $1.40/$4.40 it is about a ninth.

- Kimi K3's context window is 1,048,576 tokens, as Moonshot lists it, not a
  round million.

### Caught before shipping

`deepseek-flash` does not start with `deepseek-v4`, which is what the thinking
control checked for — so the new default would have arrived with `/thinking`
hidden and nothing to explain it. It is the same trap GPT-6 nearly fell into in
3.2.0 behind a `gpt-5` prefix, and the model-maintenance checklist now says to
search every capability check whenever an id changes shape.

## [3.2.2] — 2026-09-09

> TL;DR — linking a server no longer means signing in to GitHub on it (it never did, nothing said so), and a device that failed to register once is no longer invisible and impossible to revoke.

### Fixed

- **`codeep account` now says the approval can happen on another device.** It
  said "Opening browser…", which is not true on a server, and "paste the URL
  manually", which reads as *into this machine's browser* — how someone ends up
  signing in to GitHub on a box they never wanted their account on.

  The link was always openable from anywhere: it carries a one-time code that is
  claimed by whoever opens it while already signed in to codeep.dev, and it
  expires in five minutes. So on a server: run the command there, copy the
  printed URL, approve it from your own laptop or phone. The terminal is then
  handed its own token. That is now what the output says, along with the expiry
  and where the token is revoked.

- **This machine re-registers on every start.** Registration ran once, at link
  time, inside a `catch {}` that swallowed failures — and a network blip during
  `codeep account` was enough to leave a machine with a working token and no
  device record. It synced normally, never appeared under **Connected devices**,
  and could not be revoked at all, because Revoke deletes a row that was never
  written. Working, invisible and permanent, which is the worst of the three.

  A failure deliberately does not latch: the next start tries again. It also
  makes the dashboard's **last seen** mean last seen — it only moved at link
  time before, so the column really read "linked".

### Also, on the server

Already live at codeep.dev, no update needed: **Revoke now actually revokes.** It
deleted the device row and stopped there, while token lookup fell back to a
one-row-per-user table holding whatever authorized most recently — so the device
you linked last kept syncing after you revoked it, with the dashboard showing it
gone. Worth re-revoking anything you thought you had already cut off.

## [3.2.1] — 2026-09-08

> TL;DR — usage reports now include one boolean: whether the run was started from your phone. It exists to answer whether a Codeep iOS app is worth building with behaviour rather than a poll.

### Changed

- **Usage reports now include whether the run was started from a phone.** One
  boolean, alongside the model, token counts and estimated cost already sent.

  It answers one question — is a Codeep iOS app worth building — and it answers
  it with behaviour rather than opinion. Asking would answer the wrong thing:
  *"would you like an iOS app?"* costs nothing to say yes to, so a poll of it
  comes back positive, looks like evidence, and is worth nothing. 3.1.0 already
  shipped the cheap version of that app — starting a task from your phone over
  Telegram — so what is worth knowing is whether anyone actually does it.

  Said out loud rather than left in the code. Finding out from a diff that
  something new is being recorded is a reasonable thing to be annoyed by.

  Nothing about your prompt, the answer or the files is sent — this is a yes/no
  about where a run came from, and it goes only if you have linked Codeep to an
  account and left usage reporting on. `/telemetry` turns the whole thing off, as
  before, and `CODEEP_NO_TELEMETRY` or `DO_NOT_TRACK` in the environment force it
  off regardless of the setting.

### Fixed

- **`takeRunFromPhone()` moved out of the notification branch.** It was read
  inside `if (noticeCredentials)`, which depends on having Telegram configured
  *and* on the run being long enough to notify — so any run that sent no
  notification left the flag unread. Consumed once per run now, before anything
  branches on it, which is what its own comment had always claimed.

### Docs

- **`docs/ios-decision.md`** — the iOS app is paused, with the reasoning written
  down: why a poll was rejected, what is being measured instead, and the three
  things that would take it off pause. There is no iOS code, so the pause costs
  nothing; what it buys is not re-arguing this every few weeks.

## [3.2.0] — 2026-09-08

> TL;DR — GPT-6 Astra and Gemini 3.8 Flash are in the model picker. Astra is not the default: it costs twice what GPT-5.6 Sol does and is still rolling out by organization.

### Added

- **GPT-6 Astra** (`gpt-6-astra`) — OpenAI's frontier model, released 3
  September. 1M context, 128K output, and `/thinking` works on it.

  **Not the default, on purpose.** It is $10/$50 per million tokens against 5.6
  Sol's $5/$30 — twice the price — and OpenAI is still rolling it out
  organization by organization, so a key that works today may not have it.
  GPT-5.6 Sol stays the default; Astra is one `/model` away.

- **Gemini 3.8 Flash** (`gemini-3.8-flash`) — Google's newest Flash, released 2
  September, at the **same price as 3.7 Flash** ($0.75/$3.75 promotional). 1M
  context, 64K output, tuned for long-horizon agentic work. If you are on 3.7
  Flash there is no cost reason not to move.

Existing model ids are untouched. New ones are added beside, never in place of —
dropping an id does not leave a pinned config on the older model, it drops the
lookup and lands that config on another provider's default.

### Fixed

- **`/thinking` would have been hidden on GPT-6.** The control was gated on a
  `gpt-5` prefix, so a reasoning model would have arrived without it and with no
  error to explain why.
- **Gemini 3.8 would have returned 400 on every call.** Google removed
  temperature, top_p and top_k in the 3.7 generation and 3.8 is built on 3.7, so
  it inherits the removal — the parameters are now withheld for it too.

Cost estimates use the promotional Gemini rate that runs to 2026-12-31. The rise
scheduled for 2027-01-01 is deliberately not written ahead of time: doing exactly
that for Sonnet 5 over-reported every run by 50% until it was caught by hand.
Cached reads on GPT-6 Astra are $1.00/M — 0.1x input, which the default rate
already applies.

## [3.1.1] — 2026-09-04

> TL;DR — a long answer from a phone-started run now arrives whole, across up to three messages, instead of being cut at 3000 characters.

### Fixed

- **A long answer to a phone-started run arrives whole.** Telegram refuses a
  message over 4096 characters outright, so 3.1.0 cut the answer at 3000 and
  said it had. Honest, but lossy in the place it hurts: an answer that lists
  files or walks through a change passes 3000 easily, and the conclusion is at
  the end. It is split now — on a paragraph break where there is one nearby,
  else a line break, else a space, so a part never ends mid-word. Three messages
  is the cap; a long answer is worth several, an enormous one is not worth a
  phone buzzing eleven times. Only what runs past that is cut, and it still says
  so. The summary head shares the first message, so a continuation is never a
  wall of text with no idea which run it belongs to.

  Matches the Mac app, which shipped the same rules in its 3.1.0 today. Two
  implementations of "what does the phone get" that can disagree is worse than
  either.

## [3.1.0] — 2026-09-02

> Send Codeep an instruction from Telegram and it runs, with the answer coming back to the same chat — plus Claude Fable 5.1, a Sonnet 5 price that was 50% too high, and cache reads on Kimi and Qwen that were billed wrong in opposite directions.

### Added

- **Start a task from your phone.** V3 let Telegram answer a question the agent
  chose to ask. This lets it ask one: send the bot an instruction in plain words
  and it runs, shown in the terminal like any other, with the agent's answer
  coming back to the same chat.

  **Its own switch, off by default** — `/settings` → *Start tasks from
  Telegram*. A chat that can only say Run, Skip or Cancel is bounded by what the
  agent already decided to do; a chat that can send a prompt is a keyboard
  attached to your machine. Both are gated on the same chat ID, but they are not
  the same permission, so turning one on does not turn on the other.

  An instruction sent while a run is in flight waits, and the bot says so. One
  waits at a time and a newer one replaces it: two corrections typed during one
  long run mean the second, not both in order.

  Four refusals, each with something to say back rather than silence. Non-text,
  slash commands, anything over 2000 characters, and **anything older than five
  minutes** — Telegram holds undelivered messages for 24 hours, so without that
  last rule an instruction typed to a machine that was switched off would run
  the moment the CLI next started, hours later, with nobody watching. A message
  from any other chat is ignored with no reply at all: answering confirms the
  bot is live and attached to something worth probing.

  A task started from the phone is **not** exempt from confirmation. It stops at
  a dangerous tool exactly as it would have for someone at the keyboard, and
  that question arrives on the same phone.

- **Telegram says when a run is over.** Past a minute of run time, so a phone is
  not buzzed about work you watched finish. It carries the task, the duration
  and the token or cost line. The agent's answer travels only for a run the
  phone started — at the terminal it is already on the screen you are sitting
  at, and sending it would put file contents or a command line into a chat that
  syncs to Telegram's servers for nothing.

- **Claude Fable 5.1** (`claude-fable-5-1`). Prices like Fable 5, but reads a
  cached token at 0.025× the input rate where every other Anthropic model
  charges 0.1×, so the cache rate is resolved per model before per provider now.
  Fable 5 stays listed: dropping an id does not leave a pinned config on the
  older model, it drops the lookup and lands you on another provider's default.

### Fixed

- **Claude Sonnet 5 was priced 50% high.** The $2/$10 launch rate was billed as
  introductory through 2026-08-31 and the scheduled rise to $3/$15 was
  cancelled. Nothing failed when the table still said $3 — the number was simply
  wrong, with no test to notice.

- **Cache reads on Kimi and Qwen were billed wrong, in opposite directions.**
  Two errors, and the first hid the second. Cache hits were read only from
  `prompt_tokens_details.cached_tokens`; Kimi reports them at the top level of
  `usage`, so every Kimi cache hit came back as zero and the whole prompt billed
  at the cache-miss rate. And where a cache read *was* seen it billed at 0.1× —
  Anthropic's multiplier, hardcoded for everyone — while Kimi lists $0.19
  against $0.95 and Alibaba prices Qwen's implicit cache at 20% of input. Only
  the metered keys were affected; the subscription tiers quote no dollar figure
  at all.

- **`npm run dev` had been dead for two weeks.** Two interfaces were re-exported
  with value syntax. `tsc` erases the types and compiles happily, so the build,
  `dist/` and the published CLI were all fine and CI had nothing to report — but
  `tsx` transpiles file by file, leaves the re-export in, and the loader then
  fails to find an export that never existed at runtime. `isolatedModules` is on
  now, which named all eleven sites of that shape in one pass.

- **A run reported itself by session id, not by its task.** The dashboard, the
  stats report and the Telegram notice all read a name that was copied by value
  before it was set, so `session-2026-09-02-ddc1f13c` went out in place of the
  task. And the notice used the *session's* name, which is the first task's and
  stays put — every task after the first announced itself under the first one's
  name.

- **The agent refused commands it is allowed to run.** `execute_command` was
  described as "Use for npm, git, build tools, tests, etc.", and a few examples
  read as an exhaustive list: it declined `sleep`, which is on the allowlist
  beside `echo`, `pwd`, `date`, `ls`, `cat` and `curl`, explaining that its tool
  was limited to package managers and version control. It believed the
  description over its own capability.

- **The "N new · PgDn" badge offered a key that does nothing mid-run.** While
  the agent runs, the timeline owns the whole screen and returns before the
  transcript is drawn, so scrolling moves an offset nothing reads. The badge
  also replaced the status bar's runtime and token counts to say it.

- **A failing Telegram poll looked like an idle bot.** Errors were caught and
  turned into null with nothing said, so a webhook left configured (409) and a
  revoked token (401) were indistinguishable from a phone nobody had messaged.
  It now says so once when polling starts failing and once when it recovers.

### Changed

- **One Telegram poll, one cursor.** `getUpdates` confirms every update older
  than its `offset` regardless of `allowed_updates` — that parameter only
  filters the response. A second poller would have acknowledged approval taps it
  never delivered, so approvals would have begun failing intermittently with
  nothing to say why. The loop is shared now, asks for both kinds, and dispatches
  locally where losing one is impossible.

## [3.0.0] — 2026-08-28

> Approval on your phone, on every platform — and the version numbers across the CLI, the Mac app and the VS Code extension now line up.

### About the version

Codeep V3 is one release across three surfaces, so the three carry one number.
The CLI moves 2.25.0 → 3.0.0, the VS Code extension 2.9.0 → 3.0.0, and the Mac
app 1.14.0 → 3.0.0. **Nothing here is a breaking change** — the major is the
alignment, said out loud rather than left to look like an accident. The GitHub
Action keeps its own `v1.x` line: it is a separate product with its own
consumers and its own supply-chain pinning.

### Added

- **Answer a confirmation from your phone, over Telegram.** When a run stops on
  a dangerous tool it waits — and if you have walked away, it waits for as long
  as you are gone. Connect a bot with `/telegram` and the same question arrives
  on your phone with the same three answers. Whichever you use first decides;
  answering in the terminal takes the message down rather than leaving buttons
  that no longer do anything, and answering on the phone closes the terminal
  dialog without running either of its callbacks.

  This is where Telegram earns its keep. The Mac app can carry approvals through
  the user's own iCloud; Linux and Windows have nothing of the sort. The bot API
  is polled outbound, so there is no server to host and no inbound port to open,
  and the same code works everywhere the CLI does.

  **Only the chat ID you configure can answer.** A bot's username is
  discoverable, and without that check anyone who found yours could approve a
  destructive command on your machine. A late tap cannot reopen a settled
  question either — each message carries a token matched against the question
  actually in flight.

  **Interactive runs only.** A headless run — `codeep review --fix`, ACP, CI —
  has nobody to ask, and blocking one on an answer that cannot come would hang
  a pipeline. Those paths are untouched and still decide from
  `agentConfirmation`.

  The token goes in your OS keychain; the chat ID is ordinary config. Telegram
  necessarily sees the command, because you cannot judge what you are approving
  otherwise — which is why this is off by default.

### Fixed

- **The confirmation showed the binary, not the command.** It read
  `parameters.command`, which is `git` where the truth is `git status` — asking
  someone to approve a command they had not been shown, which is the one thing
  this gate must not do. The same truncated string went to the phone. The audit
  record already joined the binary with its arguments; that is now what both
  use.

- **A Telegram send that failed said nothing.** A wrong chat ID was
  indistinguishable from a phone nobody picked up. Telegram's own words are now
  surfaced, and the failure people actually hit while setting this up is
  translated into what to do about it.

- **The Telegram toggle wrote a value its own getter could not read.** Its
  options were the strings `'true'` and `'false'` while the getter returned a
  boolean, so the setting reported "On" and read false immediately afterwards,
  forever. Every select in the settings list is now checked against the value it
  reads back.

All three were found by using it, not by testing it.

## [2.25.0] — 2026-08-28

> GLM-5.3-Flash: the same million-token window and tool calling as the flagship, at a twentieth of the price.

### Added

- **GLM-5.3-Flash** on both international Z.AI providers. Same 1M context, same
  tool calling, and it takes the same graded thinking control — Flash also
  refuses a disabled thinking block, so it goes through the same machinery as
  5.3 rather than the on/off path. Listed at $0.15 in / $0.50 out per 1M; the
  50% launch promotion is deliberately *not* what the cost tracker records,
  since a promotional rate understates every session the day it ends. China
  gateways keep 5.2 for the same reason 5.3 is not offered there.

### Fixed

- **`kimi-k2.7-code-highspeed` now has a rate.** It was exempted because Moonshot
  published no distinct high-speed price; they now do — double the standard
  model across every token category. The exemption is removed rather than left
  as a dead suppression that would hide the next gap.

## [2.24.0] — 2026-08-25

> A rejected API key made an agent run look like it had simply run out of steps: every request was retried, the budget drained, and the report blamed the iteration limit.

### Fixed

- **A 4xx from the provider was retried until the iteration budget ran out.**
  `agentChat` threw a bare `Error` for any failed HTTP response, so the retry
  loop's "never retry a 4xx" branch — which tests `err instanceof ApiError &&
  err.status` — never applied. An expired key was retried once per iteration
  and the run then reported `Exceeded maximum of N iterations`: the one
  explanation with nothing to do with the cause. A run that used to burn
  twenty-five requests over six minutes now stops on the first, saying `401`.

- **`review --fix` never loaded the API keys.** `getApiKey` is synchronous and
  reads a cache that only `loadAllApiKeys` fills; it does not consult the
  environment itself. The fix agent started without that call, so every request
  went out with an empty bearer token. In CI this looked exactly like a model
  that would not do the work, with a perfectly valid key sitting in the
  environment the whole time.

- **A fix that changed nothing said nothing about why.** The summary reported
  what did not happen and never what did. It now counts the agent's tool calls,
  separates failures from successes, and quotes the first failure — usually a
  refusal, and usually the entire explanation.

### Changed

- **`src/utils/agentChat.ts` is a text file again.** It contained a literal NUL
  byte — a deliberate separator written as a raw byte rather than `\u0000` —
  which made `grep`, `file` and diff viewers treat the whole file as binary and
  silently skip it. Same behaviour, same separator, now searchable.

## [2.23.0] — 2026-08-25

> Security rules had never once looked at a `.mjs` file, `forEach` + `await` only counted when it wasn't an arrow function, and the CI fix agent ran out of steps before it could finish.

### Fixed

- **`.mjs` and `.cjs` were invisible to thirteen rules.** Every rule that names
  `.js` in its `extensions` list — which is all four security rules, plus the
  performance and best-practice ones — skipped these files entirely. `eval()`,
  `innerHTML` and hardcoded credentials went unreported in any ES-module or
  CommonJS-suffixed file. Found while reviewing `codeep-action`, whose own
  scripts are `.mjs`: its self-review had never applied a single security rule
  to itself.

  The extension is now normalised once, rather than widening thirteen arrays
  that would go stale on the next rule added. The directory walk picks these
  files up too, so a whole-project review no longer steps over them.

- **`foreach-await` never matched an arrow function.** The pattern required the
  `await` to follow forEach's *closing paren*, which only lines up for
  `function (x) {`. Every modern form went unreported, and the rule also only
  fired when `await` was the very first token in the body — so
  `{ out.push(await f(id)) }` was invisible. Both bounds stay explicit and both
  classes negated, so matching is linear.

- **A CI fix run gave up after 12 steps.** `codeep review --fix` capped the
  agent at 12 iterations, under half the product default. Fixing one `innerHTML`
  call and running the test suite exhausted it, and an agent stopped mid-edit
  leaves a worse diff than one that never started. Now 25, the same as
  everywhere else; the plan size and the caller's wall-clock are the real bounds.

## [2.22.0] — 2026-08-25

> Every run now records what it touched, including what the boundary refused — and four bugs that only a real session could surface.

### Added

- **`/audit` — what an agent actually did.** Each run appends to
  `.codeep/audit/` in the project: one JSON line per event, one file per day.
  It records reads and refusals, which `history.ts` does not, because that
  journal exists to undo writes rather than to say what happened. The most
  useful line is the one that never existed — a tool call the boundary
  refused. A capability limit nothing records is one you have to take on faith.

  File contents are deliberately absent. Undo already keeps them; a record you
  might hand to someone else should not carry your source with it. Command
  lines are kept, so treat the directory like shell history. `/audit off` stops
  recording without deleting anything already written.

- **`codeep review --fix`.** After reporting, hand the findings to an agent and
  let it edit the working tree. It runs under a files-and-tests boundary — no
  shell, no network, no git — enforced by the same gate as any custom bot, not
  suggested in a prompt. Suggestions are never eligible: acting on opinion
  produces churn and buries the findings that matter. It never commits,
  branches or pushes, and it never changes the exit code, because a fix that
  turned a red check green would hide the finding rather than resolve it.

### Fixed

- **Stop now stops during a retry.** Three waits in the agent loop used a plain
  timer that ignored the abort signal, so pressing Esc or Ctrl-C during
  "retrying in 10s" did nothing until the wait expired — and then the loop
  retried the request anyway. Found by trying to cancel one.
- **A run that failed is recorded as failed.** Several failure paths — a user
  abort, a 4xx from the provider — return without throwing, and the audit
  record read only the exception. Three runs that died at the provider were all
  logged as successful. A record that says a failed run passed is worse than no
  record.
- **A key with an invisible character now says so.** A non-Latin-1 character in
  an API key produced "Cannot convert argument to a ByteString because the
  character at index 10…", counted across `Bearer <key>` so it pointed seven
  characters left of the real one, never mentioned the key, and retried twice
  more. It now names the position in the key and fails immediately.

### Changed

- **`noUnusedLocals` earns its keep.** Turning it on in 2.21.0 caught a helper
  written for this release and never wired — the same shape as `reportTurnStats`
  shipping dead in 2.18.1, found this time within the hour.

## [2.21.0] — 2026-08-21

> Agents you delete on the dashboard now disappear from your machines, sync says when it failed instead of going quiet, and a dependency advisory is closed.

### Added

- **Deleting an agent on codeep.dev now reaches your machines.** It never did:
  the pull loop only iterated what the server returned, so a bot removed on the
  dashboard stayed on every client forever. The server now sends an explicit
  tombstone list and the CLI applies it — backing each file up to
  `~/.codeep/backups/personalities/` before removing it. Absence from the
  payload still means nothing at all: an expired session, the wrong account or
  a truncated response all produce an empty payload, and deleting on absence
  would wipe every local agent. Project-scoped agents in
  `.codeep/personalities/` are not cloud-owned and are never touched.

### Changed

- **Sync failures no longer look like success.** Every failure path returned
  `null` and the caller printed only when something changed, so a dead network,
  an expired token and "nothing new" were all the same silence. Pulls and pushes
  now report which of the four happened — not linked, unreachable, rejected, or
  a response this version can't read — and say "already up to date" when that is
  the truth.

### Fixed

- **A high-severity advisory in `js-yaml`.** Patch-level bump, one call site.
  The CLI's production dependencies now report zero advisories.

### Removed

- **A dead full-screen permission picker**, superseded by the in-app overlay and
  unreachable since. Its component and tests went with it — 142 lines that
  looked alive and had passing tests. `noUnusedLocals` is now on: it is the
  check that would have caught `reportTurnStats` shipping dead in 2.18.1, and it
  caught an unwired function inside an hour of being enabled.

## [2.20.0] — 2026-08-20

> GLM-5.3 reached Z.AI's pay-per-use API and now carries the rate they publish, instead of no price at all.

### Added

- **GLM-5.3 on the Z.AI pay-per-use API.** It shipped to GLM Coding Plan
  subscribers first; the standalone model API accepts it as of 2026-08-19, so
  it now appears on that roster too and is its default. The China gateway
  (`z.ai-cn`, `z.ai-cn-api`) is a separate listing that Z.AI's page does not
  cover, so it keeps the GLM-5.2 roster — offering an id a gateway rejects
  would be a guaranteed 4xx.

### Changed

- **GLM-5.3 is priced at $1.40 / $4.40 per 1M tokens.** It was carried unpriced
  by design: no per-token rate existed while the model was Coding-Plan only, and
  borrowing GLM-5.2's would have been an invented number. Z.AI now publishes one,
  and it happens to equal GLM-5.2's — a fact about today's price list, not a rule
  linking the two. `/cost` and the dashboard stop showing pay-per-use GLM-5.3
  traffic as free. Coding Plan usage is flat-fee and still reads "Included in
  plan".

## [2.19.0] — 2026-08-19

> Custom bots you can actually trust: pin a model, grant only the capabilities you choose, and scope a bot to the projects it belongs to — enforced at runtime across CLI, Mac, VS Code and the dashboard.

### Added

- **Portable, enforceable custom bots.** `custom-bot/v1` personalities can pin
  an exact `provider/model`, expose only selected Files/Terminal/Tests/Git/Web/
  MCP capabilities, and limit availability to all projects, selected project
  names, or personal mode. Legacy prompt-only personalities remain compatible
  and unrestricted. CLI, ACP, VS Code, macOS, and Dashboard Agent Studio share
  the same Markdown contract. Versioned files fail closed when tool metadata is
  missing or malformed, and invalid model/scope metadata cannot activate.
- **Native ACP custom-bot controls.** Clients can list, activate, and sync bots
  through `session/list_personalities`, `session/set_personality`, and
  `session/sync_personalities` without scraping chat output.

### Changed

- **Capabilities now say what they actually grant.** The builder promised that
  unselected tools are "removed from this agent's runtime", which reads as a
  guarantee that a Git-only bot cannot see file contents. It can:
  `git show HEAD:file` is functionally `cat file`, and history inspection
  (`log -p`, `diff`, `blame`) cannot be separated from the content it inspects.
  Nor is Git read-only: `git rm`, `git commit` and `git push` are on the
  allowlist, so a Git-only bot can rewrite the repo and publish the result.
  Every capability now carries a description, and choosing Git without Files
  spells out both halves — in the builder, in `/personality`, in the Mac persona
  sheet and in the VS Code picker. The enforcement is unchanged; the promise is
  now true.

- **Dashboard personality edits now reach local runtimes safely.** A manual
  cloud pull atomically applies changed personality bodies and backs up every
  divergent local copy under `~/.codeep/backups/personalities/`. Custom command
  pulls remain additive.


- **`App.ts` refactor begins: HunkPicker extracted.** The interactive
  `/apply --interactive` picker (state + key handling + rendering) moved from
  the 3.3k-line `App.ts` monolith into `components/HunkPicker.ts`, following
  the same `{ State, handleKey, render }` convention as Settings/Export/
  Search. App.ts now owns a single state field and wires it in. The picker
  logic is now unit-tested in isolation (12 tests pinning the y/n/a/q/↑/↓
  semantics and the fires-exactly-once `onComplete` contract) — previously
  untestable inline. First of several planned extractions (mention picker,
  paste dialog, autocomplete) to bring App.ts down to a manageable size.
- **PasteDialog extracted from App.ts.** The large-paste confirmation
  ("Paste Detected" with Add/Send/Cancel) moved to
  `components/PasteDialog.ts` in the same shape. The key handler returns
  `{ state, action }` — a discriminated action union (`add-to-input` /
  `send-directly` / `cancel` / `none`) — so App keeps the side effects
  (editor insert, message submit, notification) while the decision logic is
  pure and unit-tested (7 tests).
- **MentionPicker extracted from App.ts.** The mid-sentence `@file`
  autocomplete (5 state fields) moved to `components/MentionPicker.ts`.
  The load-bearing `@`-sigil buffer math (re-adding the `@` after slicing,
  without which a completed path silently stops being a mention and the file
  never gets attached) now lives in a pure `applyMentionToBuffer()` covered
  by tests, including cursor positioning and mid-buffer replacement (9
  tests).
- **CommandAutocomplete extracted from App.ts.** The `/command` picker (3
  state fields) moved to `components/CommandAutocomplete.ts` — same shape
  as MentionPicker (pure key handler + `commandToBuffer()` buffer math,
  9 tests). With this, all four picker-style widgets live outside App.ts as
  testable components.
- **Shared command core established (`commands/core/`).** `/telemetry` and
  `/keysync` are the first commands whose semantics (env-var hard-off
  checks, config toggling, status facts) live in one place used by BOTH the
  TUI and ACP dispatch — previously two hand-maintained copies that could
  (and did) drift in wording and behavior. Surfaces now only render the
  `CommandResult`. The env-var invariants (CODEEP_NO_TELEMETRY,
  CODEEP_NO_KEY_SYNC overriding any config flag) and the
  server-readable-keys disclosure are pinned by 11 unit tests. Remaining
  ~38 shared commands migrate incrementally, same pattern.

- **Default rate limits lowered from effectively-unlimited.** New configs get
  `rateLimitApi: 240`/min and `rateLimitCommands: 120`/min — generous for a
  full 50-iteration agent run, but a runaway loop now stops instead of
  burning quota. Existing configs are untouched; tune via `/settings`.

### Fixed

- **Stray characters no longer survive in the TUI.** The screen paints
  differentially — a cell whose value already matches the shadow copy is
  skipped — which meant a BLANK cell was never emitted at all. Column 0 of the
  header is blank (the wordmark starts at x = 1), so whatever the terminal
  happened to show there before Codeep started stayed for the whole session; the
  session picker and confirm prompt kept it on screen, and only resizing the
  window cleared it. Both overlays now invalidate the shadow on the way in and
  out, and the invalidation fills it with a sentinel no real cell can hold, so
  blanks repaint too.

- **An aborted or failed turn reports its tokens again.** 2.18.1 shipped a
  `reportTurnStats` helper that was defined but never called: the success path
  kept an inline duplicate, so cloud stats kept working there, while the catch
  path reported nothing at all. Tokens burned by a turn you stopped with Esc, or
  that errored, reached no one — and `gracefulShutdown` no longer sends the
  cumulative catch-all that used to sweep them up. Both paths now go through the
  one helper, and the inline copy is gone. `tsc` stayed silent about the dead
  function because `noUnusedLocals` is off.

- **SSRF guard now covers `curl`/`wget`/`http`/`https` in `execute_command`.**
  The `fetch_url` tool already blocked private/loopback/metadata IPs
  (169.254.169.254), but the same model-controlled URL could simply be passed
  to `curl` instead and sail through. URL arguments (including scheme-less
  host forms like `curl 169.254.169.254/latest` and hostnames that resolve
  privately) now go through the identical `assertFetchUrlAllowed` check. The
  guard moved to a shared `utils/ssrfGuard.ts` module so `fetch_url` and the
  shell path can't drift apart.
- **`env` removed from the agent command whitelist.** A single `env` call
  dumped `process.env` into the model's context — including every provider
  API key riding in environment variables. Run `env` yourself outside the
  agent if you need environment info.
- **Exec-escape flags blocked on whitelisted utilities.** `find -exec`,
  `-execdir`, `-ok`, `-okdir` and `tar --to-command` spawn arbitrary commands
  as arguments, silently bypassing the command whitelist
  (`find . -exec rm -rf / \;`). Plain `find`/`tar` usage is unaffected.


- **Rate limiting is now enforced everywhere.** Previously `checkApiRateLimit`
  was called only on the TUI's manual-chat path and `checkCommandRateLimit`
  had no production call sites at all — an autonomous agent run (up to 50
  iterations, each with its own API call and shell commands) was completely
  unthrottled. The guards now live at the transport layer: `chat()` in
  `api/index.ts` and `agentChat()`/`agentChatFallback()` in
  `utils/agentChat.ts` (covering TUI, ACP sessions, sub-agents and session
  titles), plus `execute_command` in `utils/toolExecution.ts`. Local no-key
  providers (Ollama) bypass the API limiter — there's no quota to protect on
  localhost. The duplicate check in the TUI submit path was removed so a
  request isn't counted twice. Source-level regression tests in
  `rateLimitWiring.test.ts` keep the guards from being silently dropped.

### Removed

- **Nothing removed** — the earlier note in this section was wrong: on
  case-insensitive filesystems `readme.md` and `README.md` are the same file,
  so "the duplicate" never existed and deleting it would have deleted the
  README itself. (Caught before release; restored from git.)

## [2.18.1] — 2026-08-15

> The last place `/cost` still priced plan usage: the prompt-caching savings line quoted dollars for subscription providers that bill a flat fee.

### Added

- **`npm run export:catalogue`** writes the shipped model catalogue to
  `Codeep-web/src/data/catalogue.json` straight from `PROVIDERS` and the
  context/pricing tables, so codeep.dev renders what the client actually
  offers instead of a hand-kept list that had drifted to 4 models against a
  catalogue of 72.

### Fixed

- **Prompt-caching "savings" no longer invents money on a plan.** `/cost`
  priced cached tokens at the provider's pay-per-use input rate even on Z.AI's
  Coding Plan, MiniMax, Kimi and Qwen — where caching saves latency, not money,
  because nothing is billed per token. The cache read/write counts stay (they
  are measured); the dollar figure now covers pay-per-use models only and says
  so when a session mixes both, and a plan-only session reads "caching saves
  latency, not money" instead. The `billed at 0.1× / 1.25× input rate` notes are
  likewise dropped where no per-token billing applies.

## [2.18.0] — 2026-08-15

> Subscription plans stop inventing dollar amounts — GLM Coding Plan, MiniMax, Kimi and Qwen now read "included in plan". Adds Grok 4.6, Gemini 3.7 Flash and GLM-5.3, and halves a Gemini rate stored at double.

### Added

- **Grok 4.6** (`grok-4.6`) — xAI's flagship reasoning model, 500K context,
  recommended for code. The xAI default deliberately stays on
  `grok-build-0.1`: 4.6 bills 2× input and 3× output, so it is opt-in via
  `/model` rather than a silent upgrade for everyone.
- **Gemini 3.7 Flash** (`gemini-3.7-flash`) — 1M context, Google's current
  workhorse for coding and agents.
- **GLM-5.3** (`glm-5.3`) — 1M context, on the GLM Coding Plan. Z.AI publishes
  no per-token rate and its standalone API is still "coming soon", so the model
  carries no price at all rather than borrowing GLM-5.2's.
- **Gemini gains its medium thinking tier.** `/thinking` now offers
  low · medium · high on Gemini instead of collapsing medium into high. Medium
  is Gemini 3.7 Flash's own default and the level Google recommends for agentic
  coding; it used to be dropped because Gemini 3 *Preview* rejected it, which
  has since been fixed.

### Changed

- **Subscription providers no longer quote a price.** Z.AI's GLM Coding Plan,
  MiniMax, Kimi's Coding Plan, Qwen's plans and the free ModelScope tier bill a
  flat fee or nothing, yet their tokens were priced at pay-per-use rates.
  `/cost`, `/stats` and the status bar now read "included in plan"; a session
  mixing both shows the metered figure plus a note. Token counts, context and
  the energy/water estimates are unchanged — those are measured.

### Fixed

- **Gemini estimates were double.** `gemini-3.6-flash` was stored at the
  post-promotional 1.50/7.50 rather than the 0.75/3.75 actually charged through
  2026-12-31, so every Gemini cost read 2× high. Both tiers step back up on
  2027-01-01; the table names the date.
- **Gemini 3.7 Flash was sent `temperature`.** That generation removed the
  sampling parameters, and the rule that omits them was only consulted on the
  Anthropic request path — Google is served over the OpenAI-compatible one, so
  the guard never ran. The same fix closes a related gap where namespaced
  OpenRouter ids (`google/gemini-3.7-flash`, `anthropic/claude-opus-4.8`)
  slipped past it entirely.

## [2.17.0] — 2026-08-14

> A redesigned agent view: a live PLAN → READ → EDIT → VERIFY timeline with changed files and checks in a side rail, a persistent header, and energy/water estimates beside cost. Plus a self-migrating model catalogue.

### Added

- **Agent timeline TUI.** While the agent runs, the screen is now a staged
  timeline — `PLAN → READ → EDIT → VERIFY → SUMMARY` — with the active stage
  highlighted, a per-stage one-line summary, the current tool target, and a
  progress bar against the iteration budget. On terminals ≥132 columns a
  context rail on the right lists the files touched (`A`/`M`/`D`), the
  verification commands and their pass/fail state, and the project + branch.
  Terminals below that width get the same timeline without the rail.
- **Persistent header.** Version, session, model, provider, project and git
  branch now sit on a fixed top line instead of only being reachable through
  `/status`. Segments drop out progressively as the terminal narrows, so the
  line never wraps.
- **Resource-impact estimates.** `/cost`, `/stats` and the wide status bar now
  show an estimated energy and water range for the session's token count
  (`src/utils/resourceImpact.ts`). These are explicitly labelled ranges
  derived from published inference benchmarks — 0.3–1.5 J/token and
  0.27–1.08 L/kWh — never presented as provider measurements.
- **Live ModelScope catalogue in `/model`.** Selecting the ModelScope provider
  fetches its free-tier catalogue for your token instead of showing a single
  hardcoded id, falling back to the built-in entry if the fetch fails.
- **Graded reasoning effort on Kimi K3.** `/thinking` now offers
  `low · high · max` on K3; the global `medium` tier collapses to `high`, and
  the status chip shows the level the model will actually run.

### Changed

- **Model catalogue refresh.**
  - New **Qwen Token Plan** provider (`qwen-token-plan`) for `sk-sp-…`
    subscription keys, defaulting to `qwen3.8-max-preview`.
  - Qwen's hosted line moves to **3.5–3.8**: `qwen3.8-max-preview`,
    `qwen3.7-max`, `qwen3.7-plus`, `qwen3.6-plus`, `qwen3.6-flash`,
    `qwen3.5-plus` — replacing the `qwen3-coder-*` aliases.
  - **Kimi K3 consolidates to a single `kimi-k3` id** on the pay-per-use
    endpoints (the `-code`, `-code-highspeed` and `-thinking` splits are gone);
    the Kimi Code subscription keeps `k3` / `k3-256k`.
  - **Gemini 3.5 / 3.6 Flash** (plus 3.5 Flash Lite) replace the 3.1 Flash
    entries.
  - OpenRouter now defaults to **`openrouter/auto`**.
  - Context-window and pricing tables were refreshed in lockstep, and
    `providers.test.ts` now enforces that every curated model has both a
    context entry and a pricing row (or a documented exemption).
- **Retired model ids migrate automatically.** GPT-5.4 / 5.4-mini / 5.5, the
  Grok `grok-code-fast-1` and `grok-4-fast-reasoning` aliases, the Kimi K3
  variants, GLM-5 / 5.1 and the `qwen3-coder-*` ids are rewritten to their
  supported replacements on first launch — and now also when you load a saved
  profile with `/profile load`. Dynamic OpenRouter, Ollama and custom ids are
  never rewritten.

### Fixed

- **Cloud stats double-counted tokens.** Every prompt reported the *cumulative*
  session totals to the append-only dashboard endpoint, so a three-prompt
  session was stored as 1× + 2× + 3× its real usage; shutdown then reported the
  whole session once more. Each turn now reports only its own delta, and the
  shutdown re-report is gone. Dashboard token counts and costs are accurate
  again.
- The status bar dropped the **`Esc to stop`** hint on wide terminals, because
  the resource-impact estimate and the hint shared one slot and the estimate
  always won. The hint now owns the right edge and the estimate uses whatever
  gap is left. The reasoning-effort chip is shown in the wide footer too.
- The header's `branch:` segment rendered nothing at all whenever the branch
  name was long enough to need truncating — the truncation budget didn't
  account for the separator and label, so the segment always failed its own
  fit check.
- Long CJK / emoji text in the agent timeline overflowed its pane by up to 2×
  and broke the divider: width budgeting measured `String.length` while the
  screen advances by display columns.
- `--version`, `--help` and `account` no longer spawn git subprocesses at
  startup; the header branch is resolved on first use and re-read after an
  agent run, so it no longer goes stale when the agent switches branches.

## [2.16.0] — 2026-07-25

> `@mentions` inline file context — type `@src/file.ts` anywhere in your message and the file's contents are attached to that message. No more `/add` + `/drop` dance for one-off file references.

### Added

- **Kimi K3** (Moonshot) joins the pay-per-use rosters — `kimi-k3-code` (the
  new default), `kimi-k3-code-highspeed`, and `kimi-k3-thinking`, on the
  international and China endpoints. K3 carries a **1M** context window (vs
  256K on K2.x) and the thinking variant returns explicit reasoning traces;
  both K3 code models are in the sampling-params guard since they fix
  temperature internally. The `tokenTracker` context and pricing tables list
  all three, so the context gauge and cost readout are right — without the
  entries they fell back to a 128K window, which would have shown the gauge
  as nearly full at ~1/8 of the real budget and triggered compaction far too
  early. Pricing follows the Kimi family rate ($0.60/$2.50 per MTok); adjust
  if Moonshot publishes a different K3 rate.
- **Claude Opus 5** replaces Claude Opus 4.8 in the Anthropic model list and
  becomes the default. Same $5/$25 per-MTok pricing and 1M context, with the
  full `low`→`max` effort ladder. The reasoning-effort gate, the
  sampling-parameter guard, and the `tokenTracker` context/pricing tables were
  all updated in lockstep, so `/thinking` and the cost readout are correct for
  it. (Opus 4.8 still routes correctly if a saved session pins it.)


- **`@mentions` inline file context (CLI + Mac).** Type `@path/to/file`
  anywhere in your message and its contents are loaded as an
  `[Attached files]` block for that message only — no need to `/add`
  and remember to `/drop` afterwards. Works alongside the existing
  `/add` (persistent) and pinned-files (Mac) mechanisms.
  - Forms: `@src/file.ts` (relative to project root), `@./local.ts`
    (relative to cwd), `@/abs/path` (absolute), `@~/path` (home),
    `@"file with space.ts"` / `@'...'` (quoted).
  - GitHub handles (`@octocat`) and emails (`user@host`) are left
    untouched — only paths containing `/`, `.`, `_`, or `-` are
    treated as mentions.
  - Files over 100 KB are skipped with a warning (same cap as `/add`);
    binaries (NUL-byte detection) are rejected.
  - Failures surface inline (`@missing.ts: file not found`) without
    aborting the message — the agent still sees the rest.
  - **CLI:** `src/utils/mentions.ts` (+36 tests) — pure parser,
    integrated into `handleSubmit` in `main.ts`.
  - **Mac:** `CodeepCore/Agent/MentionExpander.swift` (+14 tests) —
    byte-for-byte parity with the CLI, integrated into
    `ChatView.send(agent:)`.
- **`@mention` autocomplete picker (CLI).** Typing `@` mid-sentence now
  opens a file picker below the input — arrow keys navigate, Tab
  inserts the selected path. Skips `node_modules`, `.git`, binaries.
  Cached per-root (5 s TTL) so keystrokes stay snappy on large repos.
  - `detectMentionQuery` in `components/Autocomplete.ts` (+11 tests)
    tracks the cursor inside an in-progress mention.
  - `suggestMentions` in `utils/mentions.ts` powers the picker; the
    `/command` and `@mention` pickers never compete (one opens at a
    time depending on cursor position).
- **`@web <url>` inline web context (CLI + Mac).** Type
  `@web https://example.com/docs` (or `@web example.com/docs`) and the
  page is fetched, converted to readable text, and attached to the
  message — same `[Web pages]` block shape as file mentions.
  - Forms: full URLs (`@web https://…`, `@web http://…`) and bare hosts
    (`@web docs.example.com/api`, auto-`https://`).
  - HTML is stripped to text (scripts/styles removed, links kept as
    `text (url)`); plain-text and JSON responses pass through as-is.
  - Output capped at 32 KB; 12 s fetch timeout; binary/PDF content
    types rejected with a clear reason.
  - **CLI:** `src/utils/webFetch.ts` (+33 tests), integrated into
    `handleSubmit` in `main.ts`.
  - **Mac:** `CodeepCore/Agent/WebMentionExpander.swift` (+14 tests),
    integrated into `ChatView.send(agent:)` (now `async`).
- **`@folder <path>` inline directory context (CLI + Mac).** Type
  `@folder src/components` (or `@dir …`) and every source file under the
  directory is loaded recursively into a single `[Attached files]` block,
  merged with `@file` mentions. Same ignore rules as the autocomplete
  scanner (`node_modules`, `.git`, binary extensions, dotfiles). 200 KB
  total cap per mention, 6-level depth limit, deduplicated across
  overlapping folders. Quoted paths supported: `@folder "my dir"`.
  - **CLI:** `expandFolderMentions` + `expandFileAndFolderMentions`
    (merged single-block output) in `utils/mentions.ts` (+21 tests);
    `main.ts` now calls the combined expander.
  - **Mac:** `CodeepCore/Agent/FolderMentionExpander.swift` (+13 tests),
    wired into `ChatView.send` ahead of `@file`/`@web`.
- **Selective per-hunk apply (CLI + Mac).** The diff pipeline now
  supports applying a subset of a file diff's hunks, leaving rejected
  hunks' original lines intact (`git add -p`-style granularity).
  - **CLI:** `applyHunks` / `applyHunksToFiles` / `countChangeHunks` in
    `utils/diffPreview.ts` (+17 tests). `/apply` now shows per-file hunk
    counts and accepts `--only file.ts:0,1 other.ts:2` to apply only
    the chosen hunks. Without `--only` the original all-or-nothing
    behavior is unchanged.
  - **Mac:** `CodeepCore/Agent/HunkApplier.swift` (+11 tests) — same
    algorithm, Swift-native `FileDiff`/`DiffHunk`/`DiffLine` types.
    (UI integration — SwiftUI hunk-picker modal — to follow.)
- **`@git <ref>` inline context (CLI + Mac).** New `@git` mention
  injects git diffs, commit patches, and file-at-ref content into the
  prompt as a `[Git ref]` block — same UX family as `@folder`/`@file`/
  `@web`. Supported forms: `@git diff`, `@git diff --staged` (or
  `staged`), `@git HEAD` / `@`, `@git <sha>`, `@git main:src/x.ts`
  (file at ref), `@git diff a..b` (range), or any quoted ref
  (`@git "diff HEAD~3"`). Capped at 64 KB/mention (truncated with a
  marker); unknown refs surface a friendly failure note.
  - **CLI:** `getGitContent` in `utils/git.ts` (+12 tests),
    `expandGitMentions`/`extractGitMentions` in `utils/mentions.ts`
    (+11 tests), wired into `main.ts` between `@file`/`@folder` and
    `@web`.
  - **Mac:** `CodeepCore/Agent/GitMentionExpander.swift` (+10 tests),
    wired into `ChatView.send` in the same order.
- **Interactive hunk picker (`/apply --interactive`).** A `git add -p`-style
  review modal walks you through each change hunk one at a time. Keys:
  `y`/Enter accept, `n` skip, `a` accept all remaining, `q`/Esc quit,
  `↑`/↓ navigate. The chosen hunks are applied via the existing per-hunk
  apply pipeline. Reuses the modal/state plumbing of the inline
  `showConfirm` dialog. CLI only (Mac UI modal to follow).
- **Session web cache (`@web`).** Successful `@web` fetches are now
  cached for 30 minutes (per session, max 50 entries, LRU eviction)
  so a second `@web` for the same URL is instant and free. Failures
  are never cached. New `/web-cache` command (alias `/webcache`) shows
  stats and `/web-cache clear` resets. URL keys are normalized
  (lowercased host, trailing slash stripped, fragment dropped) so
  `example.com/path` and `https://example.com/path/` share an entry.
- **ACP mention parity (VS Code / Zed).** The ACP path
  (`src/acp/session.ts`) now expands `@file`/`@folder`/`@git`/`@web`
  mentions the same way the TUI does — previously ACP sent the raw
  prompt with no inline-context resolution. Failures surface as
  thoughts in the editor. (+2 smoke tests in `session.test.ts`.)
- **Command alias resolution.** `handleCommand` now resolves aliases
  via the registry's `resolveCommand` before dispatching, so e.g.
  `/webcache` reaches the `web-cache` handler without a duplicate
  case label.
- **Mac: SwiftUI hunk picker sheet.** `HunkPickerSheet` (CodeepCore)
  is the Mac counterpart to the CLI's `/apply --interactive`: walks
  the user through each change hunk, toggling accept/skip, with
  keyboard shortcuts (y accept, a accept all, arrows navigate).
  Built on the existing `HunkApplier.FileDiff`. (+6 unit tests for
  the pure `items(from:)` builder + header formatting.)
- **Mac: session web cache (`@web`).** `WebMentionExpander` now
  caches successful fetches for 30 min (per session, max 50 entries,
  LRU) — full parity with the CLI's `webCache`. Failures are not
  cached. URL keys are normalized (lowercased host, trailing slash
  stripped, fragment dropped). New public API: `clearCache()`,
  `cacheStats()`. (+5 Swift tests.)
- **Mac: clipboard image paste.** The composer now accepts Cmd+V
  with an image on the pasteboard (alongside the existing file
  picker attach). Images are downscaled + JPEG-compressed through
  the same `ImageResize` pipeline, gated by `supportsVision`.
- **Mac: hunk picker wired into ConfirmationSheet.** `edit_file` /
  `write_file` confirmation prompts now offer a "Review hunks" button
  that opens `HunkPickerSheet` over the call's diff. New
  `HunkApplier.diffFromEditCall` / `diffFromWriteCall` builders
  derive a `FileDiff` from tool-call arguments. (+5 Swift tests.)
- **Mac: `/web-cache` slash command.** Parity with the CLI —
  `/web-cache` shows session cache stats, `/web-cache clear` wipes
  it. Aliases: `/webcache`, `reset`, `flush`. (+6 Swift tests.)
- **Mac: drag & drop image onto composer.** Dropping an image file
  onto the input bar attaches it (same resize/JPEG pipeline as paste
  and the file picker), with a brand-tinted drop affordance ring.
- **Mac: `/usage` slash command.** Pops the toolbar's token + cost
  breakdown popover from the composer — parity with the CLI's
  `/usage`. Aliases: `/stats`, `/cost`. (+2 Swift tests.)
- **Mac: dock icon unread badge.** When the app is in the background
  and an agent finishes a turn, the conversation's unread counter
  bumps and the dock icon shows the total. Clicking the app to bring
  it frontmost, or selecting the conversation, clears its badge.
  `Conversation.unreadCount` is session-only (never persisted — no
  phantom badges across launches). (+3 Swift tests.)
- **Mac: slash-command autocomplete popover.** Typing `/` in the
  composer opens a filtered list of commands; ↑/↓ navigate, Tab/Return
  accept, Escape closes. New `SlashCommandHandler.catalog` + pure
  `suggestions(for:)` filter (boundary-aware — ignores `/` inside
  URLs, suppresses after a space when the user is in the argument).
  (+10 Swift tests.)
- **Mac: Conversation menu bar group.** Mirrors the slash commands in
  the menu bar (Scan, Plan Mode, Show Usage, Show/Clear Web Cache, New
  Chat) with shortcuts. Wired through a new
  `.codeepRunSlashCommand` notification so menu items reuse the
  composer's dispatch path.
- **Mac: App Intents for Plan / Usage / Web Cache.** Spotlight +
  Shortcuts + Siri phrases for "Codeep Plan Mode", "Show Usage",
  "Clear Web Cache". Reuses a new `.slashCommand(raw:)` case on
  `PendingIntentAction` so intents route through the same slash
  dispatch as typing the command. (+3 CodeepCore tests.)
- **Mac: Settings refactored into tabs.** The 1450-line monolithic
  Form is now four focused tabs — **General** (appearance, accent,
  response language, system prompt, About Me), **Model & Agent**
  (confirmation, self-verify, model parameters, limits, hooks),
  **Providers** (API keys, endpoints, Ollama, OpenRouter), and
  **Tools & Privacy** (privacy/cloud, tool permissions, MCP, skills).
  Active tab persists across sheet re-opens.
- **Mac: Keyboard Shortcuts cheat sheet.** `Help → Keyboard Shortcuts…`
  (⌘?) opens a catalog of every shortcut in the app, grouped by
  surface (App, Conversations, Composer, Chat & tools, Slash commands).
  Static `ShortcutCategory` catalog is the single source of truth.
  (+5 Swift tests.)
- **Mac: custom accent colors.** Settings → General → Accent lets you
  pick from 9 preset colors (Codeep Red default + Orange, Amber, Green,
  Teal, Blue, Indigo, Purple, Pink). Applies live to `.tint()` across
  the whole app via a reactive `@AppStorage`. New `AccentChoice` enum.
  (+7 Swift tests.)
- **Mac: Quick Agent pinned prompts.** The ⌥Space panel now shows a
  horizontally-scrolling strip of pinned one-click starters (seeded
  with sensible defaults on first launch). Right-click to remove; a
  "Pin" button appears when there's draft text to save. New
  `QuickPromptStore` (UserDefaults-backed, `@Observable`) + pin sheet.
  (+14 Swift tests.)

### Security

- **`@git <ref>` no longer executes shell commands.** The ref was interpolated
  into a string run through `/bin/sh`, so prompt text containing
  `@git HEAD; <command>` ran that command — reachable from anything pasted into
  a prompt (an issue body, a log, model output routed over ACP). git is now
  spawned via argv with no shell, and refs are validated; `@git diff` flags are
  allow-listed so a ref can't be smuggled in as `--output=…` either.
- **Mentions no longer auto-inline secret files.** `@.env`, `@~/.aws/credentials`,
  `*.pem`, `id_rsa` and friends are refused with a pointer to `/add`, so a
  pasted mention can't ship credentials to the provider.
- **`@web` won't follow a redirect into your private network.** A public URL
  that redirects to loopback/RFC1918/link-local (including the cloud-metadata
  endpoint) is refused. Directly typing `@web http://localhost:3000` still
  works — that's the documented dev-server case. The fetch timeout now covers
  the response *body* (a slow-drip reply could hang the chat forever), the body
  is read with a hard byte cap instead of being buffered whole, and the timer
  can no longer leak on failure.

### Fixed

- **The `@`-mention picker no longer draws over the chat.** It was missing
  from the layout snapshot entirely, so the bottom panel measured zero rows
  while the picker still painted up to eleven — straight over the end of the
  transcript.
- **The suggestion scan is bounded.** It ran on the first `@` keystroke with
  no file cap and a `statSync` per entry, so opening the picker in a large
  monorepo blocked the render loop for seconds. Capped at 20k entries and
  switched to `readdirSync(withFileTypes)`, which drops a syscall per file.
- **`@~name` resolves correctly.** Only `~/` is treated as a home reference;
  a bare `@~foo/bar.ts` used to become `$HOME/oo/bar.ts` and report a
  confusing "file not found".

- **`/apply` no longer corrupts files whose changes are close together.**
  Unified-diff context overlaps between adjacent hunks; the applier replayed
  each hunk in sequence, so shared context lines were written twice — and with
  a small gap a later hunk's deletion landed inside an earlier hunk's context
  and was silently dropped. Rebuilt as a per-line union, with a regression test
  sweeping the hunk gap.
- **`/apply --only` with a malformed spec applied *everything*.** The selective
  branch fell through to the apply-all path, doing the opposite of what was
  asked. It now reports the bad spec and applies nothing.
- **Tab-completing an `@`-mention dropped the `@`**, so the completed path was
  no longer a mention and the file was never attached — the picker broke the
  feature it exists to serve. The picker's boundary rule is now shared with the
  expander so the two can't drift apart again.
- **Every `@`-mention attached its file twice**, doubling the token cost of
  each mention: the merged file+folder path stripped its own attachment block
  back out with a lazy regex that removed only the header.
- **`/apply` on a very large file no longer crashes the CLI** — a spread-based
  `Math.min` over the hunk's line numbers blew the argument limit and surfaced
  as an unhandled rejection. The apply paths also report failures as a toast
  instead of dying.

## [2.15.0] — 2026-07-13

> Cross-tool rules + MCP config parity: Codeep now reads `AGENTS.md` (Claude Code / Cursor / Kilo Code standard) as a third project-rules source, and `.mcp.json` at the workspace root as a fourth MCP config source — so users coming from those tools don't have to duplicate config.

### Added

- **New provider models.** Refreshed the catalog for the current release:
  OpenAI's **GPT-5.6** family — `gpt-5.6-sol` (new default, $5/$30 per MTok,
  1.05M context), `gpt-5.6-terra` ($2.50/$15), and `gpt-5.6-luna` ($1/$6);
  xAI **`grok-4.5`** (flagship reasoning, $2/$6, 500K context); Google
  **`gemini-3.1-flash-lite`** (low-latency workhorse, $0.25/$1.50, ~1.05M
  context); and **`qwen3.7-max`** (replaces `qwen3-max`, $2.50/$7.50, 1M
  context) across all four Qwen variants. Model lists, the OpenRouter seed,
  reasoning-effort gates, and the `tokenTracker` context + pricing tables
  (`src/config/providers.ts`, `src/utils/tokenTracker.ts`) were updated in
  lockstep, so cost and context-window estimates are correct for each id.

- **Cross-device session resume (`/cloud`).** The CLI can now pull sessions
  synced from other devices (Mac app, VS Code, another CLI machine) and
  resume them locally. `src/utils/codeepCloud.ts` gained
  `listCloudSessions(projectId?)` and `pullCloudSession(sessionId)` —
  thin `x-sync-token`-authenticated wrappers over the existing
  `GET /api/sessions` endpoint (which already served the web dashboard).
  The new `/cloud` slash command lists remote sessions scoped to the
  current project (or all if none is open), and on selection fetches the
  full message array, persists it into the local `.codeep/sessions/`
  store via `saveSession`, and loads it — so the resumed session is
  first-class: it shows up in `/sessions`, autosaves on the next change,
  and re-syncs on the next turn.

  Why: the push path (`syncSession` → `POST /api/sessions`) has existed
  since 2.0, and the Mac app and web dashboard already read from the
  cloud store. The CLI was the only surface that could push but not
  pull, so cross-device resume — start on the desktop, continue on the
  laptop — was impossible from the terminal. Now it isn't.

  `telemetry` is deliberately NOT consulted on the pull path: reading
  your own previously-pushed data back is not telemetry, and the user
  is explicitly asking for it. The original push was already gated.

- **`AGENTS.md` project-rules support** (closes #3). `loadProjectRules`
  (`src/utils/agentChat.ts`) now falls back to `AGENTS.md` when neither
  `.codeep/rules.md` nor `CODEEP.md` exists. Lookup precedence (highest
  first): `.codeep/rules.md` → `CODEEP.md` → `AGENTS.md`. First non-empty
  file wins; they are not concatenated, so a user can keep a trimmed
  `AGENTS.md` for the other tools and a richer Codeep-specific rules file.

  Why: `AGENTS.md` is becoming the de-facto cross-tool project-rules
  standard. Users coming from Claude Code, Cursor, or Kilo Code can now
  point Codeep at their existing file without duplicating rules into a
  Codeep-specific file.

- **`.mcp.json` MCP config source** (closes #5). `loadMcpServerConfig`
  (`src/utils/mcpConfig.ts`) now reads `.mcp.json` at the workspace root
  in addition to `.codeep/mcp_servers.json`. Same JSON shape, same
  `mcpServers` map/array form. Precedence chain (highest first):
  `.codeep/mcp_servers.json` (project) → `.mcp.json` (project, cross-tool)
  → `~/.codeep/mcp_servers.json` (global). Non-colliding server names
  from all sources merge; on collisions, higher-precedence sources win.

  Why: Claude Code, Cursor, and Kilo Code already read `.mcp.json` at
  the repo root. Users can now keep one MCP config file for their whole
  toolset.

- **Web dashboard: cache-savings insight card.** The main dashboard
  (`Codeep-web/src/app/dashboard/page.tsx`) now shows a green insight
  banner when the user has any cache reads: "Prompt caching saved you
  ~$X" with the total cache-read tokens and a circular cache-hit-ratio
  gauge. Cost-by-model rows gained a ⚡ badge with per-model cache-read
  counts. Brings the dashboard to parity with the macOS app's existing
  "Saved $X via caching" display.

  The savings estimate assumes $3/1M input rate (a common flagship
  rate) and a 90% discount for cache reads. It's a ballpark — the
  actual billed cost is already shown via `estimated_cost`. The point
  is the "you avoided spending ~$X" framing, which is what users
  actually want to see.

### Security

- **Workspace MCP servers now require a one-time trust approval.** MCP
  servers defined by files that travel WITH a repo — `.codeep/mcp_servers.json`
  and the new `.mcp.json` — no longer auto-spawn at startup: cloning a
  repository containing one of these files would otherwise execute
  repo-author-chosen commands on your machine before you typed anything.
  The TUI now shows the server list and asks once per workspace ("Trust &
  start"); ACP sessions (Zed, VS Code) skip untrusted workspace servers with
  a notice. Manage with `/mcp trust` / `/mcp untrust` (mirrors the existing
  per-workspace hooks trust). Global `~/.codeep` servers and ACP-provided
  servers are your own config and start without a prompt.
- **`/cloud` hardening.** Cloud API responses are now shape-validated before
  use (malformed payloads degrade to the normal "unavailable" path instead of
  throwing mid-picker), and the pulled session id is whitelisted before being
  used as a local filename — a hostile or corrupted server response could
  otherwise write outside `.codeep/sessions/`.
- **Project rules are capped at 64KB** when injected into the system prompt
  (applies to `.codeep/rules.md`, `CODEEP.md`, and the new `AGENTS.md`), so an
  oversized rules file can't bloat every request or overflow small-context
  models.

### Fixed

- **`/cloud` resume left session identity half-updated.** The pulled session
  now also updates `config.currentSessionId` (autosave and agent-mode sync
  previously kept writing under the PREVIOUS session's id) and the session
  display name (the next sync would have renamed the cloud record to the old
  session's title). If a local copy of the pulled session is newer than the
  cloud record, the local copy is loaded instead of being overwritten.
- **`/cloud` cross-device listing actually finds your sessions now.** Scope
  is a hash of the local *absolute* project path, so the same repo cloned at
  a different path on another machine (the normal cross-device case) produced
  an empty list. When the project-scoped list is empty, `/cloud` now falls
  back to listing all sessions; when it's non-empty it appends a "Show all
  cloud sessions…" entry so a differently-pathed session is still reachable.
- **`.mcp.json` now expands `${VAR}` / `${VAR:-default}` env references**
  (all MCP config files do), matching Claude Code semantics — previously the
  literal `"${GITHUB_TOKEN}"` string was passed through and even shadowed a
  real environment variable of the same name at spawn time.
- **Truncated action targets show the `...` marker again** — the path
  shortener lost it for very long paths during the `ActionFormatting`
  extraction.
- **Lifecycle hooks degrade gracefully on Windows without a POSIX shell**
  (closes #4). `.sh` hooks can't be spawned directly on Windows; previously a
  `pre_tool_call` / `pre_commit` hook would fail to spawn and — because those
  events are blocking — could wedge every tool call. Codeep now detects the
  platform's shell: it runs `.sh` hooks through Git Bash's `sh` when installed,
  and when no POSIX shell is found reports an explicit *"cannot run on this
  system"* state in `/hooks` and the welcome banner and **skips** them (never
  blocking). A new README "Windows notes" section documents which features need
  a shell (hooks) and which are Node-native (rules, commands, skills, MCP config).

### Breaking (Linux / Windows)

- **Stored API keys need a one-time re-login after the keytar →
  `@napi-rs/keyring` migration** (closes #6). The two libraries use different
  credential-store naming on Linux (Secret Service attributes) and Windows
  (Credential Vault target names), so keys saved by Codeep ≤ 2.14 are not
  visible to the new backend there. The CLI detects this and prints a
  one-time hint; re-add keys with `/login <provider> <key>`. macOS is
  unaffected (both use the same Keychain items). Keychain access now also
  runs off the event loop (`AsyncEntry`), so the TUI no longer freezes while
  macOS shows a keychain-authorization dialog.

### Changed

- **CLI: `App.ts` message-formatting extracted into `MessageFormatter.ts`.**
  The 3.2k-line `App.ts` had five pure (or near-pure) formatting methods
  inlined as `private` — `wordWrap`, `applyInlineMarkdown`, `formatTextLines`,
  `formatCodeBlock`, `formatMessage` — totalling ~600 LoC. Pulled them out
  into `src/renderer/components/MessageFormatter.ts` (443 LoC) as
  module-level functions, following the same `components/` pattern already
  used by `Settings`, `Export`, `Search`, etc.

  The only non-trivial change: `codeBlockCounter` (previously a `private
  number` on `App`) is now a `BlockCounter` object (`{ current: number }`)
  threaded through `formatMessage` by reference, so the counter still
  increments across consecutive calls during a single render pass — block
  numbers for `/copy [n]` stay stable.

  Also removed a duplicate `wordWrap`: the chat-flavoured variant in
  `App.ts` (hard-breaks over-width words like long file paths) is now the
  one in `MessageFormatter.ts`; the simpler `wordWrap` in `ansi.ts`
  (lets over-width words overflow) stays for non-chat use cases.

  Why: `App.ts` was the largest TypeScript file in the project. The
  formatting logic was untestable in isolation (it lived on a class that
  requires a screen, input loop, and 30+ state fields to instantiate).
  Extracted as pure functions, it now has 26 unit tests covering inline
  markdown, word-wrap, headings, lists, blockquotes, code blocks, and
  counter threading — the first tests ever for this code. App.ts shrank
  from 3189 → 2860 LoC (-10%).

- **ACP registry entry synced to 2.14.0.** `acp-registry/codeep/agent.json`
  had fallen behind to 2.4.2 — ten minor releases out of date — so ACP
  clients (Zed, Cursor, etc. via the registry) were advertising a stale
  binary. Bumped the `version` field and all four platform archive URLs
  (darwin-aarch64, darwin-x86_64, linux-x86_64, linux-aarch64) to the
  `v2.14.0` GitHub release.

- **Mac: ProviderChoice + Conversation computed-property test coverage; +199 tests total.**
  Added two pure test files (no `AppState` instance needed):
  - `ProviderChoiceTests.swift` (17 tests) — exhaustive coverage of the
    `ProviderChoice` enum's pure API: `displayName`, `isKeyless`,
    `from(providerID:)` round-trip for every case (including the
    `z.ai` / `minimax-api` / `qwen-cn-api` hyphenated-id cases that a
    naive `rawValue` match would miss), `keychainKeyID` uniqueness,
    `makeProvider().id` ↔ `keychainKeyID` consistency, and `CaseIterable`
    completeness.
  - `ConversationDisplayTests.swift` (13 tests) — coverage for the
    sidebar's two computed invariants: `title` (custom-wins, derived
    from first user message, 40-char trim, whitespace-only fallback to
    "New chat") and `updatedAt` (last message timestamp, createdAt
    fallback), plus `snapshot()` round-trip assertions (customSystem
    vs resolved system separation, identity preservation, message
    inclusion).
  Total Mac tests: 169 → 199 (+30 this round).

- **Web: key validation + provider metadata extraction; +228 tests total.**
  Extracted `validateKey` and the `PROVIDERS` list from
  `app/dashboard/KeysSection.tsx` (287→239 LoC) into a new
  `src/lib/keyValidation.ts` (63 LoC, 18 tests). The component also now
  uses the shared `maskKey` from `lib/format.ts` instead of a local
  `mask()` duplicate. Tests cover all five prefix rules (openai,
  anthropic, google, openrouter, deepseek), the empty/whitespace/length
  guards, and the PROVIDERS array integrity.

- **Web: review-analytics + project-page stats extraction; +210 tests total.**
  Extracted two more pure data-transform layers:
  - `src/lib/reviewStats.ts` (206 LoC, 25 tests) from
    `app/dashboard/reviews/page.tsx` (404→366 LoC):
    `readJson`, `buildHotspotsAndCategories`, `shapeTrendRows`,
    `shapeRepoRows`, `shapeRecentRows`, `shapeTotals`.
  - `src/lib/projectStats.ts` (50 LoC, 16 tests) from
    `app/dashboard/projects/[name]/page.tsx` (317→309 LoC):
    `buildProjectCostByModel`, `sumTokens`, `parseCost`.
    Also removed a duplicate `COLORS`/`colorFor` palette that was
    shadowing the one in `lib/format.ts`.

- **Web: dashboard stats pipeline extraction; +169 tests total.**
  Extracted the pure data-transform layer from `app/dashboard/page.tsx`
  (933→883 LoC) into a new `src/lib/stats.ts` (209 LoC, 26 tests):
  - `buildModelStats` — merge live model rows with the snapshot table,
    sort/cap/colour. 8 tests.
  - `buildProviderStats` — shape provider GROUP BY rows with pct + colour. 4 tests.
  - `buildCostByModel` — merge live cost-by-model with snapshot, handling
    the snapshot's missing cache columns. 5 tests.
  - `computeCacheStats` — the cache-savings ($3/1M × 0.9) and hit-ratio
    roll-up. 4 tests.
  - `buildDailyCost` — parse MySQL string costs to numbers. 5 tests.
  The page now imports these instead of inlining ~60 lines of merge logic.

- **CLI: commands.ts refactoring round 4 — insights, cloud, me, skills extraction; +2239 tests total.**
  Extracted 8 more helpers covering the remaining mid-sized cases:
  - `parseInsightsDays` — the `--days`/`--days=` flag parser from `/insights`. 10 tests.
  - `formatCloudSessionLabel` — the `/cloud` picker row formatter
    (title · date · N msg · [project]). 6 tests.
  - `formatMeSyncReport` — the `/me sync` push/pull result list. 5 tests.
  - `formatMeLearnResult` — the `/me learn` updated/no-changes renderer. 2 tests.
  - `formatMeInitResult` — the `/me init` created/exists renderer. 3 tests.
  - `formatSkillsShow` — the `/skills show` detail view. 1 test.
  - `formatSkillsBrowseEmpty` — the `/skills browse` empty-state message. 2 tests.
  - `formatSkillsPublishResult` — the `/skills publish` success message. 3 tests.
  `commands.ts` is now down to **2350 LoC** (−138 from the original 2488).

- **CLI: commands.ts refactoring round 3 — full /mcp subcommand extraction; +2207 tests total.**
  Decomposed the entire `/mcp` case (the last big monolith in `commands.ts`,
  originally ~200 lines) by extracting 9 helpers into
  `renderer/commands/helpers.ts` (now 514 LoC, 146 tests):
  - `parsePromptArgs` — the `key=value` token parser from `/mcp prompt`. 8 tests.
  - `pluralTools` / `groupToolsByServer` — shared pluraliser and tool-by-server
    grouper used across `/mcp`, `/mcp reload`, and install reports. 7 tests.
  - `formatMcpServerList` — the default `/mcp` server/tool listing (with
    empty-state and failed-servers sections). 5 tests.
  - `formatMcpReloadReport` — the `/mcp reload` summary. 4 tests.
  - `formatMcpResourcesList` — the `/mcp resources` listing. 3 tests.
  - `formatMcpResourceRead` — the `/mcp read` content renderer (text fences,
    json/markdown detection, blob notes). 6 tests.
  - `formatMcpPromptsList` — the `/mcp prompts` listing with arg annotations. 4 tests.
  - `formatMcpPromptResult` — the `/mcp prompt` materialised-output renderer. 4 tests.
  All eight `/mcp` subcommand branches now delegate to these helpers,
  shrinking each by 5–34 lines. `commands.ts` is down to **2388 LoC**
  (−100 from the original 2488).

- **CLI: commands.ts refactoring round 2 — stats, copy, apply extraction; +2166 tests total.**
  Continued decomposing `commands.ts` by extracting three more groups of
  pure helpers into `renderer/commands/helpers.ts` (now 346 LoC, 105 tests):
  - `formatStatsReport` + `formatModelCost` — the full `/stats` Markdown
    report (per-model breakdown, totals, prompt-cache summary, pricing
    table). Token formatter is injected so the module stays pure. 15 tests.
  - `formatProfileList` / `formatMemoryList` — list renderers for
    `/profile list` and `/memory list`. 8 tests.
  - `extractCodeBlocks` / `resolveBlockIndex` — the code-block extractor
    and 1-based index validator from `/copy`. 14 tests.
  - `extractFileChanges` / `formatApplyDiffLine` / `shortPathForDisplay` —
    the fence/comment-pattern file-change extractor and diff-line
    formatter from `/apply`. 21 tests.
  The `/stats`, `/copy`, and `/apply` cases now delegate to these helpers,
  shrinking each by 40 / 5 / 22 lines respectively.

- **CLI: commands.ts refactoring — extracted helpers module, 2 bugs fixed, +2082 tests total.**
  Decomposed `commands.ts` (2488 → **2448 LoC**, −40) by extracting pure
  helpers from the giant switch/case into a new
  `renderer/commands/helpers.ts` module (140 LoC, 49 tests):
  - `buildSearchSnippets` — the asymmetric 30/50-char window snippet
    extractor from `/search` (kept separate from `utils/search.ts`’s
    50/50 because the inline panel is narrower). 10 tests.
  - `parseKeepRecent` — the `/compact <n>` arg parser.
    **Fixed a real bug**: the old `parseInt(arg) || fallback` treated `0`
    as falsy and returned the default (4) instead of clamping to 2.
    Switched to `Number.isNaN` check. 7 tests.
  - `joinSessionName` — the hyphen-joiner from `/rename`. 6 tests.
  - `parseTaskAddArgs` — the `--bug` / `--feature` / `--desc` flag parser
    from `/tasks add`. 13 tests.
  - `formatTaskList` — the Markdown list renderer from `/tasks`. 13 tests.
  The `commands.ts` cases now delegate to these helpers; the parser and
  renderer have direct coverage for edge cases (empty args, flag
  ordering, type overrides, null descriptions).

- **CLI: App.ts refactoring round 3 — progress bar, paste detection, notification truncation extracted; 1 bug fixed.**
  Continued decomposing `App.ts` (2622 → **2613 LoC**, −9 more) by pulling
  three more pure concerns into `renderer/layout.ts`:
  - `agentProgressBar` — the gradient ░▒▓█ bar from
    `renderInlineAgentProgress`. **Fixed a real bug**: when `maxIterations`
    was 0, the old code divided by zero (yielding Infinity) and rendered a
    *full* bar instead of an empty one. Added a `maxIterations > 0` guard.
    6 new tests, including the zero-budget edge case.
  - `truncateNotification` — the ellipsis truncation from
    `renderStatusBar`. 7 new tests.
  - `shouldShowPasteDialog` / `buildPasteInfo` — the paste-size threshold
    check and preview struct builder extracted from `handlePaste`.
    14 new tests covering the exact 100-char boundary, the `>3` lines rule,
    and the 200-char preview truncation.
  The layout module is now **123 tests** strong and has uncovered one bug.

- **CLI: App.ts refactoring round 2 — input display + scroll window extracted, +2006 tests total.**
  Continued decomposing `App.ts` (2662 → **2632 LoC**, −30 more) by pulling
  two more pure concerns into `renderer/layout.ts`:
  - `computeInputDisplay` / `inputPromptSymbol` / `inputViewport` — the
    input-row geometry: prompt-symbol scaling for multi-line content,
    horizontal viewport scrolling for long lines (cursor anchored at 70%
    of the available width), placeholder selection. 21 new tests.
  - `scrollWindow` — the visible-window math from `getVisibleMessages`
    (maxScroll clamping, startIndex/endIndex derivation). 7 new tests.
  `renderInput` and `getVisibleMessages` now delegate to these helpers;
  the layout module is up to **96 tests** covering every extracted helper.

- **CLI: App.ts refactoring — extracted pure layout/input modules, +1978 tests total.**
  Decomposed `App.ts` (2727 → **2662 LoC**, −65) by pulling three previously
  inlined, untestable concerns into pure, unit-tested modules:

  - **New module `renderer/layout.ts`** (190 LoC, 68 tests) — the layout math
    that was buried inside `renderChat`, `scrollToMessage`, `renderStatusBar`,
    and `handleChatKey`:
    - `bottomPanelHeight(snapshot)` — the 15-branch if/else that reserves
      space for whichever inline panel is open (paste / agent / permission /
      session picker / confirm / status / help / search / export / logout /
      login / menu / settings / autocomplete), with caps and priority.
    - `chatLayout(height, panel)` — derives the y-coordinates for the
      messages / separator / input / status rows.
    - `messageLineCount`, `messageOffsets`, `scrollOffsetForTarget` — the
      word-wrap line-counting and scroll-centring logic that used to live in
      `scrollToMessage`.
    - `formatTokenCount` — the "1.2K tok" compaction.
    - `statusBarRightHint` — context-sensitive right-edge hint (idle /
      streaming / "new messages below" badge).
    - `activePanel(state)` — the focus-precedence decision the keystroke
      handler walked as a 13-step if/else chain on every keypress.
  - **New module `renderer/inputParsing.ts`** (14 tests) —
    `parseCommandInput` extracts the `/command arg arg` parser from
    `handleCommand`, with whitespace collapsing and case normalisation.

  `App.ts` now delegates to these modules via small snapshot objects; the
  big methods shrank by 65 lines and their core logic is now covered by
  82 dedicated tests instead of being unreachable from the test suite.

- **CLI: deeper coverage round 5 — 5 more test files, +50 tests.**
  Closed the remaining small-module gaps:

  - **`utils/search.test.ts`** (15 tests) — `searchMessages`:
    case-insensitive match (both directions), messageIndex tracking,
    one-result-per-message, 50-char context window, leading/trailing
    ellipsis boundary, original-case preservation, multi-word terms,
    regex-char-as-literal safety.
  - **`utils/commandIndex.test.ts`** (8 tests) — `COMMAND_INDEX`
    structural invariants (non-empty, no dupes, slash-prefixed) and
    `formatCommandIndex` Markdown rendering (bullet list, backtick
    wrapping, em-dash separator, one-bullet-per-command).
  - **`utils/taskContext.test.ts`** (11 tests) — `getTaskContextPrompt`
    empty-state, task title/description/project/badge rendering,
    missing-field fallbacks, multi-task bullet list, header + footer.
  - **`utils/ollamaCatalog.test.ts`** (10 tests) — `OLLAMA_CODING_MODELS`
    catalog invariants (fields populated, pull-tag format, no dupes,
    size variety) and `catalogAgentHint` (7B threshold, consistency
    with the catalog).
  - **`renderer/components/uiConstants.test.ts`** (6 tests) —
    `PRIMARY_COLOR` ANSI escape, `SPINNER_FRAMES` (8 distinct single
    chars), `LOGO_LINES` / `LOGO_HEIGHT` consistency.

- **CLI: deeper coverage round 4 — 6 more test files, +83 tests, 1 duplikat helpera istaknut.**
  - **`renderer/main.test.ts`** (10 tests) — `deriveSessionName` (whitespace
    collapse, 5-word cap, 48-char truncation with ellipsis).
  - **`utils/export.test.ts`** (25 tests) — Markdown / JSON / plain-text
    exporters: header structure, role labels, message preservation,
    session name defaulting, message-count field, ISO timestamp,
    format dispatch + unknown-format error, empty-list safety.
  - **`renderer/components/Box.test.ts`** (20 tests) — `boxChars`
    completeness, `createBox` (line count, y-placement, corner chars per
    style, middle-row pattern, x-padding, title embed/alignment/
    truncation/narrow-box suppression), `centerBox` (centring, floor,
    negative when overflow).
  - **`renderer/components/Search.test.ts`** (7 tests) — `handleSearchKey`
    (escape/close, up/down clamping, enter-selects-messageIndex,
    empty-results guard, ignore-unknown, position vs index).
  - **`renderer/components/Intro.test.ts`** (12 tests) — `GLITCH_CHARS`,
    `generateNoiseLine` (length, space preservation, glitch membership),
    `getDecryptedLine` (length, space preservation, full reveal at
    progress > 0.95, probabilistic reveal at 0, empty + long input).
  - **`renderer/components/Logout.test.ts`** (9 tests) — `handleLogoutKey`
    (escape close, up/down navigation capped at providers + all + cancel,
    enter on provider / "all" / "cancel" slot, no-callback safety,
    unknown-key ignore, empty-providers cap).
  - Also surfaced a **duplicate `truncatePath` helper** (identical
    implementation in `Permission.ts` and `Status.ts`) — exported both for
    testability; a future refactor should consolidate into a shared util.

- **CLI: deeper coverage round 3 — 4 more test files, +79 tests.**
  Continued closing the test gap:

  - **`utils/terminal.test.ts`** (31 tests) — terminal control helpers:
    `supportsSynchronizedOutput` (env-driven detection of ghostty /
    iterm / kitty / wezterm / vscode / alacritty + xterm/256color
    fallback), `hideCursor`/`showCursor` escape sequences, `clearLinesAbove`
    multi-line clear-and-restore, `moveCursor` (up/down), `getTerminalSize`
    fallback, and `createSyncWriter` (sync-frame wrapping, idempotent
    startSync, unsupported-terminal pass-through).
  - **`utils/skillBundles.test.ts`** (32 tests) — the skill-bundle engine:
    `parseFrontmatter` (BOM/CRLF normalisation, inline + block lists,
    quote stripping, kebab-case keys, body preservation, no-frontmatter
    fallback), `stripQuotes`, `asStringArray`, `formatBundlesForSysprompt`
    (per-line 200-char cap, 3-trigger hint, total 4000-char budget with
    "omitted" note), `formatBundleList` (project/global grouping, version
    badge, empty hint).
  - **`utils/skillBundlesCloud.test.ts`** (14 tests) — `serialiseSkillMd`
    (YAML frontmatter round-trip for all optional fields and list
    sections), `readRawSkillMd` (missing-file null), `uninstallLocalBundle`
    (delete + idempotent second call).
  - **`renderer/components/Permission.test.ts`** (9 tests) —
    `getPermissionOptions`, `truncatePath` (basename fallback, .../ prefix,
    boundary behaviour).
  - **`renderer/components/SelectScreen.test.ts`** (12 tests) —
    `handleSelectKey` dispatch for all navigation keys, mutation-free
    state, and the defensive empty-list case.

- **CLI: deeper coverage round 2 — 4 more test files, +117 tests, 1 crash bug fixed.**
  Continued closing the test gap on large untested modules:

  - **`utils/codeepCloud.test.ts`** (23 tests) — `generateProjectId`
    (deterministic sha256-16, trailing-slash + case normalisation),
    `_readFileBundleForTest` / `_writeFileBundleForTest` (the
    personality/command bundle sync): case-folding of filenames,
    name-regex validation, 64-char name cap, 64 KB size cap (boundary
    included), additive-merge (no clobber of local edits), directory
    auto-creation, empty/invalid-body skip.
  - **`renderer/Input.test.ts`** (35 tests) — `LineEditor`, the
    readline-style input editor: cursor movement, word-boundary
    navigation (`wordLeft`/`wordRight` over spaces, path separators and
    dots), `deleteWordBackward` (path-aware), `deleteToEnd`, history
    navigation (up/down walk, draft restoration, empty-entry skip,
    100-entry cap), and `handleKey` dispatch (backspace/delete/left/
    right/home/end/ctrl-left/ctrl-right/alt+b/alt+f, regular char
    insert, ctrl-suppression).
  - **`renderer/Screen.test.ts`** (16 tests) — the terminal screen
    buffer: out-of-bounds rejection, newline-truncation in `write`,
    `writeLine` overwrite, `writeWrapped` line counting, `horizontalLine`,
    cursor API, and render/fullRender safety.
  - **`renderer/agentExecution.test.ts`** (43 tests) — `getActionType`
    (tool-name → action classification) and `isDangerousTool` (name +
    command heuristics). **Found and fixed a real crash bug**: when the
    LLM returned `parameters.command` as a number (`123`) instead of a
    string, `isDangerousTool` threw `TypeError: command.toLowerCase is
    not a function` — taking the whole agent loop down with it. The fix
    guards with `typeof rawCommand === 'string'`.

- **CLI: deep test coverage — 6 new test files, +126 tests.**
  Added tests for six previously-untested modules across the CLI:

  - **`config/index.test.ts`** (26 tests) — project detection (`isProjectDirectory`,
    `hasStandardProjectMarkers`, `initializeAsProject`, `isManuallyInitializedProject`):
    all 9 standard markers, the `.codeep/project.json` manual marker,
    idempotent re-initialisation, non-writable-path failure, and the
    `isProjectDirectory` precedence (manual marker wins over standard markers).
  - **`utils/taskPlanner.test.ts`** (19 tests) — the dependency-aware task
    scheduler (`canStartTask`, `getNextTask`, `formatTaskPlan`): blocked /
    unblocked dependency chains, failed-dependency handling, multi-level
    chains, in-progress skip, and the status-icon / dependency rendering.
  - **`utils/logger.test.ts`** (9 tests) — `formatLogEntry`: level uppercasing,
    JSON-serialised data suffix, falsy-data suppression (0/false/''),
    multi-line messages, trailing newline.
  - **`utils/interactive.test.ts`** (28 tests) — the prompt-clarification
    flow (`analyzeForClarification`, `formatQuestions`, `parseAnswers`,
    `enhancePromptWithAnswers`): all ambiguity triggers (auth, database,
    api, deploy, test, styling, state-management, refactor, form),
    letter-answer parsing (`1a`/`1b`), option-name matching, and the
    "proceed" escape hatch. **Documents a real false-positive bug** in
    `checkForDetails` (substring match: "authentication" contains "auth"
    from the "Basic auth" option label).
  - **`utils/mcpMarketplace.test.ts`** (14 tests) — `findMarketplaceEntry`,
    `formatMarketplaceList`, `formatMarketplaceEntry`: case-insensitive
    lookup, the Markdown table rendering, one-row-per-entry invariant,
    arg-hint / env-note / docs-link sections.
  - **`renderer/handlers.test.ts`** (30 tests) — the inline modal key
    handlers (`handleInlineStatusKey`, `handleInlineHelpKey`,
    `handleInlinePermissionKey`, `handleInlineSessionPickerKey`,
    `handleInlineConfirmKey`): close-on-escape, cursor clamping, scroll
    step sizes, the yes/no/extra cycle, delete-mode toggling, and
    empty-list cleanup.

- **CLI: `App.ts` + `commands.ts` decomposition — +61 tests, 2 more helpers extracted.**
  Continued the `App.ts` / `commands.ts` cleanup:

  - **`components/Autocomplete.ts`** — `filterCommands(value, commands)`,
    the `/`-command prefix matcher. Rules: only triggers on input
    starting with `/` and containing no space, case-insensitive prefix
    match, 8-item cap. 10 tests cover the accept/reject paths, the cap,
    and the empty-query special case.
  - **`ollamaHint.ts`** — `ollamaModelHint(modelId)`, the parameter-
    count hint (`✓ agent mode` / `⚠ chat only (< 7B)`) shown beside
    Ollama models. 20 tests cover the size-threshold boundary (7B),
    namespaced ids (`qwen3:14b`), hyphenated ids (`mistral-7b-instruct`),
    and the no-size-detected fallback.
  - **`utils/toolParsing.test.ts`** (31 tests) — the LLM tool-call
    parser had **no test coverage** despite being critical path (it's
    how the agent extracts `read_file` / `write_file` / `execute_command`
    calls from model output). Added test seams (`_forTest` exports) for
    the three file-private helpers (`extractPartialToolParams`,
    `tryExtractParams`, `tryParseToolCall`) and covered: name
    normalisation (camelCase → snake_case), OpenAI / Anthropic / text
    response formats, the truncation-recovery path (partial JSON →
    recovered params), required-field validation (write_file missing
    path, edit_file missing old_text/new_text), and the trailing-comma
    tolerance in `tryParseToolCall`.

- **VS Code: `extension.ts` decomposed — 654 → 627 LoC, +50 tests (81 → 131).**
  `extension.ts` (the activation entry point) had no test coverage and
  kept its status-bar presentation rules and input-box validators inline.
  Two pure-function modules extracted:

  - **`statusBarRenderer.ts`** — `renderStatusBar(state)` returns the
    text / tooltip / command / background-colour per connection state
    (connecting / connected / reconnecting / disconnected / failed).
    The `activate()` body now has a 6-line `applyStatusBar` wrapper that
    applies those fields to the live `StatusBarItem`. 17 tests cover each
    state's icon, label, click command, tooltip content (model name in
    connected, attempt counter in reconnecting), and background tint
    (warning vs. error).
  - **`validators.ts`** — `validateMcpServerName`, `validateSkillBundleName`,
    `validateApiKey`, `validateModelId`, `validateRequired`. Five regex /
    length rules that were inline as `InputBox.validateInput` lambdas,
    now reusable and unit-tested. 33 tests cover accept paths, reject
    paths, boundary lengths, leading-character rules, whitespace
    trimming, and the embedded-whitespace API-key check.

- **Web: dashboard formatting helpers de-duplicated across 8 files + 24 tests.**
  Six pure helpers (`COLORS`, `colorFor`, `maskKey`, `timeAgo`, `fmt`,
  `fmtCost`, `fmtTokens`) were copy-pasted — sometimes with subtly
  different bodies — across eight dashboard pages and components:

  | File | Had |
  |------|-----|
  | `app/dashboard/page.tsx` | all six |
  | `app/dashboard/KeysSection.tsx` | `timeAgo` |
  | `app/dashboard/ProjectRow.tsx` | `timeAgo` |
  | `app/dashboard/CliConnectionSection.tsx` | `timeAgo` |
  | `app/dashboard/projects/[name]/page.tsx` | `timeAgo`, `fmtCost`, `fmtTokens` |
  | `app/dashboard/sessions/page.tsx` | `timeAgo` |
  | `app/dashboard/sessions/[id]/page.tsx` | `fmtTokens` |
  | `app/dashboard/reviews/page.tsx` | `timeAgo`, `fmt` |
  | `app/dashboard/reviews/CiTokensSection.tsx` | `timeAgo` |

  Consolidated into `src/lib/format.ts` (78 LoC, single source of truth),
  with `fmtCost`'s `Number(n) || 0` NaN-guard propagated everywhere (the
  project-page copy lacked it). All eight call sites now import from
  `@/lib/format`.

  New `src/lib/format.test.ts` (24 tests) pins the rules — palette
  wrapping, key masking, `timeAgo` tier boundaries (mocked clock),
  compact number/cost/token formats including the adaptive cost
  precision that sub-cent cached-token bills depend on.

- **CLI: `App.ts` decomposed — 2860 → 2732 LoC, +22 tests, 3 constants de-duplicated.**
  `App.ts` (the terminal renderer's main file) had drifted back to
  2860 LoC after the earlier `MessageFormatter` extraction. Three more
  pure-function / constant clusters extracted into `components/`:

  - **`uiConstants.ts`** — `PRIMARY_COLOR`, `SPINNER_FRAMES`,
    `LOGO_LINES`, `LOGO_HEIGHT`. **De-duplication win:** `PRIMARY_COLOR`
    was redeclared in `Status.ts` and `Intro.ts`, and `LOGO_LINES` was
    copy-pasted into `Intro.ts` (as `LOGO`). Both now import from the
    single source, so the palette / logo can't drift between files.
  - **`ActionFormatting.ts`** — `getActionColor`, `formatActionTarget`,
    `getActionLabel` (the agent-progress-panel colour/label/path
    helpers). Pure functions, now unit-tested (11 tests).
  - **`WelcomeFormatter.ts`** — `formatWelcomeMessage` (the welcome-
    banner DSL renderer: version header, Project/Access/Mode labels,
    ⚠ warnings, /help hints). Pure function, now unit-tested (11 tests).

  Writing the `ActionFormatting` tests surfaced a real truncation bug
  in `formatActionTarget`: when a 3+ segment path was already shortened
  to `.../parent/file` and still exceeded `maxLen`, the function
  prepended *another* `...` and sliced from the end — producing
  `.../b/c` → `../b/c` (dropping a dot) instead of a clean left-trim.
  Now slices the short form directly so the file extension always
  survives.

- **Mac App: unit-test coverage expanded (+64 tests, 114 → 178) + 3 parser bugs fixed.**
  Four new test files cover the pure parsers and helpers behind the
  `MessageContent/` views (the ones reinstated when the split was fixed
  in Cycle #29):

  - **`MarkdownTableParserTests.swift`** (13 tests) — GFM table splitter:
    header + delimiter detection, alignment colons, pipe-less tables,
    row padding, prose-before/after, single-dash delimiters.
  - **`MarkdownBlocksTests.swift`** (19 tests) — block-level markdown:
    paragraphs, ATX headings (levels 1–6 + 7-hash fallback), bullet /
    numbered / task lists (with `[ ]`/`[x]`/`[X]` markers), blockquotes,
    horizontal rules, mixed content.
  - **`ParseEditDiffTests.swift`** (8 tests) — `parseEditDiff`: the
    edit-file tool-output parser. Nil for non-edit output, prefix-only
    guard, mixed added/removed/context ordering, leading-blank skip.
  - **`CodeHighlightingTests.swift`** (13 tests) — the SwiftUI bridge
    from `SyntaxHighlighter` tokens to `Color`s. Pins the colour per
    kind and verifies `attributed(_:)` round-trips source verbatim.
  - **`SegmentsTests.swift`** (11 tests) — `segments(from:)`: the
    fenced-code-block splitter driving `MessageContentView`. Covers
    language tags, unclosed fences (streaming), inline-backtick
    non-detection, tables-inside-prose promotion.

  Writing the tests surfaced three real bugs in the parsers we'd
  reinstated from memory in Cycle #29, now fixed:

  1. **`MarkdownBlocks.parseTaskItem`** read the checkbox marker at the
     wrong string index (off-by-one) — `- [ ]` and `- [x]` were never
     recognized and fell through to `parseBullet`, so task items
     rendered as plain bullets with the `[ ]`/`[x]` visible in the
     text. Index arithmetic corrected.
  2. **`MarkdownTableParser.isDelimiter`** required 3+ dashes per
     delimiter cell. GFM/CommonMark only require one dash, so valid
     tables with short delimiters (`|-|-|`, `|:--|:-:|`) were rejected
     and rendered as prose. Regex relaxed to `:?-+:?`.
  3. **`MarkdownTableParser.flushBuffer`** didn't trim trailing blank
     lines, so an empty string or a table followed by a blank produced
     a spurious empty `.prose` chunk. Now trims trailing blanks before
     emitting.

- **Mac App: `ChatView.swift` decomposed — 2554 → 1075 LoC (−58%).**
  The 2.5k-line `ChatView.swift` was the second-largest Swift file in the
  project (after `AppState.swift`). It bundled the main chat surface,
  the private `ChatDetailView` helper, and **eight** independent sheet /
  popover / banner sub-views behind a single file. The sub-views had no
  shared state with the detail view beyond what they already received as
  parameters or read from `@Environment(AppState.self)`, so they were
  pure extraction candidates.

  Split into eight focused files under `Views/`, each carrying a header
  comment documenting its origin:

  | File | LoC | Contents |
  |------|-----|----------|
  | `ConfirmationSheet.swift` | 259 | tool-approval modal (Run/Skip/Cancel) |
  | `TasksSheet.swift` | 285 | codeep.dev tasks panel + `TaskRow` |
  | `UsageStatsView.swift` | 193 | token/cost popover + `ModelCostRow` |
  | `ProjectContextSheet.swift` | 243 | `.codeep/` context viewer + `ProjectNotesSheet` |
  | `InsightsView.swift` | 224 | codeep.dev insights panel |
  | `CheckpointsSheet.swift` | 126 | checkpoint history + rewind UI |
  | `UserPromptsEditor.swift` | 138 | "My Prompts" CRUD editor |
  | `ErrorBanner.swift` | 83 | error banner |

  What's left in `ChatView.swift` (1075 LoC): the top-level `ChatView`
  (NavigationSplitView shell + sheet wiring) and `ChatDetailView` (the
  actual message list + composer + toolbar). These two are tightly
  coupled and share a lot of state — further splitting would just
  shuffle parameters around.

  `private struct` → `struct` (module-internal) on every moved type so
  it stays visible to `ChatView.swift` across files; `private extension`
  companions moved with their owner.

- **VS Code Extension: unit-test coverage expanded (+32 tests, 49 → 81).**
  The VS Code extension had 4 test files covering 49 tests, all on the
  vscode-free modules (`acpClient`, `mcpConfigFile`, `diffPreview`,
  `webview/markdown`). `chatPanel.ts` (1008 LoC) — the largest source
  file — had zero tests; same for `codeActions.ts`.

  Three new test files + one expanded one close that gap by testing the
  pure functions those modules already contained, exposed for tests via
  `_…ForTest` named exports (same pattern as `diffPreview.test.ts`):

  - **`chatPanel.test.ts`** (6 tests) — `friendlyError`, the user-facing
    message formatter for CLI failure modes (timeouts, crashes, missing
    binary). Covers each known failure string + passthrough for unknown.
  - **`codeActions.test.ts`** (12 tests) — `fence` (code-fence builder)
    and `buildPrompt` (lightbulb prompt templates for explain / improve /
    tests / docs / fix). Verifies each action kind produces the right
    instruction and embeds the fenced block; fix-without-diagnostics
    omits the problems section.
  - **`webview/markdown.test.ts`** (+14 tests) — `escapeHtml` and
    `inline`, the two security-sensitive internal helpers behind
    `renderMarkdown`. Adds direct coverage for HTML-entity escaping
    (including the `"` href-breakout regression) and the URL-scheme
    allowlist (`http(s)`, `mailto:`, `vscode:` pass; `javascript:`,
    `data:` are stripped to label-only) independently of the
    full-pipeline tests.

  Mocking: `chatPanel.test.ts` and `codeActions.test.ts` use
  `vi.mock('vscode', …)` with a minimal stub (same approach the existing
  `diffPreview.test.ts` pioneered) so the modules load under Node
  without the Electron extension host.

- **Mac App: `AppState+MCP.swift` extracted + MessageContent build fix.**
  The MCP (Model Context Protocol) server lifecycle — `reloadMCPServers`,
  `trustPendingMCP`, `dismissPendingMCP`, `revokeMCPTrust`,
  `handleMCPToolsChanged`, `addCatalogServer`, `makeMCPSampler`,
  `reattachToolsToAllConversations` — moved out of the 2.8k-line
  `AppState.swift` into a dedicated `AppState+MCP.swift` extension (170 LoC),
  following the same pattern as the existing `+Cloud` / `+Git` / `+Permissions`
  / `+RecentProjects` splits.

  The MCP-related stored properties (`mcpManager`, `mcpTools`,
  `mcpResults`, `isReloadingMCP`, `didWireMCPToolsHandler`,
  `trustedMCPProjectPaths`, `persistTrustedMCPProjects`) were widened
  from `private` / `private(set)` to `internal` / `internal(set)` so the
  cross-file extension can reach them — Swift's `private` is file-scoped.
  Each carries a comment explaining why.

  Also fixed a build regression left over from the Ciklus #29
  `MessageBubble` decomposition: `MarkdownTableParser` and `MarkdownBlocks`
  were referenced by the extracted sub-views (`MessageContentView`,
  `ProseView`, `MarkdownTableView`) but never defined — the parsers had
  been dropped during the split. Added them as standalone files
  (`MarkdownTableParser.swift` 115 LoC, `MarkdownBlocks.swift` 190 LoC)
  and refactored the two `ForEach { switch … }` blocks in
  `MessageContentView` and `ProseView` into dedicated `@ViewBuilder`
  helper functions to satisfy Swift's result-builder type inference
  (the inline switch was producing the misleading
  `AccessibilityRotorContent` conformance error).

  Why: `AppState.swift` was the largest Swift file in the project.
  Pulling MCP out cuts it to 2684 LoC (-4.5%) and groups every
  MCP-related entry-point under one navigable file. The parser fix
  was blocking the build outright — Xcode was failing on
  `MessageContentView` before any of the new MCP extension could compile.

- **Mac App: `MessageBubble.swift` decomposed into focused sub-components.**
  The 924-line view was a God Object holding the bubble shell, the markdown
  segment dispatcher + parser, code-block rendering + syntax highlighting,
  prose/list/heading/quote rendering, GFM table rendering, and the three
  tool-execution card views (`ToolCallCard`, `ToolResultCard`, `DiffBody`)
  plus their diff parser. Split into:

  - `Views/MessageBubble.swift` (315 LoC) — the bubble shell: role icon,
    content switch, hover-revealed action row, inline edit mode.
  - `Views/MessageContent/MessageContentView.swift` — prose/code/table
    dispatcher + the fenced-code parser.
  - `Views/MessageContent/CodeBlockView.swift` — code panel + the shared
    `CodeHighlighting` palette.
  - `Views/MessageContent/ProseView.swift` — block + inline markdown.
  - `Views/MessageContent/MarkdownTableView.swift` — GFM table grid.
  - `Views/MessageContent/ToolCards.swift` — `ToolCallCard`,
    `ToolResultCard`, `EditDiff`/`DiffLine`/`DiffBody`, `parseEditDiff`.

  Pure relocation — no behaviour change. The `private` types became
  `internal` so the bubble (and the existing `QuickAgentView` /
  `ChatView` callers) can still reach them. Xcode 16 file-system-
  synchronized groups pick up the new folder automatically, so no
  `.pbxproj` edit was needed. The iOS target keeps its own copy for
  now (it has UIKit-specific rendering); the same split can be applied
  there as a follow-up.

  Why: the monolith was the largest Swift file in the project and the
  one most likely to grow further (tool-card variants, snapshot tests).
  Smaller files mean smaller review diffs, Xcode Previews that target
  one piece at a time, and a natural seam for the snapshot-test suite
  that's still missing.

- **README: replaced the stale "Upgrading from 1.x to 2.0" section.**
  The top-of-README upgrade note still described the 2.0.0 breaking
  changes as if they were the latest migration, 14 minor releases later.
  Replaced with a short "Upgrading" paragraph that points at CHANGELOG
  for per-release breaking changes and mentions 2.0.0 only as the last
  breaking bump. The old details (MCP `clientInfo` version, optional
  `McpServer` shape) remain in the 2.0.0 changelog entry.

- **Native keychain backend swapped from `keytar` to `@napi-rs/keyring`.**
  `src/utils/keychain.ts` now loads `@napi-rs/keyring` (a Rust binary
  with prebuilt per-platform artifacts shipped as optionalDependencies)
  instead of the deprecated `keytar` addon. The public `SecureStorage`
  surface is unchanged — only the internal adapter was rewritten to
  bridge the new sync `Entry` API to the async methods the rest of the
  code expects.

  Why: `keytar` pulls `prebuild-install`, which frequently fails to
  fetch or compile on new macOS releases and ARM Linux, breaking
  `npm install` outright for affected users. `@napi-rs/keyring` has no
  build step and installs a precompiled binary for the target platform
  automatically, so installs are reliable across macOS / Linux / Windows
  / FreeBSD on both x64 and arm64.

- **Docs:** `/docs/rules` and `/docs/mcp` rewritten to list the new
  sources and the full precedence chains. README updated in lockstep.
  The old docs claimed both Codeep-native rules files were loaded and
  concatenated — that was never true (first non-empty file wins), so
  the rewrite also fixes that inaccuracy.

## [2.14.0] — 2026-07-01

> Claude Sonnet 5 replaces Sonnet 4.6 in the Anthropic picker (1M context, the full low→max reasoning-effort range), plus correctness fixes from a full-project audit: the ACP edit-approval diff, per-session naming, Grok effort gating, OpenAI-protocol cache accounting, and a `/copy` edge case.

### Added

- **Claude Sonnet 5** (`claude-sonnet-5`) replaces Claude Sonnet 4.6 in the
  Anthropic model list (and the OpenRouter seed). Same $3/$15 pricing and 1M
  context window; graded `/thinking` effort (`low`–`max`). Sonnet 5 rejects
  *non-default* sampling params, so a custom `/temperature` is now omitted for
  it (it would otherwise 400) — matching the Fable 5 / Opus 4.7+ handling.
- **Claude Fable 5** (`claude-fable-5`) is back in the Anthropic model picker
  (and the OpenRouter seed) now that it's available again — Anthropic's most
  capable model, for the hardest reasoning and long-horizon agentic work. 1M
  context, full `low`–`max` `/thinking` effort, $10/$50 pricing in `/cost`. The
  sampling-param and effort handling were already wired up, so this just re-lists
  it in the picker.

### Fixed

- **ACP edit approvals showed no diff.** The permission dialog shown to Zed /
  VS Code branched on `old_string`/`new_string`, but the `edit_file` tool emits
  `old_text`/`new_text` — so in Manual mode you approved an edit seeing only the
  file path, not the change. Now reads the real parameter names.
- **`/new` reported the new session under the previous session's name.** The
  derived display name wasn't cleared on `/new`, so `syncSession`/`reportStats`
  attributed the fresh, unrelated session to the old name on the dashboard.
- **`reasoning_effort` sent to non-reasoning Grok coders.** `grok-build` (the
  default) and `grok-code-fast` are coders, not reasoning models — the param
  400s, and a 400 there silently dropped the turn into the weaker text-tool
  fallback. They're now excluded from the effort gate.
- **OpenAI-protocol cache tokens over-billed in `/cost`.** `extractOpenAIUsage`
  ignored `prompt_tokens_details.cached_tokens`, so DeepSeek/OpenAI cache hits
  were estimated at the full input rate instead of the ~0.1× cache-read rate.
- **`/copy <non-number>`** (e.g. `/copy abc`) reported a bogus success and
  cleared the clipboard instead of showing "Invalid block number"; now guarded.
- **Streamed agent turns recorded zero tokens on most non-OpenAI providers.**
  `stream_options.include_usage` was only requested for the literal `openai`
  provider, so DeepSeek/Kimi/Grok/Qwen/GLM/… streamed with no usage block and
  the whole turn logged 0 tokens / $0.00 in `/cost` and the dashboard. Now
  requested for every OpenAI-compatible provider (as the plain-chat path
  already does).
- **An agent run (or ACP prompt) wiped the session's running `/cost` total.**
  Token tracking was destructively reset at the start of each run to compute
  the cloud-telemetry delta, so the status bar and `/cost` lost all prior
  session usage (and in the ACP server, `/cost` after a 2nd prompt showed only
  the last one — or nothing). Now uses a non-destructive marker: cloud stats
  still get only the run's delta while the session-cumulative total survives.
- **Concurrent ACP sessions mixed each other's token usage.** The tracker kept
  one process-wide record buffer, so two sessions on one process (e.g. VS Code
  "New chat" while another turn streams) clobbered and cross-reported totals.
  Each ACP session now accumulates into its own buffer (via AsyncLocalStorage),
  isolating usage while keeping the single-session TUI path unchanged.

## [2.13.2] — 2026-06-30

> Cloud stats: the CLI now reports Anthropic prompt-caching breakdown (cache-creation and cache-read token counts) alongside the existing input/output/cost totals, so the dashboard can show "saved $X with caching" for CLI and VS Code (ACP) sessions.

### Changed

- **Cache token reporting in cloud stats.** `StatsPayload`
  (`src/utils/codeepCloud.ts`) now carries optional
  `cacheCreationTokens` / `cacheReadTokens`. The three `reportStats`
  call sites — `src/renderer/main.ts` (sync and async paths) and
  `src/renderer/agentExecution.ts` — pass through the per-model
  buckets from `getCostBreakdown()`, and `getSessionStats()` exposes
  session-totals via new `totalCacheCreationTokens` /
  `totalCacheReadTokens` fields. The ACP server (`src/acp/server.ts`)
  — the path VS Code uses — was updated in lockstep so both clients
  report the same shape.

  Why: `estimatedCost` already folded cache multipliers into the
  dollar total, but the *raw cache counts* were dropped on the floor,
  so the dashboard couldn't break out "this session read 500k tokens
  from cache." Now it can.

- **`ProviderCostBreakdown` and `SessionTokenStats` extended.** Both
  interfaces gained `cacheCreationTokens` / `cacheReadTokens`
  (required on the breakdown, since every provider reports something
  — 0 for non-caching). `getCostBreakdown()` accumulates them per
  provider/model group; `getSessionStats()` sums across all records.
  Two new tests cover the accumulation paths.

## [2.13.1] — 2026-06-24

> Repo hygiene: dropped dead React-hooks dir, locked the package manager to npm, made `npm run build` rebuild `dist/` from scratch, added a command registry as the single source of truth for autocomplete + `/help` + dispatch validation, lifted ACP test coverage from 0% to ~45% on the testable surface, removed all `as any` casts from the settings screen, upgraded `conf` to v13, fixed the tsconfig so `tsc --noEmit` is now genuinely clean (was silently emitting 445+ errors), patched the high-severity `vite` advisory, switched CI from bun to npm, added `CONTRIBUTING.md` + `SECURITY.md`, extracted the synchronous ACP handlers + pure helpers out of the `startAcpServer()` closure into a testable `serverHandlers.ts` module (89.7% line coverage on the extracted surface; 0 → 25.7% on `server.ts`), migrated `release-binaries.yml` from bun to npm (keeping bun only for the `bun build --compile` binary step), removed the deprecated + vulnerable `pkg` devDependency (0 high/critical advisories remaining), and hardened the build with `noEmitOnError: true`.

### Removed

- **`src/hooks/` deleted.** This directory (`index.ts` + `useAgent.ts`) was a
  leftover from the old Ink-based TUI: it imported `react` (which is **not** in
  `package.json`) and was kept out of `tsc` via an `exclude` in `tsconfig.json`,
  so the project type-checked only because the dead code was hidden. Nobody
  imported it (`grep "from.*hooks/" src/` returned zero hits), and it referenced
  a `runAgent` signature that no longer exists. The `src/hooks/**/*` exclude
  entry is removed from `tsconfig.json` — `tsc --noEmit` is now clean with
  nothing hidden.

### Changed

- **Single package manager: npm.** `bun.lock` is removed and `package-lock.json`
  is now the canonical lockfile (previously both were git-ignored and drifted).
  `.gitignore` no longer ignores `package-lock.json`; other lockfiles
  (`yarn.lock`, `pnpm-lock.yaml`, `bun.lock*`) stay ignored.
- **`/` autocomplete trimmed.** Five rarely-tab-completed utility/legacy
  commands were dropped from the `/` dropdown — `/clear`, `/exit`,
  `/context-save`, `/context-load`, `/context-clear` — to cut clutter. They
  remain fully dispatchable and listed in `/help`. (`/sessions` was kept in
  the dropdown as a primary navigation command.)
- **`npm run build` now wipes `dist/` first** (`rm -rf dist && tsc …`). The
  `bun build --compile` binary step reads from `dist/`, so a stale `dist/`
  (e.g. leftover output from the now-deleted `src/hooks/` dir, or a renamed
  module) could ship outdated JS. A clean rebuild on every build closes that
  hole.
- **`src/acp/**/*.ts` added to the Vitest coverage scope** so the editor-
  integration layer is measured alongside `utils/`, `api/`, and `config/`.
- **`conf` upgraded 12 → 13** (`^13.1.0`). Brings `rootSchema`/`ajvOptions`
  options, a `.delete()` dot-notation typing fix, and updated transitive deps
  (`dot-prop` 8→9, `ajv` patch bumps). Held below v14 pending a separate
  engine/compat review — the v13 bump was all this release needed.
- **`tsconfig.json` now declares `"types": ["node"]`.** Without it, `tsc
  --noEmit` was silently emitting 445+ `TS2591: Cannot find name 'fs'/'path'/
  'process'/…` errors across 86 files — `npm run build` appeared to succeed
  only because the config doesn't set `noEmitOnError`, so the broken JS was
  written to `dist/` alongside the errors. With `types: ["node"]` the type
  check is genuinely clean (0 errors). This was a long-standing latent issue
  masked by the emit-on-error behaviour.
- **`npm audit fix` patched the high-severity `vite` advisory**
  (GHSA-v6wh-96g9-6wx3 / GHSA-fx2h-pf6j-xcff — `launch-editor` UNC path +
  `server.fs.deny` bypass on Windows) by bumping the transitive `vite`
  brought in by `vitest`. One advisory remains: a single **low** in `esbuild`
  (GHSA-g7r4-m6w7-qqqr — dev-server-only arbitrary file read on Windows),
  pulled in transitively by `vitest`/`tsx`, with no fix short of a major bump
  of those dev tools. Removing `pkg` (below) cleared the prior moderate
  advisory, so `npm audit` now reports **0 high/critical** (1 low total).

### Added

- **Command registry — single source of truth for slash-command metadata**
  (`src/renderer/commands/registry.ts`). Previously three places carried the
  same data and drifted: the `COMMAND_DESCRIPTIONS` record in `App.ts` (123
  hand-typed rows driving `/` autocomplete), the `helpCategories` array in
  `components/Help.ts` (hand-typed `/help` rows), and the `case` labels in
  `renderer/commands.ts` + `acp/commands.ts`. Now `App.ts` and `Help.ts` both
  derive from the registry, and two new tests (`registry.test.ts`) enforce the
  invariant at build time: **every top-level `case` label in either dispatcher
  must exist in the registry** — adding a `case 'foo':` without a registry
  entry now fails CI. The registry also exposes `resolveCommand()`,
  `ALL_COMMAND_NAMES`, and `ALL_ALIASES` so the dispatchers themselves can
  move to registry lookups incrementally.
- **ACP layer test coverage.** Two new test files lift the previously
  untested ACP adapter from 0% to meaningful coverage:
  - `src/acp/session.test.ts` (35 tests) covers `buildProjectContext`,
    `toolCallMeta` (every tool → ACP kind mapping), and `buildRawOutput`
    (diff formatting for edits, stdout surfacing for commands, error paths).
    `toolCallMeta` and `buildRawOutput` were promoted from module-private to
    exported specifically so they can be tested in isolation.
  - `src/acp/commands.test.ts` (10 tests) covers `initWorkspace` — the
    filesystem bootstrap that runs on every ACP `session/new`: `.codeep/`
    creation, project initialization, the read+write permission grant, and
    the informed-consent banners for custom slash commands and lifecycle
    hooks. Uses an isolated tmpdir per test (same pattern as
    `checkpoints.test.ts`).
  - Together they catch regressions in the data-shaping surface and the
    onboarding flow without mocking the agent loop, which is exercised
    end-to-end by `toolExecution.test.ts`.
- **Settings screen: all 7 `as any` casts removed.** Previously every
  `config.set`/`config.get` call in `Settings.ts` used `setting.key as any`
  because `SettingItem.key` was typed as `string` rather than `keyof
  ConfigSchema`. Now:
  - `ConfigSchema` is exported from `config/index.ts` so consumers can
    reference its keys.
  - `SettingItem.key` is typed as `keyof ConfigSchema` — a typo'd or unknown
    setting key is now a compile error, not a silent runtime no-op.
  - All writes go through a single typed `writeSetting(setting, value)`
    helper. The unavoidable `as ConfigSchema[K]` cast lives in exactly one
    audited spot instead of seven call sites, and `config.get(setting.key)`
    no longer needs any cast.
  - 13 new tests (`Settings.test.ts`) pin the write path: number editing +
    clamping, select cycling (forward/backward/wrap), escape-abort, and the
    `updateRateLimits()` side effect for the rate-limit settings.
- **`CONTRIBUTING.md` + `SECURITY.md` added.** Previously the repo had
  neither — the README's "Contributing" section was one sentence pointing
  at GitHub issues. The new files cover:
  - `CONTRIBUTING.md`: the npm-based setup, the test/build/type-check loop
    (including "what gets a test" guidance), code style, an architecture
    reading order for new contributors, the provider-integration flow, and
    the release pipeline.
  - `SECURITY.md`: how to report a vulnerability (GitHub Security Advisories
    preferred), what's in/out of scope for an agent that can edit files and
    run shell commands, and a list of the hardening features already in place
    (project permissions, confirmation modes, hook trust gate, keychain
    storage, telemetry opt-out) so contributors don't regress them.
  - The README's "Contributing" section now links to both.
- **CI workflow switched from bun to npm** (`.github/workflows/ci.yml`).
  The workflow used `bun install --frozen-lockfile`, but `bun.lock` was
  removed and `.gitignored` when npm became canonical (#2), so the gate
  would fail on a clean checkout. Now uses `actions/setup-node@v5` with
  Node 20 + `npm ci` + `npx tsc --noEmit` + `npm test`, consistent with
  `CONTRIBUTING.md`. `release-binaries.yml` still uses bun (its
  `bun build --compile` step produces the cross-platform binaries — that's
  tracked as a separate migration, not safe to flip blindly).
- **`server.ts` refactor: extracted handlers + pure helpers to module scope.**
  `startAcpServer()` was a ~1300-line closure whose 12+ request handlers
  (`session/set_mode`, `session/set_config_option`, `session/list`,
  `session/delete`, …) were unreachable by unit tests because they captured
  the live stdio transport. The refactor lifts them into two testable
  surfaces:
  - **`server.ts` module-scope exports** — the pure helpers
    (`formatToolInputForPermission`, `resolveLocalPath`,
    `collectEmbeddedContext`, `providerHasKey`, `buildConfigOptions`,
    `AGENT_MODES`) now carry `export` and are covered by `server.test.ts`.
  - **New `serverHandlers.ts` module** — the four synchronous session
    handlers (`handleSetMode`, `handleSetConfigOption`, `handleSessionList`,
    `handleSessionDelete`) plus a pure `applyConfigOption` helper, each
    taking an explicit `(msg, deps)` pair where `deps = { transport,
    sessions }`. The transport is stubbed in tests via a recorded-call
    array, which is what makes the assertions readable.
  - `startAcpServer()` now constructs one `handlerDeps` object and delegates
    to the extracted functions, keeping the dispatch loop intact.
  - The async handlers (`handleSessionPrompt`, `handleSessionNew`,
    `handleSessionLoad`, `handleSessionResume`, image/vision, agent loop)
    stay in the closure for now — they reach into MCP spawning, the
    keychain, and `runAgentSession`, each of which needs its own extraction
    pass. Tracked as a follow-up.
  - Coverage: `serverHandlers.ts` at **89.7% lines / 87% statements**;
    `server.ts` up from 0% to 25.7%. 56 new tests across `server.test.ts`
    (34) and `serverHandlers.test.ts` (22).
- **`release-binaries.yml` migrated from bun to npm** (build + publish-npm
  jobs). `bun install` → `npm ci`, `bun run` → `npm run`,
  `setup-bun` → `setup-node@v5` (Node 20 build, Node 24 publish). Only the
  `bun build --compile` step keeps bun — it produces the distributed
  standalone binaries and has no npm-side equivalent (the deprecated `pkg`
  was never wired into CI). This makes CI + release consistent with the
  canonical npm toolchain (#8 fixed the same drift in `ci.yml`).
- **Removed deprecated `pkg` devDependency.** `pkg` was unmaintained since
  2023 (archived by Vercel), carried a moderate-severity advisory, and its
  `build:binary` script was never invoked by any workflow — the release
  pipeline uses `bun build --compile` instead. Removed `pkg`, the
  `build:binary` script, and the top-level `"pkg"` config block from
  `package.json`. `npm audit` now reports **0 high/critical** (was 1 high).
  `@yao-pkg/pkg` (the active fork) stays available if we ever need an
  npm-side path to standalone binaries.
- **Added `noEmitOnError: true` to `tsconfig.json`.** Now that `tsc --noEmit`
  is clean (0 errors), this flag hardens the build: `tsc` will refuse to emit
  `dist/` if a type error slips in, so a broken build can no longer be masked
  by a stale `dist/`. Prevents regressions of the kind that #7 fixed (445+
  errors silently emitted for months).
- **Lifted `handleListProviders` + `buildProviderList` into
  `serverHandlers.ts`.** The provider-catalog handler was the simplest
  remaining async-safe handler — pure shape mapping over `PROVIDERS` + a
  single `transport.respond`. Extracted as `buildProviderList()` (pure,
  testable shape) + `handleListProviders(msg, deps)` (thin wrapper). 5 new
  tests pin the shape including `dynamicModels` flagging for open-ended
  providers (OpenRouter, Ollama). `serverHandlers.ts` coverage now at
  **89.7% lines**.

## [2.13.0] — 2026-06-18

> Three new providers — **Kimi** (Moonshot), **Grok** (xAI), and **Qwen** (Alibaba) — covering the major coding models. Kimi and Qwen include their flat-fee coding-plan subscriptions alongside pay-per-use; Grok adds graded `/thinking` effort.

### Added

- **Kimi (Moonshot AI).** `kimi` drives the **Kimi Code** subscription
  (`api.kimi.com/coding`, model alias `kimi-for-coding`); `kimi-api` is
  pay-per-use (`api.moonshot.ai`, default `kimi-k2.7-code`); `kimi-cn` for
  mainland China. Keys: `KIMI_CODE_API_KEY` / `MOONSHOT_API_KEY`.
- **Qwen (Alibaba Model Studio).** `qwen` drives the **Coding Plan**
  subscription (`coding-intl.dashscope…`, `sk-sp-` key); `qwen-api` is
  pay-per-use (DashScope, default `qwen3-coder-plus`); plus `qwen-cn` /
  `qwen-cn-api` and a free **ModelScope** tier (`modelscope`). Keys:
  `BAILIAN_CODING_PLAN_API_KEY` / `DASHSCOPE_API_KEY` / `MODELSCOPE_API_KEY`.
- **Grok (xAI).** `grok` — pay-per-use (`api.x.ai`), default `grok-build-0.1`
  plus `grok-4.3` and the fast/reasoning variants. Key: `XAI_API_KEY`.

### Changed

- **`/thinking` now covers Grok** (`reasoning_effort` — low/medium/high). Kimi
  and the Qwen coder models have no graded knob, so they stay out of the picker.
- **Qwen tool turns are sent non-streamed.** DashScope rejects `tools` with
  `stream:true`, so agent turns that carry tools buffer the reply (handled
  transparently); other providers keep streaming.
- Kimi K2.x code models fix temperature internally — Codeep withholds the
  sampling params so they don't 400.

## [2.12.0] — 2026-06-16

> New `/thinking` (alias `/effort`) reasoning-effort control — `auto · low · medium · high · max`, shown beside the model in the status bar and clamped per provider+model so it never sends a value the API rejects. Plus a Codeep agent identity and iOS-testing MCP servers.

### Added

- **`/thinking` (alias `/effort`) — thinking / reasoning-effort tiers.** A single
  control with five tiers (`auto · low · medium · high · max`) for how hard the
  model reasons. `auto` (default) sends nothing — each model's own default. The
  other tiers are clamped to the nearest level the **active provider+model**
  actually accepts, so an unsupported value is never sent: Anthropic Opus/Sonnet
  → `output_config.effort`, OpenAI GPT‑5.x → `reasoning_effort` (Max→xhigh),
  Google Gemini 3 → low/high, DeepSeek V4 & Z.AI **GLM‑5.2** → high/max,
  OpenRouter → unified `reasoning.effort`. The active tier shows next to the
  model in the status bar; models without a graded knob (Haiku, GLM‑Turbo,
  Ollama, custom) hide it.
- **About‑Codeep persona.** The agent system prompt now states what Codeep is and
  points you at the right slash‑command, backed by a curated command index.
- **MCP marketplace: iOS‑testing servers.** Added **iOS Simulator** and **Mobile
  (iOS + Android)** servers for device/UI automation.

### Changed

- **MCP browser server is now Playwright** (supersedes Puppeteer) — the de‑facto
  browser‑automation MCP.

## [2.11.2] — 2026-06-14

> Trimmed the model pickers (Claude Fable 5 is de-listed — unavailable under the US export ban — and a few older variants drop off), and editor clients (VS Code, Zed) now see API retry/backoff instead of an endless "Thinking…" spinner.

### Changed

- **Model picker cleanup across every provider.** Claude **Fable 5** is removed
  from the Anthropic picker (unavailable under the US export ban; Opus 4.8 stays
  the default). Z.AI drops `glm-5.1` and `glm-5` (keeps `glm-5.2` + `glm-5-turbo`);
  OpenAI drops `gpt-5.4-nano` (keeps 5.5 / 5.4 / 5.4-mini). DeepSeek, Google, and
  MiniMax are unchanged. All ids remain valid if set by hand — they're just no
  longer offered. Context/cost tables updated to match.

### Fixed

- **ACP retry visibility.** When a request hit a transient API error and the
  agent retried with backoff, the ACP path dropped the notice (only the bare
  iteration counter was suppressed, but the retry message went with it) — so
  editor clients showed an indefinite "Thinking…" while the CLI was actually
  retrying. Retry/backoff notices ("API 429 … retrying in 10s (1/3)") and
  context warnings (⚠) are now forwarded as agent thoughts; the plain
  iteration counter stays internal.

## [2.11.1] — 2026-06-14

> Hotfix: the Z.AI default was `glm-5.2[1m]`, but the API rejects that id ("Unknown Model", code 1211) — so a fresh Z.AI session failed on its first request. The default is now plain `glm-5.2` (which works), and the non-working `[1m]` variant is removed from the picker.

### Fixed

- **Z.AI default model `glm-5.2[1m]` returned "Unknown Model".** The 1M-context
  `[1m]` suffix from the devpack docs isn't accepted by the Z.AI chat API
  endpoints Codeep uses, so it 400'd on every request. The default (and
  cold-start default) is now `glm-5.2`, and `glm-5.2[1m]` is dropped from all
  four Z.AI providers' model lists. If your config still points at
  `glm-5.2[1m]`, switch with `/model glm-5.2`.

## [2.11.0] — 2026-06-12

> New default model **GLM-5.2** (1M-context `glm-5.2[1m]`) across every Z.AI provider, plus TUI polish: ↑ recalls history, diffs render green/red, full `/` autocomplete, and `/settings` values now stick.

### Added

- **GLM-5.2 — the new default Z.AI model.** Added across all four Z.AI
  providers (international + China, subscription + pay-per-use): `glm-5.2[1m]`
  (1M context — the `[1m]` suffix selects the million-token window) is now the
  default, with plain `glm-5.2` also offered; GLM-5.1, GLM-5 Turbo, and GLM-5
  stay available. Context-window and cost tables include both new ids. (GLM-5.2
  per-token pricing isn't published yet, so `/cost` mirrors GLM-5.1 for now —
  and on the GLM Coding Plan billing is a flat subscription anyway.) Editor
  clients pick this up automatically over ACP.

### Fixed

- **`/settings` values stick now.** A block of startup "migrations" ran on
  every launch and silently forced user-chosen values back up — `maxTokens`
  below 32768, `agentMaxDuration` below 480 min, API timeout and rate limits —
  so the affected settings were effectively lies. They now run exactly once
  per config (recorded via `migrationVersion`); after that, what you set is
  what you get.
- **`↑` recalls prompt history on an empty input.** The status bar has always
  advertised "↑↓ history", but a scroll handler intercepted the arrows first,
  so history recall was unreachable. Arrows now do history (like every shell);
  scrolling lives on PgUp/PgDn and the mouse wheel.
- **New messages no longer yank you to the bottom.** While you're scrolled up
  reading, incoming messages (every agent action, mid-run) used to reset the
  view to the bottom. The view now stays put and the status bar shows a
  "↓ N new · PgDn" badge until you return.

### Changed

- **Diff blocks render as diffs.** ```diff fences — which the agent emits on
  every edit confirmation — now highlight +added lines green, -removed red,
  and @@hunks cyan. Previously they fell through to JS keyword colors.
- **Every command in `/` autocomplete has a description.** 48 of 123 rows were
  blank (the whole scaffold/git/devops family — /component, /pr, /docker, …)
  and 9 bare single-letter aliases cluttered the list. The dropdown is now
  derived from a single command registry, so a command can't ship without a
  description again; the single-letter shortcuts (`/c`, `/t`, …) still work,
  they're just not listed.
- **~800 lines of dead UI code removed** (an unused parallel chat renderer and
  two unreachable fullscreen screens) — no behavior change, but edits can no
  longer land in the wrong renderer by mistake.
- **ACP `session/new` now returns the prior transcript on resume.** When an
  editor client reconnects with `fresh: false` (e.g. a VS Code window reload),
  the response carries the workspace session's `history` (user/assistant only,
  mirroring `session/load`) so the client can repaint the chat instead of
  showing blank while the agent still holds the context. Empty on a fresh
  session; older clients ignore the extra field. Powers Codeep VS Code 2.6.0's
  reload restore.

## [2.10.0] — 2026-06-11

> `/tasks add` now matches the dashboard: tag a task as a bug or feature and give it a description inline (`--bug` / `--feature` / `--desc`), and the list tags each row with its project when global.

### Added

- **Task types in `/tasks add`.** Append `--bug` or `--feature` (or `--task`,
  the default) to file the task under the right type on the codeep.dev
  dashboard — e.g. `/tasks add login button misaligned --bug`. The flag can sit
  anywhere in the arguments and is stripped from the title; the dashboard and
  the macOS app already render the type with its own icon and color, so this
  brings all three surfaces to parity (the dashboard and macOS both let you pick
  a type; the CLI previously hardcoded `task`).
- **Task descriptions in `/tasks add`.** `--desc` (or `--description`) captures
  the following words — up to the next flag — as the task's description, e.g.
  `/tasks add Fix login --bug --desc NPE when the email is empty`. It's the same
  field the dashboard and macOS app set; the `/tasks` list already prints it and
  it's injected into the agent's task-context prompt, so a CLI-set description
  immediately enriches what the agent sees. Omitted from the request when absent.

### Changed

- **`/tasks` list tags each row with its project when listed globally.** Running
  `/tasks` outside a project lists pending tasks across all projects; each row
  now shows its project name (matching the macOS and dashboard task rows) so a
  mixed list is legible. Inside a project the header already names it, so rows
  stay uncluttered.
- **`/tasks` autocomplete description** now reflects the full command — it
  covered only "show pending tasks" and hid the `add`/`done`/`delete`
  subcommands and the type flags from `/` autocomplete.

### Fixed

- **`/stats` now shows the prompt-caching summary, and a dead duplicate cost
  case is gone.** The session-cost view had two switch branches sharing a
  `case 'cost'`: `/cost` always rendered the full `formatCostReport()` (the
  cross-surface report the editor clients use, with the prompt-caching section),
  while the second branch — the detailed `/stats` view — was unreachable for
  `/cost` yet was the only one *missing* that caching section. `/stats` now
  reports cache reads/writes and estimated savings too (parity with `/cost` and
  the 2.0.2 caching work), and the dead `cost` label was removed so the dispatch
  is honest. What `/cost` displays is unchanged.
- **`/keysync` now appears in `/` autocomplete.** The command shipped in 2.8.0
  with a description and an ACP entry, but was missing from the TUI command
  list, so terminal users never saw it offered. (It always worked when typed.)

## [2.9.0] — 2026-06-09

> Claude Fable 5 — Anthropic's most powerful model, a new tier above Opus — is now in the model picker ($10/$50 per MTok, 1M context). Opus 4.7 and 4.6 leave the picker (Opus 4.8 stays the default). Plus a real compatibility fix: temperature is no longer sent to models that reject it (Fable 5 / Opus 4.7+), which previously surfaced as an opaque 400.

### Added

- **Claude Fable 5** (`claude-fable-5`) in the Anthropic provider — the most
  powerful Claude model, a new tier above Opus. $10 input / $50 output per
  MTok, 1M context window. Pick it with `/model claude-fable-5`.

### Changed

- **Opus 4.7 and 4.6 removed from the model picker** now that Opus 4.8 and
  Fable 5 cover both tiers. The ids remain valid — if your config still points
  at one, it keeps working; it just isn't offered for new selection.

### Fixed

- **`temperature` is no longer sent to Anthropic models that reject it.**
  Fable 5 and Opus 4.7+ return HTTP 400 when the request includes
  `temperature` — and that 400 was previously masked by the tools-fallback
  retry, surfacing as a generic "API error". A model-aware guard
  (`modelRejectsSamplingParams`) now omits the parameter on those models
  across all three Anthropic request paths (agent, fallback, plain chat);
  omission means the API default, so behavior on other models is unchanged.

## [2.8.0] — 2026-06-09

> API keys are now keychain-first and stay local by default — syncing them to codeep.dev is an explicit opt-in (`/keysync on`), and `codeep account purge-keys` wipes any keys already on the server.

### Added

- **`/keysync on|off|status`** — opt in (or out) of syncing API keys to
  codeep.dev. **OFF by default**: your keys live only in the OS keychain unless
  you enable this. When on, `codeep account push`/`sync` upload/download keys;
  the command warns that synced keys are stored server-readable. Also available
  in `/settings`, and forced off by the `CODEEP_NO_KEY_SYNC` env var (org policy).
- **`codeep account purge-keys`** — delete every API key stored on codeep.dev in
  one shot (cloud-only; your local OS keychain is untouched). A clean exit if you
  synced keys before and want them off the server.

### Changed

- **`codeep account push` / `account sync` no longer move API keys unless cloud
  key sync is enabled** (`/keysync on`). They still push/pull personalities,
  custom commands, and your profile as before — only the secret half is gated.
  Existing users who relied on key sync just run `/keysync on` once.

## [2.7.0] — 2026-06-09

> A batch of review tooling: YAML review config, a `codeep hook install` pre-commit reviewer, `codeep review --rules` to list rule ids, and an opt-in `codeep review --ai` second opinion. Plus fixes: compiled binaries report the real version (no more "vunknown"), ACP editor sessions no longer mutate the global confirmation setting, and keychain-fallback keys get swept into the keychain once it's available.

### Added

- **YAML review config.** `.codeep/review.yml` / `.codeep/review.yaml` are now
  supported alongside `.codeep/review.json` (YAML preferred when present).
  Single-quoted YAML keeps regex backslashes literal (`pattern: '\bfoo\('`),
  avoiding JSON's double-escaping. Same schema; format is auto-detected.
- **`codeep hook install`** — installs a git pre-commit (or `--pre-push`) hook
  that runs `codeep review --fail-on <level>` on your changes, blocking the
  commit when issues at/above the threshold are found (honors `.codeep/review.*`,
  no API key). `codeep hook uninstall` removes it; Codeep never overwrites a hook
  it didn't create.
- **`codeep review --rules`** — lists the built-in rule ids (the values you can
  put in `disable` in `.codeep/review.*`) and exits.
- **`codeep review --ai`** — opt-in: after the offline pass, asks your configured
  provider for a contextual second opinion, merged into the report as a clearly
  tagged advisory section. Needs an API key (degrades to deterministic-only
  without one) and never affects the exit code — the deterministic review stays
  authoritative, so CI (the GitHub Action) is unchanged.

### Fixed

- **Keychain fallback sweep.** If the OS keychain was unavailable on a prior run,
  API keys fell back to plaintext config. They're now swept into the keychain
  automatically once it becomes available (completes the 2.5.2 key-storage work).

- **Compiled binary version.** The standalone binaries printed "Codeep
  vunknown" because they read the version from `package.json`, which isn't on
  disk in a compiled binary. The version is now baked in at build time, so
  `--version` is correct everywhere (npm, Homebrew, and the standalone binaries).
- **ACP confirmation setting no longer leaks/races.** Manual-mode editor
  sessions used to flip the global `agentConfirmWriteFile` config and restore it
  non-atomically around each prompt — which could leak the session's mode into
  the terminal app and race when prompts overlapped. Write/edit confirmation is
  now scoped to the run via a per-call option, with no global config mutation.

## [2.6.0] — 2026-06-09

> New: configurable code-review rules. Drop a `.codeep/review.json` into a repo to add your own deterministic review rules, disable built-in ones, and scope which files are reviewed — enforced the same way by `codeep review` (CLI) and the Codeep GitHub Action, with zero LLM cost.

### Added

- **`.codeep/review.json` — review rules as config.** The deterministic
  reviewer (`codeep review`, `/review --static`, and the GitHub Action) now
  reads a per-project config:
  - **`rules`** — your own checks: `id`, `pattern` (regex), `message` (required)
    plus optional `flags`, `category`, `severity`, `suggestion`, `extensions`.
  - **`disable`** — turn off built-in rules by id (each built-in now has a stable
    id, e.g. `eval-usage`, `todo-comment`, `any-type`, `long-file`).
  - **`include` / `exclude`** — glob scoping (`**`, `*`, `?`).
  A missing, malformed, or partially-invalid config never breaks a review — bad
  entries are skipped with a warning and valid ones still apply.

### Security

- **Hardened the reviewer against untrusted custom rules.** Since a PR's
  `.codeep/review.json` runs in CI via the Action, custom regexes are screened
  at load (length cap + a catastrophic-backtracking/ReDoS heuristic), the match
  loop guards zero-width patterns (no infinite loop) and caps matches per rule,
  and the GitHub Action bounds each review's wall-clock at 180s.

## [2.5.2] — 2026-06-08

> Security: provider API keys are now stored in your OS keychain instead of plaintext in the config file, and there's a first-class telemetry opt-out (`CODEEP_NO_TELEMETRY` / `DO_NOT_TRACK` / `telemetry: false`). Existing plaintext keys migrate to the keychain automatically on first run.

### Security

- **API keys moved to the OS keychain.** Keys were written in plaintext to
  `~/.codeep/config.json`. They now persist in the system keychain (macOS
  Keychain / Linux Secret Service / Windows Credential Vault) via the secure
  storage layer; a synchronous in-memory cache keeps key lookups fast. On first
  run, any existing plaintext keys (and the legacy single-key field) are
  migrated into the keychain and the plaintext is wiped — a key is only removed
  from plaintext after its keychain write is confirmed, so an interrupted
  migration never loses a key (it retries next start). When no keychain is
  available (e.g. headless Linux without libsecret) Codeep falls back to config
  storage and warns.
- **Telemetry opt-out.** Once linked to codeep.dev, Codeep uploads usage stats,
  session transcripts, `progress.md`, and project memory notes to power the
  dashboard. Set `CODEEP_NO_TELEMETRY=1` (or the cross-tool `DO_NOT_TRACK=1`, or
  `"telemetry": false` in config) to disable all automatic uploads. Explicit
  `codeep account push` / `account sync` are user-initiated and never gated.
- **`/telemetry` command.** New slash command (TUI + ACP) to show telemetry
  status and toggle it: `/telemetry`, `/telemetry on`, `/telemetry off`. It
  reports when an env var is forcing it off (the config flag can't override env).
- **Confirmation gate fails closed.** The agent's permission gate now allows a
  dangerous tool only on an explicit allow outcome — a malformed/unknown
  permission response from an editor client now denies instead of letting the
  tool run. The ACP mode switch no longer writes the global `agentConfirmation`
  setting, so switching an editor session to auto-approve can't silently disarm
  the confirmation gate in your terminal sessions.

### Added

- **`/telemetry`** — show or toggle automatic cloud telemetry from the CLI or
  any ACP editor.

### Notes

- The keychain migration is **one-way**: after upgrading, plaintext keys are
  removed from the config file. If you downgrade to an older Codeep that doesn't
  read the keychain, re-enter your keys or run `codeep account sync`. Your keys
  remain in the keychain and are picked up again when you re-upgrade.

## [2.5.1] — 2026-06-08

> Fix: chat could crash with "Cannot read properties of undefined (reading 'indentation')" when a project's `.codeep/intelligence.json` was missing sections (from an interrupted or older scan). The file is now backfilled on load, so partial intelligence can never crash a prompt — most visible in the VS Code/Zed (ACP) chat.

### Fixed

- **Partial `.codeep/intelligence.json` crash** — a project intelligence file
  that was missing whole sections (e.g. `conventions`) — written by an
  interrupted scan or an older CLI — caused `generateContextFromIntelligence`
  to throw `Cannot read properties of undefined (reading 'indentation')` on the
  next prompt. This surfaced in editor clients (VS Code / Zed via ACP) as a chat
  error on every message. `loadProjectIntelligence` now merges loaded data over
  a complete default skeleton (per-section), and the context formatter
  defensively normalizes its input, so a partial or older-schema file is
  backfilled instead of dereferenced blindly. No re-scan required.

## [2.5.0] — 2026-06-04

> New: `codeep review` (offline, CI-friendly code review) and Continue (a paused-at-the-limit run resumes when you say "continue" instead of dead-ending). Plus a fix where file edits or skill params containing a `$` could be written corrupted.

### Added

- **`codeep review`** — a headless, deterministic code review you can drop into
  CI (no API key, no TUI). Reviews the files you pass (or your unstaged git
  changes, falling back to a `src/` scan), prints a markdown report or `--json`,
  and exits non-zero when an issue at or above `--fail-on <error|warning|info|none>`
  is found (default `error`). Pairs with a GitHub Action to gate PRs.
- **Continue after a safety limit.** When the agent reaches its step or time
  limit it no longer dead-ends — the run pauses with a clear, resumable notice
  (`⏸ Paused … say **continue** to pick up where it left off`) instead of looking
  like a failure, and saying *continue* resumes it with full context. Works in
  the TUI and in ACP clients (Zed, the VS Code extension).

### Fixed

- **Edits containing `$` are written literally.** `edit_file` (and the diff
  preview) applied replacements with `String.replace(text, newText)`, which
  interprets `$&`, `$$`, `$1` etc. in the replacement — so any edit whose new
  text contained `$` (template literals, shell variables, regex) was silently
  corrupted on write. Replacements are now inserted verbatim.
- **Skill parameter expansion is `$`-safe and literal.** `${param}` substitution
  had the same `$`-interpretation bug in the value, and interpolated the param
  name into a regex unescaped (so a `.` over-matched and a `(` could throw).
  Both are fixed.

## [2.4.2] — 2026-06-02

> Stability: an unexpected error no longer crashes Codeep to a garbled terminal — it's logged, your conversation is saved, and recoverable background errors keep the session alive. Also fixes `codeep account` occasionally linking without storing the sync token.

### Fixed

- **Crash resilience** — added global `uncaughtException` / `unhandledRejection`
  handlers. A stray throw deep in the agent loop used to kill the process with the
  terminal still in raw mode + alternate screen (leaving your shell garbled), or
  vanish silently. Now an uncaught exception restores the terminal, logs the cause,
  and best-effort saves the conversation before exiting; an unhandled promise
  rejection (e.g. a failed background sync) surfaces as a warning and keeps the TUI
  running instead of tearing it down.
- **`codeep account` sync token** — account linking now waits for the sync token
  before completing. The server could briefly report the login authorized before
  the token was issued, so the CLI linked the account but stored no token, leaving
  `codeep account sync` failing with "Not linked to codeep.dev". Pairs with the
  matching codeep.dev fix.

## [2.4.1] — 2026-06-01

> MiniMax M3: the new MiniMax flagship replaces M2.7 across all three MiniMax providers (subscription, pay-per-use, China), with updated pricing and context window so cost tracking stays accurate.

### Changed

- **MiniMax M3** (`MiniMax-M3`) replaces `MiniMax-M2.7` as the model + default for
  the `minimax`, `minimax-api`, and `minimax-cn` providers. Pricing updated to the
  standard rate **$0.60 / $2.40** per 1M tokens (input / output) and context window
  to **512K**, so `/cost` and the dashboard bill it correctly. The native macOS / iOS
  apps get the same update via the shared CodeepCore catalog.
- **README provider list** is now generic (model families, not pinned versions) —
  it no longer needs editing every time a provider ships a new model.

## [2.4.0] — 2026-05-30

> New models (Claude Opus 4.8, Gemini 3.5 Flash) plus a better local-model experience: browse a curated catalog of coding models, remove models, and see on-disk sizes — all from `/model`.

### Added

- **Claude Opus 4.8** — added to the Anthropic provider and set as the new
  default model. Pricing: $5 / $25 per 1M tokens (input / output), 1M context.
- **Gemini 3.5 Flash** (`gemini-3.5-flash`) — replaces the preview Flash in the
  Google provider list. Pricing: $1.50 / $9.00 per 1M tokens, 1M context.
- **`/model browse` (Ollama)** — a curated catalog of recommended local coding
  models (Qwen2.5 Coder, DeepSeek Coder V2, Llama 3.1, DeepSeek R1, …) with
  parameter sizes, rough VRAM, and an agent-mode suitability hint. Pick one to
  pull it. Mirrors the MCP/skills catalog pattern.
- **`/model rm <name>` (Ollama)** — remove a locally-installed model to reclaim
  disk, without leaving Codeep. Remote-server guard like `/model pull`.
- **On-disk size in `/model` picker** — the Ollama model list now shows each
  model's size on disk alongside the agent-mode hint.
- **Native Ollama API (beta, opt-in)** — set **Ollama Native API (beta) → On**
  in `/settings` to route Ollama through its native `/api/chat` endpoint instead
  of the OpenAI-compatible `/v1` shim. Honors **`num_ctx`** (the model uses its
  full context window instead of Ollama's small default) and **`keep_alive`**
  (keeps the model resident, avoiding reload latency every turn). Tunable via
  `ollamaKeepAlive` (default `30m`) and `ollamaNumCtx` (`0` = auto-detect via
  `/api/show`). **Off by default** — existing transport unchanged unless you opt
  in. Verified against Ollama 0.24 (chat, streaming, usage, native tool calls);
  marked **beta** while it gets coverage across more models and longer sessions.
  **Please report issues** at https://github.com/VladoIvankovic/Codeep/issues —
  feedback decides when it becomes the default.

### Notes

- Pricing tables (`/cost`, dashboard) updated so the new models bill at the
  right rates. Previous models (Opus 4.7 / 4.6, Flash preview) stay listed for
  back-compat. VS Code/Zed inherit the new catalog automatically over ACP; the
  native macOS / iOS apps get the same update via the shared CodeepCore catalog.
- `/model browse` and `/model rm` shell out to the local `ollama` binary, so
  they only run when Ollama is local (remote servers get an SSH hint instead).

## [2.3.1] — 2026-05-25

> Profile sync everywhere: `codeep account sync`/`push` now carry your user profile too, and a new `/me sync` pushes it from any surface.

### Fixed

- **`codeep account sync` / `account push` now include your user profile.** They
  synced keys + personalities + commands but skipped `~/.codeep/profile.md`;
  now the profile rides along (additive pull — never clobbers a local profile).

### Added

- **`/me sync`** — push your profile to the dashboard (and additive-pull) right
  from the profile command, reachable on every surface (TUI, ACP/Zed, and the
  VS Code chat).

## [2.3.0] — 2026-05-25

> Codeep gets personal and gains a team: a **user profile** (`/me`) makes it adapt to you across every surface, and **multi-agent delegation** lets it hand self-contained sub-tasks to specialist sub-agents that run in their own context.

### Added — Personalization

- **User profile (`/me`).** A durable, human-readable description of you, injected
  into the agent's system prompt on every run so it adapts to how you work
  without you repeating yourself. Two scopes: global `~/.codeep/profile.md`
  (reply language, response style, default stack, universal "always / never")
  and project `.codeep/profile.md` (your role, goals, constraints for this repo).
  Manage with `/me`, `/me init [project]`, and `/me on` / `/me off`. Flows to
  every surface because they share the same files.
- **Opt-in profile auto-learn.** `/me learn on` lets Codeep quietly extract your
  durable preferences from sessions — one cheap, throttled LLM pass at session
  save — and merge them into a separate `profile.learned.md` (global + project),
  kept apart from your hand-written file so it's never clobbered. `/me learn`
  runs it once on demand, `/me learn project` scopes to this repo, `/me forget`
  clears it. Off by default; gated by `autoLearnProfile`.
- **Profile sync.** `codeep account sync` pushes your global `profile.md` to the
  codeep.dev dashboard (where it's editable) and pulls it to new machines. Pull
  is additive — a web edit never overwrites an existing local profile.
- **`/me` in ACP.** Zed, VS Code, and any ACP client can view and manage the
  profile, not just the terminal.

### Added — Multi-agent delegation

- **Sub-agents + the `delegate` tool.** The agent can delegate a self-contained
  sub-task to a specialist that runs in its OWN fresh context window and returns
  only a summary — so the main context stays small and each sub-task runs with a
  tuned persona and a scoped toolset. Four built-ins: `planner` (read-only
  planning), `researcher` (read-only explorer), `reviewer` (read-only senior
  review), `tester` (writes + runs tests). Run `/agents` to list them.
- **Custom sub-agents.** Define your own with a frontmatter `.md` in
  `.codeep/agents/<name>.md` (project) or `~/.codeep/agents/` (global): name,
  description, a `tools` allowlist, optional `model` override, `personality`
  preset, and `maxIterations` budget. Mirrors the personalities/skills pattern.
- **Auto-review pipeline.** Enable **Agent Auto-Review** (`agentAutoReview`, off
  by default) and after any run that changes files, Codeep automatically
  delegates to the `reviewer` and appends its findings — a review stage that
  always happens, without relying on the model to self-delegate one.
- **`/agents`** surfaced in the TUI and ACP (Zed / VS Code).

### Notes

- Profile is local-first and opt-in: injection is gated by `userProfile` (default
  on), auto-learn by `autoLearnProfile` (default off). Nothing reaches the
  dashboard unless you run `codeep account sync`.
- Sub-agent tool scoping is enforced at dispatch — a `researcher` can't write
  files even if it tries. Sub-agents inherit your profile, project rules, and
  permission prompts, and their file changes are covered by `/undo` (they record
  into the parent's session). Delegation depth is capped at 1; model overrides
  are sequential-safe.

## [2.1.4] — 2026-05-22

> Long agent runs no longer silently forget how they started — when prior chat history overflows the context budget, the dropped older messages are summarized instead of just truncated. Plus a command-whitelist hardening.

### Security

- **Inline code execution is blocked in agent mode.** The command whitelist
  allowed interpreters like `node`/`python`/`php`, but their eval flags
  (`node -e`, `python -c`, `php -r`, `deno eval`, …) turned a whitelisted
  runtime into arbitrary code execution. Those flags are now rejected (including
  combined short clusters like `-pe`). Running a *file* (`node app.js`,
  `python script.py`) is unaffected. Defense-in-depth — the manual-mode
  permission prompt is still the primary gate.

### Added

- **Auto-summarized history.** When the prior conversation exceeds the agent's
  context budget, Codeep now condenses the dropped (oldest) messages into a
  short recap — preserving early decisions, constraints, and unfinished threads
  — and injects it before the recent verbatim history. Previously those older
  messages were silently truncated. The recap is one cheap LLM call, made only
  on overflow and cached per session. Opt out with
  `autoSummarizeHistory: false` (falls back to plain truncation, no extra call).

## [2.1.3] — 2026-05-22

> Security hardening: project hooks now require trust before they run, the web-fetch tool blocks internal/metadata addresses, and usage stats are sent with your sync token.

### Security

- **Hooks now require trust-on-first-use.** Project-local `.codeep/hooks/*` run
  arbitrary shell, so a freshly-cloned repo could previously execute its scripts
  on your first tool call. Hooks in an unapproved workspace are now **skipped**
  until you run `/hooks trust` (revoke with `/hooks untrust`). `/hooks` and the
  welcome banner show the trust state. Your own already-set-up projects just need
  a one-time `/hooks trust`.
- **SSRF guard on the `fetch_url` web tool.** The agent can no longer be steered
  (e.g. via prompt injection) into fetching `localhost`, private/RFC1918, or
  link-local addresses — including the cloud metadata endpoint
  `169.254.169.254`. Only `http`/`https` are allowed, on the initial request and
  redirects. Your configured provider endpoints (Ollama, custom vLLM/Tailscale)
  are unaffected — they don't go through this tool.

### Changed

- **Stats reporting now sends the `x-sync-token` header.** The dashboard derives
  your GitHub id from the token instead of trusting the `githubId` in the request
  body, closing a spoofing gap where anyone could forge usage events (or unarchive
  projects) for another user. Stats keep working on older CLIs — they're just
  recorded anonymously until you upgrade. No behavior change for you locally.

## [2.1.2] — 2026-05-21

> ACP server enhancements that power the new Codeep VS Code 2.2 features — editor clients can now list models per provider and pin a provider, model, or custom endpoint over the protocol.

### Added

- **`session/list_providers` now returns model metadata** — each provider
  carries its `models` (id + name), `defaultModel`, and a `dynamicModels`
  flag. Lets ACP clients (the VS Code model picker, Zed) build a provider →
  model selector without hardcoding a catalog. Backward-compatible: older
  clients ignore the extra fields.
- **New `session/set_config_option` ids: `provider` and `customBaseUrl`.**
  `provider` switches the active provider (and picks its default model +
  protocol); `customBaseUrl` sets the base URL for the `custom`
  (OpenAI-compatible) provider. These let editor settings drive provider /
  model / endpoint without hand-editing `~/.codeep/config.json`.

### Notes

- Pure additive ACP surface — no behavior change for the TUI or existing
  clients. The Codeep VS Code extension 2.2.0 builds on these.

## [2.1.1] — 2026-05-20

> Codeep now works with any OpenAI-compatible endpoint — vLLM, LiteLLM, LM Studio, text-generation-webui. New "Custom (OpenAI-compatible)" provider with a configurable base URL, plus support for the standard OPENAI_BASE_URL env var. Fixes #1.

### Added

- **Custom (OpenAI-compatible) provider.** Point Codeep at any self-hosted
  or proxied OpenAI-compatible server (vLLM, LiteLLM, LM Studio,
  text-generation-webui). Pick **Custom (OpenAI-compatible)** in the welcome
  flow or `/provider`, set the endpoint under `/settings` → **Custom Base URL**
  (config key `customBaseUrl`, e.g. `http://host:8000/v1`), then choose your
  model with `/model` (fetched live from the server's `/models` endpoint).
  No API key required; set one only if your endpoint enforces it.
- **`OPENAI_BASE_URL` env var.** The `openai` provider now honors
  `OPENAI_BASE_URL` (OpenAI-SDK convention), so an OpenAI-compatible proxy
  serving `gpt-*` model names works with zero config changes.

### Fixed

- Custom base URLs were silently ignored for every provider except Ollama —
  requests always went to `api.openai.com`, and an unknown model fell back to
  the default. Base-URL resolution is now centralized (`resolveBaseUrl`) and
  applied consistently across every path — chat, agent (TUI + ACP/editor),
  `/plan` task planning, and API-key validation. (#1)
- Welcome flow no longer forces an API-key prompt for keyless providers
  (Ollama, Custom) — selecting one proceeds straight into the app.
- Test isolation: `customCommands` tests now run against an isolated HOME so a
  developer's global `~/.codeep/commands` can't make the suite non-deterministic.

## [2.1.0] — 2026-05-19

> Session memory: `/recall <query>` searches across **all** your saved sessions, `--resume` jumps straight back into the best match, `--summarize` asks the LLM what you accomplished, and sessions now get readable AI-generated titles instead of truncated first messages.

### Added — `/recall` cross-session search

- **`/recall <query>`** scans every saved session in the active scope
  (project `.codeep/sessions/` when in a project, else global
  `~/.codeep/sessions/`), matches with AND semantics (every query term
  must appear), and ranks results by term-hit count plus a recency
  boost. Each result shows a context snippet and the session name.
- **`/recall <query> --resume`** loads the top-matching session
  directly into the current conversation — skips the list + `/sessions`
  picker dance. (TUI only; ACP shows results since it can't swap the
  client's conversation in place.)
- **`/recall <query> --summarize`** reads the matching sessions and
  returns a short LLM recap of what you actually accomplished across
  them — "ask your history a question". Works in TUI + ACP.
- No new dependency: in-memory JSON scan, fast for the realistic
  tens-to-hundreds-of-sessions case.

### Added — portable personal config sync

- **Personalities and custom commands now sync across your machines**
  via `codeep account sync` (pull) and `codeep account push`. Global
  ones (`~/.codeep/personalities/*.md`, `~/.codeep/commands/*.md`)
  travel with your account alongside API keys and profiles — set up a
  `senior-reviewer` personality or a `/deploy` command once, get it
  everywhere. New endpoints `/api/personalities` + `/api/commands`,
  new DB tables `user_personalities` + `user_commands`.
- **Additive merge, never destructive**: pull only writes files that
  don't already exist locally, so a sync can't clobber edits you
  haven't pushed. Last-write-wins on the server via upsert.
- **Dashboard sections** to view + delete synced personalities and
  commands at codeep.dev/dashboard (read + prune; editing stays in the
  CLI).
- **Deliberately not synced**: lifecycle hooks (arbitrary shell —
  syncing + auto-running on another machine is a security risk) and
  MCP server configs (contain tokens). Those stay local by design.

### Added — AI-generated session titles

- Sessions now get a concise LLM-generated title ("OAuth2 migration
  for auth module") instead of the first user message truncated to 60
  chars ("help me with the…"). Generated once per session in the
  background after it has ≥3 messages — fire-and-forget on autosave,
  never blocks a save, never regenerates once set. Makes both
  `/sessions` and `/recall` dramatically more readable.
- Title priority: AI title > stored title > first-message fallback >
  session name. Stored under `aiTitle` in the session JSON.
- **Opt-out: `autoSessionTitle` setting** (default on). This is the
  only feature that makes a background API call you didn't explicitly
  request, so it's toggleable in `/settings` for privacy/cost-conscious
  users. Off → sessions keep the first-message title, zero background
  calls.

### Changed

- **`/search` description clarified** to "search the current session"
  (vs `/recall` for cross-session) — the two were easy to confuse when
  both said "search history".

### Fixed

- **`/sessions` picker showed raw session ids** (`session-2026-05-20-757cbda5`)
  instead of readable titles. Now shows the title (AI-generated > stored
  > first-message) with a short date + message count, so the list is
  scannable.
- **Models hallucinating their identity in chat mode.** Asked "which
  model are you", GLM (and others) would claim to be Claude because the
  chat system prompt never stated the actual identity. Both the chat
  and agent system prompts now inject the real `model` + `provider`
  from config, so the answer is truthful. (Agent mode already said
  "never call yourself Claude" but didn't state the real model; now it
  does.)

## [2.0.4] — 2026-05-19

> Discoverability patch: new `/docs <command>` jumps from any slash command to its full guide on codeep.dev, the `/help` footer now points at the same place, and `/personality` and `/insights` have proper docs pages instead of one-liners.

### Added

- **`/docs <command>`** — opens the per-command guide for any 2.0
  feature in your default browser. Knows 17 commands directly
  (`personality`, `insights`, `plan`, `go`, `mcp`, `skills`,
  `checkpoint`, `rewind`, `hooks`, `commands`, `openrouter`, `memory`,
  `profile`, `compact`, `cost`, …); falls back to a marketplace search
  on `/docs/commands?q=<cmd>` for unknown ones. Plain `/docs` opens
  the docs index. Closes the gap between brief slash-command
  autocomplete and the actual reference material.
- **`/help` footer hint.** Below the scroll line: `Full guides →
  codeep.dev/docs · /docs <command>`. Users skimming the inline help
  now know there's a deeper layer one keystroke away.

### Improved — web docs

- **`/personality` guide** went from a 2-row table to a full reference:
  3-column "when to use / what it changes" table for all 6 presets,
  basic-flow terminal demo, end-to-end "combo with plan mode" example
  (security-paranoid OAuth callback), custom personalities section
  with full Acme Corp template, scope override rules, where-it-works
  matrix, and a warning callout about chat() path behaviour.
- **`/insights` guide** got similar treatment: source-of-truth JSON
  shape from `~/.codeep/history/<id>.json`, what-you-see breakdown
  per section, flags table, realistic terminal demo, and a tip
  pointing at the dashboard for historical cost.

### Notes

- No agent behaviour or API changes — this is purely discoverability
  and documentation. Safe to skip if you already know the surface area,
  worthwhile if you've been wondering "what else is in here".

## [2.0.3] — 2026-05-19

> Two Hermes-inspired additions: `/personality <name>` switches agent tone mid-conversation (concise, security-paranoid, senior-reviewer, junior-mentor, ship-it, verbose, or your own from `.codeep/personalities/*.md`), and `/insights [--days N]` summarises what you've been working on — runs, files, tools, projects.

### Added — `/personality` slash command

- **Six built-in personalities** that swap the agent's tone and
  priorities by appending a system-prompt addendum:
  - `concise` — no preamble, no filler, bullet-heavy
  - `verbose` — explains rationale + alternatives + caveats
  - `security` — treats every input as hostile, enumerates attack surface
  - `senior-reviewer` — pushes back on shortcuts, names things well
  - `junior-mentor` — explains as it goes, links to canonical docs
  - `ship-it` — picks first reasonable approach, defers cleanup
- **Custom personalities** via `.codeep/personalities/<name>.md`
  (project) or `~/.codeep/personalities/<name>.md` (global). First
  `# Personality: Name` line becomes the display name; rest of the
  Markdown body is the prompt addendum. Capped at 64 KB per file.
- **Persistence**: active personality lives in `config.activePersonality`
  so it survives session restarts. Clear with `/personality off`.
- Usable from CLI TUI, Zed, and the VS Code extension via ACP.

### Added — `/insights [--days N]`

- **Activity summary** over a configurable window (default 7 days,
  capped at 365). Reads `~/.codeep/history/<id>.json` files written by
  every agent run, so output reflects actual tool actions rather than
  chat-message proxies.
- Headline metrics: total runs, total tool actions, total active time,
  active-days density, average actions per run.
- **By-project breakdown** sorted by active time — see which repo soaked
  up your week.
- **Top tools** (read_file × 340, write_file × 80, …) and
  **most-touched files** (with `~` prefix for readability).
- **Recent runs** list — 10 most recent with project, duration, and the
  user prompt that started them.
- Per-session cost still lives in `/cost`; `/insights` is a deliberately
  history-only view (the in-memory token tracker doesn't survive a
  restart, so historical cost would be misleading).

### Surfaced

- Both commands appear in `/help`, `/` autocomplete, `Codeep-web`
  `/docs/commands`, VS Code Settings → Commands chips, and ACP
  `availableCommands`. Spot-check parity: typing `/per` or `/insi` in
  any client autocompletes to the right command.

## [2.0.2] — 2026-05-19

> Two big quality-of-life additions: Anthropic prompt caching is on by default (60–90% cheaper on cache-eligible input), and `/plan` lets you preview an agent's full plan before any file gets touched. Run `/go` to execute, or `/plan <revised task>` to refine.

### Added — Anthropic prompt caching, automatic

- **Two cache breakpoints per request**: the system prompt (and embedded
  skills catalog / project intelligence) and the tools array. Cache hits
  bill at 0.1× the input rate; cache writes at 1.25×. Net win after the
  second same-shape request, which is every iteration in an agent loop.
  Below 1024 input tokens Anthropic silently skips caching — no error
  path. Applies to the agent chat path, the agent fallback path, and
  the chat() path used by `/agent` and inline replies. Also propagates
  through OpenRouter → Anthropic routes (caching headers honoured
  upstream).
- **`TokenUsage.cacheCreationTokens` + `cacheReadTokens`** fields
  surfaced on every record. `getCacheStats()` aggregates per-session
  cache hits, misses, and estimated USD savings vs running without
  caching. `/cost` (and `/stats`) renders a new "Prompt caching"
  section when at least one cached call landed.

### Added — Plan mode (`/plan` + `/go`)

- **`/plan <task>`** — generates a numbered plan for the task (no tool
  calls, no file changes), surfaces it as a Markdown message so you can
  review what the agent would do, which files it would touch, what
  commands it would run, and the risk level it self-assesses. Holds
  the (task, plan) pair as the *pending* plan, scoped to the current
  process. Re-running `/plan <revised task>` replaces the pending plan
  with a new one (you pay one extra LLM call but get readable revision
  history in the chat).
- **`/go`** — executes the pending plan: hands the task + approved plan
  as a single prompt to the regular agent loop, so all MCP tools,
  lifecycle hooks, verification, permissions, and skill bundles apply
  unchanged. Includes an explicit anti-improvisation clause in the
  injected prompt — if any step turns out to be wrong mid-execution
  the agent must stop and report rather than silently rewriting the
  plan.
- Available in **both the TUI and ACP clients** (Zed, VS Code). ACP
  `/plan` streams the plan back via `session/update`; ACP `/go` runs
  the agent inline and streams iterations through onChunk.
- Surfaced in `/help` ("Agent Mode" section) and `/` autocomplete.

### Fixed

- **Anthropic streaming usage extraction missed cache fields.** Both
  the agent stream handler (`utils/agentStream.ts`) and the chat
  stream handler (`api/index.ts`) now pick up
  `cache_creation_input_tokens` and `cache_read_input_tokens` from the
  `message_start` event, so cached requests no longer undercount
  prompt tokens or display $0 savings.

### Notes

- OpenAI-format providers (OpenAI direct, Z.AI, DeepSeek, MiniMax,
  Ollama) don't expose explicit cache markers — those providers
  generally apply automatic prefix caching server-side. No code change
  on our end needed; cost reports stay accurate via standard
  `prompt_tokens` accounting.

## [2.0.1] — 2026-05-18

> Patch: `/mcp` now works in the CLI TUI (was only wired into the ACP path
> in 2.0.0, so Zed and VS Code worked but `codeep` direct didn't). Full
> subcommand parity — browse, install, add, remove, reload, resources,
> read, prompts, prompt.

### Fixed

- **`/mcp` slash command in CLI TUI returned `Unknown command: /mcp`.**
  The 2.0.0 implementation lived only in `src/acp/commands.ts`, so it
  worked for ACP clients (Zed, VS Code extension) but TUI users hit the
  unknown-command path. Ported the full handler to
  `src/renderer/commands.ts` with TUI-appropriate output (uses the fixed
  `codeep-tui` session id and `ctx.projectPath` as workspace root).
  Subcommands now usable from the TUI: `/mcp`, `/mcp browse [id]`,
  `/mcp install <id> [args...]`, `/mcp add <name> <command> [args...]`,
  `/mcp remove <name>`, `/mcp reload`, `/mcp resources`,
  `/mcp read <uri>`, `/mcp prompts`, `/mcp prompt <server> <name> [k=v]`.
- **Eight 2.0 commands missing from `/` autocomplete and `/help`** —
  `/mcp`, `/compact`, `/checkpoint`, `/checkpoints`, `/rewind`, `/hooks`,
  `/openrouter`, `/commands` were all implemented but invisible to
  discovery. Added to `App.COMMANDS` + `COMMAND_DESCRIPTIONS` so they
  appear when the user types `/`, and added two new `/help` sections
  ("Checkpoints (2.0)", "Extensions & MCP (2.0)") plus `/compact`
  under Sessions and `/openrouter` under Settings.
- **`/skills publish` rejected global bundles.** The helper required
  `bundle.scope === 'project'`, blocking a common case: user writes a
  cross-project skill once in `~/.codeep/skills/<name>/` and tries to
  share it. The `--public` flag is the user's explicit consent gate,
  so an extra scope check is redundant gatekeeping. Now publishes
  project OR global bundles; project wins on slug collision (mirrors
  `loadSkillBundles`). Error message also clarifies *both* lookup
  paths when the slug isn't found anywhere.

## [2.0.0] — 2026-05-18

> Codeep 2.0 is here. Full MCP support (stdio + HTTP), skill bundles with a public marketplace, OpenRouter with accurate per-call cost, checkpoints, custom commands, lifecycle hooks. 921 tests green.

Big release. Major version bump because the on-disk `mcp_servers.json`
shape now accepts `url` (HTTP transport) alongside `command` (stdio),
because the agent now actively reads from MCP servers' `resources`,
`prompts`, and (optionally) hosts `sampling` for them — clients that
relied on Codeep behaving as a tools-only client will see new traffic
— and because **skill bundles** are a new top-level concept the agent
auto-discovers and invokes.

### Added — OpenRouter provider (100+ models via one key)

- **`openrouter` provider** wired through the existing OpenAI-compatible
  flow. Top 12 popular models hardcoded for the picker; the full
  catalogue (100+) is fetched on demand via `/model`, with live pricing
  per 1M tokens and context-window size shown per row.
- **Authoritative cost from `usage.cost`.** OpenRouter returns the
  per-call USD figure in its response — we use that instead of our
  local pricing table, so your dashboard / `/cost` numbers match the
  OpenRouter invoice exactly with zero local maintenance.
- **Branding headers** (`HTTP-Referer: https://codeep.dev`,
  `X-Title: Codeep`) sent on every OpenRouter request — surfaces
  Codeep traffic in their dashboard for attribution.
- **`/openrouter` slash command** for routing preferences:
  `prefer <p1>,<p2>` (provider order), `ignore <p1>` (block list),
  `fallbacks on|off`, `privacy strict|allow` (sets `data_collection`),
  `clear`. Stored per-machine in conf.
- **`openrouter/auto` support** — set the model id to `openrouter/auto`
  and OpenRouter picks the best upstream for each task. Combine with
  `/openrouter prefer` to bias the auto-router without locking it down.

### Added — Skill bundles (Claude Code-compatible)

- **Structured skill bundles** under `.codeep/skills/<name>/SKILL.md`
  (project) and `~/.codeep/skills/<name>/SKILL.md` (global). The
  SKILL.md format is a **superset of Claude Code skills** — paste an
  existing skill verbatim and it works. Codeep-specific extensions
  (`codeep-min-version`, `codeep-requires-mcp`) are valid YAML, so
  Claude Code parsers tolerate them.
- **Agent auto-discovery.** Every agent run injects the bundle catalog
  into the system prompt and registers a virtual `invoke_skill` tool.
  The model picks a skill when the user's intent matches; we return
  the SKILL.md body for it to follow step by step.
- **Slash commands** for managing bundles:
  - `/skills bundles` — list installed
  - `/skills create-bundle <name>` — scaffold a project skill
  - `/skills show <name>` — print the SKILL.md
  - `/skills browse [query]` — search the public marketplace
  - `/skills install <owner>/<slug>` — pull from marketplace
  - `/skills publish <slug> [--public]` — share to codeep.dev
  - `/skills unpublish <owner>/<slug>` — remove your published skill
- **Public marketplace** at [codeep.dev/skills](https://codeep.dev/skills).
  Owners manage their published skills at `/dashboard/skills` —
  toggle visibility, unpublish, see install counts.
- **VS Code commands** for the bundle workflow: `Codeep: Browse Skill
  Bundles…`, `Codeep: Create Skill Bundle…`, `Codeep: Open Skills
  Folder`.
- **Welcome banner warning** when a workspace ships project-scoped
  skill bundles — informed consent before the agent starts invoking
  unfamiliar capabilities.

### Added — MCP gets full spec coverage

- **Streamable HTTP transport.** MCP servers configured with `url` (and
  optional `headers`) are reached over the spec's HTTP+SSE flow instead
  of stdio. POST for requests, GET-side SSE for server-pushed
  notifications and server-initiated requests. Mutually exclusive with
  `command` — pick one per server.
- **Sampling capability.** When a server opts into `sampling`, it can
  ask Codeep to generate a completion on its behalf; we bridge to the
  active provider via `chat()`. Server gets just the assistant text;
  no tool use is forwarded.
- **Resources & prompts auto-injected into the agent's tool catalog.**
  Each server that exposes resources or prompts gets four virtual tools
  the model can call natively: `<server>__resource_list`,
  `<server>__resource_read`, `<server>__prompt_list`,
  `<server>__prompt_get`. No more "user types `/mcp read <uri>`
  manually". Servers that don't expose either get nothing extra.
- **Mid-run tool catalog refresh.** A `tools/list_changed` notification
  (or a successful auto-restart) flips a dirty bit; the agent re-fetches
  the catalog at the start of the next iteration so the model sees new
  tools without a session restart.
- **MCP marketplace.** `/mcp browse` shows a curated catalog of popular
  servers (filesystem, github, postgres, slack, brave-search, …);
  `/mcp install <id> [extra args]` writes the config + spawns. Each
  entry surfaces env-var and arg hints so the user knows what to set.
- **`roots` + `roots/list` capability negotiation.** Codeep advertises
  `roots: { listChanged: true }` in `initialize` and handles
  `roots/list` requests by returning the current workspace folder —
  filesystem-shaped servers can scope reads accordingly.

### Added — TUI polish

- **Type-to-filter in every menu picker.** `/model`, `/provider`,
  `/login`, `/lang`, sessions, export, logout — start typing and the
  list narrows by key / label / description. Backspace edits, first
  Esc clears the filter, second Esc closes. Critical for the
  OpenRouter 100+ model catalogue but useful everywhere.
- **First-run provider picker reordered.** Anthropic, OpenAI,
  OpenRouter, Z.AI sit at the top instead of being buried under
  regional / parameter-variant entries. Each row now shows the short
  provider description ("Unified access to 100+ models via one API
  key") so the value prop is visible at a glance.

### Added — earlier in the 2.0 cycle (already in dev builds)

- **`/cost`**, **`/compact [keepN]`**, **`/commands`**, **`/checkpoint
  [name]`**, **`/checkpoints`**, **`/rewind <id>`**, **`/hooks`**,
  **`/mcp`** slash commands.
- **Custom slash commands.** `.codeep/commands/<name>.md` Markdown
  templates with `{{args}}` / `$ARGUMENTS` / `{{argN}}` placeholders.
  Project files shadow global. Warning banner on first session.
- **Lifecycle hooks.** `.codeep/hooks/<event>.sh` shell scripts run on
  `pre_tool_call`, `post_edit`, `on_error`, `pre_commit`. Apply
  uniformly to built-in and MCP tools.
- **`/memory`** and **`/profile`** now work in ACP (Zed / VS Code), not
  just the TUI.
- **ACP `fs/read_text_file` and `fs/write_text_file` delegation** —
  agent tool calls route through the client when capability is
  advertised, with a 100 KB size cap on delegated reads.
- **ACP `authMethods`** — single `Codeep CLI` agent-type entry for
  acp-registry compliance + `authenticate` no-op handler.
- **Auto-reconnect on MCP server crash** (3× in 60s with exponential
  backoff). Persistent failures surface in `/mcp` instead of being
  silently dropped.
- **VS Code 0.2.0:**
  - Native `vscode.diff` viewer for proposed edits + Accept/Reject
    CodeLens (closes diff tab → implicit reject).
  - `Cmd+Shift+A` Attach Active File.
  - `@symbol` mentions alongside `@file`.
  - MCP server management from the command palette (Add / Remove /
    Open Config).
  - Auto-loads `~/.codeep/mcp_servers.json` and project equivalent.
  - Permission labels honest about scope ("Allow for this session").

### Fixed

- `/provider` was not in `AVAILABLE_COMMANDS` — invisible to Zed / VS
  Code `/` autocomplete.
- `/apikey` and `/login` warn that inline keys leak into shell history.
- `write_file` double-recorded itself in the action log when client-side
  delegation failed and we fell through to disk.
- Delegated `fs/read_text_file` had no size cap; a misbehaving client
  could return a multi-GB blob and OOM the agent.
- `compactHistory()` had no timeout — a hung provider would wedge the
  session. Now caps at 60 s with an external `abortSignal` honoured.
- Diff editor occasionally stayed orphaned in VS Code if the user
  responded faster than the open completed.
- MCP tool name normalization stripped hyphens, so servers named with a
  `-` couldn't route their tool calls (`my-fs__read_file` ≠
  `my_fs__read_file`).

### Removed

- 19 obsolete model entries in `tokenTracker.ts` (gpt-4.1*, o3,
  o4-mini, gpt-4o, claude-mythos-preview, claude-sonnet-4-5-20250929,
  gemini-2.5-*, gemini-3.1-flash-lite-preview, MiniMax-M2.5*,
  MiniMax-M2.1*, MiniMax-M2) — continuation of the 1.3.42 cleanup.

### Security

- **MCP `sampling/createMessage` now rate-limited and budget-capped per
  server** (≥1 s spacing, 100 requests / process). Each accepted request
  is logged to stderr with the originating server name. Closes the path
  by which a misbehaving or malicious MCP server could drain a user's
  paid-provider credits.
- `npm audit fix` resolved `fast-uri` (path traversal / host confusion)
  and `picomatch` (ReDoS / method injection) high-severity CVEs in
  transitive dependencies.

### Packaging

- npm tarball reduced from **164.8 MB → 340 kB** (unpacked 436 MB → 1.4 MB)
  by excluding `dist/zed/*` and `bin/codeep-*` pkg-built standalone
  binaries from the `files` field. Those binaries continue to ship via
  GitHub releases and the Zed extension distribution.

### Breaking changes

- `McpServer` in the protocol now has `command?` and `args?` (was
  required), plus new `url?` and `headers?`. ACP clients that produced
  the old shape still work — fields are optional, parser accepts both.
- MCP client protocol version bumped from `1.4.0` to `2.0.0` in
  `initialize`'s `clientInfo`. Servers that key off the version string
  may need an allowlist update.

## [1.3.42] — 2026-05-12

### Fixed
- **Default model `glm-4.7` did not exist in the Z.AI catalogue.**
  `src/config/index.ts` shipped with `model: 'glm-4.7'` as the
  cold-start default for the `z.ai` provider, but `src/config/providers.ts`
  only advertises `glm-5.1`, `glm-5-turbo`, and `glm-5`. Fresh installs
  therefore booted with a model id that wasn't in any picker — the
  first send had to be preceded by a manual model switch, and any
  client (Mac / iOS / web dashboard) reading the config saw an unknown
  model. Default is now `glm-5.1`, matching what `providers.ts` lists
  as the Z.AI default.
- `config.test.ts` updated to the new default so the validation
  test stays in sync.

### Removed
- **Obsolete Z.AI model entries in `tokenTracker.ts`.** Pricing and
  context-window rows for `glm-4.7-flash` and `glm-4.5-air` were
  never reachable through the provider catalogue (`providers.ts`
  retired both during the GLM-5 rebrand). They only produced phantom
  cost estimates if a user typed those ids in by hand. Dropping them
  keeps the tracker's tables in lockstep with the canonical provider
  list.

## [1.3.41] — 2026-05-10

### Fixed
- **Slash commands (`/`) still showed "Available commands: none" in Zed
  after v1.3.40.** The earlier patch (removing the spec-extension
  `session_info_update` notification and re-emitting commands on every
  prompt) was insufficient — the actual root cause is a **race in Zed**:
  it processes `AvailableCommandsUpdated` events synchronously and silently
  drops them if the session's `thread_view` isn't registered yet. Codeep
  was sending the notification ~1 ms after the `session/new` response —
  well inside Zed's setup window — so the agent's command list never
  reached the slash autocomplete and `/help` was rejected as unsupported.
  Confirmed by reading Zed source (`crates/agent_ui` + `crates/agent`)
  and reproduced via the new `CODEEP_ACP_DEBUG` log. Codeep now sends
  `available_commands_update` with a configurable delay (200 ms by
  default, override via `CODEEP_ACP_COMMANDS_DELAY_MS`) on `session/new`,
  `session/load`, and `session/resume` — well outside the race window.

## [1.3.40] — 2026-05-10

### Fixed
- **First attempt at fixing slash commands in Zed.** Removed a
  `session_info_update` notification that was emitted between the
  `session/new` response and `available_commands_update`, on the suspicion
  that it was poisoning Zed's deserializer. Turned out the variant was
  actually spec-valid (`SessionInfoUpdate` exists in `agent-client-protocol`
  v0.11+) and the real fix needed was in v1.3.41. Also added the
  resilience pass: `available_commands_update` is re-emitted at the start
  of every `session/prompt` turn.

### Added
- **`CODEEP_ACP_DEBUG` env var** for ACP debugging — when set, every inbound
  and outbound JSON-RPC frame is appended to
  `~/.cache/codeep/acp-debug.log` (override path via
  `CODEEP_ACP_DEBUG_FILE`). Writes go to a file rather than stderr because
  most ACP clients (Zed included) don't pipe agent stderr anywhere readable.
  This is what let us confirm the v1.3.41 fix.

## [1.3.39] — 2026-05-06

### Added
- **CLI sessions surfaced in Zed welcome message** — when you open a chat in
  Zed, Codeep now lists the most recent saved sessions for that workspace
  with one-line load instructions. Solves the discoverability gap where
  users couldn't find their CLI sessions in Zed's sidebar (Zed only lists
  sessions it created itself; CLI ones live in the hidden "Import Threads"
  modal).
- **README "Loading CLI sessions in Zed" section** documenting both the
  in-chat (`/sessions`, `/session load <name>`) and the import-modal paths.

### Fixed
- **`available_commands_update` not sent on `session/load` and `session/resume`**
  — the slash command popup (`/`) stayed empty after a panel reload because
  Zed registers commands only when the agent emits the notification. Codeep
  was emitting it only on `session/new`. Now also sent on load and resume.

### Internal
- Added `npm run release` wrapper script — single command bumps version,
  verifies CHANGELOG section, runs tests, commits, tags, and pushes. See
  `scripts/release.js`.

## [1.3.38] — 2026-05-05

### Added
- **`promptCapabilities.embeddedContext`** — dragging a file into the Zed chat
  (or pinning a code selection) now actually injects the file content into the
  prompt. Previously the `resource_link` / `resource` blocks were silently
  dropped. 200 KB cap per resource with a visible truncation marker.
- **`session/resume` ACP method** — lightweight reconnect on panel reload.
  The client keeps history locally and only re-wires the in-memory session
  (modes + config), avoiding a full history replay. Advertised via
  `sessionCapabilities.resume`.
- **Dashboard sync after every manual chat** in the CLI — previously only
  the agent-mode and graceful-shutdown paths reported to `codeep.dev`, so
  Agent Mode: OFF looked like it never synced.

### Changed
- **ACP boolean dropdown labels** in the Zed agent settings panel now include
  the action prefix (`Confirm delete: ON`, `Confirm exec: ON`,
  `Confirm write: ON`) so the three toggles are distinguishable. Previously
  Zed rendered all three identically as `ON`.

### Fixed
- **`terminal/wait_for_exit`** — was calling the camelCase `terminal/waitForExit`
  variant; corrected to the spec snake_case name. Also dropped the non-standard
  `timeoutMs` parameter.
- **Removed `terminal: true` from `agentCapabilities`** — `terminal` is a
  *client* capability per the ACP spec, not an agent capability. Codeep now
  reads `clientCapabilities.terminal` from the initialize params and routes
  `execute_command` through the editor's terminal only when the client
  supports it (falling back to local execution otherwise).

## [1.3.37] — 2026-04-29

### Changed
- Maintenance release. Republished with the same code as v1.3.36 to align the
  npm version, GitHub binaries, and Homebrew formula across all distribution
  channels. If you're on v1.3.36, no need to upgrade.

## [1.3.36] — 2026-04-28

### Added
- **`session/list_providers` ACP method** — returns the canonical provider
  catalog (`id`, `name`, `groupLabel`, `hint`, `requiresKey`, `subscribeUrl`)
  so ACP clients no longer need to hard-code provider lists. Prerequisite for
  Codeep VS Code extension v0.1.23+, which fetches the catalog dynamically.
- **`groupLabel` and `hint` fields** in `ProviderConfig` (`src/config/providers.ts`)
  for richer client-side rendering of the provider picker.

## [1.3.35] — 2026-04-28

### Added
- **Diff previews on permission prompts** — manual-mode `session/request_permission`
  payloads now include the actual change (`old_string` / `new_string` for
  `edit_file`, full content for `write_file`, command + cwd for `execute_command`).
  Truncated at ~4 KB per field, 200 lines per file. Other ACP clients see the
  extra fields as harmless additional keys.
- **Reasoning stream support** — `agent_thought_chunk` notifications flow
  through to clients that subscribe to them, so models with extended thinking
  (Claude, GPT-5 reasoning, DeepSeek R1, etc.) can surface their reasoning UI.

### Changed
- Input formatting tweaks for clearer user-side verification.
