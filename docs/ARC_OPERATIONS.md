# Arc operations

Arc is an opt-in, single-owner addition. Apply [migration 017](../supabase/migrations/017_arc.sql), [migration 018](../supabase/migrations/018_arc_reliability.sql), [migration 019](../supabase/migrations/019_arc_brain.sql), and [migration 020](../supabase/migrations/020_arc_funnel.sql) through the existing Supabase migration process. Migration 017 creates Arc tables, a send-claim function and the private `arc-private` bucket; migration 018 adds the persisted Auto / Approval gate `send_mode` setting on `arc_profile`, chat sessions (`arc_sessions`) and soft-archive columns on `arc_turns` for New Chat / Delete Chat without breaking `arc_sends` receipts, and the explicit `allow_recent` override on `arc_claim_send`; migration 019 adds `arc_memory` for Arc's persistent editable Brain & Memory layer; migration 020 adds `leads.lead_source` (`CAMPAIGN` / `ARC`), `leads.arc_followup_nudged_at`, and `arc_sends.lead_id` so professional Arc sends appear in the pipeline (`sequence_active = false`), get automatic reply/bounce/portfolio tracking, and receive 4-business-day Telegram follow-up nudges for tailored same-thread replies. Arc writes to its own tables and bucket and records professional sends in `leads` / `email_logs` with `lead_source = 'ARC'`. The existing campaign scheduler, cold templates, reply triage and outbound Telegram calls keep their current behavior for `CAMPAIGN` leads.

## Configuration

Set the following in the appropriate environment and redeploy. Keep actual credentials and career profile data in environment settings.

| Variable | Purpose |
| --- | --- |
| `ARC_ENABLED` | Set to `true` after the migration to expose the Arc web chat and allow the authenticated Telegram route. |
| `ARC_GROQ_API_KEY` | Server-only key from Arc's separate Groq account. Arc uses this key exclusively. |
| `ARC_TEXT_MODEL`, `ARC_VISION_MODEL` | Defaults are `openai/gpt-oss-20b` and `qwen/qwen3.8-27b`. Confirm the configured models support JSON mode and that the vision model's private inline image input works with Arc's account. |
| `ARC_GEMINI_TTS_KEY` | Optional, server-side Gemini API key for hands-free microphone transcription and Puck playback. The Groq key powers Arc's chat and job-post vision. With this key unset, Arc opens in text chat and Read aloud uses available on-device voices. [Gemini audio input](https://ai.google.dev/gemini-api/docs/audio) · [Gemini text-to-speech](https://ai.google.dev/gemini-api/docs/speech-generation) |
| `ARC_WRITING_PROFILE` | Short owner-approved profile with accurate experience, accomplishments and preferred email voice. Use only verified details the owner wants Arc to use in email. The approved portfolio, LinkedIn and résumé URLs come from OOS settings. |
| `ARC_TEST_RECIPIENT` | Exact address of an owner-controlled pilot inbox. When set, only this address can receive Arc mail, even if live send is enabled. |
| `ARC_LIVE_SEND` | Defaults to disabled. Keep unset or `false` throughout build and pilot. Set to `true` only after the pilot is verified and live sending is approved. |
| `ARC_DAILY_LIMIT` | Arc's own sender budget in owner-local time. Defaults to 2 and is bounded from 1 to 5. Arc also reads campaign send count and current cap before claiming a send. The campaign worker uses its existing cap. |
| `ARC_TELEGRAM_SECRET` | Private, independent webhook secret configured through Telegram `setWebhook`. Telegram uses alphanumeric characters, `_` and `-` for this secret. |
| `ARC_TELEGRAM_OWNER_ID` | Numeric user ID of the owner. Required before inbound Telegram is accepted. |
| `ARC_TELEGRAM_CHAT_ID` | Optional private chat ID for Arc under the existing bot token. Defaults to `TELEGRAM_CHAT_ID`. Set explicitly if alerts go to a group and Arc should use a private conversation. |

## Telegram .env setup

Keep the existing `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` values for the OOS bot. The local alert destination is configured as a private chat, so use the same numeric ID as the Arc owner ID if that chat belongs to the owner. Configure these values in the ignored `.env` or `.env.local` and in Vercel Production. Telegram delivers webhooks to the deployed HTTPS endpoint. The local `.env` supplies the matching values when you register it.

