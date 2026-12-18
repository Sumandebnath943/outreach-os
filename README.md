# OutreachOS

> **Current upgrade:** apply migrations through **020_arc_funnel.sql**. See [Arc operations](docs/ARC_OPERATIONS.md), the [worker CPU rollout and rollback guide](docs/WORKER_CPU.md), and the [email precheck upgrade](docs/UPGRADE_014.md).
>
> **Live deployment:** source main syncs to the second GitHub repository, and Vercel deploys from that mirror. Start with the [handoff](docs/HANDOFF.md) and [production operations guide](docs/PRODUCTION_OPERATIONS.md).

A self-hosted job search and cold outreach funnel CRM for **Suman Debnath**. It is aimed at Senior Brand Marketing Manager, AI PMM and AI PM roles in India and the US.

It treats the job hunt like an outbound sales pipeline:

- **CSV import:** bulk lead import with deduplication and automatic role-track assignment.
- **Sending:** a 4-touch conditional sequence sent through Gmail (in the same thread) or Resend.
- **Tracking:** email opens, link clicks, and portfolio browsing (`?oid=<lead id>`, plus a readable `?ref=` label).
- **Funnel:** an 8-stage state machine. Any reply detected in Gmail stops the sequence immediately.

```
Next.js 15 (App Router) · Supabase Postgres · Gmail API (OAuth2) / Resend · Tailwind v4
```

## What's inside

| Area | Path |
|---|---|
| SQL schema + seeded master sequence | `supabase/migrations/001_init_outreach_os.sql` |
| Runtime extensions (send windows, jitter gate, RPCs, RLS) | `supabase/migrations/002_runtime_extensions.sql` |
| Hardening (`archived_at`, capped page list, RPCs locked to the service role) | `supabase/migrations/003_hardening.sql` |
| Contact details (outreach address, no phone number) for an existing database | `supabase/migrations/004_contact_details.sql` |
| Explicit table grants for the server role (needed on newer Supabase projects) | `supabase/migrations/005_service_role_grants.sql` |
| Master worker (reply kill-switch → ghost archive → quota → window → jitter → claim → send) | `src/lib/server/sequencer.ts` |
| Pure funnel rules (branching, templates, stage side effects, reply cutoff) | `src/lib/funnel.ts` |
| Reply triage, bot filtering, provider error classes | `src/lib/signals.ts` |
| RFC 2822 MIME builder (`In-Reply-To` / `References`, RFC 2047 headers) | `src/lib/server/mime.ts` |
| Gmail send, Message-ID read-back, thread and inbox reply/bounce detection | `src/lib/server/gmail.ts` |
| Template merge, text/HTML rendering, tracked links | `src/lib/render.ts`, `src/lib/server/tracking.ts` |
| Business-day and timezone windows | `src/lib/schedule.ts` |
| Arc assistant (Web Chat, Telegram webhook, Brain/Memory, HTML/UTM emails, funnel sync, Groq failover) | `src/lib/server/arc/*`, `src/components/arc/*`, `supabase/migrations/017–020` |
| Portfolio tracker component | `docs/PORTFOLIO_SNIPPET.md` |

### Dashboard views
- **`/` Pipeline:** an 8-column drag-and-drop Kanban. Each card shows Geo, Track, Touch, and Opens/Clicks/Pages counts. Click a card to open the Lead Dossier drawer. It shows the sent thread, the telemetry timeline, the stage and sub-stage, reply triage actions, notes, and pause/resume controls.
- **`/approvals`:** paginated Pending/Approved/Held tables with exact totals and message review drawers. Approve selected or all matching contacts across pages. Approval does not run the worker.
- **`/prechecks`:** syntax, DNS mail routing and suppression checks before approval/sending, with reasons, warnings, automatic retries and paginated bulk processing. Passed means domain routing exists; it does not verify a mailbox.
- **`/leads`:** searchable, filterable and sortable paginated directory; bulk pause, archive, export and Trash. Dedicated `/leads/:id` details pages. Trash is retained for 30 days; restored records remain paused.
- **`/import`:** drag-and-drop CSV import with automatic header mapping, a duplicate preview, Geo/Track overrides, and a sample CSV.
- **`/templates` Sequence Studio:** edit T1, T2A (warm), T2B (cold), T3 and T4 for each role track, with a live preview. Role tracks inherit `HYBRID_DEFAULT` until you fork a touch.
- **`/arc` Arc Assistant:** private ChatGPT/Claude-style web chat with collapsible chat sessions, Auto send / Approval gate toggle, inline Draft Editor, editable Brain & Memory panel, 1-click default résumé PDF upload, hands-free Voice mode, and a `68px` floating bottom-right animated companion (mirrors the same Arc agent available on Telegram).
- **`/settings`:** caps, jitter, send windows, provider, sender identity, Gmail connect, and the portfolio snippet with your URL pre-filled.

