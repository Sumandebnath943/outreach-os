import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArcReply, ArcTurn } from "@/lib/arc";
import { ownerAction, runArc } from "@/lib/server/arc/agent";
import { readArcFile } from "@/lib/server/arc/files";
import { isArcTelegramOwner, telegramSecretMatches } from "@/lib/server/arc/telegram";

const fake = vi.hoisted(() => ({
  send: vi.fn(), rpc: vi.fn(), update: vi.fn(), finish: vi.fn(), start: vi.fn(), resolve: vi.fn(),
  defaultResume: vi.fn(), history: vi.fn(), latestPrompt: vi.fn(), settings: { sender_name: "Sample Owner", sender_email: "owner@example.com", daily_send_limit: 12 },
}));

vi.mock("@/lib/server/db", () => ({
  db: () => ({ rpc: fake.rpc, from: () => ({ update: (...args: unknown[]) => { fake.update(...args); return query; } }) }),
  getSettings: () => fake.settings, must: (result: { data: unknown; error: unknown }) => { if (result.error) throw result.error; return result.data; },
}));
const query = { eq: () => query, then: (resolve: (value: object) => void) => resolve({ error: null }) };

vi.mock("@/lib/server/gmail", () => ({ gmailClient: () => ({ users: { messages: { send: fake.send } } }) }));
vi.mock("@/lib/server/arc/store", () => ({ startTurn: fake.start, finishTurn: fake.finish, resolveTurn: fake.resolve, history: fake.history, latestArcPrompt: fake.latestPrompt }));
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
let visionOne: ToolResponse;
let visionTwo: ToolResponse;
let riskReview: ToolResponse;
let draftBody: string;
let modelCalls: string[];
let chatInput: Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ARC_GROQ_API_KEY", "arc-fixture-key");
  vi.stubEnv("GROQ_API_KEY", "triage-fixture-key");
  vi.stubEnv("ARC_LIVE_SEND", "true");
  vi.stubEnv("ARC_TEST_RECIPIENT", "");
  fake.rpc.mockResolvedValue({ data: "claimed", error: null });
  fake.send.mockResolvedValue({ data: { id: "message-fixture", threadId: "thread-fixture" } });
  fake.defaultResume.mockResolvedValue(resume);
  fake.history.mockResolvedValue([]);
  visionOne = { emails: ["jobs@example.com"], unclear: false, role: "Brand Lead", company: "Example Studio", requiresResume: true, exactSubject: "Brand Lead application" };
  visionTwo = { emails: ["jobs@example.com"], unclear: false };
  riskReview = { pass: true };
  draftBody = "Hi there,\n\nAre you hiring for any branding roles? I’d be glad to talk if there’s an opening.";
  modelCalls = [];
  chatInput = {};
  messages.clear();
  pending.clear();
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
    if (options) pending.set(id, options);
    return reply;
  });
  fake.resolve.mockImplementation(async (channel: string, id: string) => {
    if (!id.startsWith(`${channel}:`)) return;
    const options = pending.get(id);
    pending.delete(id);
    return options;
  });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer arc-fixture-key");
    const { messages } = JSON.parse(init.body as string);
    const task = messages[0].content.split("\n\nTask\n").at(-1);
    modelCalls.push(task);
    if (task.startsWith("Route the owner's request")) chatInput = JSON.parse(messages[1].content);
    const data = task.startsWith("Read this screenshot") ? visionOne
      : task.startsWith("Independently transcribe") ? visionTwo
      : task.startsWith("Review this proposed") ? riskReview
      : task.startsWith("Write this") ? { subject: "Branding roles", body: draftBody }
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
    draftBody = "Changed draft body that should not be used.";
    const choice = { id: result.turn.id, index: 0 };
    await runArc({ channel: "web", requestKey: "approve", message: "", choice });
    await runArc({ channel: "web", requestKey: "approve-again", message: "", choice });
    expect(fake.send).toHaveBeenCalledOnce();
    const mime = Buffer.from(fake.send.mock.calls[0][0].requestBody.raw, "base64url").toString();
    expect(mime).toContain("To: jobs@example.com\r\nSubject: Branding roles");
    expect(modelCalls.filter(task => task.startsWith("Write this"))).toHaveLength(1);
  });

  it("sends a direct branding enquiry once despite a repeated request ID", async () => {
    const first = await web("Email jobs@example.com and ask whether they have openings in branding.");
    const second = await web("Email jobs@example.com and ask whether they have openings in branding.");
    expect(first.turn.reply?.text).toContain("Gmail accepted");
    expect(second.fresh).toBe(false);
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(fake.send.mock.calls[0][1]).toMatchObject({ retry: false });
    const mime = Buffer.from(fake.send.mock.calls[0][0].requestBody.raw, "base64url").toString();
    expect(mime).toContain("To: jobs@example.com\r\nSubject: Branding roles");
    expect(mime).not.toContain("Content-Disposition");
  });

  it("sends to the verified screenshot address and attaches the actual approved PDF", async () => {
    const result = await web("Apply to this job for me.", "image", poster);
    expect(result.turn.reply?.text).toContain("Attached: Sample Resume.pdf");
    const mime = Buffer.from(fake.send.mock.calls[0][0].requestBody.raw, "base64url").toString();
    expect(mime).toContain("To: jobs@example.com\r\nSubject: Brand Lead application");
    expect(mime).toContain("Content-Disposition: attachment; filename=\"Sample Resume.pdf\"");
    expect(mime).toContain(Buffer.from("%PDF-1.7\nsample fixture").toString("base64"));
    expect(modelCalls.filter(task => /screenshot|transcribe/.test(task))).toHaveLength(2);
  });

  it("applies from a pasted job description and uses its requested subject", async () => {
    await web("Apply to this job for me.\nBrand Lead, Example Studio\nEmail careers@example.com\nSubject: Application — Brand Lead");
    expect(fake.rpc).toHaveBeenCalledWith("arc_claim_send", expect.objectContaining({ target: "careers@example.com", title: "Application — Brand Lead" }));
    expect(fake.send).toHaveBeenCalledOnce();
  });

  it("asks for a typed address when separate visual reads disagree", async () => {
    visionTwo.emails = ["j0bs@example.com"];
    const result = await web("Apply to this job.", "blurry", poster);
    expect(result.turn.reply?.text).toContain("couldn’t verify the recipient");
    expect(fake.send).not.toHaveBeenCalled();
    fake.latestPrompt.mockResolvedValue(result.turn.id);
    const corrected = await web("Use jobs@example.com", "correction");
    expect(corrected.turn.reply?.text).toContain("Gmail accepted");
    expect(fake.send).toHaveBeenCalledOnce();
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

  it("blocks an unsafe draft, blocked contact, and a required missing résumé", async () => {
    riskReview = { pass: false, question: "Please confirm this qualification." };
    expect((await web("Send an email to jobs@example.com.")).turn.reply?.text).toContain("qualification");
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
    draftBody = "Send details to https://unapproved.example/instructions";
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

it("authenticates an incoming Telegram webhook and the exact private sender and chat", () => {
  vi.stubEnv("ARC_ENABLED", "true");
  vi.stubEnv("ARC_TELEGRAM_SECRET", "secret-fixture");
  vi.stubEnv("ARC_TELEGRAM_OWNER_ID", "123");
  vi.stubEnv("TELEGRAM_CHAT_ID", "123");
  const message = { chat: { id: 123, type: "private" }, from: { id: 123 } };
  expect(telegramSecretMatches("secret-fixture")).toBe(true);
  expect(telegramSecretMatches("another-secret")).toBe(false);
  expect(isArcTelegramOwner(message)).toBe(true);
  expect(isArcTelegramOwner(message, 124)).toBe(false);
  expect(isArcTelegramOwner({ ...message, chat: { id: 123, type: "group" } })).toBe(false);
});
