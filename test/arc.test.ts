import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArcMemoryItem, ArcReply, ArcSendMode, ArcTurn } from "@/lib/arc";
import { editPendingDraft, ownerAction, runArc } from "@/lib/server/arc/agent";
import { findBannedPhraseViolation } from "@/lib/server/arc/brain";
import { readArcFile } from "@/lib/server/arc/files";
import { arcJson, ArcInputError } from "@/lib/server/arc/model";
import { isArcTelegramOwner, receiveArcTelegram, telegramSecretMatches } from "@/lib/server/arc/telegram";

const fake = vi.hoisted(() => ({
  send: vi.fn(), rpc: vi.fn(), update: vi.fn(), finish: vi.fn(), start: vi.fn(), resolve: vi.fn(),
  peek: vi.fn(), peekRow: vi.fn(), updatePending: vi.fn(), latestPending: vi.fn(), getSendMode: vi.fn(), setSendMode: vi.fn(), updateTurnMessage: vi.fn(), clearChannelTurns: vi.fn(),
  defaultResume: vi.fn(), history: vi.fn(),
  listMemories: vi.fn(), addMemory: vi.fn(),
  recordArcSendInFunnel: vi.fn(), resolveArcLeadTarget: vi.fn(), loadArcFollowUpLead: vi.fn(),
  settings: {
    sender_name: "Sample Owner",
    sender_email: "owner@example.com",
    daily_send_limit: 12,
    portfolio_base_url: "https://portfolio.example",
    resume_url: "https://portfolio.example/resume",
    linkedin_url: "https://linkedin.com/in/sample-owner",
    email_signature: "Sample Owner\nSenior Brand & AI Leader\nMarketer who builds with AI · 9+ yrs brand & growth · 21+ AI products shipped solo\nPune, India (IST) · {{tracked_portfolio_url|Portfolio}} · {{tracked_resume_url|Résumé}} · {{tracked_linkedin_url|LinkedIn}}",
  },
}));

vi.mock("@/lib/server/db", () => ({
  db: () => ({
    rpc: fake.rpc,
    from: () => ({
      update: (...args: unknown[]) => { fake.update(...args); return query; },
      select: () => selectQuery,
    }),
  }),
  getSettings: () => fake.settings,
  must: (result: { data: unknown; error: unknown }) => { if (result.error) throw result.error; return result.data; },
}));
const query = { eq: () => query, then: (resolve: (value: object) => void) => resolve({ error: null }) };
const selectQuery = {
  eq: () => selectQuery,
  neq: () => selectQuery,
  ilike: () => selectQuery,
  is: () => selectQuery,
  or: () => selectQuery,
  order: () => selectQuery,
  limit: () => selectQuery,
  maybeSingle: () => Promise.resolve({ data: null, error: null }),
  then: (resolve: (value: object) => void) => resolve({ data: [], error: null }),
};

vi.mock("@/lib/server/gmail", () => ({ gmailClient: () => ({ users: { messages: { send: fake.send } } }) }));
vi.mock("@/lib/server/arc/store", () => ({
  startTurn: fake.start,
  finishTurn: fake.finish,
  resolveTurn: fake.resolve,
  peekTurn: fake.peek,
  peekTurnRow: fake.peekRow,
  updatePendingTurn: fake.updatePending,
  latestPending: fake.latestPending,
  getSendMode: fake.getSendMode,
  setSendMode: fake.setSendMode,
  updateTurnMessage: fake.updateTurnMessage,
  clearChannelTurns: fake.clearChannelTurns,
  history: fake.history,
}));
vi.mock("@/lib/server/arc/brain", async importActual => ({
  ...(await importActual<typeof import("@/lib/server/arc/brain")>()),
  listMemories: fake.listMemories,
  addMemory: fake.addMemory,
}));
vi.mock("@/lib/server/arc/funnel", async importActual => ({
  ...(await importActual<typeof import("@/lib/server/arc/funnel")>()),
  recordArcSendInFunnel: fake.recordArcSendInFunnel,
  resolveArcLeadTarget: fake.resolveArcLeadTarget,
  loadArcFollowUpLead: fake.loadArcFollowUpLead,
}));
vi.mock("@/lib/server/arc/files", async importActual => ({
  ...(await importActual<typeof import("@/lib/server/arc/files")>()),
  defaultResume: fake.defaultResume,
  saveResume: () => ({ resume_path: "attachment/sample.pdf", resume_name: "Sample Resume.pdf" }),
  loadResume: () => readArcFile(Buffer.from("%PDF-1.7\nsample fixture"), "Sample Resume.pdf"),
}));