The persistent top bar shows Total, Active, Warm, Triage, Interviews and Today's Quota. It also holds the Approval Gate / Auto-Pilot toggle and the **Sync Replies & Run Queue** button.

## API

| Route | Method | Purpose |
|---|---|---|
| `/api/leads` | GET · POST · PATCH · DELETE | Kanban list, manual create, stage/sub-stage/notes/pause/`action: resume_sequence`, delete |
| `/api/leads/:id` | GET | Dossier: lead, email thread (pixels stripped), events |
| `/api/leads/import` | POST | `{ rows, overrides, dryRun }`: normalise, dedupe, queue Touch 1 |
| `/api/cron/process-queue` | GET · POST | Master worker. Requires `Authorization: Bearer $CRON_SECRET` |
| `/api/queue/run` | POST | Same worker, triggered from the dashboard |
| `/api/approvals` | GET · POST | Due drafts; `save_draft`, `reset_draft`, `approve`, `unapprove`, `pause` |
| `/api/track/open` | GET | 1×1 GIF, `no-store`. Promotes to WARM at 2+ opens |
| `/api/track/click` | GET | HMAC-signed redirect. Promotes to WARM, then 302 |
| `/api/track/portfolio` | POST · OPTIONS | CORS beacon `{ ref, path, type, durationSec }` |
| `/api/templates` | GET · PUT · DELETE | Read and upsert templates; delete role-track overrides |
| `/api/settings` | GET · PUT | Mode, caps, windows, provider, identity |
| `/api/stats` | GET | KPI bar |
| `/api/arc` | GET · POST · PATCH · DELETE | Authenticated Arc web chat turns, sessions, send mode, Brain memories, inline draft edits, uploads & Voice mode |
| `/api/arc/telegram` | POST | Secret-authenticated inbound Telegram webhook for owner-only Arc commands, screenshots & 1-tap send/follow-up buttons |
| `/api/auth/google/start`, `/callback` | GET | Gmail OAuth. Stores the refresh token in `system_settings` |

## Sequencer rules (as implemented)

| Touch | When | Condition | Thread |
|---|---|---|---|
| T1 | Right away, inside the recipient's send window | Lead is `LEAD_QUEUED` | New thread |
| T2A (warm) | +3 business days | clicks ≥ 1, **or** portfolio visits ≥ 1, **or** opens ≥ 2 | `Re:` same thread |
| T2B (cold) | +3 business days | otherwise | `Re:` same thread |
| T3 | +5 business days after T2 | no reply | `Re:` same thread |
| T4 | +6 business days after T3 | no reply | `Re:` same thread |
| Archive | +4 business days after T4 | no reply | Moves to `CLOSED_ARCHIVE / GHOSTED` |

**Business days:** Saturdays and Sundays are skipped, using the recipient's timezone. Wait days come from the templates and can be edited in the Studio.

**Send windows (Mon–Fri):**
- INDIA: 10:00–18:00 IST
- US: 09:00–17:00 America/New_York
- GLOBAL: 09:00–18:00 UTC

All three are configurable.

**Wait days:** both Touch 2 branches share one wait (the branch is only decided at send time), so saving the wait on T2A or T2B updates the other.

**Jitter:** the `oos_claim_dispatch_slot()` RPC sends one email per slot. Each slot opens 3–6 random minutes after the last send (minimum 1 minute).

