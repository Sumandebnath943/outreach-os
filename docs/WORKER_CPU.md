# Worker Active CPU

The December 1 production sample attributed roughly 95% of project Active CPU to `/api/cron/process-queue`. In the 12-hour window, the worker used about two CPU minutes across 75 invocations. Vercel showed about 21,000 Gmail requests, 8,200 Supabase requests, and 98.6% cold starts for the worker. The per-request logs gave no breakdown inside the worker.

## What changed

- The background reply scan selects six lead fields. A matched reply or bounce still reloads the current lead before applying changes.
- The worker writes completed reply-check timestamps in batches of up to 24 via `oos_record_reply_checks`. For example, a run with 300 completed checks can use 13 write requests. Each lead retains its own timestamp. Overlapping writes can only move the timestamp forward, and bookkeeping alone keeps the existing `updated_at`.
- If the batch function is unavailable or its call fails, the worker falls back to individual updates for the rest of the run. The fallback also preserves newer timestamps. Failed individual writes leave the lead eligible for another scan.
- The worker emits one `[queue] metrics` record per production invocation that reaches the worker, including manual runs. The new record contains aggregate counts and elapsed timings.

The cron schedules and send limits keep their previous values. The scan still selects the same active and recently ghosted leads in oldest-first order and uses the same Gmail queries, concurrency, and scan deadline. Gmail authorization errors still hold dispatch. Prechecks, the digest, approvals, jitter, and the live Gmail check before applicable follow-ups keep their existing flow.

## Rollout and verification

1. Record the worker’s Active CPU, invocation count, and cold-start share in a comparable production window. Capture the current send throughput and reply alert, digest, and precheck lag.
2. Apply [migration 016](../supabase/migrations/016_batch_reply_checks.sql) in the Supabase SQL Editor, then deploy the app. The migration is repeatable and adds only a `SECURITY INVOKER` function callable by `service_role`. The existing app can run before and after migration 016. A deployment that reaches the older schema uses the fallback until the function becomes available.
3. Observe normal cron runs in Vercel. Look for `[queue] metrics`. When there is background work, confirm `replySync.batchWrites` is positive and `batchFailures`, `fallbackWrites`, and `writeFailures` are zero. Check the worker response status, send counts, normal alert and digest timing, and pending precheck age. Use the mocked tests for active send and failure injection.
4. Compare the worker’s Active CPU per invocation over comparable windows. Use similar cold-start shares and reply-check counts where possible. Compare Supabase request counts as a secondary measure.

`elapsedMs` gives elapsed phase timings for setup, prechecks, digest and nurture, background reply sync, archive and quota, and dispatch. Setup starts after the route and its imports have loaded. `replySync.writeMs` can overlap with Gmail work and includes fallback writes. For billed CPU and cold starts, use Vercel’s route metrics. The request count reduction does not establish the CPU savings.

Run `npm run check` and `npm run build` before shipping. The mocked suite exercises rotation past 1,000 leads, missing and failed batch calls, newer timestamps, Gmail authorization, replies just before dispatch, OOO, DSNs, digest timing, prechecks, and overlapping runs.

Local validation on December 1, 2026 passed lint, type checking, all 172 tests, and the production build. A disposable PostgreSQL instance also verified that migration 016 can be rerun, that only `service_role` can call the RPC among the tested API and public roles, and that repeat writes preserve newer timestamps, deleted rows, and `updated_at`.

## Production verification on December 1, 2026

Migration 016 was applied in production and the app role could see the RPC before commit `8061624` went live from `main`. The preview, production build, and GitHub CI passed. [Vercel deployment](https://vercel.com/sumandebnath943-9646s-projects/outreach-os/FkxvMSpZHCBZxVixRXeJs184t76U) · [GitHub CI run](https://github.com/Sumandebnath943/outreach-os/actions/runs/46658638807)

- All 294 original leads were present after deployment and after the first scheduled run. Their funnel stages, touch numbers, and approval states matched the pre-deploy baseline. Counts also matched for 160 email-log records, 533 tracking events, one import batch, and eight templates.
- All 20 live page and API checks passed, including anonymous access rejection on the dashboard API and worker. The import dry-run accepted a valid row and identified the duplicate and invalid rows without creating records. Gmail returned an original bounce notice, and the tracking endpoint returned its GIF with no lead identifier.
- The 7:20 p.m. IST scheduled run returned HTTP 200 and completed in 15.9 seconds of elapsed time. It checked 102 leads and saved all 102 timestamps with five batch writes, zero fallback writes, and zero write failures. The worker respected the existing daily quota of 20 sent out of 20. State-changing funnel scenarios were exercised in the mocked suite.

The production run verifies that batching is active. Use comparable Vercel usage windows to measure the reduction in billed Active CPU.

## Rollback

Redeploy the previous successful Vercel deployment to restore the previous worker behavior. The local Git recovery point is `codex/rollback-worker-cpu-20261201` at `4d5c64a20a567bbf75d10e1355a38f8251241c58`. In a shared branch, revert the worker commit and deploy the revert. [Previous Vercel deployment](https://vercel.com/sumandebnath943-9646s-projects/outreach-os/7JhipaGSTcZpC1ZTCcckjXdouMLB)

You can leave migration 016 installed during application rollback. To remove the RPC, run the following in the Supabase SQL Editor after the rollback. Existing timestamps are compatible with both worker versions.

```sql
drop function if exists public.oos_record_reply_checks(uuid[], timestamptz[]);
```
