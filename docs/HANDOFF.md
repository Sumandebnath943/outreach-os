# OutreachOS — HANDOFF

> **Read this first.** This is the living state file for any new session or agent (Claude, Codex, a human).
> **Update it at the end of every task**: change "Current state", move items between Done and Pending, and add a line to the Change log and to Decisions where relevant.
> The full product reference is [PROJECT_BIBLE.md](PROJECT_BIBLE.md). The live setup and troubleshooting steps are in [PRODUCTION_OPERATIONS.md](PRODUCTION_OPERATIONS.md).

Last updated: **18 Dec 2026**. Migrations **001–020** are applied and verified in production Supabase. Arc is live (`809da6b`, `ARC_LIVE_SEND=true`, `ARC_TEST_RECIPIENT` removed) with default résumé `Suman Debnath - Resume Nov 2026.pdf`, ChatGPT/Claude-style Web Chat (Option A `68px` floating corner mascot, no per-message Read aloud, Voice mode retained, inline Draft Editor), Arc Brain + editable `arc_memory`, strict phrasing/honesty guardrails, HTML/UTM emails, executive editorial signature, Approach 1 OutreachOS funnel integration with tailored same-thread follow-up nudges, and Groq rate-limit failover + task-scoped prompts.

**18 Dec 2026 Arc Groq failover & token-efficiency pass (`809da6b`).** Resolved Telegram `"Arc could not reach its writing or vision model"` failures caused by Groq Free Tier's 8,000 TPM cap per model and ~974 hidden reasoning tokens per call. Split `arcJson` in [model.ts](../src/lib/server/arc/model.ts) into four task-scoped system prompts (`vision`, `classify`, `chat`, `email`) so vision OCR and short classifiers no longer carry the full email-writing prompt, set `reasoning_effort: "low"` for `openai/gpt-oss-*` models, added instant automatic failover from `openai/gpt-oss-20b` to `openai/gpt-oss-120b` (separate 8,000 TPM bucket on the same Groq account) on HTTP 429 / 5xx / network errors / `json_validate_failed` plus one `retry-after` backoff retry, and deduplicated triple-repeated rules across [brain.ts](../src/lib/server/arc/brain.ts), [lookup.ts](../src/lib/server/arc/lookup.ts), and [agent.ts](../src/lib/server/arc/agent.ts) while retaining 100% of verified facts, persona, and guardrails. Added 3 unit tests in [arc.test.ts](../test/arc.test.ts). Passed `eslint`, `tsc --noEmit`, all **219 tests** (30 Arc cases + 52 worker simulations), and `npm run build`. Pushed `809da6b` to `origin/main`, mirrored to `sumandebnath944/outreachos`, and verified Production Ready on Vercel (`outreachos.houseofnamus.com`).

**17 Dec 2026 Arc Brain, HTML/UTM & live go-live pass (`f451259`).** Built Arc's Brain & editable Memory layer (`arc_memory` in [migration 019](../supabase/migrations/019_arc_brain.sql) + [brain.ts](../src/lib/server/arc/brain.ts)) seeded with Suman's verified Nov 2026 résumé + full portfolio (9+ yrs brand & growth marketing, 21-person team, annual vendor budgets, substantial traffic growth, 20+ program/project launches, early experience with a solo page with 82K+ followers in 2014, 28+ AI products shipped solo, Google Buildathon Prototype Shipper badge, Oxford AI cert) and non-negotiable honesty/positioning rules (frame adjacent roles confidently via transferable strengths, never fabricate, never apologize for gaps, auto-rewrite once if verifier flags any unsupported claim, pause to ask on unrelated `no_match` roles or CTC-required JDs, never name PIBM in opener). Upgraded [email-format.ts](../src/lib/server/arc/email-format.ts) and [delivery.ts](../src/lib/server/arc/delivery.ts) to send `multipart/alternative` HTML + plain text (nested in `multipart/mixed` for PDF attachments) with hyperlinked anchor text, OutreachOS UTM + `ref=` beacon tags (`ref=<company>.<person>.arc-apply`), and a Clean Executive Editorial HTML signature (28+ AI products shipped solo). Upgraded Telegram to hyperlinked HTML drafts and Web Chat (`/arc`) with rich draft previews, an editable **Brain & Memory** panel, and 1-click **Replace résumé PDF** control. Uploaded `Suman Debnath - Resume Nov 2026.pdf` directly to private Supabase Storage as Arc's default résumé and switched Vercel Production to live mode (`ARC_TEST_RECIPIENT` removed, `ARC_LIVE_SEND=true`). Passed `eslint`, `tsc --noEmit`, and all **213 tests** (24 Arc cases + 52 worker simulations).

