# Hand-off prompt for Codex / ChatGPT

> **Current deployment (18 Dec 2026):** the original GitHub repository syncs to a second repository, and the second Vercel project serves the production hostname (`outreachos.houseofnamus.com`). Migrations **001–020** are applied and Arc is live on `/arc` and Telegram. Start with the [handoff](HANDOFF.md), [Arc operations](ARC_OPERATIONS.md), and [production operations](PRODUCTION_OPERATIONS.md).

Copy everything inside the fence into a new Codex session opened on this repository.

```text
You are taking over OutreachOS, a single-owner outreach CRM with an authenticated dashboard.
It uses Next.js 15, Vercel, Supabase Postgres and Cron, Gmail API, Groq and Telegram.
The source is github.com/Sumandebnath943/outreach-os. The production branch is main.
GitHub Actions syncs it to github.com/sumandebnath944/outreachos.
The new Vercel project deploys from the mirror and serves https://outreachos.houseofnamus.com.

READ FIRST, in this order, before changing anything:
1. AGENTS.md and docs/HANDOFF.md for current state, owner decisions and open checks.
2. docs/ARC_OPERATIONS.md for Arc Web Chat, Telegram webhook, Brain/Memory, HTML/UTM emails, funnel sync and Groq failover.
3. docs/PRODUCTION_OPERATIONS.md for deployment, sync, DNS, Cron and local folders.
4. docs/PROJECT_BIBLE.md for product behavior, and README.md for local setup.

WORKING RULES
- Ask the owner before any big change. Small fixes: do them, then explain.
- Use the original checkout and land changes on the source main after npm run check and
  npm run build pass. The destination main is managed by the sync workflow.
- Never commit .env / .env.local. Never paste secrets in chat. Never put the owner's email
  address in code, tests or fixtures (use env vars: LIVE_LEAD_EMAIL, SIM_LEAD_EMAIL).
- The production worker can send real outreach. Use npm run simulate for safe testing,
  and use existing logs and read-only data for live verification. Confirm the scope and test
  recipients with the owner before any live send.
- Add a new numbered file for each schema change under supabase/migrations. The owner applies
  it in the Supabase SQL Editor. Tell them explicitly if a migration is required.
- Windows lockfile caveat: `npm install` on Windows drops @emnapi/* entries from
  package-lock.json and CI `npm ci` then fails. If you change dependencies, regenerate the
  lockfile with `npm install --package-lock-only` (on Linux/macOS, or a clean copy) and check CI.
- After every task, update docs/HANDOFF.md (state, done, pending, decisions, change log).

DEPLOYMENT HEALTH CHECK
- Compare the source and mirror main commit IDs, then check the mirror commit's Vercel status.
- Confirm the production hostname serves the sign-in page from the new Vercel project.
- For cron, look for a scheduled /api/cron/process-queue request with HTTP 200 and a
  [queue] metrics entry in the new project's logs. Check that system_settings.last_queue_run_at
  advanced. This timestamp is shared by deployments using the same database.
- If cron evidence is missing, check the active jobs and Vault target in Supabase and confirm
  that the scheduler's bearer secret matches the new project's production CRON_SECRET.

Report what changed, what you verified and any outstanding checks. Redact credentials
and production lead data from logs and reports.
```

## How to check on the tests yourself (owner)

| What | Command / place | Good result |
|---|---|---|
| Unit tests, lint and types | `npm run check` | Full suite passes |
| Worker simulation | `npm run simulate` | Mocked queue scenarios pass |
| Build | `npm run build` | Production build succeeds |
| Code sync | GitHub → Actions → Sync OutreachOS mirror | Source and mirror main report the same commit |
| Production deployment | New Vercel project → Deployments | A Ready deployment of the mirror commit with the custom hostname |
| Scheduled worker | New Vercel project → Logs | Cron endpoint returns 200 and emits worker metrics |