```dotenv
# After applying migration 017 and deploying Arc
ARC_ENABLED=true
ARC_TELEGRAM_OWNER_ID=<your numeric Telegram user ID>
ARC_TELEGRAM_SECRET=<independent random hex value>
# ARC_TELEGRAM_CHAT_ID=<private chat ID, only when different from TELEGRAM_CHAT_ID>
```

Generate the independent secret locally and put the same value in both environments.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

After the Vercel deployment picks up the same secret, run the following from this checkout. It checks the bot's current webhook before registering Arc and leaves queued updates in place. It refuses to replace a different webhook. If all values are in `.env`, keep both `--env-file` flags so optional `.env.local` overrides apply when present. [Telegram webhook API](https://core.telegram.org/bots/api#setwebhook)

```powershell
@'
const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.ARC_TELEGRAM_SECRET;
const owner = process.env.ARC_TELEGRAM_OWNER_ID;
const chat = process.env.ARC_TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
const url = 'https://outreachos.houseofnamus.com/api/arc/telegram';
if (!token || !/^[a-z0-9_-]{24,256}$/i.test(secret || '') || !/^\d+$/.test(owner || '') || !/^\d+$/.test(chat || '')) {
  throw new Error('Configure the bot token, independent webhook secret, owner ID and private chat ID first.');
}
const api = async (method, body) => {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(`Telegram ${method} failed (${response.status}).`);
  return result.result;
};
const current = await api('getWebhookInfo', {});
if (current.url && current.url !== url) throw new Error('The bot already has a different webhook. Check the existing consumer.');
await api('setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'callback_query'] });
console.log('Arc webhook registered. Test with /arc in your private OOS bot chat.');
'@ | node --env-file=.env --env-file-if-exists=.env.local --input-type=module -
```

## What the owner supplies