**17 Dec 2026 Arc reliability pass (local).** Fixed the Telegram and Web Chat draft/confirmation loop, mic `Permissions-Policy` block on SPA navigation, and missing chat management. Drafts now persist as active pending state with 1-click **Send now** / **Discard** buttons (and accept natural `"send it"`, `"yes"`, edits, bare email addresses, bare PDFs, and Telegram swipe-to-reply without `"Use "` or `"Continue:"` prefixes). Added a persisted **Auto send / Approval gate** toggle (`/mode`, `/auto`, `/approval` on Telegram and header toggle in `/arc`), **+ New chat** / **Chats switcher** / **Delete chat** on Web Chat (plus `/new` and `/clear` on Telegram, soft-archiving turns so `arc_sends` receipts stay intact), `Permissions-Policy: microphone=(self)` across `/:path*` in [next.config.ts](../next.config.ts) with mic permission diagnostics, OOS writing context (`sequence_templates`, full vs short `email_signature`, and `leads` contact resolution), Telegram typing indicators and spent-button cleanup, Web Chat Enter-to-send and Copy draft, and a 1-click **Send anyway** override for 24-hour repeat sends (with pilot test inbox repeats allowed automatically). Added [migration 018](../supabase/migrations/018_arc_reliability.sql) for the owner to run in Supabase SQL Editor. Passed `eslint`, `tsc --noEmit`, all **209 tests** (including 20 Arc cases and 52 worker simulations), and `npm run build`.

**17 Dec 2026 Arc planning pass.** Feasibility and the initial system prompt are recorded in [Arc feasibility and build plan](ARC_PLAN.md). The review covered the checkout, provider documentation and the supplied mascot.

**Arc implementation pass 1.** Added the Arc-only schema, private files, Groq prompt, workspace lookup tools and Gmail send controls in the checkout. Web and Telegram integration and validation follow. No Arc migration or live send was run.

**Arc implementation pass 2.** Added the signed-in chat and supplied mascot, private file uploads, shared clarification flow, and an authenticated inbound adapter for the existing Telegram bot. Added mocked email-flow tests. The production bot, Groq accounts and Gmail settings have not been changed. See [Arc operations](ARC_OPERATIONS.md) for setup and staged verification.

**Arc verification pass.** Passed `npm run check` (189 tests, including 11 Arc cases), `npm run simulate` (52 worker simulations), and the final `npm run build`. Migration 017 passed embedded PostgreSQL checks for its access controls and send claims. A signed-in browser session completed a chat turn with mock OOS data and verified the mascot and composer. Live sends remain disabled. The separate Groq key, production migration, Telegram webhook and controlled inbox pilot are pending.

