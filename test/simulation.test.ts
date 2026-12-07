/**
 * End-to-end pipeline simulation. Real OutreachOS server code, in-memory database and
 * Gmail, fast-forwarded clock. Writes a readable timeline to test-results/simulation-report.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { differenceInBusinessDays } from "date-fns";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://sim.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_simulation",
    GOOGLE_CLIENT_ID: "sim-client",
    GOOGLE_CLIENT_SECRET: "sim-secret",
    APP_BASE_URL: "https://outreachos.houseofnamus.com",
    TRACKING_SECRET: "sim-tracking-secret",
    OWNER_TIMEZONE: "Asia/Kolkata",
    TELEGRAM_BOT_TOKEN: "123456:sim-bot-token",
    TELEGRAM_CHAT_ID: "424242",
  });
});

vi.mock("@supabase/supabase-js", async () => {
  const { state } = await import("./sim/state");
  return {
    createClient: () => ({
      from: (t: string) => state.db.from(t),
      rpc: (n: string, a: Record<string, unknown>) => state.db.rpc(n, a),
    }),
  };
});

vi.mock("@googleapis/gmail", async () => {
  const { state } = await import("./sim/state");
  class OAuth2 {
    setCredentials() {}
    generateAuthUrl() {
      return "https://accounts.google.com/o/oauth2/auth";
    }
  }
  return { auth: { OAuth2 }, gmail: () => state.gmail.client() };
});

// DNS is isolated; simulations exercise the real precheck stage against deterministic routing.
vi.mock('node:dns/promises', () => ({ Resolver: class {
  async resolveMx(domain: string) { if (domain === 'dnsretry.example.com') throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); return [{ exchange: 'mx.fixture.invalid', priority: 10 }]; }
  async resolve4() { return ['192.0.2.1']; }
  async resolve6() { return []; }
} }));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  const { state } = await import("./sim/state");
  return { ...actual, after: (fn: () => unknown) => void state.after.push(fn) };
});

import { processQueue } from "@/lib/server/sequencer";
import { alias, CHROME_UA, DAY, defaultLead, fmt, GMAIL_PROXY_UA, LEAD_EMAIL, SCANNER_UA, SENDER, Sim } from "./sim/harness";

const HOUR = 60 * 60 * 1000;
const MON_0830_IST = "2026-11-23T03:00:00.000Z"; // Mon 23 Nov 2026, 08:30 IST — before the 10:00 window

async function seedReplyCandidates(sim: Sim, count: number) {
  await sim.db.from("leads").insert(Array.from({ length: count }, (_, index) => ({
    ...defaultLead({ email: `reply-scan-${index}@example.com` }),
    current_touch: 1,
    funnel_stage: "OUTREACH_ACTIVE",
    sequence_active: true,
    gmail_thread_id: `scan-thread-${index}`,
    email_check_status: "PASSED",
    next_touch_due_at: "2026-12-01T04:30:00.000Z",
    last_reply_checked_at: new Date(Date.now() - DAY + index * 1000).toISOString(),
  })));
  return sim.db.tables.leads;
}

const report: { title: string; result: string[]; timeline: string[] }[] = [];
function record(sim: Sim, result: string[]) {
  report.push({ title: sim.title, result, timeline: sim.timeline });
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Telegram is the only outbound HTTP the app makes here — capture it instead of sending.
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const { state } = await import("./sim/state");
    if (String(url).startsWith("https://api.telegram.org/")) {
      state.telegram.push(JSON.parse(String(init?.body)).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (String(url) === "https://api.groq.com/openai/v1/chat/completions") {
      state.groqCalls++;
      const user = JSON.parse(String(init?.body)).messages[1].content as string;
      const content = state.groq?.(user) ?? null;
      if (content === null) return new Response("upstream error", { status: 503 });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  const md = [
    "# OutreachOS · end-to-end simulation report",
    "",
    `Generated ${new Date().toISOString()} by \`npm run simulate\`. Real server code (worker, API routes, tracking endpoints) against an`,
    "in-memory database and Gmail mailbox, with the clock fast-forwarded on the production cron cadence (every 10 minutes, Mon–Fri).",
    "Nothing is sent and no real database is touched.",
    "",
    ...report.flatMap((s) => [`## ${s.title}`, "", ...s.result.map((r) => `- ✅ ${r}`), "", "| When | What happened |", "|---|---|", ...s.timeline, ""]),
  ].join("\n");
  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/simulation-report.md", md);
});

describe("end-to-end pipeline simulation", () => {
  it("S1 · no reply: T1 → T2B → T3 → T4 in one thread, auto-archived as GHOSTED on business day 18", async () => {
    const sim = new Sim("S1 · No reply: full 4-touch sequence, then auto-archive", MON_0830_IST);
    const imported = await sim.importLead();
    expect(imported.results[0]).toMatchObject({ status: "NEW", lead: { role_track: "AI_PMM", geo_region: "INDIA" } });

    await sim.runUntil(() => sim.lead().funnel_stage === "CLOSED_ARCHIVE", 40);
    const lead = sim.lead();
    const sends = sim.sentLogs().map((l) => l.sent_at);

    expect(sim.touches()).toEqual(["T1", "T2B", "T3", "T4"]);
    expect(sends).toEqual([
      "2026-11-23T04:30:00.000Z", // Mon 10:00 IST — first moment inside the window
      "2026-11-26T04:30:00.000Z", // +3 business days
      "2026-12-03T04:30:00.000Z", // +5
      "2026-12-11T04:30:00.000Z", // +6
    ]);
    expect(lead).toMatchObject({ sub_stage: "GHOSTED", sequence_active: false, next_touch_due_at: null });
    expect(lead.archived_at).toBe("2026-12-17T04:30:00.000Z");
    expect(differenceInBusinessDays(new Date(lead.archived_at!), new Date(sends[0]))).toBe(18);

    // Threading: one Gmail thread, RFC 2822 chain intact, "Re: <original subject>"
    const msgs = sim.gmail.sentTo(LEAD_EMAIL);
    const h = (i: number, n: string) => sim.gmail.header(msgs[i], n);
    expect(new Set(msgs.map((m) => m.threadId)).size).toBe(1);
    for (let i = 1; i < 4; i++) {
      expect(h(i, "In-Reply-To")).toBe(h(i - 1, "Message-ID"));
      expect(h(i, "Subject")).toBe(`Re: ${h(0, "Subject")}`);
    }
    expect(h(3, "References").split(" ")).toEqual([h(0, "Message-ID"), h(1, "Message-ID"), h(2, "Message-ID")]);

    // Copy & links (approved best-practice copy: short subject, ~95-word T1, one question)
    expect(h(0, "Subject")).toBe("AI Product Marketing Manager — Suman Debnath, marketer who builds with AI");
    expect(msgs[0].text).toMatch(/^Hi Suman,/);
    expect(msgs[0].text).toContain("I'm looking for my next role and wanted to ask about AI Product Marketing Manager roles at Acme AI.");
    expect(msgs[0].text).toContain("Open to a 15-minute call? If someone else owns product marketing hiring, I'd be grateful for a pointer.");
    const words = (s: string) => s.replace(/\(?https?:\/\/\S+\)?/g, "").split(/\s+/).filter(Boolean).length;
    expect(words(msgs[0].text.split("\nBest regards,")[0])).toBeLessThanOrEqual(260); // body, excluding the signature

    // Signature: clickable words, no bare URLs, tracked links with ref + UTM (LinkedIn tracked, no UTM)
    expect(msgs[0].html).toMatch(/>my portfolio<\/a>/);
    expect(msgs[0].html).toMatch(/>Portfolio<\/a> · <a [^>]+>Résumé<\/a> · <a [^>]+>LinkedIn<\/a>/);
    expect(msgs[0].html).not.toContain(">sumandebnath.houseofnamus.com<");
    expect(msgs[0].text).toContain("Marketer who builds with AI · 9+ yrs brand & growth · 21+ AI products shipped solo");
    expect(msgs[0].text).toMatch(/Résumé \(https:\/\/sumandebnath\.houseofnamus\.com\/resume\?oid=[^)]+&ref=acme-ai\.suman-test\.outreach-active-t1&[^)]+utm_content=outreach_active-t1\)/);
    const hrefs = [...msgs[0].html.matchAll(/href="([^"]+)"/g)].map((m) => decodeURIComponent(m[1].replace(/&amp;/g, "&")));
    expect(hrefs).toHaveLength(4);
    expect(hrefs.every((h) => h.startsWith("https://outreachos.houseofnamus.com/api/track/click?"))).toBe(true);
    const linkedin = hrefs.find((h) => h.includes("linkedin.com"))!;
    expect(linkedin).toContain("u=https://www.linkedin.com/in/suman-debnath-a528653a1&");
    expect(linkedin).not.toContain("utm_");
    for (const m of msgs.slice(1)) expect(m.html).toMatch(/>LinkedIn<\/a>/); // same signature on every follow-up
    mkdirSync("test-results", { recursive: true });
    writeFileSync(
      "test-results/t1-preview.html",
      `<!doctype html><meta charset="utf-8"><title>T1 preview</title><body style="margin:0;background:#fff"><div style="max-width:680px;margin:24px auto;padding:0 20px;font-family:Arial"><p style="color:#5f6368;font-size:13px;border-bottom:1px solid #e0e0e0;padding-bottom:10px"><b style="color:#202124;font-size:20px;font-weight:400">${h(0, "Subject")}</b><br>${h(0, "From").replace(/</g, "&lt;")} → ${h(0, "To").replace(/</g, "&lt;")}</p>${msgs[0].html.replace(/<img[^>]*>/g, "")}</div></body>`,
    );
    expect(msgs[0].text).not.toMatch(/\+91|7980/);
    expect(msgs[0].text).toContain("utm_source=outreachos&utm_medium=email&utm_campaign=acme-ai&utm_term=suman-test&utm_content=outreach_active-t1");
    expect(msgs[3].text).toContain("utm_content=outreach_active-t4");
    expect(msgs[0].html).toContain("/api/track/open?l=");
    for (const s of sends) expect([1, 2, 3, 4, 5]).toContain(new Date(s).getUTCDay());

    record(sim, [
      "4 touches sent T1 → T2B (cold, no engagement) → T3 → T4, only Mon–Fri at 10:00 IST",
      "Waits of 3 / 5 / 6 business days; archived as GHOSTED exactly 18 business days after T1",
      "All follow-ups in the same Gmail thread: In-Reply-To + References chain, “Re: <original subject>”",
      "Links carry ?oid=<lead>, a readable ?ref=acme-ai.suman-test.outreach-active-t1 label and UTMs (…t1…t4); no phone number in the copy",
      "Links show as words (“my portfolio”, signature “Portfolio · Résumé · LinkedIn”), never bare URLs; all 4 go through the click tracker",
      "Same 4-line signature on every touch; AI_PMM Touch 1 subject names the role and the person",
    ]);
  });

  it("S2 · warm path: human click → WARM_ENGAGED → Touch 2A, UTM stage restamped at click time", async () => {
    const sim = new Sim("S2 · Warm path: click + portfolio browsing switch Touch 2 to the warm branch", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 1);
    const lead = sim.lead();

    sim.advance(2 * HOUR);
    const landed = await sim.click("portfolio");
    expect(landed.origin).toBe("https://sumandebnath.houseofnamus.com");
    expect(Object.fromEntries(landed.searchParams)).toEqual({
      oid: lead.id, // OutreachOS lead ID
      ref: "acme-ai.suman-test.outreach-active-t1", // readable tag for the portfolio's own visitor alerts
      utm_source: "outreachos",
      utm_medium: "email",
      utm_campaign: "acme-ai",
      utm_term: "suman-test",
      utm_content: "outreach_active-t1", // stage where the click happened
    });
    expect(sim.lead()).toMatchObject({ funnel_stage: "WARM_ENGAGED", click_count: 1 });

    await sim.portfolioView("/agents/migi", 84);
    await sim.portfolioView("/resume", 41);
    const again = await sim.click("portfolio");
    expect(again.searchParams.get("utm_content")).toBe("warm_engaged-t1"); // now warm
    expect(again.searchParams.get("ref")).toBe("acme-ai.suman-test.warm-engaged-t1"); // label re-stamped too

    const warm = sim.lead();
    expect(warm.portfolio_pages_viewed).toEqual(["/agents/migi", "/resume"]);
    expect(warm.portfolio_visit_count).toBe(2);
    const migi = sim.events().find((e) => e.event_type === "PORTFOLIO_VIEW" && e.metadata.path === "/agents/migi");
    expect(migi?.metadata.durationSec).toBe(84);
    expect(sim.events().filter((e) => e.event_type === "STAGE_CHANGE" && e.metadata.to === "WARM_ENGAGED")).toHaveLength(1);

    await sim.runUntil(() => sim.touches().length === 2);
    expect(sim.touches()).toEqual(["T1", "T2A"]);
    const t2a = sim.gmail.sentTo(LEAD_EMAIL)[1];
    expect(t2a.text).toContain("through MIGI or ROASmind live");
    expect(t2a.text).toContain("utm_content=warm_engaged-t2a");

    record(sim, [
      "A real (Chrome) click 2h after T1 promoted the lead to WARM_ENGAGED exactly once",
      "Landing URL carried ref + utm_campaign=acme-ai, utm_term=suman-test, utm_content=outreach_active-t1 (stage at click)",
      "Portfolio beacon logged /agents/migi (84s) and /resume (41s); a later click was stamped warm_engaged-t1",
      "Touch 2 switched to the warm branch (T2A walkthrough offer), links stamped warm_engaged-t2a",
    ]);
  });

  it("S3 · bots ignored (cold branch); two genuine opens later promote to WARM", async () => {
    const sim = new Sim("S3 · Security scanners & prefetch ignored; genuine opens still count", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 1);

    sim.advance(20_000);
    await sim.click("portfolio", CHROME_UA); // 20s after delivery → link pre-check
    sim.advance(10_000);
    await sim.open(GMAIL_PROXY_UA); // 30s after delivery → prefetch
    sim.advance(10 * 60_000);
    await sim.click("portfolio", SCANNER_UA); // Mimecast
    const bots = sim.events().filter((e) => e.metadata.bot);
    expect(bots.map((e) => e.metadata.botReason)).toEqual(["within_grace_period", "within_grace_period", "scanner_user_agent"]);
    expect(sim.lead()).toMatchObject({ funnel_stage: "OUTREACH_ACTIVE", click_count: 0, open_count: 0 });

    await sim.runUntil(() => sim.touches().length === 2);
    expect(sim.touches()).toEqual(["T1", "T2B"]);
    expect(sim.gmail.sentTo(LEAD_EMAIL)[1].text).toContain("Bringing this back to the top of your inbox");

    sim.advance(3 * HOUR);
    await sim.open();
    expect(sim.lead()).toMatchObject({ open_count: 1, funnel_stage: "OUTREACH_ACTIVE" });
    sim.advance(2 * HOUR);
    await sim.open();
    expect(sim.lead()).toMatchObject({ open_count: 2, funnel_stage: "WARM_ENGAGED" });

    record(sim, [
      "Click 20s after delivery, open 30s after delivery and a Mimecast click were logged as bots — no counters, no promotion",
      "With no genuine engagement Touch 2 took the cold branch (T2B)",
      "Two real opens hours later promoted the lead to WARM_ENGAGED",
    ]);
  });

  it("S4 · positive reply stops the sequence; triage → interviewing → offer", async () => {
    const sim = new Sim("S4 · Positive reply: kill-switch, then interview and offer", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 2);

    sim.advance(DAY); // Fri morning IST
    sim.reply("Sounds good — let's talk. Are you free Thursday at 3pm IST?");
    await sim.cron();
    expect(sim.lead()).toMatchObject({ funnel_stage: "REPLIED_TRIAGE", reply_sentiment: "POSITIVE", sequence_active: false, next_touch_due_at: null });
    expect(sim.lead().reply_snippet).toContain("Thursday at 3pm");
    expect(sim.events().some((e) => e.event_type === "REPLY_RECEIVED")).toBe(true);

    await sim.runFor(25);
    expect(sim.touches()).toEqual(["T1", "T2B"]);

    expect(await sim.patch({ funnel_stage: "INTERVIEWING" })).toMatchObject({ funnel_stage: "INTERVIEWING", sub_stage: "HR_SCREEN" });
    expect(await sim.patch({ sub_stage: "FINAL_ROUND", notes: "Panel with VP Marketing + CPO" })).toMatchObject({ sub_stage: "FINAL_ROUND" });
    expect(await sim.patch({ funnel_stage: "OFFER_STAGE" })).toMatchObject({ funnel_stage: "OFFER_STAGE", sequence_active: false });

    record(sim, [
      "Reply detected on the next cron run → REPLIED_TRIAGE, labelled POSITIVE, sequence stopped",
      "No further emails over the following 25 days",
      "Dashboard moves: Interviewing (HR_SCREEN → FINAL_ROUND) → Offer & Closing",
    ]);
  });

  it("S5 · out-of-office: resume keeps the original schedule; a later 'not interested' closes the lead", async () => {
    const sim = new Sim("S5 · Out-of-office reply, manual resume, then a negative reply", MON_0830_IST, { auto_resume_ooo: false });
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 1);

    sim.advance(HOUR);
    sim.reply("Automatic reply: I'm out of the office until Monday with limited access to email.");
    await sim.cron();
    expect(sim.lead()).toMatchObject({ funnel_stage: "REPLIED_TRIAGE", reply_sentiment: "OUT_OF_OFFICE" });

    const resumed = await sim.patch({ action: "resume_sequence" });
    expect(resumed).toMatchObject({ funnel_stage: "OUTREACH_ACTIVE", sequence_active: true });
    expect(resumed.next_touch_due_at).toBe("2026-11-26T04:30:00.000Z"); // original T1 + 3 business days, not "now"

    await sim.runFor(1);
    expect(sim.lead().funnel_stage).toBe("OUTREACH_ACTIVE"); // the old auto-reply does not re-trigger

    await sim.runUntil(() => sim.touches().length === 3);
    expect(sim.touches()).toEqual(["T1", "T2B", "T3"]);
    expect(sim.sentLogs()[1].sent_at).toBe("2026-11-26T04:30:00.000Z");

    sim.advance(2 * HOUR);
    sim.reply("Thanks Suman, but we're not interested at this time.");
    await sim.cron();
    expect(sim.lead()).toMatchObject({ funnel_stage: "REPLIED_TRIAGE", reply_sentiment: "NEGATIVE" });

    const closed = await sim.patch({ funnel_stage: "CLOSED_ARCHIVE", sub_stage: "REJECTED" });
    expect(closed).toMatchObject({ sub_stage: "REJECTED" });
    expect(closed.archived_at).not.toBeNull();
    await sim.runFor(20);
    expect(sim.touches()).toHaveLength(3);

    record(sim, [
      "Auto-reply 1h after T1 → triage, labelled OUT_OF_OFFICE",
      "Resume kept the original schedule: T2 due Thu 10:00 IST (T1 + 3 business days), not immediately",
      "The same auto-reply did not re-trigger the kill-switch; T2B and T3 went out on schedule",
      "“Not interested” after T3 → triage NEGATIVE → closed as REJECTED; nothing sent afterwards",
    ]);
  });

  it("S6 · 'no headcount' → nurture → resurfaced to triage after 60 days", async () => {
    const sim = new Sim("S6 · Not now: nurture and automatic re-engagement", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 1);
    sim.advance(3 * HOUR);
    sim.reply("No headcount right now — please check back next quarter.");
    await sim.cron();
    expect(sim.lead().reply_sentiment).toBe("NOT_NOW");

    const nurtured = await sim.patch({ funnel_stage: "NURTURE_LATER" });
    expect(new Date(nurtured.reengage_at!).getTime() - Date.now()).toBe(60 * DAY);
    await sim.runUntil(() => sim.lead().funnel_stage === "REPLIED_TRIAGE", 70);
    expect(sim.lead()).toMatchObject({ sub_stage: "REENGAGE_DUE", reengage_at: null });
    expect(sim.touches()).toEqual(["T1"]);

    record(sim, [
      "Reply labelled NOT_NOW; moved to Nurture with a re-engage date 60 days out",
      "On that date the worker resurfaced the lead to triage (REENGAGE_DUE) without sending anything",
    ]);
  });

  it("S7 · bounce archives the lead and locks the address against re-import", async () => {
    const sim = new Sim("S7 · Delay notice ignored, then a hard bounce", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 1);
    sim.advance(5 * 60_000);
    sim.bounce(LEAD_EMAIL, "delay");
    await sim.runFor(1);
    expect(sim.lead()).toMatchObject({ funnel_stage: "OUTREACH_ACTIVE", sequence_active: true }); // still retrying ≠ bounce

    sim.bounce(LEAD_EMAIL, "failure");
    await sim.cron();
    expect(sim.lead()).toMatchObject({ funnel_stage: "CLOSED_ARCHIVE", sub_stage: "BOUNCED", sequence_active: false });
    expect(sim.logs()[0].status).toBe("BOUNCED");

    const again = await sim.importLead();
    expect(again.results[0]).toMatchObject({ status: "DUPLICATE_EXISTING", locked: true });
    await sim.runFor(10);
    expect(sim.touches()).toHaveLength(1);

    record(sim, [
      "A “Delivery Status Notification (Delay) — will retry” notice was ignored; the lead stayed active",
      "The later “Address not found” failure → CLOSED_ARCHIVE / BOUNCED, email log marked BOUNCED",
      "Re-importing the same address is reported as LOCKED; nothing further is sent",
    ]);
  });

  it("S8 · a reply sent as a brand-new email (not in the thread) is still caught", async () => {
    const sim = new Sim("S8 · Reply arrives as a new email, outside the thread", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 2);
    sim.advance(4 * HOUR);
    sim.reply("Hi Suman — saw your note. Could you send your CV? Happy to set up a call.", { inThread: false });
    await sim.cron();
    expect(sim.lead()).toMatchObject({ funnel_stage: "REPLIED_TRIAGE", reply_sentiment: "POSITIVE" });
    record(sim, ["Mailbox search (from:<lead> after first send) caught the out-of-thread email → triage POSITIVE"]);
  });

  it("S9 · late reply within 30 days of archiving returns to triage; after 30 days it is ignored", async () => {
    const sim = new Sim("S9 · Late replies after auto-archive", MON_0830_IST);
    const late = alias("late");
    await sim.importLead();
    await sim.importLead(defaultLead({ email: late, first_name: "Late", company_name: "Globex" }));
    await sim.runUntil(() => [LEAD_EMAIL, late].every((e) => sim.lead(e).funnel_stage === "CLOSED_ARCHIVE"), 40);
    expect(sim.lead(late).sub_stage).toBe("GHOSTED");

    sim.advance(12 * DAY); // a Monday, 12 days after archiving
    sim.reply("Sorry for the slow reply — is this still something you're exploring?");
    await sim.cron();
    expect(sim.lead()).toMatchObject({ funnel_stage: "REPLIED_TRIAGE", sub_stage: "LATE_REPLY" });

    sim.advance(21 * DAY); // 33 days after archiving
    sim.reply("Circling back on this.", { email: late });
    await sim.runFor(1);
    expect(sim.lead(late)).toMatchObject({ funnel_stage: "CLOSED_ARCHIVE", sub_stage: "GHOSTED" });

    record(sim, [
      "Both leads were ghosted after T4 (+4 business days)",
      "Reply 12 days after archiving → REPLIED_TRIAGE / LATE_REPLY",
      "Reply 33 days after archiving is outside the 30-day watch and left alone",
    ]);
  });

  it("S10 · approval gate: nothing goes out unapproved; an edited draft is sent verbatim with tracked links", async () => {
    const sim = new Sim("S10 · Approval Gate mode with an edited draft", MON_0830_IST, { execution_mode: "APPROVAL_GATE" });
    await sim.importLead();
    await sim.runFor(1);
    expect(sim.touches()).toEqual([]);

    await sim.approvals({
      action: "save_draft",
      leadId: sim.lead().id,
      subject: "Quick question about AI PMM at Acme AI",
      body: "Hi Suman,\n\nShort edited note for this test.\n\nPortfolio: {{tracked_portfolio_url}}\n\nBest,\nSuman",
    });
    await sim.approvals({ action: "approve", leadIds: [sim.lead().id] });
    await sim.runUntil(() => sim.touches().length === 1);
    const t1 = sim.gmail.sentTo(LEAD_EMAIL)[0];
    expect(sim.gmail.header(t1, "Subject")).toBe("Quick question about AI PMM at Acme AI");
    expect(t1.text).toContain("Short edited note for this test.");
    expect(t1.text).toContain("utm_content=outreach_active-t1");
    expect(sim.lead().approval_status).toBe("PENDING");

    await sim.runFor(5);
    expect(sim.touches()).toHaveLength(1); // T2 is due but waits for approval
    await sim.approvals({ action: "approve", leadIds: [sim.lead().id] });
    await sim.runUntil(() => sim.touches().length === 2);

    record(sim, [
      "A full day of cron runs sent nothing until the touch was approved",
      "The edited subject/body went out verbatim, with the tracked portfolio link + UTMs added",
      "Approval reset to PENDING after sending; T2 waited (overdue) until approved again",
    ]);
  });

  it("S11 · US lead imported Friday evening goes out Monday 09:00 New York time", async () => {
    const sim = new Sim("S11 · US send window and weekend", "2026-11-27T22:05:00.000Z", {}, { zone: "America/New_York", label: "ET" });
    await sim.importLead(defaultLead({ geo_region: "US", company_name: "Nimbus Labs" }));
    await sim.runUntil(() => sim.touches().length === 1);
    expect(sim.sentLogs()[0].sent_at).toBe("2026-11-30T14:00:00.000Z");
    expect(fmt(sim.sentLogs()[0].sent_at, "America/New_York", "ET")).toBe("Mon 30 Nov 2026 09:00 ET");
    record(sim, ["Imported Fri 17:05 ET — held over the weekend, sent Mon 09:00 ET (first minute of the US window)"]);
  });

  it("S12 · daily cap and jitter: 5 leads with a cap of 3 → 3 today, 2 tomorrow, never in the same slot", async () => {
    const sim = new Sim("S12 · Daily send cap and human jitter", MON_0830_IST, { daily_send_limit: 3 });
    const leads = [1, 2, 3, 4, 5].map((i) => alias(`q${i}`));
    for (const [i, email] of leads.entries()) await sim.importLead(defaultLead({ email, first_name: `Q${i + 1}`, company_name: `Company ${i + 1}` }));
    const total = () => leads.reduce((n, e) => n + sim.touches(e).length, 0);

    await sim.runUntil(() => total() === 3);
    await sim.runFor(0.3); // rest of the Indian business day
    expect(total()).toBe(3);
    await sim.runUntil(() => total() === 5);

    const times = leads.flatMap((e) => sim.sentLogs(e).map((l) => new Date(l.sent_at).getTime())).sort();
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(3 * 60_000);
    const day = (t: number) => new Date(t).toISOString().slice(0, 10);
    expect(times.map(day)).toEqual(["2026-11-23", "2026-11-23", "2026-11-23", "2026-11-24", "2026-11-24"]);

    record(sim, ["Cap of 3 respected: 3 sends on Monday, the remaining 2 on Tuesday", "Every send at least one jitter slot (≥3 min) apart"]);
  });

  it("S13 · two overlapping worker runs with zero jitter never double-send", async () => {
    const sim = new Sim("S13 · Overlapping runs (cron + dashboard button at the same moment)", "2026-11-23T04:30:00.000Z", {
      min_delay_minutes: 0,
      max_delay_minutes: 0,
    });
    await sim.importLead();
    const [a, b] = await Promise.all([processQueue("cron"), processQueue("manual")]);
    expect(a.sent.length + b.sent.length).toBe(1);
    expect(sim.gmail.sentTo(LEAD_EMAIL)).toHaveLength(1);
    sim.note("Two worker runs started simultaneously; the per-lead claim let exactly one of them send");
    record(sim, ["Exactly one email sent even though both runs got a dispatch slot"]);
  });

  it("S14 · revoked Gmail token pauses everything cleanly and resumes after reconnecting", async () => {
    const sim = new Sim("S14 · Gmail token revoked mid-sequence", MON_0830_IST);
    await sim.importLead();
    await sim.runUntil(() => sim.touches().length === 1);
    sim.gmail.authRevoked = true;
    sim.note("Gmail access revoked (e.g. password change)");

    const reports = await sim.runFor(4);
    expect(sim.touches()).toEqual(["T1"]);
    expect(sim.logs().filter((l) => l.status === "FAILED")).toHaveLength(0);
    const last = await sim.cron();
    expect(last.notes.join(" ")).toMatch(/reconnect Gmail/);
    expect(reports.every((r) => r.sent.length === 0)).toBe(true);

    sim.gmail.authRevoked = false;
    sim.note("Gmail reconnected in Settings");
    await sim.runUntil(() => sim.touches().length === 2);
    record(sim, [
      "While revoked: no sends, no FAILED-log spam, one clear “reconnect Gmail” note per run",
      "After reconnecting, the overdue T2 went out on the next run",
    ]);
  });

  it("S15 · transient failure retries after an hour; an invalid recipient is archived as BOUNCED", async () => {
    const sim = new Sim("S15 · Send failures", MON_0830_IST);
    await sim.importLead();
    sim.gmail.sendFailures.push(Object.assign(new Error("Rate limited"), { code: 429 }));
    await sim.runUntil(() => sim.touches().length === 1);
    expect(sim.logs().map((l) => l.status)).toEqual(["FAILED", "SENT"]);
    expect(sim.sentLogs()[0].sent_at).toBe("2026-11-23T05:30:00.000Z"); // retried 1h later

    const bad = alias("bad");
    await sim.importLead(defaultLead({ email: bad, company_name: "Initech" }));
    sim.gmail.sendFailures.push(new Error("Invalid To header"));
    await sim.runUntil(() => sim.lead(bad).funnel_stage === "CLOSED_ARCHIVE");
    expect(sim.lead(bad).sub_stage).toBe("BOUNCED");
    record(sim, ["Explicit 429 rejection → FAILED log, retried 1h later and sent", "“Invalid To header” → archived as BOUNCED immediately"]);
  });

  it("S17 · analytics: a mixed 5-lead campaign produces the expected rates, funnel and touch breakdown", async () => {
    const sim = new Sim("S17 · Mixed campaign → Analytics page numbers", MON_0830_IST, { auto_resume_ooo: false });
    const [a1, a2, a3, a4, a5] = ["reply", "bounce", "engaged", "silent", "ooo"].map(alias);
    for (const [i, email] of [a1, a2, a3, a4, a5].entries())
      await sim.importLead(defaultLead({ email, first_name: `Lead${i + 1}`, company_name: `Company ${i + 1}`, geo_region: i === 3 ? "US" : "INDIA" }));
    const all = [a1, a2, a3, a4, a5];
    await sim.runUntil(() => all.filter((e) => e !== a4).every((e) => sim.touches(e).length === 1));

    sim.advance(2 * 60 * 60 * 1000);
    await sim.open(GMAIL_PROXY_UA, a3);
    await sim.click("portfolio", CHROME_UA, a3);
    await sim.portfolioView("/agents/migi", 60, a3);
    sim.reply("Interesting profile — let's set up a call next week.", { email: a1 });
    sim.bounce(a2);
    sim.reply("Automatic reply: I'm on leave until 1 December.", { email: a5 });
    await sim.cron();
    await sim.patch({ action: "resume_sequence" }, a5);
    await sim.patch({ funnel_stage: "INTERVIEWING" }, a1);
    await sim.runUntil(() => all.every((e) => !sim.lead(e).sequence_active), 40);

    const { GET } = await import("@/app/api/analytics/route");
    const { NextRequest } = await import("next/server");
    const a = await (await GET(new NextRequest("https://outreachos.houseofnamus.com/api/analytics?range=all"))).json();

    expect(a.totals).toMatchObject({ sent: 14, delivered: 13, bounced: 1, contacted: 5 });
    expect(a.totals.open).toMatchObject({ n: 1, d: 13 });
    expect(a.totals.click).toMatchObject({ n: 1, d: 13 });
    expect(a.totals.reply).toMatchObject({ n: 1, d: 5 }); // out-of-office is not a reply
    expect(a.totals.positive).toMatchObject({ n: 1, d: 5 });
    expect(a.totals.bounce).toMatchObject({ n: 1, d: 14 });
    expect(a.totals.portfolio).toMatchObject({ n: 1, d: 5 });
    expect(Object.fromEntries(a.funnel.map((f: { stage: string; leads: number }) => [f.stage, f.leads]))).toEqual({
      CONTACTED: 5,
      WARM_ENGAGED: 2,
      REPLIED: 1,
      INTERVIEWING: 1,
      OFFER_STAGE: 0,
    });
    expect(a.byTouch.map((r: { key: string; sent: number; replies: number }) => [r.key, r.sent, r.replies])).toEqual([
      ["T1", 5, 1],
      ["T2A", 1, 0],
      ["T2B", 2, 0],
      ["T3", 3, 0],
      ["T4", 3, 0],
    ]);
    expect(a.byGeo.map((r: { key: string; contacted: number }) => [r.key, r.contacted])).toEqual([
      ["INDIA", 4],
      ["US", 1],
    ]);

    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/analytics-sample.json", JSON.stringify(a, null, 2)); // sample payload for UI checks
    const t = a.totals;
    const p = (r: { n: number; d: number }) => `${((r.n / r.d) * 100).toFixed(1)}% (${r.n}/${r.d})`;
    sim.note(
      `Analytics → open ${p(t.open)} · click ${p(t.click)} · reply ${p(t.reply)} · positive ${p(t.positive)} · bounce ${p(t.bounce)} · portfolio ${p(t.portfolio)}`,
    );
    record(sim, [
      "14 emails / 13 delivered / 5 leads contacted, exactly as the story implies",
      "Out-of-office auto-reply excluded from the reply rate; the bounce counted in bounce rate only",
      "Funnel: 5 contacted → 2 engaged → 1 replied → 1 interviewing; replies credited to T1",
      "Touch breakdown T1 5 · T2A 1 · T2B 2 · T3 3 · T4 3; geo breakdown INDIA 4 · US 1",
    ]);
  });

  it("S16 · email sent but the database write fails → lead paused, never sent twice", async () => {
    const sim = new Sim("S16 · Sent, but recording it failed", MON_0830_IST);
    await sim.importLead();
    sim.db.failNext("email_logs", "upsert", 3);
    await sim.runUntil(() => sim.gmail.sentTo(LEAD_EMAIL).length === 1);
    expect(sim.lead()).toMatchObject({ approval_status: "PAUSED", next_touch_due_at: null, current_touch: 0 });
    await sim.runFor(5);
    expect(sim.gmail.sentTo(LEAD_EMAIL)).toHaveLength(1);
    record(sim, ["Write retried 3×, then the lead was paused with a clear error — no duplicate email over the next 5 days"]);
  });

  it("S18 · Telegram reply alerts: hot positive reply, auto-reply and a refusal — each with Gmail + dossier links", async () => {
    const sim = new Sim("S18 · Telegram alerts on replies", MON_0830_IST);
    const [hot, ooo, no] = ["hot", "ooo", "no"].map(alias);
    for (const [i, email] of [hot, ooo, no].entries())
      await sim.importLead(defaultLead({ email, first_name: ["Priya", "Jordan", "Alex"][i], last_name: "Rao", company_name: ["Acme AI", "Nimbus", "Orbit"][i] }));
    await sim.runUntil(() => [hot, ooo, no].every((e) => sim.touches(e).length === 1));
    sim.advance(3 * 60 * 60 * 1000);
    sim.telegram.length = 0;

    sim.reply("Thanks Suman — yes, let's schedule an interview. Are you free Thursday 3pm IST?", { email: hot, inThread: false });
    sim.reply("Automatic reply: I'm out of the office until Monday.", { email: ooo });
    sim.reply("Thanks, but we're not interested at this time.", { email: no });
    await sim.cron();

    const alerts = sim.telegram.filter((m) => !m.startsWith("📋"));
    expect(alerts).toHaveLength(3);
    const hotMsg = alerts.find((m) => m.includes("Acme AI"))!;
    expect(hotMsg.startsWith("🔥 <b>HOT — positive reply</b>")).toBe(true);
    expect(hotMsg).toContain("Priya Rao");
    expect(hotMsg).toContain("let's schedule an interview");
    expect(hotMsg).toContain("Reply from Gmail soon");
    // the reply came as a new email → the link opens THAT thread (in the sending account), not the outreach thread
    const replyThread = sim.gmail.messages.find((m) => m.snippet.startsWith("Thanks Suman"))!.threadId;
    expect(replyThread).not.toBe(sim.lead(hot).gmail_thread_id);
    expect(hotMsg).toContain(`https://mail.google.com/mail/?authuser=${encodeURIComponent(SENDER)}#all/${replyThread}`);
    expect(hotMsg).toContain(`https://outreachos.houseofnamus.com/pipeline?lead=${sim.lead(hot).id}`);
    expect(alerts.find((m) => m.includes("Nimbus"))!.startsWith("🌴")).toBe(true);
    expect(alerts.find((m) => m.includes("Orbit"))!.startsWith("✋")).toBe(true);

    // the out-of-office lead (no return date stated, keyword triage) auto-resumes after 5 business days
    expect(sim.lead(ooo)).toMatchObject({ funnel_stage: "OUTREACH_ACTIVE", sequence_active: true, reply_sentiment: "OUT_OF_OFFICE" });
    expect(sim.lead(ooo).next_touch_due_at).toBe("2026-12-01T04:30:00.000Z");

    // exactly one alert per reply — later runs don't repeat them
    await sim.runFor(1);
    expect(sim.telegram.filter((m) => !m.startsWith("📋"))).toHaveLength(3);

    sim.note(`Hot alert text:<br>${hotMsg.replace(/<[^>]+>/g, "").replace(/\n+/g, "<br>").replace(/\|/g, "/")}`);
    record(sim, [
      "One Telegram message per reply, sent on the run that detected it — never repeated",
      "Positive reply flagged 🔥 HOT with the person, company, snippet and “reply from Gmail soon”",
      "Gmail link opens the reply's own thread (it arrived as a new email); dossier link opens the lead",
      "Out-of-office 🌴 and not-interested ✋ alerts say what to do next",
      "The out-of-office lead (no return date given) auto-resumed: next touch Tue 1 Dec 10:00 IST, 5 business days later",
    ]);
  });

  it("S19 · morning digest: once per weekday after 09:30 IST, with replies, approvals and warm leads", async () => {
    const sim = new Sim("S19 · Daily Telegram digest", MON_0830_IST, { execution_mode: "APPROVAL_GATE" });
    await sim.importLead();
    await sim.importLead(defaultLead({ email: alias("b"), first_name: "Ben", company_name: "Globex" }));
    await sim.runUntil(() => Date.now() >= new Date("2026-11-23T04:10:00Z").getTime());

    const digests = () => sim.telegram.filter((m) => m.startsWith("📋"));
    expect(digests()).toHaveLength(1); // first run after 09:30 IST (04:00Z) only
    expect(digests()[0]).toContain("OutreachOS · Mon 23 Nov");
    expect(digests()[0]).toContain("2 touches waiting for approval");
    expect(digests()[0]).toContain("No replies waiting in triage.");

    await sim.approvals({ action: "approve", leadIds: [sim.lead().id] });
    await sim.runUntil(() => sim.touches().length === 1);
    sim.advance(60 * 60 * 1000);
    sim.reply("Happy to chat — send over a few times?");
    await sim.cron();
    await sim.runUntil(() => digests().length === 2, 2); // Tuesday's digest
    const tue = digests()[1];
    expect(tue).toContain("OutreachOS · Tue 24 Nov");
    expect(tue).toContain("Replies waiting in triage: 1");
    expect(tue).toContain("🔥");
    expect(tue).toContain("Sent yesterday: 1");

    sim.note(`Tuesday digest text:<br>${tue.replace(/<[^>]+>/g, "").replace(/\n+/g, "<br>").replace(/\|/g, "/")}`);
    record(sim, [
      "Exactly one digest per weekday, on the first worker run after 09:30 IST",
      "Monday: 2 touches waiting for approval, no replies",
      "Tuesday: 1 reply waiting (🔥 positive, linked to its dossier), 1 email sent yesterday",
    ]);
  });

  it("S20 · holiday calendar: no sends on Thanksgiving week or Republic Day; holidays don't count as business days", async () => {
    // US: imported Wed 25 Nov after hours → Thu (Thanksgiving) and Fri (day after) skipped → Mon 30 Nov 09:00 ET
    const us = new Sim("S20a · US Thanksgiving week", "2026-11-25T22:30:00.000Z", {}, { zone: "America/New_York", label: "ET" });
    await us.importLead(defaultLead({ geo_region: "US", company_name: "Nimbus Labs" }));
    await us.runUntil(() => us.touches().length === 1);
    expect(us.sentLogs()[0].sent_at).toBe("2026-11-30T14:00:00.000Z");
    record(us, ["Imported Wed evening; Thanksgiving (Thu) and the day after (Fri) skipped → T1 Mon 30 Nov 09:00 ET"]);

    // India: T1 Fri 22 Jan 2027; +3 business days skips Republic Day (Tue 26 Jan) → T2 Thu 28 Jan
    const india = new Sim("S20b · India Republic Day inside a follow-up wait", "2027-01-22T03:00:00.000Z");
    await india.importLead();
    await india.runUntil(() => india.touches().length === 2, 10);
    expect(india.sentLogs().map((l) => l.sent_at)).toEqual(["2027-01-22T04:30:00.000Z", "2027-01-28T04:30:00.000Z"]);
    record(india, ["T1 Fri 22 Jan 2027; the 3-business-day wait skipped Republic Day (Tue 26 Jan) → T2 Thu 28 Jan, not Wed 27"]);

    // Extra no-send date from Settings applies to every region
    const extra = new Sim("S20c · Extra no-send date from Settings", MON_0830_IST, { extra_blackout_dates: "2026-11-23" });
    await extra.importLead();
    await extra.runUntil(() => extra.touches().length === 1);
    expect(extra.sentLogs()[0].sent_at).toBe("2026-11-24T04:30:00.000Z");
    record(extra, ["Mon 23 Nov set as a no-send date in Settings → T1 waited until Tue 24 Nov 10:00 IST"]);
  });

  it("S21 · new-sender warm-up caps week 1 at 10 emails a day", async () => {
    const sim = new Sim("S21 · Sender warm-up (week 1 = 10/day)", MON_0830_IST, { warmup_enabled: true, warmup_started_on: "2026-11-23", daily_send_limit: 45 });
    const leads = Array.from({ length: 14 }, (_, i) => alias(`w${i + 1}`));
    for (const [i, email] of leads.entries()) await sim.importLead(defaultLead({ email, first_name: `W${i + 1}`, company_name: `Warm Co ${i + 1}` }));
    const total = () => leads.reduce((n, e) => n + sim.touches(e).length, 0);

    await sim.runFor(0.4); // the whole Indian business day
    expect(total()).toBe(10);
    const capped = await sim.cron();
    expect(capped.notes.join(" ")).toMatch(/Warm-up week 1 cap \(10\/day\) reached/);
    await sim.runUntil(() => total() === 14);
    const days = leads.flatMap((e) => sim.sentLogs(e).map((l) => l.sent_at.slice(0, 10)));
    expect(days.filter((d) => d === "2026-11-23")).toHaveLength(10);
    sim.note("Worker note: Warm-up week 1 cap (10/day) reached — remaining 4 leads go out the next morning");
    record(sim, ["Week 1 of warm-up: exactly 10 sends on day 1 despite a 45/day cap; the other 4 went out on day 2"]);
  });

  it("S23 · role tracks: each lead gets the Touch 1 written for its track; follow-ups are shared", async () => {
    const sim = new Sim("S23 · Touch 1 per role track", MON_0830_IST);
    const cases = [
      { tag: "brand", role: "Senior Brand Marketing Manager", track: "BRAND", subject: "Senior Brand Marketing Manager — Suman Debnath, 9+ yrs brand & growth", lead: "Senior Brand Marketing Manager at PIBM" },
      { tag: "pmm", role: "AI Product Marketing Manager", track: "AI_PMM", subject: "AI Product Marketing Manager — Suman Debnath, marketer who builds with AI", lead: "Product marketing for AI is exactly where those meet" },
      { tag: "pm", role: "AI Product Manager", track: "AI_PM", subject: "AI Product Manager — Suman Debnath, 21+ AI products shipped", lead: "PentaCMD-47M" },
      { tag: "hybrid", role: "", track: "HYBRID_DEFAULT", subject: "Brand Marketing & AI Product roles — Suman Debnath", lead: "Senior Brand Marketing, AI Product Marketing or AI Product Manager roles" },
    ];
    for (const c of cases) await sim.importLead(defaultLead({ email: alias(c.tag), first_name: "Priya", company_name: "Acme AI", target_role_opening: c.role || undefined }));
    await sim.runUntil(() => cases.every((c) => sim.touches(alias(c.tag)).length === 1));

    mkdirSync("test-results", { recursive: true });
    for (const c of cases) {
      expect(sim.lead(alias(c.tag)).role_track).toBe(c.track);
      const m = sim.gmail.sentTo(alias(c.tag))[0];
      expect(sim.gmail.header(m, "Subject")).toBe(c.subject);
      expect(m.text).toContain(c.lead);
      expect(m.text).toContain("I'm based in Pune and open to roles across India, including relocation, as well as international remote roles.");
      expect(m.text).toContain("agentic-ready");
      expect(m.text).not.toMatch(/\{\{|\}\}/);
      // the opening paragraph makes clear you're the candidate, and never names your employer
      const opening = m.text.split("\n\n")[1];
      expect(opening).toContain("I'm looking for my next role");
      expect(opening).not.toContain("PIBM");
      expect(opening).toContain("9+ years");
      if (c.track === "AI_PM" || c.track === "AI_PMM") expect(opening).toMatch(/taking products from positioning through launch and growth/);
      writeFileSync(
        `test-results/t1-${c.track.toLowerCase()}.html`,
        `<!doctype html><meta charset="utf-8"><title>T1 ${c.track}</title><body style="margin:0;background:#fff"><div style="max-width:680px;margin:24px auto;padding:0 20px;font-family:Arial"><p style="color:#5f6368;font-size:13px;border-bottom:1px solid #e0e0e0;padding-bottom:10px"><b style="color:#202124;font-size:20px;font-weight:400">${sim.gmail.header(m, "Subject").replace(/</g, "&lt;")}</b><br>Suman Debnath → Priya · track ${c.track}</p>${m.html.replace(/<img[^>]*>/g, "")}</div></body>`,
      );
      sim.note(`T1 for ${c.track}: “${sim.gmail.header(m, "Subject")}”`);
    }
    await sim.runUntil(() => sim.touches(alias("pm")).length === 2);
    expect(sim.gmail.sentTo(alias("pm"))[1].text).toContain("If Acme AI isn't hiring for AI Product Manager roles right now"); // shared follow-up, track-specific role
    record(sim, [
      "BRAND, AI_PMM, AI_PM and HYBRID leads each got their own Touch 1 (subject = role — Suman Debnath, credential)",
      "Every Touch 1 states the purpose up front, carries the location/relocation line and the agentic-ready portfolio, no unmerged tokens",
      "Shared follow-ups fill in the track's role (“If Acme AI isn't hiring for AI Product Manager roles right now…”)",
    ]);
  });

  it("S22 · AI triage (Groq): interview request, out-of-office with a date, a reply keywords misread, and an API outage", async () => {
    process.env.GROQ_API_KEY = "sim-groq-key";
    const { state } = await import("./sim/state");
    const { classifyReply } = await import("@/lib/signals");
    try {
      const sim = new Sim("S22 · AI reply triage via Groq", MON_0830_IST);
      const [hot, ooo, filled, down] = ["hot", "ooo", "filled", "down"].map(alias);
      for (const [i, email] of [hot, ooo, filled, down].entries())
        await sim.importLead(defaultLead({ email, first_name: ["Priya", "Jordan", "Alex", "Sam"][i], last_name: "Rao", company_name: ["Acme AI", "Nimbus", "Orbit", "Globex"][i] }));
      await sim.runUntil(() => [hot, ooo, filled, down].every((e) => sim.touches(e).length === 1));

      const seen: string[] = [];
      state.groq = (user) => {
        seen.push(user);
        if (user.includes("schedule an interview"))
          return JSON.stringify({
            sentiment: "POSITIVE",
            intent: "INTERVIEW_REQUEST",
            summary: "Wants to schedule an interview this Thursday for the AI PMM role.",
            urgency: "HIGH",
            return_date: null,
            suggested_reply: "Hi Priya, thank you — I'd be glad to interview. I'm available [your available slots] on Thursday. Best, Suman",
          });
        if (user.includes("out of the office"))
          return JSON.stringify({ sentiment: "OUT_OF_OFFICE", intent: "AUTO_REPLY", summary: "Away until 1 December.", urgency: "LOW", return_date: "2026-12-01", suggested_reply: null });
        if (user.includes("already been filled"))
          return JSON.stringify({ sentiment: "NEGATIVE", intent: "NOT_INTERESTED", summary: "The role is filled; not taking this further.", urgency: "LOW", return_date: null, suggested_reply: "should be dropped" });
        return null; // simulated Groq outage
      };

      sim.advance(2 * 60 * 60 * 1000);
      sim.reply("Hi Suman, thanks for reaching out — could we schedule an interview…", {
        email: hot,
        body: "Hi Suman,\n\nThanks for reaching out — your profile is a great fit. Could we schedule an interview this Thursday?\n\nPriya\n\nOn Mon, 23 Nov 2026 at 10:00, Suman wrote:\n> Hi Priya, Most teams hiring for…",
      });
      sim.reply("Automatic reply: I'm out of the office", { email: ooo, body: "I'm out of the office with limited access to email and will be back on Tuesday 1 December." });
      const filledText = "Thanks, but the role has already been filled and we aren't available to take this further.";
      sim.reply(filledText, { email: filled });
      sim.reply("Hi, can you share more about your AI PM work?", { email: down });
      await sim.cron();

      const event = (email: string) => sim.events(email).find((e) => e.event_type === "REPLY_RECEIVED")!.metadata;
      // 1. interview request → hot, with intent, summary and a draft (quoted history stripped before sending to Groq)
      expect(sim.lead(hot)).toMatchObject({ funnel_stage: "REPLIED_TRIAGE", reply_sentiment: "POSITIVE" });
      expect(event(hot)).toMatchObject({ intent: "INTERVIEW_REQUEST", urgency: "HIGH", analysedBy: "ai" });
      expect(seen.find((u) => u.includes("schedule an interview"))).not.toContain("Most teams hiring for");
      const hotAlert = sim.telegram.find((m) => m.includes("Acme AI"))!;
      expect(hotAlert).toContain("🧠 <b>Interview request</b>");
      expect(hotAlert).toContain("✍️ <b>Draft reply</b>");

      // 2. out-of-office with a return date → resumes the business morning after they're back
      expect(sim.lead(ooo)).toMatchObject({ funnel_stage: "OUTREACH_ACTIVE", sequence_active: true });
      expect(sim.lead(ooo).next_touch_due_at).toBe("2026-12-02T04:30:00.000Z");
      expect(sim.telegram.find((m) => m.includes("Nimbus"))).toContain("Resumes automatically: T2 on Wed 2 Dec, 10:00 (IST)");

      // 3. keywords misread "available" as positive; the AI gets it right (and its draft is dropped for a negative)
      expect(classifyReply(filledText)).toBe("POSITIVE");
      expect(sim.lead(filled).reply_sentiment).toBe("NEGATIVE");
      expect(event(filled).suggestedReply).toBeNull();

      // 4. Groq down → keyword fallback; the reply is still caught and alerted
      expect(sim.lead(down)).toMatchObject({ funnel_stage: "REPLIED_TRIAGE" });
      expect(event(down).analysedBy).toBe("keywords");
      expect(sim.telegram.filter((m) => !m.startsWith("📋"))).toHaveLength(4);
      expect(state.groqCalls).toBe(4); // one call per reply — nothing else uses the AI

      await sim.runUntil(() => sim.touches(ooo).length === 2);
      expect(sim.sentLogs(ooo)[1].sent_at).toBe("2026-12-02T04:30:00.000Z");

      sim.note(`Hot alert text:<br>${hotAlert.replace(/<[^>]+>/g, "").replace(/\n+/g, "<br>").replace(/\|/g, "/")}`);
      record(sim, [
        "Interview request → 🔥 with “Interview request — …” summary and a draft reply (quoted history stripped before calling Groq)",
        "Out-of-office “back on Tuesday 1 December” → paused, then T2 sent automatically Wed 2 Dec 10:00 IST",
        "“…aren't available to take this further” — keywords said POSITIVE, the AI correctly said NEGATIVE (no draft)",
        "Groq outage → keyword fallback; the reply was still detected and alerted",
        "Exactly 4 Groq calls for 4 replies — the AI runs only when a reply arrives",
      ]);
    } finally {
      delete process.env.GROQ_API_KEY;
    }
  });
  it("S24 · paginated approvals and approve-all reach beyond 1,000 without sending", async () => {
    const sim = new Sim("Large approvals", MON_0830_IST, { execution_mode: "APPROVAL_GATE" });
    const { POST: importPost } = await import("@/app/api/leads/import/route");
    const { GET, POST } = await import("@/app/api/approvals/route");
    const rows = Array.from({ length: 1250 }, (_, i) => defaultLead({ email: `bulk${i}@example.com` }));
    const imported = await importPost(new Request("http://sim/api/leads/import", { method: "POST", body: JSON.stringify({ rows }) }));
    expect(imported.status).toBe(200);
    await (await import('@/lib/server/email-check')).processEmailChecks(1000);
    await (await import('@/lib/server/email-check')).processEmailChecks(1000);
    const first = await (await GET(new Request("http://sim/api/approvals?pageSize=25"))).json();
    const second = await (await GET(new Request("http://sim/api/approvals?page=2&pageSize=25"))).json();
    expect(first.total).toBe(1250); expect(first.items).toHaveLength(25);
    expect(first.items.some((x: { lead: { id: string } }) => second.items.some((y: { lead: { id: string } }) => x.lead.id === y.lead.id))).toBe(false);
    const approved = await (await POST(new Request("http://sim/api/approvals", { method: "POST", body: JSON.stringify({ action: "approve", allMatching: true, filters: {} }) }))).json();
    expect(approved.updated).toBe(1250);
    expect(sim.gmail.messages).toHaveLength(0);
    const empty = await (await GET(new Request("http://sim/api/approvals"))).json();
    expect(empty.total).toBe(0); expect(empty.counts.APPROVED).toBe(1250);
  });

  it("S25 · Trash stops sends, hides counts, restores paused, and needs explicit resume", async () => {
    const sim = new Sim("Trash lifecycle", "2026-11-23T04:30:00Z");
    await sim.importLead();
    const id = sim.lead().id;
    const { DELETE, GET } = await import("@/app/api/leads/route");
    const { POST } = await import("@/app/api/leads/bulk/route");
    const { NextRequest } = await import("next/server");
    expect((await DELETE(new NextRequest(`http://sim/api/leads?id=${id}`))).status).toBe(200);
    const list = await (await GET(new NextRequest("http://sim/api/leads"))).json();
    expect(list.total).toBe(0);
    await sim.cron(); expect(sim.gmail.messages).toHaveLength(0);
    await POST(new Request("http://sim/api/leads/bulk", { method: "POST", body: JSON.stringify({ action: "restore", ids: [id] }) }));
    expect(sim.lead()).toMatchObject({ deleted_at: null, sequence_active: false, approval_status: "PAUSED" });
    await sim.cron(); expect(sim.gmail.messages).toHaveLength(0);
    const { PATCH } = await import("@/app/api/leads/route");
    await PATCH(new Request("http://sim/api/leads", { method: "PATCH", body: JSON.stringify({ id, action: "resume_sequence" }) }));
    await sim.cron(); expect(sim.touches()).toEqual(["T1"]);
  });

  it("S26 · hard-bounce suppression survives permanent deletion", async () => {
    const sim = new Sim("Suppression lifecycle", "2026-11-23T04:30:00Z");
    await sim.importLead(); await sim.cron(); sim.advance(HOUR);
    sim.gmail.receive({ from: "MAILER-DAEMON@example.com", subject: "Undelivered Mail Returned to Sender", snippet: `${LEAD_EMAIL}: 550-5.1.1 The email account that you tried to reach does not exist`, threadId: sim.lead().gmail_thread_id });
    await sim.cron();
    expect(sim.logs()[0].error).toContain("Mailbox does not exist (550 5.1.1)");
    const { POST } = await import("@/app/api/leads/bulk/route");
    const id = sim.lead().id;
    for (const action of ["trash", "delete"]) await POST(new Request("http://sim/api/leads/bulk", { method: "POST", body: JSON.stringify({ action, ids: [id] }) }));
    expect(sim.db.tables.leads).toHaveLength(0);
    const reimported = await sim.importLead();
    expect(reimported.summary.inserted).toBe(0);
    expect(reimported.results[0]).toMatchObject({ status: "DUPLICATE_EXISTING", locked: true, stage: "SUPPRESSED" });
  });

  it("S27 · reply rotation reaches contacts beyond the database response cap", async () => {
    const sim = new Sim("Reply rotation", "2026-11-23T04:30:00Z");
    const rpc = vi.spyOn(sim.db, "rpc");
    const { POST } = await import("@/app/api/leads/import/route");
    await POST(new Request("http://sim/api/leads/import", { method: "POST", body: JSON.stringify({ rows: Array.from({ length: 1100 }, (_, i) => defaultLead({ email: `rotation${i}@example.com` })) }) }));
    for (const lead of sim.db.tables.leads) Object.assign(lead, { current_touch: 1, funnel_stage: "OUTREACH_ACTIVE", next_touch_due_at: "2027-02-01T04:30:00Z" });
    const last = [...sim.db.tables.leads].sort((a, b) => String(a.id).localeCompare(String(b.id))).at(-1)!;
    sim.advance(HOUR);
    sim.gmail.receive({ from: String(last.email), snippet: "Let's talk about an interview" });
    for (let i = 0; i < 4; i++) { await sim.cron(); sim.advance(10 * 60_000); }
    expect(sim.db.tables.leads.find(l => l.id === last.id)?.funnel_stage).toBe("REPLIED_TRIAGE");
    expect(sim.db.tables.leads.every(l => l.last_reply_checked_at)).toBe(true);
    const stampBatches = rpc.mock.calls.filter(([name]) => name === "oos_record_reply_checks");
    expect(stampBatches).toHaveLength(52);
    expect(stampBatches.every(([, { p_ids, p_checked_at }]) =>
      (p_ids as string[]).length <= 24 && (p_ids as string[]).length === (p_checked_at as string[]).length)).toBe(true);
  });

  it("S28 · closed-region backlog cannot starve a US lead", async () => {
    const sim = new Sim("Regional fairness", "2026-11-23T15:00:00Z");
    const { POST } = await import("@/app/api/leads/import/route");
    const us = alias("us-fair");
    const rows = [...Array.from({ length: 320 }, (_, i) => defaultLead({ email: `india${i}@example.com`, geo_region: "INDIA" })), defaultLead({ email: us, geo_region: "US" })];
    await POST(new Request("http://sim/api/leads/import", { method: "POST", body: JSON.stringify({ rows }) }));
    await (await import('@/lib/server/email-check')).processEmailChecks(1000);
    await sim.cron();
    expect(sim.gmail.sentTo(us)).toHaveLength(1);
    expect(sim.db.tables.email_logs).toHaveLength(1);
  });

  it("S29 · import reports persist exceptions and dry runs do not create batches", async () => {
    const sim = new Sim("Import reports", MON_0830_IST);
    const { POST } = await import("@/app/api/leads/import/route");
    const rows = [defaultLead(), defaultLead(), { email: "unknown@gmail.com" }];
    const request = (dryRun: boolean) => new Request("http://sim/api/leads/import", { method: "POST", body: JSON.stringify({ rows, dryRun, name: "Campaign example.csv" }) });
    const preview = await (await POST(request(true))).json();
    expect(preview.summary).toMatchObject({ new: 1, invalid: 1, duplicateInFile: 1, inserted: 0 });
    expect(sim.db.tables.import_batches).toHaveLength(0);
    const imported = await (await POST(request(false))).json();
    expect(imported.summary.inserted).toBe(1);
    expect(sim.db.tables.import_batches[0]).toMatchObject({ id: imported.batchId, status: "COMPLETE", name: "Campaign example.csv" });
    expect(sim.db.tables.import_batches[0].exceptions).toHaveLength(2);
    expect(sim.lead().import_batch_id).toBe(imported.batchId);
  });

  it("S30 · approve-all honors filters, holds and Trash", async () => {
    const sim = new Sim("Filtered approval", MON_0830_IST);
    await sim.importLead(defaultLead({ email: alias("us"), geo_region: "US" }));
    await sim.importLead(defaultLead({ email: alias("in"), geo_region: "INDIA" }));
    await sim.importLead(defaultLead({ email: alias("held"), geo_region: "US" }));
    await sim.importLead(defaultLead({ email: alias("trash"), geo_region: "US" }));
    sim.db.tables.leads.find(l => l.email === alias("held"))!.approval_status = "PAUSED";
    Object.assign(sim.db.tables.leads.find(l => l.email === alias("trash"))!, { deleted_at: new Date().toISOString(), sequence_active: false });
    const { POST } = await import("@/app/api/approvals/route");
    const result = await (await POST(new Request("http://sim/api/approvals", { method: "POST", body: JSON.stringify({ action: "approve", allMatching: true, filters: { geo: "US" } }) }))).json();
    expect(result.updated).toBe(1);
    expect(sim.lead(alias("in")).approval_status).toBe("PENDING");
    expect(sim.lead(alias("held")).approval_status).toBe("PAUSED");
    expect(sim.lead(alias("trash")).approval_status).toBe("PENDING");
    expect(sim.gmail.messages).toHaveLength(0);
  });

  it("S31 · quota preserves sent test counts while Trash is excluded from lead counts", async () => {
    const sim = new Sim("Quota visibility", "2026-11-23T04:30:00Z");
    await sim.importLead(); sim.db.tables.leads[0].is_test = true;
    await sim.cron();
    const { DELETE } = await import("@/app/api/leads/route");
    const { GET } = await import("@/app/api/stats/route");
    const { NextRequest } = await import("next/server");
    await DELETE(new NextRequest(`http://sim/api/leads?id=${sim.lead().id}`));
    const stats = await (await GET()).json();
    expect(stats.total).toBe(0); expect(stats.activeInSequence).toBe(0);
    expect(stats.sentToday).toBe(1);
    expect(stats.quotaBreakdown).toEqual({ test: 1, outreach: 0, bounced: 0 });
  });

  it("S32 · bulk approval skips unresolved drafts instead of approving broken messages", async () => {
    const sim = new Sim("Draft validation", MON_0830_IST, { execution_mode: "APPROVAL_GATE" });
    await sim.importLead();
    const { POST } = await import("@/app/api/approvals/route");
    await POST(new Request("http://sim/api/approvals", { method: "POST", body: JSON.stringify({ action: "save_draft", leadId: sim.lead().id, subject: "Example", body: "Hi {{unknown_variable}}" }) }));
    const result = await (await POST(new Request("http://sim/api/approvals", { method: "POST", body: JSON.stringify({ action: "approve", allMatching: true, filters: {} }) }))).json();
    expect(result.updated).toBe(0); expect(result.skipped).toBe(1);
    expect(sim.lead().approval_status).toBe("PENDING");
    expect(sim.gmail.messages).toHaveLength(0);
  });

  it('S33 · import waits for precheck, then becomes approvable without sending', async () => {
    const sim = new Sim('Precheck workflow', MON_0830_IST, { execution_mode: 'APPROVAL_GATE' });
    const { POST: ingest } = await import('@/app/api/leads/import/route');
    await ingest(new Request('http://sim/api/leads/import', { method: 'POST', body: JSON.stringify({ rows: [defaultLead()] }) }));
    expect(sim.lead().email_check_status).toBe('PENDING');
    const { POST: approve, GET: approvals } = await import('@/app/api/approvals/route');
    const request = () => new Request('http://sim/api/approvals', { method: 'POST', body: JSON.stringify({ action: 'approve', leadIds: [sim.lead().id] }) });
    expect((await (await approve(request())).json()).updated).toBe(0);
    expect((await (await approvals(new Request('http://sim/api/approvals'))).json()).total).toBe(0);
    const { POST: checks, GET } = await import('@/app/api/prechecks/route');
    expect((await (await checks(new Request('http://sim/api/prechecks', { method: 'POST', body: '{}' }))).json()).checked).toBe(1);
    expect(sim.lead().email_check_status).toBe('PASSED');
    expect((await (await approve(request())).json()).updated).toBe(1);
    expect((await (await GET(new Request('http://sim/api/prechecks?check=PASSED'))).json()).counts.PASSED).toBe(1);
    expect(sim.gmail.messages).toHaveLength(0);
  });

  it('S34 · blocked domain cannot send even if manually approved; it is not a bounce', async () => {
    const sim = new Sim('Blocked precheck', '2026-11-23T04:30:00Z');
    const email = 'person@cannot-receive.invalid';
    await sim.importLead(defaultLead({ email }));
    sim.db.tables.leads[0].approval_status = 'APPROVED';
    const report = await sim.cron();
    expect(sim.lead(email).email_check_status).toBe('BLOCKED');
    expect(sim.lead(email).funnel_stage).toBe('LEAD_QUEUED');
    expect(report.bounces).toBe(0); expect(report.sent).toHaveLength(0); expect(sim.db.tables.email_logs).toHaveLength(0);
  });

  it('S35 · DNS outages schedule an hourly retry without closing or suppressing a lead', async () => {
    const sim = new Sim('DNS retry', '2026-11-23T04:30:00Z');
    const email = 'person@dnsretry.example.com';
    await sim.importLead(defaultLead({ email }));
    const checked = sim.lead(email).email_checked_at;
    expect(sim.lead(email).email_check_status).toBe('RETRY');
    expect(Date.parse(sim.lead(email).email_check_next_at!) - Date.now()).toBe(HOUR);
    await sim.cron(); expect(sim.lead(email).email_checked_at).toBe(checked);
    sim.advance(HOUR + 1); await sim.cron(); expect(sim.lead(email).email_checked_at).not.toBe(checked);
    expect(sim.lead(email).funnel_stage).toBe('LEAD_QUEUED'); expect(sim.db.tables.suppressed_addresses).toHaveLength(0); expect(sim.gmail.messages).toHaveLength(0);
  });

  it('S36 · correcting an address revokes approval and resets its check', async () => {
    const sim = new Sim('Correct email', MON_0830_IST);
    await sim.importLead();
    sim.db.tables.leads[0].approval_status = 'APPROVED';
    const { PATCH } = await import('@/app/api/leads/route');
    const email = alias('corrected');
    const response = await PATCH(new Request('http://sim/api/leads', { method: 'PATCH', body: JSON.stringify({ id: sim.lead().id, email }) }));
    expect(response.status).toBe(200);
    expect(sim.lead(email)).toMatchObject({ email_check_status: 'PENDING', approval_status: 'PENDING', email_checked_at: null });
    expect(sim.gmail.messages).toHaveLength(0);
  });

  it('S37 · prechecks run even when the daily sending cap is exhausted', async () => {
    const sim = new Sim('Cap-independent checks', '2026-11-23T04:30:00Z', { daily_send_limit: 1 });
    await sim.importLead(); await sim.cron();
    const { POST } = await import('@/app/api/leads/import/route');
    const email = alias('queued-check');
    await POST(new Request('http://sim/api/leads/import', { method: 'POST', body: JSON.stringify({ rows: [defaultLead({ email })] }) }));
    await sim.cron();
    expect(sim.lead(email).email_check_status).toBe('PASSED'); expect(sim.sentLogs()).toHaveLength(1); expect(sim.gmail.sentTo(email)).toHaveLength(0);
  });

  it('S38 · permanent deletion removes content and drafts while preserving sent quota', async () => {
    const sim = new Sim('Permanent-delete quota', '2026-11-23T04:30:00Z');
    await sim.importLead(); sim.db.tables.leads[0].is_test = true; await sim.cron();
    const id = sim.lead().id;
    const { POST: drafts } = await import('@/app/api/approvals/route');
    await drafts(new Request('http://sim/api/approvals', { method: 'POST', body: JSON.stringify({ action: 'save_draft', leadId: id, subject: 'Private draft', body: 'Private content' }) }));
    const { POST } = await import('@/app/api/leads/bulk/route');
    for (const action of ['trash','delete']) await POST(new Request('http://sim/api/leads/bulk', { method: 'POST', body: JSON.stringify({ action, ids: [id] }) }));
    const stats = await (await (await import('@/app/api/stats/route')).GET()).json();
    expect(stats.total).toBe(0); expect(stats.sentToday).toBe(1); expect(stats.quotaBreakdown.test).toBe(1);
    expect(sim.db.tables.email_logs).toHaveLength(1);
    expect(sim.db.tables.email_logs[0]).toMatchObject({ lead_id: null, body_html: '', subject: '(Deleted lead)', status: 'SENT' });
  });

  it('S39 · a mode change during dispatch cannot bypass the fresh approval gate', async () => {
    const sim = new Sim('Final dispatch gate', '2026-11-23T04:30:00Z');
    await sim.importLead();
    const { getSettings } = await import('@/lib/server/db');
    const oldSettings = await getSettings(); sim.db.tables.system_settings[0].execution_mode = 'APPROVAL_GATE';
    const { dispatchTouch, loadTemplates } = await import('@/lib/server/sequencer');
    await expect(dispatchTouch(sim.lead(), oldSettings, await loadTemplates(), null)).rejects.toThrow('before provider handoff');
    expect(sim.gmail.messages).toHaveLength(0);
  });

  it('S40 · unsubscribe blocks the saved precheck and future re-import', async () => {
    const sim = new Sim('Unsubscribe precheck', '2026-11-23T04:30:00Z');
    await sim.importLead(); await sim.cron(); sim.advance(HOUR);
    sim.gmail.receive({ from: LEAD_EMAIL, snippet: 'Please unsubscribe and stop emailing me', threadId: sim.lead().gmail_thread_id });
    await sim.cron();
    expect(sim.lead().email_check_status).toBe('BLOCKED');
    expect(sim.lead().sequence_active).toBe(false);
    expect(sim.db.tables.suppressed_addresses[0].reason).toBe('Unsubscribed');
  });

  it('S41 · accepted send with a lost response pauses instead of sending a duplicate', async () => {
    const sim = new Sim('Unconfirmed provider acceptance', '2026-11-23T04:30:00Z');
    await sim.importLead(); sim.gmail.loseNextSendResponse = true;
    const report = await sim.cron();
    expect(sim.gmail.sentTo(LEAD_EMAIL)).toHaveLength(1);
    expect(sim.lead()).toMatchObject({ approval_status: 'PAUSED', next_touch_due_at: null, current_touch: 0 });
    expect(report.notes.join(' ')).toContain('Check Sent mail');
    expect(sim.logs()[0]).toMatchObject({ status: 'FAILED', subject: '(delivery unconfirmed)' });
    for (let i = 0; i < 3; i++) { sim.advance(DAY); await sim.cron(); }
    expect(sim.gmail.sentTo(LEAD_EMAIL)).toHaveLength(1);
    record(sim, ['Provider accepted T1 but its response was lost', 'Lead paused with a visible diagnosis; three later daily runs never resend']);
  });

  it.each(["PGRST202", "08006"])("S42 · a reply stamp RPC failure (%s) falls back without overwriting newer activity", async (code) => {
    const sim = new Sim("Reply stamp fallback", "2026-11-23T04:30:00Z");
    await sim.importLead();
    await sim.importLead(defaultLead({ email: alias("batch-other") }));
    const [first, second] = sim.db.tables.leads;
    for (const lead of [first, second]) {
      Object.assign(lead, {
        current_touch: 1,
        funnel_stage: "OUTREACH_ACTIVE",
        next_touch_due_at: "2026-12-01T04:30:00Z",
        email_check_next_at: "2026-12-01T04:30:00Z",
      });
    }
    const updatedAt = second.updated_at;
    const newerCheck = "2026-11-23T04:40:00.000Z";
    const originalRpc = sim.db.rpc.bind(sim.db);
    const rpc = vi.spyOn(sim.db, "rpc").mockImplementation(async (name, args) => {
      if (name !== "oos_record_reply_checks") return originalRpc(name, args);
      first.last_reply_checked_at = newerCheck;
      return { data: null, error: { code, message: "RPC unavailable" }, count: null, status: 500 };
    });
    sim.advance(5 * 60_000);
    const report = await sim.cron();

    expect(report.repliesChecked).toBe(2);
    expect(rpc.mock.calls.filter(([name]) => name === "oos_record_reply_checks")).toHaveLength(1);
    expect(first.last_reply_checked_at).toBe(newerCheck);
    expect(second.last_reply_checked_at).toBe("2026-11-23T04:35:00.000Z");
    expect(second.updated_at).toBe(updatedAt);
  });

  it("S43 · a reply arriving after the background scan still stops a due follow-up", async () => {
    const sim = new Sim("Reply arrives during dispatch", "2026-11-23T04:30:00Z");
    await sim.importLead();
    await sim.cron();
    expect(sim.touches()).toEqual(["T1"]);
    sim.advance(10 * 60_000);
    sim.db.tables.leads[0].next_touch_due_at = new Date().toISOString();
    const originalRpc = sim.db.rpc.bind(sim.db);
    vi.spyOn(sim.db, "rpc").mockImplementation(async (name, args) => {
      const result = await originalRpc(name, args);
      if (name === "oos_record_reply_checks") sim.reply("Thanks, I'd like to talk.");
      return result;
    });

    const report = await sim.cron();
    expect(report.repliesChecked).toBe(1);
    expect(report.repliesDetected).toBe(1);
    expect(report.sent).toEqual([]);
    expect(sim.touches()).toEqual(["T1"]);
    expect(sim.lead().funnel_stage).toBe("REPLIED_TRIAGE");
  });

  it("S44 · reply scan deadline persists completed checks and leaves unstarted leads eligible", async () => {
    const sim = new Sim("Partial reply stamp batch", "2026-11-23T04:30:00Z");
    for (let index = 0; index < 8; index++) {
      await sim.importLead(defaultLead({ email: alias(`deadline-${index}`) }));
    }
    const leads = [...sim.db.tables.leads].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    for (const lead of leads) {
      Object.assign(lead, {
        current_touch: 1,
        funnel_stage: "OUTREACH_ACTIVE",
        next_touch_due_at: "2026-12-01T04:30:00Z",
        email_check_next_at: "2026-12-01T04:30:00Z",
      });
    }
    const client = sim.gmail.client();
    let firstLookup = true;
    const list = client.users.messages.list;
    client.users.messages.list = async (parameters) => {
      const result = await list(parameters);
      if (firstLookup) {
        firstLookup = false;
        sim.advance(600);
      }
      return result;
    };
    vi.spyOn(sim.gmail, "client").mockReturnValue(client);

    const report = await processQueue("cron", 1000);
    expect(report.repliesChecked).toBe(6);
    expect(leads.slice(0, 6).every((lead) => lead.last_reply_checked_at)).toBe(true);
    expect(leads.slice(6).every((lead) => lead.last_reply_checked_at === null)).toBe(true);
  });

  it("S45 · production worker emits one aggregate metrics record without lead details", async () => {
    const sim = new Sim("Queue metrics", "2026-11-23T04:30:00Z");
    const { POST } = await import("@/app/api/leads/import/route");
    const imported = await POST(new Request("http://sim/api/leads/import", {
      method: "POST",
      body: JSON.stringify({ rows: [defaultLead()] }),
    }));
    expect(imported.status).toBe(200);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    try {
      await sim.cron();
      expect(info).toHaveBeenCalledTimes(1);
      const [[label, payload]] = info.mock.calls;
      expect(label).toBe("[queue] metrics");
      expect(payload).not.toContain(LEAD_EMAIL);
      expect(JSON.parse(payload)).toMatchObject({
        trigger: "cron",
        result: "completed",
        elapsedMs: { setup: expect.any(Number), replySync: expect.any(Number), dispatch: expect.any(Number) },
        prechecksCompleted: 1,
        sent: 1,
      });
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });

  it("S46 · the background quota counts thread reads, searches and delivery-notice reads", async () => {
    const sim = new Sim("Gmail background quota budget", MON_0830_IST);
    const leads = await seedReplyCandidates(sim, 95);
    leads[0].gmail_thread_id = null;
    sim.advance(1000);
    sim.gmail.receive({
      from: "mailer-daemon@example.com",
      subject: "Delivery Status Notification (Delay)",
      snippet: `Delivery to ${leads[0].email} is temporarily delayed. Gmail will retry.`,
    });
    const client = sim.gmail.client();
    vi.spyOn(sim.gmail, "client").mockReturnValue(client);
    const thread = vi.spyOn(client.users.threads, "get");
    const list = vi.spyOn(client.users.messages, "list");
    const get = vi.spyOn(client.users.messages, "get");

    const report = await sim.cron();

    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenNthCalledWith(1, expect.objectContaining({ format: "metadata" }), { retry: false });
    expect(get).toHaveBeenNthCalledWith(2, expect.objectContaining({ format: "full" }), { retry: false });
    const quotaUsed = thread.mock.calls.length * 40 + list.mock.calls.length * 5 + 20 + 60;
    expect(quotaUsed).toBeGreaterThan(4500 - 40); // less than one thread lookup remains
    expect(quotaUsed).toBeLessThanOrEqual(4500);
    expect(report.notes.join(" ")).toContain("Gmail background quota budget reached");
    expect(report.bounces).toBe(0);
    expect(report.repliesChecked).toBeLessThan(leads.length);
    expect(leads.filter((lead) => lead.last_reply_checked_at === sim.now.toISOString())).toHaveLength(report.repliesChecked);
    expect(leads.at(-1)?.last_reply_checked_at).not.toBe(sim.now.toISOString());
  });

  it.each([
    ["the per-user query-cost quota", {
      code: 403,
      response: { data: { error: { message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'" } } },
    }],
    ["a structured Gmail reason", { response: { status: 403, data: { error: { errors: [{ reason: "userRateLimitExceeded" }] } } } }],
    ["HTTP 429", { response: { status: 429 } }],
  ])("S47 · %s stops background checks and preserves retry order", async (_label, failure) => {
    const sim = new Sim("Gmail rate limit", MON_0830_IST);
    const leads = await seedReplyCandidates(sim, 10);
    const oldest = leads[0];
    const previousCheck = oldest.last_reply_checked_at;
    const deferredCheck = leads[6].last_reply_checked_at;
    const client = sim.gmail.client();
    vi.spyOn(sim.gmail, "client").mockReturnValue(client);
    const thread = vi.spyOn(client.users.threads, "get")
      .mockRejectedValueOnce(Object.assign(new Error("Gmail request failed"), failure));

    const limited = await sim.cron();
    expect(thread.mock.calls.map(([params]) => params.id)).toEqual(leads.slice(0, 6).map((lead) => lead.gmail_thread_id));
    expect(limited.gmailConnected).toBe(true);
    expect(limited.notes.join(" ")).toContain("Gmail rate limit reached");
    expect(limited.notes.join(" ")).not.toContain("reconnect Gmail");
    expect(oldest.last_reply_checked_at).toBe(previousCheck);
    expect(leads[6].last_reply_checked_at).toBe(deferredCheck);

    const retryOrder = leads.toSorted((a, b) =>
      String(a.last_reply_checked_at).localeCompare(String(b.last_reply_checked_at)) || String(a.id).localeCompare(String(b.id)));
    thread.mockClear();
    sim.advance(10 * 60_000);
    const retried = await sim.cron();
    expect(thread.mock.calls.map(([params]) => params.id)).toEqual(retryOrder.map((lead) => lead.gmail_thread_id));
    expect(retried.repliesChecked).toBe(leads.length);
    expect(oldest.last_reply_checked_at).toBe(sim.now.toISOString());
    expect(leads[6].last_reply_checked_at).toBe(sim.now.toISOString());
  });

  it("S48 · a transient Gmail failure keeps the old stamp while successful checks advance", async () => {
    const sim = new Sim("Reply-check timestamp retry", MON_0830_IST);
    const [ghosted, active] = await seedReplyCandidates(sim, 2);
    Object.assign(ghosted, { funnel_stage: "CLOSED_ARCHIVE", sub_stage: "GHOSTED", archived_at: sim.now.toISOString(), sequence_active: false });
    const previousCheck = ghosted.last_reply_checked_at;
    const client = sim.gmail.client();
    vi.spyOn(sim.gmail, "client").mockReturnValue(client);
    const thread = vi.spyOn(client.users.threads, "get")
      .mockRejectedValueOnce(Object.assign(new Error("Gmail temporarily unavailable"), { code: 503 }));

    const report = await sim.cron();
    expect(report.repliesChecked).toBe(1);
    expect(ghosted.last_reply_checked_at).toBe(previousCheck);
    expect(active.last_reply_checked_at).toBe(sim.now.toISOString());

    thread.mockClear();
    sim.advance(10 * 60_000);
    expect((await sim.cron()).repliesChecked).toBe(2);
    expect(thread.mock.calls.map(([params]) => params.id)).toEqual([ghosted.gmail_thread_id, active.gmail_thread_id]);
    expect(ghosted.last_reply_checked_at).toBe(sim.now.toISOString());
  });

  it("S49 · a Gmail rate limit in the live check blocks a follow-up after a successful background check", async () => {
    const sim = new Sim("Pre-send Gmail rate limit", "2026-11-23T04:30:00Z");
    await sim.importLead();
    await sim.cron();
    expect(sim.touches()).toEqual(["T1"]);
    sim.advance(10 * 60_000);
    sim.db.tables.leads[0].next_touch_due_at = sim.now.toISOString();
    const originalRpc = sim.db.rpc.bind(sim.db);
    vi.spyOn(sim.db, "rpc").mockImplementation(async (name, args) => {
      const result = await originalRpc(name, args);
      if (name === "oos_record_reply_checks") sim.reply("Thanks, I'd like to talk.");
      return result;
    });
    const client = sim.gmail.client();
    vi.spyOn(sim.gmail, "client").mockReturnValue(client);
    const thread = vi.spyOn(client.users.threads, "get");
    const get = vi.spyOn(client.users.messages, "get").mockRejectedValueOnce(Object.assign(new Error("Too Many Requests"), { code: 429 }));

    const report = await sim.cron();
    expect(thread).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ format: "full" }), { retry: false });
    expect(report.repliesChecked).toBe(1);
    expect(report.failed).toEqual([expect.objectContaining({ error: "pre-send verification: Too Many Requests" })]);
    expect(report.notes.join(" ")).toContain("Gmail rate limit reached during pre-send verification");
    expect(report.sent).toEqual([]);
    expect(sim.touches()).toEqual(["T1"]);
  });
});