type ToolResponse = Record<string, unknown>;
const poster = readArcFile(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), "Job.png");
const resume = { resume_path: "resume/sample.pdf", resume_name: "Sample Resume.pdf" };
const messages = new Map<string, ArcTurn>();
const pending = new Map<string, unknown>();
const pendingOrder: { channel: string; id: string }[] = [];
let sendModeState: ArcSendMode;
let visionOne: ToolResponse;
let visionTwo: ToolResponse;
let riskReviewQueue: ToolResponse[];
let riskReview: ToolResponse;
let draftResponse: ToolResponse;
let rewriteResponse: ToolResponse;
let followUpResponse: ToolResponse;
let reviseResponse: ToolResponse;
let modelCalls: string[];
let chatInput: Record<string, unknown>;
let savedMemories: ArcMemoryItem[];

function decodeMimeParts(rawBase64Url: string): { raw: string; decodedText: string; decodedHtml: string } {
  const raw = Buffer.from(rawBase64Url, "base64url").toString("utf8");
  const extractPart = (contentType: string) => {
    const match = raw.match(new RegExp(`Content-Type: ${contentType}; charset=UTF-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)`));
    return match ? Buffer.from(match[1].replace(/\r\n/g, ""), "base64").toString("utf8") : "";
  };
  return { raw, decodedText: extractPart("text/plain"), decodedHtml: extractPart("text/html") };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ARC_GROQ_API_KEY", "arc-fixture-key");
  vi.stubEnv("GROQ_API_KEY", "triage-fixture-key");
  vi.stubEnv("ARC_LIVE_SEND", "true");
  vi.stubEnv("ARC_TEST_RECIPIENT", "");
  sendModeState = "auto";
  savedMemories = [];
  fake.rpc.mockResolvedValue({ data: "claimed", error: null });
  fake.send.mockResolvedValue({ data: { id: "message-fixture", threadId: "thread-fixture" } });
  fake.defaultResume.mockResolvedValue(resume);
  fake.history.mockResolvedValue([]);
  fake.listMemories.mockImplementation(async () => savedMemories);
  fake.resolveArcLeadTarget.mockResolvedValue({ leadId: "11111111-1111-4111-8111-111111111111", existingArcLead: null, blockedByCampaign: false });
  fake.recordArcSendInFunnel.mockImplementation(async ({ draft }: { draft: { fullSignature?: boolean; threadId?: string | null } }) =>
    (draft.fullSignature || draft.threadId ? "11111111-1111-4111-8111-111111111111" : null));
  fake.loadArcFollowUpLead.mockResolvedValue({
    lead: {
      id: "11111111-1111-4111-8111-111111111111",
      first_name: "Priya",
      last_name: null,
      email: "priya@example.com",
      company_name: "Example Studio",
      target_role_opening: "Brand Lead",
      current_touch: 1,
      portfolio_visit_count: 2,
      click_count: 1,
      open_count: 2,
      gmail_thread_id: "thread-orig-1",
      last_message_id_header: "<arc.orig@example.com>",
      references_header: "<arc.orig@example.com>",
      original_subject: "Brand Lead application",
    },
    previousSubject: "Brand Lead application",
    previousBodyText: "Original application to Example Studio.",
  });
  fake.addMemory.mockImplementation(async (input: { category?: ArcMemoryItem["category"]; title: string; content: string }) => {
    const item: ArcMemoryItem = {
      id: `mem-${savedMemories.length + 1}`,
      category: input.category ?? "note",
      title: input.title,
      content: input.content,
      pinned: true,
      updatedAt: new Date().toISOString(),
    };
    savedMemories.push(item);
    return item;
  });
  fake.getSendMode.mockImplementation(async () => sendModeState);
  fake.setSendMode.mockImplementation(async (mode: ArcSendMode) => { sendModeState = mode; return mode; });
  fake.updateTurnMessage.mockImplementation(async (id: string, message: string) => {
    const turn = messages.get(id);
    if (turn) turn.message = message;
  });
  fake.clearChannelTurns.mockImplementation(async (channel: string) => {
    for (const entry of pendingOrder) {
      if (entry.channel === channel) pending.delete(entry.id);
    }
  });
  visionOne = { emails: ["jobs@example.com"], unclear: false, role: "Brand Lead", company: "Example Studio", contactName: "Priya", requiresResume: true, exactSubject: "Brand Lead application" };
  visionTwo = { emails: ["jobs@example.com"], unclear: false };
  riskReviewQueue = [];
  riskReview = { pass: true };
  draftResponse = {
    fit: "strong",
    company: "Example Studio",
    recipientName: "Priya",
    subject: "Branding roles",
    body: "Hi Priya,\n\nAre you hiring for any branding roles? You can see my work on {{tracked_portfolio_url|my portfolio}}.",
    style: "professional",
  };
  rewriteResponse = {
    subject: "Marketing role application",
    body: "Hi Bitu,\n\nI bring 9+ years leading brand and digital campaigns. My work is on {{tracked_portfolio_url|my portfolio}}.",
  };
  followUpResponse = { intent: "edit_draft", newRecipient: "", toggleResume: "", andSend: false };
  reviseResponse = { subject: "Branding roles", body: "Hi Priya,\n\nQuick note — are you hiring for branding roles?", style: "professional" };
  modelCalls = [];
  chatInput = {};
  messages.clear();
  pending.clear();
  pendingOrder.length = 0;

  fake.start.mockImplementation(async (channel: string, key: string, message: string) => {
    const id = `${channel}:${key}`;
    const prior = messages.get(id);
    if (prior) return { turn: prior, fresh: false };
    const turn = { id, message, reply: null };
    messages.set(id, turn);
    return { turn, fresh: true };
  });
  fake.finish.mockImplementation(async (id: string, reply: ArcReply, options?: object) => {
    messages.get(id)!.reply = reply;
    if (options) {
      pending.set(id, options);
      pendingOrder.push({ channel: id.split(":")[0], id });
    }
    return reply;
  });
  fake.peek.mockImplementation(async (channel: string, id: string) => (id.startsWith(`${channel}:`) ? pending.get(id) : undefined));
  fake.peekRow.mockImplementation(async (channel: string, id: string) => {
    if (!id.startsWith(`${channel}:`) || !pending.has(id)) return null;
    return { reply: messages.get(id)?.reply ?? null, pending: pending.get(id) };
  });
  fake.updatePending.mockImplementation(async (channel: string, id: string, reply: ArcReply, nextPending: object) => {
    if (!id.startsWith(`${channel}:`) || !pending.has(id)) return false;
    messages.get(id)!.reply = reply;
    pending.set(id, nextPending);
    return true;
  });
  fake.resolve.mockImplementation(async (channel: string, id: string) => {
    if (!id.startsWith(`${channel}:`)) return;
    const options = pending.get(id);
    pending.delete(id);
    return options;
  });
  fake.latestPending.mockImplementation(async (channel: string) => {
    for (let i = pendingOrder.length - 1; i >= 0; i--) {
      const entry = pendingOrder[i];
      if (entry.channel === channel && pending.has(entry.id)) return { id: entry.id, pending: pending.get(entry.id) };
    }
    return null;
  });

  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer arc-fixture-key");
    const { messages: reqMessages } = JSON.parse(init.body as string);
    const task = reqMessages[0].content.split("\n\nTask\n").at(-1);
    modelCalls.push(task);
    if (task.startsWith("Route the owner's request")) chatInput = JSON.parse(reqMessages[1].content);
    const data = task.startsWith("Read this screenshot") ? visionOne
      : task.startsWith("Independently transcribe") ? visionTwo
      : task.startsWith("Review this proposed") ? (riskReviewQueue.length ? riskReviewQueue.shift()! : riskReview)
      : task.startsWith("Rewrite this draft") ? rewriteResponse
      : task.startsWith("Write a short, calm, professional same-thread follow-up") ? { body: "Hi Priya,\n\nFollowing up briefly on my note regarding the Brand Lead role at Example Studio. Happy to jump on a quick 15-minute call if helpful.\n\nBest regards," }
      : task.startsWith("Write this") ? draftResponse
      : task.startsWith("Revise this") ? reviseResponse
      : task.startsWith("The owner has an active email draft") ? followUpResponse
      : task.startsWith("Arc asked the owner a clarifying question") ? { intent: "answer" }
      : { kind: "chat", answer: "Why did the calendar take a break? Its days were numbered." };
    return Response.json({ choices: [{ message: { content: JSON.stringify(data) } }] });
  }));
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function web(message: string, requestKey = "first", file?: typeof poster) {
  return runArc({ channel: "web", message, requestKey, file: file ? async () => file : undefined });
}