**Arc character pass.** Replaced the reference PNG with a constructed, animated mascot for the web chat. Added general conversation and a witty, respectful persona shared by web and Telegram. Email drafting retains its professional voice and existing send controls. Passed `npm run check` (190 tests) and `npm run build`. Verified the wave, mouth animation and Read aloud control in local draft mode. Added [owner setup inputs](ARC_OPERATIONS.md#what-the-owner-supplies) to the pilot instructions. Production setup and the controlled inbox pilot remain pending.

**Arc face and voice pass.** Adjusted the face, sash and wave layers while retaining Arc's design. In the local browser, both eyes and the mouth remained exposed during the wave, the mouth animated on a chat reply, and the on-device voice started and stopped. Added optional Gemini Puck playback for short casual replies with an energetic or calm direction. Groq Whisper is speech-to-text, and Arc's Groq account remains the text and vision provider. `npm run check` passed all 197 tests, including the mocked Puck request and private reply checks. `npm run build` passed. Live Puck audio awaits a configured `ARC_GEMINI_TTS_KEY`. See [Arc operations](ARC_OPERATIONS.md).

**Arc hands-free pass.** Owner reported adding the separate Arc Groq and Gemini keys locally and to Vercel; the local variables are present. Added opt-in web voice chat while keeping each new session in text mode. Spoken email requests draft first and need an explicit button choice in text mode to send. Verified a synthetic greeting through live Gemini Flash-Lite transcription and verified Puck playback in the local browser with fixture data. `npm run check` passed 202 tests and `npm run build` passed. The local pilot inbox was configured in ignored `.env.local`, with live sending off. The owner confirmed the existing Telegram bot is dedicated to OOS. See [Telegram .env setup](ARC_OPERATIONS.md#telegram-env-setup) for private chat pairing and registration after deployment.

**Arc setup check.** Verified all three migration 017 tables and the private Arc bucket through production Supabase reads. Local Arc starts in pilot mode with Puck advertised, the microphone worklet available, and unauthenticated requests rejected. Both Arc provider keys responded successfully. Both GitHub main branches remain at `ec6236f`, and both production hostnames return 404 for `/arc` and `/api/arc`. The owner reported setting Vercel variables, but the current deployment cannot expose Arc's runtime settings. Telegram reports an empty webhook URL. Publish the Arc code through source main and the mirror before registering the webhook or running the controlled-inbox pilot.

**Arc local preview.** Started the built app on `http://localhost:3000/arc` and left it running on loopback. Authenticated read-only checks returned HTTP 200 for the page and API and confirmed pilot mode with Puck available.

**Arc sidebar fix.** Static dashboard pages had retained the build-time Arc flag. The sidebar now reads Arc availability from the existing runtime dashboard status request. All 202 tests and the production build passed. Restarted the local preview on port 3000 and verified that the Settings sidebar contains Arc, `/arc` returns 200, and the local preview is in pilot mode.

**Arc scrolling fix.** Removed the fixed-height transcript and its inner scrollbar. The welcome state starts at the top and keeps the mascot and prompts visible at the reported desktop height. Long conversations scroll with the page and keep the composer within reach. Verified the welcome state, a multi-turn chat and a mobile viewport in the browser with fixture data. All 202 tests and the build passed. Restarted the port 3000 preview and confirmed pilot mode.

**Arc production rollout.** [Source PR #3](https://github.com/Sumandebnath943/outreach-os/pull/3) merged the Arc-only release. The [sync workflow](https://github.com/Sumandebnath943/outreach-os/actions/runs/50005308359) advanced the mirror to `7bde6ee`. When the Git event produced no build in the active project, started a production deployment directly from that exact mirror commit. [Vercel reported Ready](https://vercel.com/sumandebnath944-3487s-projects/outreachos/J7TWWZd2qdeDEvmUbqcBj4c3cxUD). Both public hostnames returned authenticated pilot mode with Puck available. Vercel Production has `ARC_LIVE_SEND=false` and one approved `ARC_TEST_RECIPIENT`. Registered the existing OOS bot webhook, verified the owner pairing and signed route, and confirmed unsigned requests returned 401. Gmail accepted one pilot message at 13:39 IST on 17 Dec and Arc persisted its send receipt. The owner confirmed it arrived in the pilot inbox.

**Arc Telegram test check.** Rechecked that production was in pilot mode and Telegram showed the registered webhook with zero queued updates and no reported error. Asked the owner to send a pipeline request and a draft-only request from the private bot chat. No incoming turns were observed during the watch window, and the send history still showed only the original pilot. A real message from the private owner chat is needed to complete this check.

---

## 1. Current state (one glance)

| Item | State |
|---|---|
| Source repo | [Sumandebnath943/outreach-os](https://github.com/Sumandebnath943/outreach-os), branch `main` |
| Deployment mirror | [sumandebnath944/outreachos](https://github.com/sumandebnath944/outreachos), branch `main`. Source pushes flow through [Sync OutreachOS mirror](https://github.com/Sumandebnath943/outreach-os/actions/workflows/mirror-outreachos.yml). |
| Production | [outreachos.houseofnamus.com](https://outreachos.houseofnamus.com), served by [outreachos on the second Vercel account](https://vercel.com/sumandebnath944-3487s-projects/outreachos). The generated hostname is `outreachos-sooty.vercel.app`. |
| Visual direction | **Pipeline layout retained.** Night Ledger warm charcoal content, ivory sidebar, brass primary actions; stronger stage tints/headers/outlines and shared semantic/category colors. Templates uses editor/preview panes; Prechecks uses colored count filters and expandable help. Settings grid retained. **Signal Arc** is the selected logo; it sits above/outside the minimal sign-in card and is shared with navigation/favicon. |
| Database | Existing Supabase project. Migrations **001–020 applied** and verified (`arc_profile` with Nov 2026 résumé + `send_mode`, `arc_sessions`, `arc_memory`, `leads.lead_source`, `leads.arc_followup_nudged_at`, `arc_sends.lead_id`). |
| Scheduler | Supabase Cron (`009`). `outreachos-worker-weekdays` runs every 10 min Mon–Fri UTC, `outreachos-worker-weekends` hourly at minute 07 UTC on weekends, and `outreachos-cleanup` daily (`010`). |
| Mode | **AUTO_PILOT** observed on 6 Dec. Warm-up configuration starts at 10/day, ramps to 20 and 30, then 45. |
| Holidays | `skip_holidays` on (US federal + India), out-of-office auto-resume on |
| Gmail | Connected (OAuth, `gmail.send` + `gmail.readonly`) |
| Telegram | Existing reply alerts and digest. Arc's incoming webhook is registered and verified for the owner's private chat. |
| Groq AI | Working: campaign reply triage (`GROQ_API_KEY`, `openai/gpt-oss-20b`) and Arc separate Groq account (`ARC_GROQ_API_KEY`, `openai/gpt-oss-20b` with instant `openai/gpt-oss-120b` failover + `qwen/qwen3.8-27b` vision, `reasoning_effort: "low"`, task-scoped prompts). |
| Arc | **Live** (`809da6b`, `ARC_LIVE_SEND=true`, `ARC_TEST_RECIPIENT` removed) on both production hostnames and Telegram. Default résumé `Suman Debnath - Resume Nov 2026.pdf` stored privately; Arc Brain + editable `arc_memory`; HTML/UTM emails + Clean Executive Editorial signature; ChatGPT/Claude Web Chat with inline Draft Editor, Option A `68px` floating corner mascot, and Voice mode (no per-message Read aloud); Approach 1 OutreachOS funnel integration (`lead_source='ARC'`, 4-business-day Telegram follow-up nudges). |
| CI | GitHub Actions CI passed for `809da6b` on [Sumandebnath943/outreach-os](https://github.com/Sumandebnath943/outreach-os/actions/runs/50285250877). |
| Deploy | Both `main` branches reached `809da6b` through [the mirror workflow](https://github.com/Sumandebnath943/outreach-os/actions/runs/50285250849). Vercel Production (`outreachos.houseofnamus.com` / `outreachos-sooty.vercel.app`) is Ready. |
| Tests | Commit `809da6b` passed `npm run lint`, `npm run typecheck`, **219 tests** across 18 files (including 30 Arc cases and 52 mocked worker simulations), and `npm run build`. |
| Leads in prod | **294 leads** visible at cutover. The new deployment uses the existing Supabase data and queue state. |
| Production verification | Public site, sign-in, pipeline data and connected Gmail were observed on the new deployment. Verification used read-only production checks and local worker simulations. |

### Worker check after cutover

- At **1:37:19 a.m. IST on 6 Dec**, the shared worker timestamp advanced. [The new Vercel project's logs](https://vercel.com/sumandebnath944-3487s-projects/outreachos/logs) showed a completed cron run and Gmail quota errors on individual reply checks. A single read-only Gmail API request worked at 1:46 a.m. The quota metric was truncated in the original logs shared with the agent.
- The **9:37 a.m. IST** run completed on the new project with **122/125** reply checks successful and **zero** sends. Three checks hit Gmail API **Total Query Cost / Units per minute per user** (403). An independent Gmail read succeeded at **9:43 a.m. IST**.

### Gmail quota fix deployment

- Background scans charge a **4,500-unit budget per run** using Gmail's method and request-format costs. This leaves 1,500 units of headroom against the published 6,000-unit per-user, per-minute limit for live pre-send verification and other Gmail calls. Threaded delivery notices use one full-thread fetch to bound their cost. [Gmail API quotas and costs](https://developers.google.com/workspace/gmail/api/guides/quotas#per-method-quota-unit-costs)
- Gmail quota-related 403s and HTTP 429s stop background checks for the run. The existing batches save `last_reply_checked_at` for completed checks, so failed and deferred leads retain their place in the oldest-first scan. Invalid or revoked credentials still prompt reconnection. The worker uses the existing Supabase Cron schedule and verifies due follow-ups against the live inbox before sending.
- After deployment, use the next two scheduled runs for read-only verification. Confirm the deployed commit, a completed `cron` entry in Vercel, and an advancing `system_settings.last_queue_run_at`. Check that `[queue] metrics` reports `replySync.quotaUnits` at or below 4,500 and that any early stop has the expected `replySync.stopReason`. Use read-only timestamps to confirm previously failed or deferred leads are picked up oldest first and only successful checks advance their stamps. If a live verification fails during a natural dispatch attempt, cross-check the run report against send history for that follow-up. [Production verification steps](PRODUCTION_OPERATIONS.md#supabase-cron-and-worker-checks)

---

## 2. Done (high level, oldest → newest)

1. Full review against the PRD; kept the local implementation over GitHub v1 (security issues in v1), replaced via PR #1.
2. Bug and security fixes:
   - cron auth;
   - open redirect → signed clicks;
   - header-injection-safe MIME;
   - Basic auth + CSRF;
   - production lock;
   - RLS + grants.
3. ESLint flat config, Vitest unit tests, GitHub CI.
4. Bot-click/open filtering. Late-reply detection (30 days after ghosting).
5. Owner email updated; phone numbers removed.
6. Deployment: Supabase keys (`sb_secret_`), env vars, Google OAuth privacy/terms pages, custom domain.
7. Simulation harness (fake Supabase, Gmail and clock) and live-test runner (`scripts/live-test.ts`).
8. UTM tags (company, person, stage) on every tracked link; stage re-stamped at click.
9. Analytics page (rates by touch, track, region; daily sends).
10. Telegram reply alerts, daily digest, Gmail thread links.
11. Scheduler moved from GitHub Actions to Supabase pg_cron. The separate GitHub queue-worker workflow is now manual-only.
12. Auto-Pilot default.
13. Delay notices (DSN) ignored; only real failures count as bounces.
14. Groq AI reply triage (keyword fallback).
15. Out-of-office auto-resume (max 2 per lead).
16. US/India holiday calendar + extra blackout dates.
17. Sender warm-up ramp.
18. Shared text signature with labelled, tracked links (Portfolio · Résumé · LinkedIn).
19. Copy rewrite in the owner's job-seeker voice; one Touch 1 per role track (`012`). 9+ yrs incl. products on the AI tracks; employer only as "in my current role".
20. Live test rounds: no-reply full sequence, positive reply, OOO, warm path. All passed; recipient-side threading works with realistic gaps.
21. Readable `ref=<company>.<person>.<stage>-<touch>` label for portfolio visitor alerts; lead ID moved to `oid=` (no portfolio code change).
22. Public home page with sign-in (signed session cookie), `/pipeline` route, Sign out, Privacy/Terms links. CI lockfile fixed.
23. Docs added:
    - `docs/HANDOFF.md`;
    - `docs/PROJECT_BIBLE.md`;
    - `docs/PORTFOLIO_HANDOFF.md`;
    - `docs/OutreachOS_Deck.pptx`;
    - `docs/leads-template.csv` (header only) + `docs/leads-template-example.csv` (example rows, do not upload);
    - `docs/CODEX_PROMPT.md` (hand-off prompt for Codex/ChatGPT + how to check tests).

24. Lead-management upgrade deployed and verified; see `docs/UPGRADE_013.md` for scope and validation. Production retains 299 leads, 294 approved, zero pending; quota shows nine test sends and one outreach send, including one bounce. No outbound messages or live worker runs were triggered by implementation or verification.

25. Signal Arc branding and Night Ledger UI refinement: shared tones in `src/lib/theme.ts`, colored pipeline panels, consistent status/category/metric colors, Templates/Prechecks decluttering and Settings section accents. Responsive fixes cover pagination, long badges, recipient-window fields and the extra Disconnect action for database-backed Gmail credentials. Template discard resets inherited edits when switching between tracks sharing a master. Local review covers eight pages at 320/390/768/1440px, populated dossier/email history, empty/error states and 18 chip contrast pairs. App `09f1af1` passed CI/Vercel and all 37 live checks. Production sending/data/settings were untouched. See `docs/UI_VISUAL_REVIEW_2026-11-19.md`.
26. Implemented and deployed quota-aware Gmail reply scanning, successful-check-only timestamp batches, and retry ordering. Verified the source-to-mirror-to-Vercel release and both public hostnames.
27. Added Arc web chat and mascot, OOS read tools, prompt-backed image and email handling, private PDF attachments, independent Arc send records, and owner-only Telegram updates. Added mocked flow coverage and tested migration 017 in embedded PostgreSQL with representative OOS tables and roles.
28. Overhauled Arc reliability (`86336a7`, `018_arc_reliability.sql`): stateful drafts with 1-click Send/Discard, natural follow-ups without command prefixes, persisted Auto/Approval send mode toggle, Web chat sessions (+ New chat / Chats / Delete chat) + Telegram `/new`/`/clear`, Voice Chat `Permissions-Policy: microphone=(self)` fix, OOS template/lead context, and 24h repeat-send warning with 1-click **Send anyway**.
29. Built Arc's verified Brain & editable `arc_memory` (`f451259`, `019_arc_brain.sql`), fit-first transferable positioning with zero fabrication and honesty auto-rewrite, `multipart/alternative` HTML + plain-text emails with hyperlinked OutreachOS UTM/beacon links and Clean Executive Editorial signature, uploaded the Nov 2026 default résumé PDF to private storage, and switched Vercel Production to live Arc sending (`ARC_LIVE_SEND=true`).
30. Redesigned `/arc` Web Chat into a spacious ChatGPT/Claude layout with collapsible chat sidebar, inline Draft Editor, and enforced strict phrasing guardrails + concise OOS template voice (`8a55284`).
31. Removed per-message Read aloud (retained Voice mode), docked Arc as a single `68px` animated bottom-right companion (Option A), and wired Approach 1 OutreachOS funnel integration (`207c2c5`, `020_arc_funnel.sql`) with `lead_source='ARC'`, violet `ARC` badge, `?oid=` tracking, worker reply/bounce detection, and 4-business-day Telegram follow-up nudges with 1-tap tailored same-thread replies.
32. Added Groq rate-limit resilience (`809da6b`): task-scoped system prompts (`vision`, `classify`, `chat`, `email`), `reasoning_effort: "low"` for `openai/gpt-oss-*`, instant `20b → 120b` failover, network-error recovery, and `retry-after` backoff retry.

---

## 3. Pending / follow-ups

| # | Item | Owner | Notes |
|---|---|---|---|

| P1 | Verify Gmail quota behavior on scheduled runs | agent/owner | Use read-only worker logs and timestamps to verify the quota cap and retry ordering. See [Gmail quota fix deployment](#gmail-quota-fix-deployment). |
| P2 | Enrich source data as needed | owner | The November CSV audit found missing company names, role openings, icebreakers and named greetings. Check current data before planning a new import. |
| P3 | Optional: shorter weekday cron interval | owner | Current interval is 10 minutes. Compare Active CPU and reply latency on the new project before changing the schedule. |
| P4 | Extend India festival dates beyond 2027 | agent | `src/lib/holidays.ts` (`INDIA_FESTIVALS`) before Dec 2027 |
| P5 | Watch the first real sends: deliverability, bounces, replies | agent/owner | Analytics page; Telegram |
| P6 | Optional roadmap | — | AI icebreakers on import, A/B subjects, bounce/warm Telegram alerts, multi-user white-label |
| P8 | Reoon and external mailbox verification deferred | owner | Built-in syntax/DNS/suppression checks are implemented in upgrade 014. No external verifier is connected. |
| P9 | Observe live Arc sends, replies & follow-up nudges | agent/owner | Arc is live (`809da6b`, migrations `017–020` applied). Watch the first real Telegram/Web sends, `ARC` funnel cards in `/pipeline`, reply detection, and 4-business-day Telegram follow-up nudges. See [Arc operations](ARC_OPERATIONS.md). |

---

## 4. Decisions (do not re-litigate without the owner)

| Decision | Reason |
|---|---|
| Preserve the current dashboard layout; Night Ledger colors only | Owner rejected all three mockup layouts and explicitly chose colors only (19 Nov). Homepage preference: minimal sign-in. |
| Signal Arc emblem and wordmark; logo outside sign-in card | Owner selected option 05 from five custom SVG directions. One shared brand component prevents drift between public, desktop and mobile surfaces. |
| Shared semantic and category tones across pages | Owner requested stronger accents without color mismatches. Stage, status, track, region, touch and activity meanings are documented in the visual review; color is always accompanied by labels. |
| The original GitHub repository is canonical | All production changes flow from source main through the deployment mirror |
| Plain personal emails, no HTML design or logo | Inbox placement and reply rates; branding lives on the portfolio |
| Job-seeker voice from the owner's own emails; no sales patterns; no employer name in the opener | Owner rejected sales-style copy; an employer name in the opener reads like recruiting |
| AI tracks say "9+ years incl. products", without naming product types | Owner's instruction |
| One email per worker run, 3–6 min random gap, atomic claims | Human pacing, no double-sends |
| Supabase Cron owns live queue scheduling | GitHub Actions handles code sync, CI and an optional manual queue run |
| Cap background Gmail reply scans at 4,500 quota units per run | Keep headroom for live inbox checks and pick up unfinished checks on the next scheduled run |
| AI never sends; negatives stay manual | Owner keeps control; a misread must not bury a lead |
| Arc scope: explicit, owner-requested one-off sends + Approach 1 funnel tracking | Professional Arc sends create/update `leads` (`lead_source='ARC'`, `sequence_active=false`) + `email_logs` so they appear in `/pipeline` with a violet `ARC` badge, get `?oid=` portfolio tracking and automatic Gmail reply/bounce sync, and receive a 4-business-day Telegram nudge with a 1-tap tailored same-thread follow-up draft. Campaign cold templates and OOO auto-sequences never run on `ARC` leads. |
| Arc Brain, honesty & strict phrasing | Zero fabrication, never apologize or admit gaps, lead with verified transferable strengths, pause & ask on `no_match` roles or CTC-required JDs, never name PIBM in opener. Mandatory phrasing enforced in prompt + deterministic check: `vendor budgets` (no rupee figures), `substantial traffic growth` (no percentage), `20+ program/project launches` (no "GTM launches"), `early experience with a solo page with 82K+ followers in 2014` (never name the 2014 page). Concise ~100–160 word OOS voice. |
| Arc HTML/UTM emails & Web Chat UX | Arc sends `multipart/alternative` HTML + plain text with hyperlinked anchor text, OutreachOS UTMs + `oid=` + `ref=`, and the Clean Executive Editorial HTML signature (`28+ AI products shipped solo`). `/arc` uses a ChatGPT/Claude layout with inline Draft Editor, a single `68px` floating bottom-right mascot (Option A), Voice mode retained, and per-message Read aloud removed. |
| Arc Groq rate-limit resilience | Use task-scoped prompts (`vision`, `classify`, `chat`, `email`), `reasoning_effort: "low"` for `openai/gpt-oss-*`, instant `openai/gpt-oss-20b` → `openai/gpt-oss-120b` failover on 429/5xx/network/JSON errors, and one `retry-after` backoff retry to fit cleanly within Groq Free Tier's 8,000 TPM per-model buckets without persona or Brain regressions. |
| `oid` = lead ID; `ref` = readable label | Portfolio alerts readable without changing the portfolio |
| Session cookie sign-in on a home page; Basic still accepted | UX; scripts keep working |
| Auto-Pilot default + warm-up | Hands-off but reputation-safe |
| Never commit `.env`; never put the owner's email in code/fixtures (use env vars `LIVE_LEAD_EMAIL`, `SIM_LEAD_EMAIL`) | Privacy |
| Ask the owner before big changes; push to `main` | Owner's working agreement |

---

## 5. How to work on this repo

```bash
npm ci                    # install (CI uses this; see lockfile caveat)
npm run dev               # local app at :3000 (needs .env.local)
npm run check             # lint + typecheck + full test suite
npm run simulate          # worker simulation with mocked providers
npm run build             # production build
npm run live -- status    # live test leads (reads .env; sends only to plus-addresses of LIVE_LEAD_EMAIL)
```

**Lockfile caveat (Windows):** `npm install` on Windows drops `@emnapi/*` entries, and then CI `npm ci` fails. If you change dependencies, regenerate the lockfile in a clean copy:
```bash
npm install --package-lock-only
```

**Commits:** land changes on the original repository's `main` after CI passes. GitHub Actions mirrors the branch and the second Vercel account builds from the mirror.

**Migrations:** add `supabase/migrations/0NN_*.sql`; the owner runs them in the Supabase SQL Editor. Say so explicitly in your summary.

**Key files:**
- `src/lib/server/sequencer.ts`: worker.
- `src/lib/funnel.ts`: rules.
- `src/lib/render.ts`: copy, links, UTM.
- `src/lib/server/gmail.ts`: Gmail.
- `src/lib/ai.ts` + `server/groq.ts`: campaign reply triage AI.
- `src/lib/server/arc/*`: Arc assistant (`agent.ts`, `model.ts`, `brain.ts`, `email-format.ts`, `funnel.ts`, `delivery.ts`, `lookup.ts`, `store.ts`, `files.ts`, `telegram.ts`).
- `src/components/arc/*`: `/arc` Web Chat UI, floating mascot, inline Draft Editor, Brain & Memory panel, and Voice mode.
- `src/lib/notify.ts`: Telegram text.
- `src/middleware.ts` + `src/lib/session.ts`: auth.

---

## 6. Change log

| Date | Commit | Change |
|---|---|---|
| 2026-11-18 | `dfc5aaa` | Home page + sign-in, `/pipeline`, session cookies, lockfile fix |
| 2026-11-18 | `3a17579` | Readable `ref` label; `oid` param |
| 2026-11-18 | `84fb5a0` | Copy fixes (9+ yrs, candidate-clear openers) |
| 2026-11-18 | `7bc9b4d` | Job-seeker copy rewrite, per-track Touch 1, new signature (`012`) |
| 2026-11-18 | `0729918` | Shared signature with labelled tracked links (`011`) |
| 2026-11-18 | `87b35a0` | HANDOFF, PROJECT_BIBLE, PORTFOLIO_HANDOFF, deck, CSV template, Codex prompt (also triggered the Vercel deploy that `dfc5aaa` missed) |
| 2026-11-18 | (docs fix) | Docs checked against the code: test counts, S7, Hybrid subject, OOO behaviour, HEAD probes, alert latency |
| 2026-11-18 | (read-only audit) | Reconciled first real import (308 → 295), verified genuine SMTP 5.1.1 bounce, 9 test sends + 1 real bounce consuming today's cap, all 294 remaining real leads approved, live connections/auth and 1,180 template renders. Recorded approval API/UI limits and source-data gaps; production unchanged. |
| 2026-11-18 | (local upgrade) | Implemented all approved fixes except deferred email prechecks. Added migration 013 and nine simulation regressions plus a full delivery-notice unit regression covering scale, Trash, suppression, import reports, regional fairness and quota. Deploy only after owner applies migration. |
| 2026-11-18 | `f0c922f` | Owner confirmed migration 013 and authorized push. CI and Vercel succeeded; twelve read-only production page/API checks and schema checks passed. Counts: 299 leads, 294 approved, zero pending, quota 9 test + 1 outreach = 10/10. No sends, approvals or live worker runs triggered. |
| 2026-11-18 | (upgrade 014) | Built free prechecks and a light workspace based on reviewed Linear/Attio/Carbon guidance; owner selected light direction. 150 tests and production build pass. All 299 original leads removed after private backup; suppression retained. Production E2E validation in progress. |
| 2026-11-18 | `8957fcd`, `4fb44da` | Deployed free prechecks/light workspace, then final dispatch guards and deletion quota fix. 153 tests + CI/build green; 12 real emails only to test-inbox aliases. Real positive/OOO replies, resumed touch, both T2 branches, four-touch threading, tracking, management, auth and Telegram verified. All original/test leads removed, original settings restored; quota 22/10 remains accurate after deletion. |
| 2026-11-19 | `1d63c08` | Kept all dashboard structure/controls intact and applied warm charcoal/ivory/brass tokens with eight distinct stage identities and readable status colors. Replaced the homepage with owner-selected minimal sign-in. Lint/types, all 153 tests, production build, local sign-in/error handling, paging/drafts/Trash and desktop/mobile checks passed. No data, queue, sending logic or settings changed. CI/Vercel green; all 13 live browser checks passed with zero page errors. |
| 2026-11-19 | `03f378f`, `09f1af1` | Owner selected Signal Arc. Added shared brand/semantic tones, stronger stage panels, colored Analytics, wider Templates editor/preview with expandable secondary controls, compact Prechecks summaries/help, and Settings section identity. Fixed inherited-template discard, status/metric color drift and narrow-screen overflow, including production's additional Gmail action. Validation: 153 tests/build, nine legacy browser groups, 24 expanded groups, 18 contrast pairs; CI/Vercel green and all 37 final live checks passed with zero page errors. No lead/settings mutations. |
| 2026-12-01 | `8061624` | Applied migration 016 and deployed reply-check batching and worker phase metrics. Production application and the next scheduled run passed validation. |
| 2026-12-06 | `813c29e` | Seeded the second GitHub repository, moved the production subdomain to the second Vercel project, and verified a mirror-triggered deployment. Same Supabase data and Gmail settings were visible after cutover. Worker simulation passed 46 tests. New-project logs confirmed a completed scheduled run at 1:37 a.m., with Gmail quota errors during reply checks. |
| 2026-12-07 | `ec6236f` | Deployed the Gmail reply-scan quota budget, rate-limit handling and successful-check-only timestamp writes. Passed lint, types, 178 tests, 52 mocked worker simulations and the production build. Source CI, mirror sync, mirror CI, the second Vercel deployment and both public hostnames passed verification. |
| 2026-12-17 | (feasibility) | Reviewed Arc's data sources, Gmail attachment support, inbound Telegram compatibility, Groq vision, and the owner-provided mascot. Documented the build sequence, proposed prompt and rollout checks. Docs only. |
| 2026-12-17 | (local implementation) | Built opt-in Arc chat, private files, Groq vision and writing, guarded Gmail sends, Arc history and owner-only Telegram input. The local browser displayed the supplied mascot and returned a pipeline snapshot against a fixture database. The production migration, webhook and owner-inbox pilot are pending. |
| 2026-12-17 | (Arc character and persona) | Built Arc's animated mascot from the visual reference. Verified wave, silent mouth movement on reply and the opt-in Read aloud control in a signed-in local browser. Added general conversational routing and a test confirming casual requests do not call email sending. Recorded the owner inputs for Groq, Telegram and the inbox pilot. |
| 2026-12-17 | (Arc face and voice) | Kept Arc's face clear during talking and waving and added optional Gemini Puck playback. Verified browser animation and local voice controls, passed 197 tests and the production build. Live Gemini playback is pending the owner-provided key. |
| 2026-12-17 | (Arc hands-free) | Added opt-in voice turns, pause detection, Gemini Flash-Lite transcription, automatic playback and explicit text-mode send approval for voice drafts. Verified a synthetic voice clip through the authenticated local Arc route and Puck playback in the browser. Configured the local pilot recipient privately. Read-only checks found no registered Telegram webhook and no Arc schema exposed by the production API. |
| 2026-12-17 | (Arc setup verification) | Read-only checks confirmed migration 017, the private Arc bucket, both provider keys, and authenticated local pilot mode. Both production hostnames still lack Arc routes and the bot webhook is unset. No pilot send was attempted. |
| 2026-12-17 | `7bde6ee` | Arc-only release passed source and mirror CI. Deployed the exact mirror commit to the active Vercel project with unrestricted Arc sending off. Verified both production aliases, the Telegram webhook and owner pairing. Gmail accepted one pilot email and Arc persisted its receipt. |
| 2026-12-17 | `86336a7` | Pushed Arc reliability pass to source `main` after owner applied migration `018_arc_reliability.sql`: stateful drafts, 1-click Send/Discard, natural follow-ups, Auto/Approval gate mode toggle, Web New Chat / Chats switcher / Delete Chat + Telegram `/new`/`/clear`, mic `Permissions-Policy: microphone=(self)` fix, OOS templates/signature/lead context, Telegram typing/button cleanup, Web Enter-to-send, and 24h repeat-send warning + Send anyway override. Lint, typecheck, 209 tests, and production build passed. |
| 2026-12-17 | `f451259` | Built & pushed Arc Brain & editable Memory (`019_arc_brain.sql`), fit-first transferable positioning + honesty auto-rewrite + `no_match`/CTC pause, multipart HTML + OutreachOS UTM/beacon links + Clean Executive Editorial signature, Telegram HTML links, Web Brain/Memory + 1-click Résumé UI, seeded Nov 2026 résumé PDF in private storage, and switched Vercel Production to live sending (`ARC_LIVE_SEND=true`, removed `ARC_TEST_RECIPIENT`). Lint, typecheck, 213 tests, and production build passed. |
| 2026-12-17 | `8a55284` | Redesigned `/arc` Web Chat into spacious ChatGPT/Claude layout (non-clipping full viewport, collapsible chat sidebar, slim 1-row top bar, single Arc mascot, slim auto-growing composer, inline Draft Editor with Save changes / Save & Send), enforced exact phrasing guardrails (`vendor budgets`, `substantial traffic growth`, `20+ program/project launches`, `early experience with a solo page with 82K+ followers in 2014`, blocking the 2014 page name, rupee budget figures, and traffic percentages), and tightened email voice/length to match OOS templates (~100–160 words). Lint, typecheck, 215 tests, and production build passed. |
| 2026-12-17 | `207c2c5` | Removed per-message Read aloud (kept Voice mode), moved Arc to a `68px` floating bottom-right corner companion (Option A), and wired Approach 1 OutreachOS funnel integration (`020_arc_funnel.sql`): professional Arc sends track in `leads` (`lead_source='ARC'`, `sequence_active=false`) + `email_logs` with `?oid=` portfolio telemetry, violet `ARC` pipeline badge, worker reply/bounce sync, and 4-business-day Telegram follow-up nudges with 1-tap tailored same-thread drafting. Lint, typecheck, 216 tests (incl. 52 worker simulations), and production build passed. |
| 2026-12-18 | `809da6b` | Added Groq rate-limit resilience and token efficiency: task-scoped system prompts (`vision`, `classify`, `chat`, `email`), `reasoning_effort: "low"` for `openai/gpt-oss-*`, instant `openai/gpt-oss-20b` → `openai/gpt-oss-120b` failover on 429/5xx/network/JSON errors, one `retry-after` backoff retry, and deduplicated Brain/task prose without dropping any facts or guardrails. Lint, typecheck, 219 tests (30 Arc + 52 worker simulations), and production build passed; CI, mirror sync, and Vercel Production Ready verified. |
| earlier | — | See `git log` |
