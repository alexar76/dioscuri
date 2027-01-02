# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- discord.js 14.27.0 → 14.29.0 (minor; additive Discord API helpers and bug fixes).
- GitHub Release workflow pin: `softprops/action-gh-release` 3.0.6 → 3.1.1.

## [0.3.0] - 2026-12-27

### Added

- KERYX can announce a second Atom feed (`KERYX_NUMBERS_FEED_URL`): each entry once, as its title and link.

### Security

- The documentation chunker strips HTML from Markdown in passes that cannot leave a tag behind.

### Fixed

- Bluesky: an expired session (`ExpiredToken`, `InvalidToken` with status 400) is created again. Every post failed from
  10 November 2026 until this fix.

- Two state saves that overlap no longer fail. Every atomic write used one temporary file
  per target (`theoxenia.json.tmp`), so when a banter punchline recorded its post while
  another slot was saving, the second rename failed with ENOENT: the post was delivered,
  logged as failed, and its daily counter was not persisted. Each write now has its own
  temporary file and removes it on failure; saves of the content state run one after
  another. The same writer serves the community store and the bulletin state.
- The content engine tracks the work its timers start (a scheduled slot, a punchline) and
  `idle()` waits for it. Shutdown waits up to 5 s for it, so a post in progress is sent
  and recorded before the adapters close. The engine test waits the same way before it
  removes its folder; that write landing during removal was the `ENOTEMPTY` failure of
  the CI run of 2026-12-23.
- An answer the provider cut at `max_tokens` is asked for once more with four times the
  budget (ceiling 4096) and twice the deadline, inside the same `chat()` and the same
  unit of the daily budget. A reasoning model counts its thinking against `max_tokens`:
  with `qwen/qwen4-max` behind OpenRouter the 500-token spotlight budget came back with
  `content: null` ("malformed openai-compatible response") or with a post or a JSON
  answer cut mid-sentence, and 20 scheduled posts were skipped between 5 and
  24 December 2026. If the wider answer is still empty the error says so
  ("answer cut at max_tokens=N before any text").
- The excerpt in a "malformed response" error starts at the body's first non-blank
  character: a router pads a slow answer with blank lines, which used to fill the excerpt.

## [0.2.0] - 2026-11-03

### Security

- The audit chain stores a Telegram or Discord member as a keyed pseudonym
  (`tg:h:<hmac>`, `dc:h:<hmac>`, key in `<dataDir>/audit-pseudonym.key`, mode 0600)
  instead of the raw id. The chain is append-only, so a raw id could never be removed;
  destroying the key unlinks every entry while each hash still verifies.
- An LLM provider's answer is capped at 2 MiB, read under the same deadline as the
  headers, before JSON or schema parsing.
- MNEMOSYNE marks a release tag as seen only once its announcement exists, so a tag that
  was published, seen and deleted no longer suppresses the real release under that name.

### Added

- KERYX announces new blog articles from an Atom feed (`KERYX_BLOG_FEED_URL`, polled every
  `KERYX_BLOG_POLL_MINUTES`, default 30).
- Modules for community access, the MOMUS bulletin relay (every link in a relayed string
  is de-fanged, punycode TLDs included), Signal Hunt, HELIOS shorts and THEOROS status.