**No duplicate sends:**
- Before sending, the worker atomically reserves the lead with a conditional update. Two overlapping runs (cron plus the dashboard button) can never send the same touch.
- If the provider accepts the email but recording it fails, the write is retried. If it still fails, the lead is **paused** instead of being retried, and the run reports it.

**Daily cap:** defaults to 45 emails, counted per calendar day in `OWNER_TIMEZONE`.

**Reply kill-switch:** every run checks two things in Gmail for each active lead:
1. The lead's own thread, for any message not labelled SENT.
2. The whole mailbox, for mail `from:<lead>` sent after the first touch.

The same check runs again just before every T2–T4 is sent. Only mail newer than the last reply already handled counts, so **Resume** after an out-of-office reply sticks.

**When a reply is found:**
- The lead moves to `REPLIED_TRIAGE`, the sequence stops, and the reply snippet is saved.
- The snippet gets a keyword label: `POSITIVE`, `NOT_NOW`, `NEGATIVE`, `OUT_OF_OFFICE` or `NEUTRAL`.
- If it was an auto-reply, the dossier has a one-click **Resume** button.

**Late replies:** leads auto-archived as `GHOSTED` are still checked for 30 days. A reply in that time moves the lead back to `REPLIED_TRIAGE` with sub-stage `LATE_REPLY`.

**Bounces:** a mailer-daemon message in the thread or mailbox, or a send failure with an invalid recipient, moves the lead to `CLOSED_ARCHIVE / BOUNCED`. Other send failures retry after one hour.

**Revoked Gmail token:** the run stops, shows "reconnect Gmail", and sends nothing until you reconnect. It does not log a failure for every lead.

**Bot filtering:** an open or click is logged but **not counted** in these cases:
- It fires within 60 seconds of delivery.
- It fires before the send was recorded.
- It has no user agent, or a known scanner user agent (Safe Links, Mimecast, Proofpoint …).
- It is a `HEAD` probe.

The dossier shows these as "ignored, likely automated". They never make a lead WARM.

**Nurture:** moving a lead to `NURTURE_LATER` sets `reengage_at` to +60 days. When that date arrives, the worker moves the lead back to Triage with sub-stage `REENGAGE_DUE`.

**Duplicates:** emails are unique. A lead in `CLOSED_ARCHIVE` is reported as **LOCKED** on re-import.

## Setup runbook

### 1. Supabase
1. Create a project, then run the migration files in order in the SQL Editor: `001` through `020`.
   A database set up earlier only needs the ones it hasn't run yet. They are all safe to re-run.
   - `006` installs the best-practice master sequence (see `docs/TEMPLATE_PROPOSAL.md`).
   - `007` adds the Telegram digest bookkeeping.
   - `008` makes Auto-Pilot the default.
   - `009` schedules the worker with Supabase Cron (see step 6). Fill in its two placeholders in the SQL Editor first.
   - `010` adds the holiday calendar, sender warm-up and out-of-office auto-resume settings, plus a daily cleanup of cron logs (keeps 7 days) for the free tier.
   - `012` installs the job-seeker copy:
     - Touch 1 is rewritten from your own outreach, with a separate version per role track (Brand / AI PMM / AI PM / hybrid).
     - Subjects follow the "Role — Suman Debnath, credential" format.
     - It also applies the updated signature.
   - `011` adds the shared email signature (Settings → *Email signature*, inserted by `{{signature}}`) and the LinkedIn URL. It switches the templates to labelled links: `{{tracked_portfolio_url|my portfolio}}` renders as a clickable phrase but still carries `ref` and UTM tags.
   - `013`–`016` add lead-management hardening, free email prechecks, and batched reply-check timestamps.
   - `017`–`020` add the Arc assistant schema, private résumé bucket, chat sessions & persisted Auto/Approval send mode (`018`), editable `arc_memory` Brain (`019`), and Approach 1 OutreachOS funnel tracking (`lead_source = 'ARC'`, `arc_followup_nudged_at`, `arc_sends.lead_id` in `020`). See [docs/ARC_OPERATIONS.md](docs/ARC_OPERATIONS.md).
   - `005` grants table access to the server role. Supabase projects created since mid-2026 no longer do this automatically. Without it, the app fails with *"permission denied for table system_settings"*.