- Create a key in the separate GroqCloud account and enter it directly as `ARC_GROQ_API_KEY` in the live OutreachOS project's Production environment variables. Share confirmation that it is saved. Keep the key out of chat and project files. [Groq key setup](https://console.groq.com/docs/quickstart)
- Confirm which private chat with the existing Telegram bot Arc should use and whether any other app already receives that bot's messages. Use the owner's numeric Telegram user ID and private chat ID to pair the webhook. Reuse the bot token already configured on Vercel. Generate a separate webhook secret during setup. [Telegram webhook API](https://core.telegram.org/bots/api#setwebhook)
- Provide an inbox or alias the owner controls, with explicit permission to send the pilot there. An additional alias is optional for running multiple tests on the same day. Use a sample PDF when verifying attachments.

## Pilot and rollout

1. Run `npm run check`, `npm run simulate`, and `npm run build`. Verify Arc stays hidden when `ARC_ENABLED` is unset. For a production preview, apply the schema and configure Arc's separate Groq credentials and profile with both send switches unset. Sign in to `/arc` and verify the stage snapshot, one lead lookup, activity and a draft. Paste or upload a sanitized test job post. Set a sample PDF through **Save as default résumé**.
2. Once an owner-controlled pilot address is explicitly authorized, set `ARC_TEST_RECIPIENT` to that exact address. Keep `ARC_LIVE_SEND` unset or `false`. Send a direct email, a screenshot application with the address printed legibly, and a pasted-description application. Verify the To line, correct role and subject, the actual PDF in received mail, a single Sent item per attempt, and Arc's receipt. Arc guards against repeat sends to an address for 24 hours, so use distinct owner-controlled test aliases for these flows or space them out. Reply from the test inbox and ask for **Arc email history** after the check interval. Test unclear addresses with a deliberately blurry photo in draft mode.
3. Before registering an inbound Telegram webhook, check `getWebhookInfo` and confirm that the bot has no external polling consumer. The checkout's existing Telegram calls are outbound. If another consumer exists, integrate there before enabling inbound Arc. Register `/api/arc/telegram` on the active OOS hostname with the `ARC_TELEGRAM_SECRET` and allowed updates `message` and `callback_query`. Keep the bot's existing credentials, and keep existing digest and alert settings. Verify `/arc` and then the test screenshot in the owner's private bot chat while still in pilot mode. [Telegram webhook API](https://core.telegram.org/bots/api#setwebhook)
4. Review the public privacy notice against approved Arc retention and disclosures before live use. Arc sends the current request, limited recent casual chat context, and task-specific material such as the writing profile and user-supplied job post to its Groq account. Lead and Gmail results are rendered directly to the owner. Verify Gmail quota headroom given concurrent campaign traffic. Once the pilot passes and the owner approves live sending, remove `ARC_TEST_RECIPIENT` and enable `ARC_LIVE_SEND`. Clear that setting to stop Arc sends immediately on the next deployment. Disabling Arc does not require rolling back the database.

## Operator notes

- The upload broker accepts PNG, JPEG or PDF up to 8 MB. Inline screenshot analysis accepts up to 2.8 MB. A signed upload goes directly to private Storage, avoiding the web request body cap. Arc removes completed staging objects. Subsequent uploads prune staging objects and superseded PDFs over 24 hours old. For inactive instances, remove old staging and superseded files directly through the private Storage UI while keeping the path recorded in `arc_profile`.
- The Arc chat retains owner requests, drafts and responses privately in `arc_turns`. Active drafts and clarifying prompts remain actionable for 30 minutes via inline buttons or natural text replies (`"send it"`, `"yes"`, edits, bare email addresses, or PDF attachments). `arc_profile.send_mode` toggles between `auto` (direct Send/Apply dispatches when clear; Drafts show 1-click Send) and `approval` (all emails preview with 1-click Send first), synced across `/arc` and Telegram (`/mode`, `/auto`, `/approval`). `arc_sends` retains a request reference, recipient, subject, attachment filename, Gmail identifiers and state. Repeat sends to `ARC_TEST_RECIPIENT` are allowed automatically; repeat sends to other addresses within 24 hours warn with a 1-click **Send anyway** override while in-flight/unknown sends stay locked.
- General chat uses the same Arc persona on web and Telegram. The conversational model gets a short window of previous casual exchanges and the current question. Workspace data returned by read tools and email drafts stay out of that conversation window. Arc uses its professional writing instructions when drafting external mail.
- The web mascot is built from animated browser elements and respects reduced-motion preferences. A dedicated face layer and an outward wave keep Arc's expression clear of the sash and hands. Text replies play a brief silent speaking animation. **Read aloud with Puck** is opt-in and sends the selected short conversational reply to Gemini with a delivery style. Arc requests stateless generation and serves the WAV without caching. Workspace summaries, email drafts, and longer replies use the browser's on-device voice. Telegram remains a text and attachment interface.
- **Start voice chat** in `/arc` opens an explicit, browser-only hands-free session. Each reload starts in text chat. The browser detects pauses, sends individual WAV clips to Gemini, displays the transcript in the private conversation and reads Arc's reply aloud. Capture pauses during replies and stops when the owner switches to text or leaves the tab. Voice email requests create drafts, with a **Send this draft** button available after returning to text. Raw mic audio is held in memory for the request and does not enter Arc's Storage bucket or conversation table. Use HTTPS or localhost and review the microphone and Gemini disclosure before rolling out voice mode. [Gemini audio input](https://ai.google.dev/gemini-api/docs/audio)
- Puck uses a grounded, playful voice direction with quick phrasing for casual chat. Serious or sensitive chat sends a gentler direction. Verify the sound once the Gemini key is configured and update the privacy notice before enabling cloud speech in production. [Gemini text-to-speech](https://ai.google.dev/gemini-api/docs/speech-generation)
- Arc reports provider acceptance, reply observed, bounce observed or rejection. Acceptance and receipt by a recipient are separate. On **Arc email history**, Arc checks up to three eligible recent attempts, waiting at least 90 seconds after submission and five minutes between lookups. A lost Gmail send response is reconciled using the RFC Message-ID in Sent. Inconclusive attempts stay unknown and block another Arc send to that address until resolved. Verify in Gmail before any recovery. Arc never retries a Gmail send automatically.
- Keep production checks read-only until the pilot inbox is authorized. Avoid testing through Run Queue, the production worker endpoint, or the manual GitHub worker workflow. Arc can be disabled independently of them.