- **🎨 THE PANTHEON** Discord category: `#pantheon-arts` (AI visuals / memes,
  readonly) and `#pantheon-tales` (banter setups & punchlines, readonly).
  THEOXENIA banter routes creative posts there via `announcePantheonArt` /
  `announcePantheonTale` instead of flooding `#announcements`. Distinct from
  **THE GALLERY** (builders' projects).

- **THE GALLERY** Discord category: `#gallery` forum (stack tags), `#gallery-spotlight`
  (weekly roll call + picks, readonly), `#demo-clinic` (feedback). Show-and-tell
  nudges post to `#gallery-spotlight` via `announceGallery()` instead of
  `#announcements`.

### Changed

- Zod 4 (`zod` 4.6.6, was ^3.24.1).

## [0.1.0] - 2026-07-04

### Added

- Twin personas: CASTOR (Telegram, grammY long-polling) and POLLUX (Discord,
  discord.js gateway) — one process, one voice contract, mutual cross-promotion.
- MNEMOSYNE knowledge base: periodic self-sync from the AICOM GitHub org
  (READMEs, releases, repo metadata, and a 14-day recent-commits digest per
  repo) with ETag-aware fetching, poisoned-document filtering on ingestion,
  and deterministic lexical retrieval (no model calls).
- Live project showcase: read-only polling of the ecosystem's public demo
  endpoints (config-driven) → bounded JSON flattening with secret-key
  skipping → AEGIS-gated "LIVE snapshot" chunks in the knowledge base.
- THEOXENIA content calendar: weekly slots (spotlight / cross-platform banter
  / poll / deterministic release digest / show-and-tell), author topic queue
  (`content-queue.json`), quiet hours, daily caps, topic dedup.
- Branded PNG cards (SVG → sharp) for releases/digests/banter; optional AI
  meme providers (openai / together / self-hosted ComfyUI), off by default and
  capped, with template-only prompts (user text never reaches image prompts).
- Discord auto-provisioning: idempotent server structure (categories,
  channels, Keeper role, permission overwrites, pinned welcome manifest) —
  never deletes or renames; Telegram auto-setup (command menu, pinned links);
  first-boot "opening feast" posts.
- Multi-provider LLM client: deepseek (default), anthropic(-compatible),
  openai(-compatible) and local presets (ollama / lmstudio / llama.cpp) with
  retries, timeouts, a daily budget, and a circuit-breaker failover chain
  (`DIOSCURI_LLM_FALLBACK_PROVIDER`).
- KERYX (the herald): post-only syndication of release announcements to
  Bluesky and Mastodon (free, bot-friendly APIs) and optionally X (explicit
  `X_SYNDICATION=1` pay-per-use opt-in; OAuth 1.0a hand-rolled on
  node:crypto); deterministic monthly digest article on dev.to (quiet months
  publish nothing). No engagement automation by charter — own accounts only.
- Discord growth mechanics: announcements auto-crosspost when the channel is
  an Announcement channel (other servers can Follow it; the provisioner
  creates/upgrades the channel type on Community servers), and an optional
  DISBOARD bump *reminder* that pings Keepers when the 2-hour cooldown ends —
  the bot never bumps by itself (auto-bumping violates DISBOARD guidelines).
- AEGIS injection shield: NFKC normalisation, control/zero-width stripping,
  internal-marker neutralisation, EN+RU signature firewall, fenced-data
  prompting, and an output guard on everything the twins post.
- Tool-less Q&A brain: deterministic retrieval before the model call; the model
  can only produce text — the public path executes nothing by construction.
- Deterministic-first moderation with hard action ceilings: warn / delete /
  timeout (capped, 10 min default) / escalate to human mods — automatic bans do
  not exist in the action space; the LLM classifier is advisory-only.
- Hash-chained audit log (`audit.jsonl`): every entry commits to its
  predecessor via SHA-256; `verify()` pinpoints the first tampered line.
- Cost & rate guards: per-user and per-channel rate limits plus a daily LLM
  call budget.
- Health endpoint (`GET /health` on :8790) reporting adapter readiness,
  knowledge-base stats and dry-run state.
- Dry-run mode (`DIOSCURI_DRY_RUN=1`): full boot with zero platform/LLM tokens
  — KB sync and health endpoint only.
- Hardened Docker deployment: multi-stage image, non-root user, read-only
  rootfs, `cap_drop: ALL`, `no-new-privileges`, memory/CPU limits, healthcheck.
- CI workflow (typecheck, unit tests, no-push Docker build), MIT license,
  English + Russian READMEs, security and architecture documentation.