2. Copy two values into your environment:
   - The **Project URL**, from *Project Settings → Data API* or the **Connect** button.
   - The **secret key** (`sb_secret_…`), from *Project Settings → API Keys*, into `SUPABASE_SERVICE_ROLE_KEY`. A legacy `service_role` key also works. The publishable key is rejected with a clear error.

RLS is enabled with no policies, and only the server role has table and function access. The publishable/anon key can't read or write anything.

### 2. Environment
```bash
cp .env.example .env.local
```
Fill in `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_BASE_URL` (your public URL), `CRON_SECRET`, `TRACKING_SECRET` and `DASHBOARD_PASSWORD`. Generate secrets with `openssl rand -hex 32`.

**Signing in:**
- `/` is a public home page with a sign-in form, plus links to the Privacy policy and Terms.
- Signing in with `DASHBOARD_USER` / `DASHBOARD_PASSWORD` sets a signed, HttpOnly 30-day session cookie. Changing the password signs everyone out.
- The dashboard lives at `/pipeline` and the other app routes. Signed-out visits are sent to `/?next=…` and return there after signing in.
- HTTP Basic credentials still work, for scripts.
- Optional: set `SESSION_SECRET` to rotate sessions without changing the password.
- Brand name, tagline and owner are set in `src/lib/brand.ts` (white-label).

In production the dashboard **refuses to start open**: without `DASHBOARD_PASSWORD`, every app page and management API returns 503. Requests that change data only accept requests from the dashboard's own origin, which blocks CSRF.

### 3. Gmail API (OAuth2)
1. In Google Cloud Console, create a project and enable the **Gmail API**.
2. Set up the OAuth consent screen:
   - Choose External / Testing.
   - Add `hire.sumandebnath@gmail.com` (the account that sends) as a test user.
   - Add the scopes `gmail.send` and `gmail.readonly`.
3. Create an OAuth Client ID of type *Web application*. Add these authorised redirect URIs:
   - `https://<your-app>/api/auth/google/callback`, for the built-in connect button.
   - `https://developers.google.com/oauthplayground`, if you prefer the Playground method.
4. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in your env.
5. Get a refresh token with **either** method:
   - **Settings → Connect Gmail.** The token is stored in `system_settings`.
   - **OAuth Playground.** Use your own credentials, authorise the two scopes, choose *Exchange authorization code for tokens*, and paste the token into `GMAIL_REFRESH_TOKEN`.

> While the consent screen is in **Testing**, Google expires refresh tokens after 7 days. Publish the app to production, which needs no verification for personal use with these scopes, to keep the token.

### 4. Resend (optional)
1. Verify your domain in Resend.
2. Set `RESEND_API_KEY` and `RESEND_FROM`.
3. Keep `RESEND_REPLY_TO` set to your Gmail address so the Gmail inbox search still catches replies.
4. Switch the provider in Settings.

Resend sends carry `In-Reply-To` / `References` headers. Gmail-side threading only applies to Gmail sends.

### 5. Run locally
```bash
npm install
```
```bash
npm run dev
```
Before pushing, run lint, type check and unit tests in one go:
```bash
npm run check
```

### 6. Deploy + schedule the worker
For the live project, use the [production operations guide](docs/PRODUCTION_OPERATIONS.md) for repository sync, custom domain, environment variables and worker verification.

For a fresh instance, deploy to Vercel, configure the environment variables and use [migration 009](supabase/migrations/009_supabase_scheduler.sql) to schedule **Supabase Cron**. It calls `/api/cron/process-queue` every **10 minutes on weekdays** and **hourly at minute 07 UTC on weekends**. The dashboard button and `.github/workflows/outreach-cron.yml` provide manual runs of the production queue.