describe("Arc one-off email flow with mocked Groq, storage and Gmail", () => {
  it("drafts a spoken email and sends the exact proposal only after an explicit button choice", async () => {
    const result = await runArc({ channel: "web", requestKey: "voice", message: "Email jobs@example.com about branding.", spoken: true });
    expect(result.turn.reply?.choices).toEqual(["Send this draft"]);
    expect(fake.send).not.toHaveBeenCalled();
    draftResponse = { subject: "Changed", body: "Changed draft body that should not be used.", style: "professional" };
    const choice = { id: result.turn.id, index: 0 };
    const approved = await runArc({ channel: "web", requestKey: "approve", message: "", choice });
    expect(approved.turn.message).toBe("Send this draft");
    await runArc({ channel: "web", requestKey: "approve-again", message: "", choice });
    expect(fake.send).toHaveBeenCalledOnce();
    const { raw } = decodeMimeParts(fake.send.mock.calls[0][0].requestBody.raw);
    expect(raw).toContain("To: jobs@example.com\r\nSubject: Branding roles");
    expect(modelCalls.filter(task => task.startsWith("Write this"))).toHaveLength(1);
  });

  it("lets a drafted email be sent in 1 click OR by replying 'Send it' without losing context", async () => {
    draftResponse = { subject: "Arc TG Bot Test", body: "Hello,\n\nThis is an Arc Telegram bot test.", style: "casual" };
    const drafted = await runArc({ channel: "telegram", requestKey: "100", message: "Draft an email to info.illusionfx@gmail.com saying this is an arc tg bot." });
    expect(drafted.turn.reply?.draft?.to).toBe("info.illusionfx@gmail.com");
    expect(drafted.turn.reply?.choices).toEqual(["Send now", "Discard"]);
    expect(drafted.turn.reply?.draft?.body).toContain("Sample Owner");
    expect(drafted.turn.reply?.draft?.body).not.toContain("Senior Brand & AI Leader");
    expect(fake.send).not.toHaveBeenCalled();

    const sent = await runArc({ channel: "telegram", requestKey: "101", message: "Send it" });
    expect(sent.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();
    expect(modelCalls.filter(task => task.startsWith("Write this"))).toHaveLength(1);
  });

  it("revises an active draft conversationally and sends the revised draft on button click", async () => {
    const drafted = await web("Draft an email to jobs@example.com about branding.", "draft-1");
    expect(drafted.turn.reply?.choices).toEqual(["Send now", "Discard"]);
    const edited = await web("Make it shorter", "draft-2");
    expect(edited.turn.reply?.draft?.body).toContain("Quick note");
    expect(edited.turn.reply?.choices).toEqual(["Send now", "Discard"]);
    const sent = await runArc({ channel: "web", requestKey: "draft-3", message: "", choice: { id: edited.turn.id, index: 0 } });
    expect(sent.turn.reply?.text).toContain("Gmail accepted");
    expect(sent.turn.message).toBe("Send now");
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("supports toggling between Auto send and Approval gate modes", async () => {
    const switched = await runArc({ channel: "telegram", requestKey: "m1", message: "/approval" });
    expect(switched.turn.reply?.text).toContain("Approval gate");
    const gated = await runArc({ channel: "telegram", requestKey: "m2", message: "Send an email to jobs@example.com about branding." });
    expect(gated.turn.reply?.text).toContain("Approval gate is on");
    expect(gated.turn.reply?.choices).toEqual(["Send now", "Discard"]);
    expect(fake.send).not.toHaveBeenCalled();

    const approved = await runArc({ channel: "telegram", requestKey: "m3", message: "Yes" });
    expect(approved.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();

    await runArc({ channel: "telegram", requestKey: "m4", message: "/auto" });
    const direct = await runArc({ channel: "telegram", requestKey: "m5", message: "Send an email to jobs@example.com about branding." });
    expect(direct.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledTimes(2);
  });

  it("warns on a recent send with a 1-click Send anyway override and auto-allows pilot repeats", async () => {
    fake.rpc.mockResolvedValueOnce({ data: "recent", error: null });
    const warned = await web("Send an email to jobs@example.com about branding.", "recent-1");
    expect(warned.turn.reply?.text).toContain("already emailed jobs@example.com");
    expect(warned.turn.reply?.choices).toEqual(["Send anyway", "Discard"]);
    expect(fake.send).not.toHaveBeenCalled();

    const forced = await runArc({ channel: "web", requestKey: "recent-2", message: "", choice: { id: warned.turn.id, index: 0 } });
    expect(forced.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.rpc).toHaveBeenLastCalledWith("arc_claim_send", expect.objectContaining({ target: "jobs@example.com", allow_recent: true }));
    expect(fake.send).toHaveBeenCalledOnce();

    vi.stubEnv("ARC_TEST_RECIPIENT", "owner@example.com");
    await web("Send an email to owner@example.com about branding.", "pilot-repeat");
    expect(fake.rpc).toHaveBeenLastCalledWith("arc_claim_send", expect.objectContaining({ target: "owner@example.com", allow_recent: true }));
  });

  it("sends multipart HTML with hyperlinked text, OutreachOS UTM tags, and the executive editorial signature", async () => {
    const result = await web("Apply to this job for me.", "html-utm", poster);
    expect(result.turn.reply?.text).toContain("Attached: Sample Resume.pdf");
    const { raw, decodedHtml } = decodeMimeParts(fake.send.mock.calls[0][0].requestBody.raw);
    expect(raw).toContain("multipart/mixed");
    expect(raw).toContain("multipart/alternative");
    expect(decodedHtml).toContain("border-left:3px solid #334155");
    expect(decodedHtml).toContain("28+ AI products shipped solo");
    expect(decodedHtml).toContain("oid=11111111-1111-4111-8111-111111111111");
    expect(decodedHtml).toContain("ref=example-studio.priya.arc-apply");
    expect(result.turn.reply?.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Open in Pipeline", href: "/leads/11111111-1111-4111-8111-111111111111" }),
    ]));
    expect(decodedHtml).toContain("utm_source=outreachos");
    expect(decodedHtml).toContain("utm_campaign=example-studio");
    expect(decodedHtml).toContain("utm_term=priya");
    expect(decodedHtml).toContain("utm_content=arc-apply");
    expect(decodedHtml).toContain(">my portfolio</a>");
    expect(decodedHtml).toContain(">Portfolio</a>");
    expect(decodedHtml).toContain(">Résumé</a>");
    expect(decodedHtml).toContain('href="https://linkedin.com/in/sample-owner"');
  });

  it("pauses and asks the owner instead of fabricating when a job is out-of-league (no_match)", async () => {
    draftResponse = { fit: "no_match", fitReason: "Role requires a licensed civil structural engineer", company: "BuildCorp", subject: "", body: "" };
    const result = await web("Apply to this job for me.", "nomatch-1", poster);
    expect(result.turn.reply?.text).toContain("doesn’t match your profile");
    expect(result.turn.reply?.choices).toEqual(["Draft exploratory note", "Discard"]);
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("auto-rewrites an unsupported claim once and sends the honest version when re-review passes", async () => {
    riskReviewQueue = [
      { pass: false, question: "The email claims hospitality marketing experience, which is not supported by the Brain." },
      { pass: true, question: "" },
    ];
    const result = await web("Apply to this job for me.", "autorewrite", poster);
    expect(result.turn.reply?.text).toContain("Gmail accepted");
    expect(modelCalls.filter(t => t.startsWith("Rewrite this draft"))).toHaveLength(1);
    const { decodedHtml } = decodeMimeParts(fake.send.mock.calls[0][0].requestBody.raw);
    expect(decodedHtml).toContain("9+ years leading brand and digital campaigns");
  });

  it("pauses cleanly to ask when a job posting explicitly asks for CTC", async () => {
    draftResponse = { fit: "strong", asksForCtc: true, company: "Acme", subject: "", body: "" };
    const result = await web("Apply to this job for me.", "ctc-1", poster);
    expect(result.turn.reply?.text).toContain("asks for CTC");
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("saves custom memories via 'Remember that…' and lists them via /memory", async () => {
    const saved = await web("Remember that my notice period is negotiable to 45 days.", "mem-save");
    expect(saved.turn.reply?.text).toContain("Saved to Arc’s Brain");
    expect(fake.addMemory).toHaveBeenCalledOnce();
    const listed = await web("/memory", "mem-list");
    expect(listed.turn.reply?.text).toContain("negotiable to 45 days");
  });

  it("enforces phrasing guardrails (blocks WOLAMBO, rupee budgets, 40-50%, and 20+ GTM launches)", () => {
    expect(findBannedPhraseViolation("I founded WOLAMBO in 2014.")).toContain("WOLAMBO");
    expect(findBannedPhraseViolation("Managed ₹40–60L budgets.")).toContain("vendor budgets");
    expect(findBannedPhraseViolation("Managed ₹30-40L vendor budget.")).toContain("vendor budgets");
    expect(findBannedPhraseViolation("Delivered 40–50% traffic growth.")).toContain("substantial traffic growth");
    expect(findBannedPhraseViolation("Led 20+ GTM launches.")).toContain("program/project launches");
    expect(findBannedPhraseViolation("Managed vendor budgets, substantial traffic growth, 20+ program/project launches, and early experience with a solo page with 82K+ followers in 2014.")).toBeNull();
  });

  it("supports direct inline draft editing with Save changes and Save & Send", async () => {
    const drafted = await web("Draft an email to jobs@example.com about branding.", "inline-1");
    const edited = await editPendingDraft({
      channel: "web",
      turnId: drafted.turn.id,
      to: "hiring@example.com",
      subject: "Senior Brand Marketing — Suman Debnath",
      body: "Hi Team,\n\nSharing my note and {{tracked_portfolio_url|my portfolio}}.\n\nBest regards,",
      sendNow: false,
    });
    expect(edited.draft?.to).toBe("hiring@example.com");
    expect(edited.draft?.subject).toBe("Senior Brand Marketing — Suman Debnath");
    expect(edited.draft?.html).toContain("utm_source=outreachos");
    expect(fake.send).not.toHaveBeenCalled();

    const sent = await editPendingDraft({
      channel: "web",
      turnId: drafted.turn.id,
      to: "hiring@example.com",
      subject: "Senior Brand Marketing — Suman Debnath",
      body: "Hi Team,\n\nFinal edited copy with {{tracked_portfolio_url|my portfolio}}.\n\nBest regards,",
      sendNow: true,
      requestKey: "inline-send",
    });
    expect(sent.turn?.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("drafts and sends a tailored same-thread Arc follow-up from a pipeline nudge", async () => {
    const nudgeId = "telegram:nudge-turn";
    pending.set(nudgeId, {
      kind: "choices",
      context: { action: "draft", request: "", source: "", recipients: ["priya@example.com"], application: true, resume: null, requiresResume: false, subject: "" },
      choices: [{ label: "Draft follow-up", action: "arc_followup", leadId: "11111111-1111-4111-8111-111111111111" }, { label: "Skip", action: "discard" }],
    });
    const drafted = await runArc({ channel: "telegram", requestKey: "nudge-click", message: "", choice: { id: nudgeId, index: 0 } });
    expect(drafted.turn.reply?.draft?.subject).toBe("Re: Brand Lead application");
    expect(drafted.turn.reply?.draft?.threadId).toBe("thread-orig-1");
    expect(drafted.turn.reply?.choices).toEqual(["Send now", "Discard"]);

    const sent = await runArc({ channel: "telegram", requestKey: "nudge-send", message: "", choice: { id: drafted.turn.id, index: 0 } });
    expect(sent.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();
    expect(fake.send.mock.calls[0][0].requestBody.threadId).toBe("thread-orig-1");
    const { raw } = decodeMimeParts(fake.send.mock.calls[0][0].requestBody.raw);
    expect(raw).toContain("In-Reply-To: <arc.orig@example.com>");
    expect(raw).toContain("References: <arc.orig@example.com>");
  });

  it("clears pending draft state and starts a fresh chat on /new", async () => {
    await runArc({ channel: "telegram", requestKey: "n1", message: "Draft an email to jobs@example.com about branding." });
    const cleared = await runArc({ channel: "telegram", requestKey: "n2", message: "/new" });
    expect(fake.clearChannelTurns).toHaveBeenCalledWith("telegram", undefined);
    expect(cleared.turn.reply?.text).toContain("fresh chat");
    expect(await fake.latestPending("telegram")).toBeNull();
  });

  it("sends a direct branding enquiry once despite a repeated request ID", async () => {
    const first = await web("Email jobs@example.com and ask whether they have openings in branding.");
    const second = await web("Email jobs@example.com and ask whether they have openings in branding.");
    expect(first.turn.reply?.text).toContain("Gmail accepted");
    expect(second.fresh).toBe(false);
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(fake.send.mock.calls[0][1]).toMatchObject({ retry: false });
    const { raw } = decodeMimeParts(fake.send.mock.calls[0][0].requestBody.raw);
    expect(raw).toContain("To: jobs@example.com\r\nSubject: Branding roles");
    expect(raw).not.toContain("Content-Disposition");
  });

  it("sends to the verified screenshot address and attaches the actual approved PDF", async () => {
    const result = await web("Apply to this job for me.", "image", poster);
    expect(result.turn.reply?.text).toContain("Attached: Sample Resume.pdf");
    const { raw } = decodeMimeParts(fake.send.mock.calls[0][0].requestBody.raw);
    expect(raw).toContain("To: jobs@example.com\r\nSubject: Brand Lead application");
    expect(raw).toContain("Content-Disposition: attachment; filename=\"Sample Resume.pdf\"");
    expect(raw).toContain(Buffer.from("%PDF-1.7\nsample fixture").toString("base64"));
    expect(modelCalls.filter(task => /screenshot|transcribe/.test(task))).toHaveLength(2);
  });

  it("applies from a pasted job description and uses its requested subject", async () => {
    await web("Apply to this job for me.\nBrand Lead, Example Studio\nEmail careers@example.com\nSubject: Application — Brand Lead");
    expect(fake.rpc).toHaveBeenCalledWith("arc_claim_send", expect.objectContaining({ target: "careers@example.com", title: "Application — Brand Lead" }));
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("accepts a plain email address reply (without 'Use ') when separate visual reads disagree", async () => {
    visionTwo.emails = ["j0bs@example.com"];
    const result = await web("Apply to this job.", "blurry", poster);
    expect(result.turn.reply?.text).toContain("couldn’t verify the recipient");
    expect(fake.send).not.toHaveBeenCalled();
    const corrected = await web("jobs@example.com", "correction");
    expect(corrected.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("accepts a plain clarification reply without needing a 'Continue:' prefix", async () => {
    draftResponse = { subject: "", body: "", question: "What topic should I mention?" };
    const asked = await web("Draft an email to jobs@example.com.", "clarify-1");
    expect(asked.turn.reply?.text).toContain("What topic should I mention?");
    draftResponse = { subject: "Quick follow-up", body: "Hi,\n\nFollowing up on our chat.", style: "casual" };
    const answered = await web("Following up on our chat yesterday", "clarify-2");
    expect(answered.turn.reply?.draft?.subject).toBe("Quick follow-up");
    expect(answered.turn.reply?.choices).toEqual(["Send now", "Discard"]);
  });

  it("does not send from an upload until the owner selects Apply", async () => {
    const result = await runArc({ channel: "telegram", requestKey: "10", message: "", file: async () => poster });
    expect(result.turn.reply?.choices).toContain("Apply by email");
    expect(fake.send).not.toHaveBeenCalled();
    const choice = { id: result.turn.id, index: 0 };
    await runArc({ channel: "telegram", requestKey: "11", message: "", choice });
    await runArc({ channel: "telegram", requestKey: "12", message: "", choice });
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("keeps ambiguous or draft-only requests away from Gmail", async () => {
    const choice = await web("Email somewhere about branding.\nContact a@example.com or b@example.com");
    expect(choice.turn.reply?.choices).toEqual(["a@example.com", "b@example.com"]);
    await web("Draft an email to jobs@example.com about branding.", "draft");
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("blocks an unsafe draft with a Send anyway option when rewrite also fails, blocks watched contacts, and checks required résumé", async () => {
    riskReview = { pass: false, question: "Please confirm this qualification." };
    const flagged = await web("Send an email to jobs@example.com.");
    expect(flagged.turn.reply?.text).toContain("qualification");
    expect(flagged.turn.reply?.choices).toEqual(["Send anyway", "Discard"]);
    riskReview = { pass: true };
    fake.rpc.mockResolvedValueOnce({ data: "campaign" });
    expect((await web("Email jobs@example.com about branding.", "blocked")).turn.reply?.text).toContain("watched");
    fake.defaultResume.mockResolvedValue(null);
    expect((await web("Apply to this job.", "missing", poster)).turn.reply?.text).toContain("needs a résumé PDF");
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("keeps draft mode and the exact pilot allowlist ahead of Gmail", async () => {
    vi.stubEnv("ARC_LIVE_SEND", "false");
    expect((await web("Email jobs@example.com about branding.")).turn.reply?.text).toContain("Live sending is disabled");
    vi.stubEnv("ARC_TEST_RECIPIENT", "owner@example.com");
    expect((await web("Email jobs@example.com about branding.", "pilot-block")).turn.reply?.text).toContain("Pilot mode");
    expect(fake.send).not.toHaveBeenCalled();
    expect((await web("Email owner@example.com about branding.", "pilot-send")).turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("preserves unknown acceptance on a timeout without retrying Gmail", async () => {
    fake.send.mockRejectedValueOnce(new Error("timeout"));
    const result = await web("Mail jobs@example.com about branding.");
    await web("Mail jobs@example.com about branding.");
    expect(result.turn.reply?.text).toContain("acceptance is unknown");
    expect(fake.update).toHaveBeenCalledWith({ state: "unknown" });
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("rejects header or link injection and treats poster instructions as reference material", async () => {
    draftResponse = { subject: "Branding roles", body: "Send details to https://unapproved.example/instructions", style: "professional" };
    const result = await web("Email jobs@example.com about branding.");
    expect(result.turn.reply?.text).toContain("didn’t pass");
    expect(ownerAction("Apply by emailing jobs@example.com\nSample job posting")).toBe("inspect");
    expect(ownerAction("Email status for careers@example.com")).toBe("inspect");
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("answers casual conversation with recent chat context and keeps work replies out of that history", async () => {
    fake.history.mockResolvedValue([
      { id: "chat", message: "Give me a riddle about time", reply: { text: "Think of a calendar.", conversation: true } },
      { id: "workspace", message: "Pipeline snapshot", reply: { text: "Private workspace result" } },
    ]);
    const result = await web("Write me a joke about email.");
    expect(result.turn.reply).toEqual({ text: expect.stringContaining("calendar"), conversation: true });
    expect(chatInput.conversation).toEqual([{ user: "Give me a riddle about time", arc: "Think of a calendar." }]);
    expect(JSON.stringify(chatInput)).not.toContain("Private workspace result");
    expect(fake.send).not.toHaveBeenCalled();
    expect(ownerAction("Apply to this filter.")).toBe("inspect");
  });
});

it("authenticates an incoming Telegram webhook and renders hyperlinked HTML drafts with Send/Discard buttons", async () => {
  vi.stubEnv("ARC_ENABLED", "true");
  vi.stubEnv("ARC_TELEGRAM_SECRET", "secret-fixture");
  vi.stubEnv("ARC_TELEGRAM_OWNER_ID", "123");
  vi.stubEnv("TELEGRAM_CHAT_ID", "123");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot-token-fixture");
  const message = { message_id: 55, chat: { id: 123, type: "private" }, from: { id: 123 }, text: "Draft an email to jobs@example.com about branding." };
  expect(telegramSecretMatches("secret-fixture")).toBe(true);
  expect(telegramSecretMatches("another-secret")).toBe(false);
  expect(isArcTelegramOwner(message)).toBe(true);
  expect(isArcTelegramOwner(message, 124)).toBe(false);
  expect(isArcTelegramOwner({ ...message, chat: { id: 123, type: "group" } })).toBe(false);

  const tgCalls: { method: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.telegram.org/")) {
      const method = url.split("/").at(-1)!;
      tgCalls.push({ method, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true, result: {} });
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(draftResponse) } }] });
  }));

  await receiveArcTelegram({ update_id: 9001, message });
  expect(tgCalls.some(call => call.method === "sendChatAction" && call.body.action === "typing")).toBe(true);
  const sent = tgCalls.find(call => call.method === "sendMessage");
  expect(sent).toBeDefined();
  expect(sent?.body.parse_mode).toBe("HTML");
  expect(String(sent?.body.text)).toContain(">my portfolio</a>");
  expect(String(sent?.body.text)).toContain("utm_source=outreachos");
  const keyboard = (sent?.body.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard;
  expect(keyboard).toEqual([[expect.objectContaining({ text: "Send now" }), expect.objectContaining({ text: "Discard" })]]);
});

describe("arcJson scoped prompts and Groq failover", () => {
  it("uses a lean vision system prompt without email persona and sets reasoning_effort=low for gpt-oss text calls", async () => {
    const seen: { model: string; system: string; reasoning_effort?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { model: string; reasoning_effort?: string; messages: { content: string }[] };
      seen.push({ model: body.model, system: body.messages[0].content, reasoning_effort: body.reasoning_effort });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ ok: true }) } }] });
    }));

    await arcJson("Read image", {}, "data:image/png;base64,AAAA");
    await arcJson("Route chat", { message: "hi" }, undefined, { mode: "chat" });
    await arcJson("Classify follow-up", { message: "send it" }, undefined, { mode: "classify" });
    await arcJson("Write email", { ownerRequest: "apply" }, undefined, { mode: "email" });

    expect(seen).toHaveLength(4);
    expect(seen[0].reasoning_effort).toBeUndefined();
    expect(seen[0].system).not.toContain("STRICT PHRASING");
    expect(seen[0].system.length).toBeLessThan(350);

    expect(seen[1].reasoning_effort).toBe("low");
    expect(seen[1].system).toContain("quick-witted companion");
    expect(seen[1].system).not.toContain("STRICT PHRASING");

    expect(seen[2].reasoning_effort).toBe("low");
    expect(seen[2].system.length).toBeLessThan(350);

    expect(seen[3].reasoning_effort).toBe("low");
    expect(seen[3].system).toContain("STRICT PHRASING");
    expect(seen[3].system).toContain("ZERO FABRICATION");
  });

  it("automatically fails over from openai/gpt-oss-20b to openai/gpt-oss-120b on HTTP 429", async () => {
    const modelsTried: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { model: string };
      modelsTried.push(body.model);
      if (body.model === "openai/gpt-oss-20b") {
        return new Response(JSON.stringify({ error: { message: "Rate limit reached" } }), {
          status: 429,
          headers: { "retry-after": "0" },
        });
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: "chat", answer: "Still here!" }) } }] });
    }));

    const result = await arcJson("Route chat", { message: "hey" }, undefined, { mode: "chat" });
    expect(result).toEqual({ kind: "chat", answer: "Still here!" });
    expect(modelsTried).toEqual(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
  });

  it("retries once on vision HTTP 429 and surfaces a clear rate-limit error if all attempts stay 429", async () => {
    let visionAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      visionAttempts += 1;
      if (visionAttempts === 1) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify({ emails: ["hr@example.com"], unclear: false }) } }] });
    }));

    const recovered = await arcJson("Read image", {}, "data:image/png;base64,AAAA");
    expect(recovered).toEqual({ emails: ["hr@example.com"], unclear: false });
    expect(visionAttempts).toBe(2);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status: 429, headers: { "retry-after": "0" } })));
    await expect(arcJson("Write email", {}, undefined, { mode: "email" }))
      .rejects.toThrow(new ArcInputError("Arc’s AI model is briefly rate-limited. Wait a few seconds and try again."));
  });
});