Why every 10 minutes matters:
- **Pacing:** the worker sends **one email per run**, to keep the human 3–6 minute spacing between sends. 10-minute runs give about 45 sends across an 8-hour window.
- **Reply speed:** replies are detected within 10 minutes. Running only a few times a day would cap sending at a couple of emails per day per region and delay reply alerts by hours.

### 7. Portfolio telemetry
Copy `docs/PORTFOLIO_SNIPPET.md` into the portfolio repo (Settings shows a copy with your URL filled in). Mount `<PortfolioTracker />` in `app/layout.tsx`. Then add the portfolio origin to `PORTFOLIO_ALLOWED_ORIGINS`.

Every portfolio and résumé link carries these parameters, which your site's own analytics and visitor alerts can read:

| Parameter | Value |
|---|---|
| `oid` | the OutreachOS lead ID (older emails used `ref` for this; those links still work) |
| `ref` | a readable tag, `<company>.<person>.<stage>-<touch>`, e.g. `acme-ai.priya-sharma.warm-engaged-t2a`. Visitor trackers that label visits by `ref` show this, with no portfolio code change. The stage is re-stamped at the moment of the click |
| `utm_source` | `outreachos` |
| `utm_medium` | `email` |
| `utm_campaign` | company, e.g. `acme-ai` |
| `utm_term` | person, e.g. `priya-sharma` |
| `utm_content` | funnel stage at the moment of the click, plus the touch, e.g. `warm_engaged-t2a` |

### 8. Telegram alerts
OutreachOS messages you on Telegram:
- **On every reply** (🔥 for positive ones). The message includes the snippet, an **Open in Gmail** link to the exact conversation, and an **Open dossier** link.
- **A digest each weekday morning** (`DIGEST_TIME`, default 09:30 in `OWNER_TIMEZONE`). It lists replies waiting, approvals due today, warm leads, and yesterday's sends.

To set it up:
1. In Telegram, message **@BotFather** and send `/newbot`. Copy the **bot token** it gives you.
2. Open your new bot and send it `/start`. Bots can only message chats that wrote to them first.
3. Find your **chat ID**: open `https://api.telegram.org/bot<token>/getUpdates` in a browser and copy `message.chat.id`.
4. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in Vercel (and `.env`), then redeploy.
5. In **Settings**, click **Send test alert**.

### 9. AI reply triage with Groq (optional, recommended)
When a reply arrives, its text goes to Groq, with quoted history removed. Groq returns:
- **Sentiment and intent**, such as interview request, wants a call, asks for your CV, referral, not hiring now, not interested, unsubscribe or auto-reply.
- **A one-line summary.**
- **The return date**, for out-of-office replies.
- **A draft answer**, for positive or neutral replies. It's shown in Telegram and the dossier and is **never sent automatically**.

Groq is only called when a reply arrives, typically a few times a day, at a fraction of a cent each. If the key is missing or Groq fails, the keyword rules take over, so reply detection never depends on it.

To set it up:
1. Create an API key at console.groq.com.
2. Set `GROQ_API_KEY` in Vercel (and `.env`). `GROQ_MODEL` is optional and defaults to `openai/gpt-oss-20b`.
3. Redeploy.
4. Recommended: in the Groq console, turn on **Zero Data Retention** (Data Controls).

### 10. Holidays, warm-up and out-of-office (Settings)
- **Holiday calendar:**
  - **US:** federal holidays (with the weekend observed-day rules) plus the day after Thanksgiving.
  - **India:** New Year's Day, Republic Day, Holi, Eid ul-Fitr, Independence Day, Gandhi Jayanti, Dussehra, Diwali and Christmas. Festival dates are loaded through 2027; add later years to `src/lib/holidays.ts`.
  - **Effect:** nothing is sent on a holiday, and holidays don't count toward follow-up waits.
  - **Extra no-send dates:** add regional holidays in Settings; they apply to every region.
- **Sender warm-up:** the daily cap ramps 10 → 20 → 30 → your cap over the first three weeks, from the start date in Settings. The top bar shows the current warm-up week.
- **Out-of-office auto-resume:** an auto-reply pauses the sequence. It resumes on the first business morning after the person is back: the AI reads the return date, otherwise it assumes 5 business days. It's never earlier than the original schedule, and happens at most twice per lead.

### 11. Live test rounds (optional)
`npm run live -- <command>` runs the real worker against your database and Gmail, fast-forwarding time by moving due dates.
- It only sends to plus-addresses of `LIVE_LEAD_EMAIL` (e.g. `you+nr@gmail.com`), which arrive in your own inbox.
- It refuses to run while a real lead could be sent, and never changes settings.
- Commands: `status`, `next <tag>`, `sync`, `resume <tag>`, `archive <tag>`, `cleanup`.

The fully offline equivalent is `npm run simulate`. It runs 52 scenarios on a fake clock and writes `test-results/simulation-report.md`.

### 12. Arc assistant (Web Chat + Telegram)
Arc is an opt-in personal outreach assistant available in `/arc` and through the owner's private OutreachOS Telegram bot chat:
- **Pipeline Q&A & one-off emails:** ask for pipeline snapshots, lead lookups, activity, or paste a job description / drop a hiring screenshot to draft or send an email in 1–2 taps.
- **Brain, Memory & résumé:** uses your verified résumé/portfolio baseline + editable `arc_memory` notes (`"Remember that …"` / `/memory`), automatically attaches your default résumé PDF stored privately in Supabase Storage, and enforces strict honesty & phrasing guardrails.
- **HTML/UTM emails & funnel tracking:** sends `multipart/alternative` HTML + plain text with hyperlinked anchor text, OutreachOS UTM + `oid=` + `ref=` tags, and the Clean Executive Editorial signature. Professional Arc sends track in `/pipeline` with a violet `ARC` badge (`lead_source = 'ARC'`, `sequence_active = false`), get automatic Gmail reply/bounce detection, and trigger a 4-business-day Telegram follow-up nudge with a 1-tap tailored same-thread draft.
- **Groq resilience:** uses a separate `ARC_GROQ_API_KEY` with task-scoped prompts (`vision`, `classify`, `chat`, `email`), `reasoning_effort: "low"`, instant `openai/gpt-oss-20b` → `openai/gpt-oss-120b` failover, and `retry-after` backoff. See [docs/ARC_OPERATIONS.md](docs/ARC_OPERATIONS.md) for full configuration and webhook setup.

## Daily operation
1. Import a CSV in **Import**. New leads land in `LEAD_QUEUED` with Touch 1 due right away.
2. **Auto-Pilot**, the default, sends due touches automatically inside each recipient's window. Replies are synced and the queue is run automatically on every worker run; the **Sync Replies & Run Queue** button just triggers a run immediately.
   Switch to **Approval Gate** in the top bar if you want to approve each email first: open **Approvals**, tweak any drafts, and click **Approve selected** or **Approve all matching**; the scheduled worker handles dispatch.
3. Watch for amber flame cards. These are warm leads, and they automatically get T2A.
4. When Telegram pings a reply, tap **Open in Gmail** and answer it yourself. OutreachOS never writes back on your behalf.
5. Triage the lead in its dossier with **Call booked → Interviewing**, **Not now → Nurture**, or **Rejected**.
6. Check **Analytics** weekly. Judge the copy by reply and click rates per touch, not by opens.

## Known limits / honest caveats
- **False opens:** Gmail and Apple fetch images through proxies, so open counts are approximate. Apple Mail Privacy Protection preloads images, sometimes long after delivery, which the bot filter cannot catch. Opening the email from *your own* Sent folder also fires the pixel. Clicks and portfolio views are the reliable intent signals, which is why any one of them makes a lead warm.
- **Testing your own links:** clicking a tracked link stores that lead's `ref` in your browser. Use a private window when testing.
- **Anchor text:** tracked links show the clean portfolio URL as their text, but point to your OutreachOS domain. Putting OutreachOS on a custom subdomain, such as `go.houseofnamus.com`, keeps link domains aligned for deliverability.
- **Reply detection needs Gmail:** it requires a Gmail connection, even when you send through Resend.
- **Reply labels:** Groq triage is used when configured, with a keyword fallback.
