import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ARC_PUCK_TEXT_LIMIT } from "@/lib/arc";
import { speakArcTurn } from "@/lib/server/arc/voice";

const fixture = vi.hoisted(() => ({ filter: vi.fn(), load: vi.fn() }));
vi.mock("@/lib/server/db", () => ({
  db: () => ({ from: () => ({ select: () => query }) }),
  must: (result: { data: unknown }) => result.data,
}));
const query = { eq: (...args: unknown[]) => { fixture.filter(...args); return query; }, maybeSingle: fixture.load };
const request = new AbortController();
const wav = Buffer.alloc(46);
wav.write("RIFF");
wav.writeUInt32LE(38, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(24000, 24);
wav.writeUInt32LE(48000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(2, 40);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ARC_GEMINI_TTS_KEY", "gemini-fixture-key");
  vi.stubEnv("ARC_GROQ_API_KEY", "groq-fixture-key");
  fixture.load.mockResolvedValue({ data: { reply: { text: "A challenge? Count me in!", conversation: true } } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    steps: [{ type: "model_output", content: [{ type: "audio", data: wav.toString("base64") }] }],
  })));
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("requests Gemini's Puck with expressive pacing and returns private WAV audio", async () => {
  const response = await speakArcTurn("saved-web-turn", request.signal);
  const [url, options] = vi.mocked(fetch).mock.calls[0];
  const body = JSON.parse(String(options?.body));
  expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
  expect(new Headers(options?.headers).get("x-goog-api-key")).toBe("gemini-fixture-key");
  expect(body).toMatchObject({ store: false, generation_config: { speech_config: [{ voice: "Puck" }] } });
  expect(body.input[0].content[0]).toMatchObject({ text: "A challenge? Count me in!", annotations: [{ style: expect.stringContaining("energetic") }] });
  expect(fixture.filter).toHaveBeenCalledWith("id", "saved-web-turn");
  expect(fixture.filter).toHaveBeenCalledWith("channel", "web");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-type")).toBe("audio/wav");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(wav);
});

it("uses calm pacing for a sensitive conversation", async () => {
  fixture.load.mockResolvedValue({ data: { reply: { text: "Take your time.", conversation: true, voiceMood: "calm" } } });
  const response = await speakArcTurn("saved-web-turn", request.signal);
  expect(response.status).toBe(200);
  expect(vi.mocked(fetch).mock.calls[0][1]?.body).toContain("warm, steady pace");
});

it.each([
  null,
  { text: "Private workspace activity" },
  { text: "Private email draft", draft: { to: "jobs@example.test" }, conversation: true },
  { text: "x".repeat(ARC_PUCK_TEXT_LIMIT + 1), conversation: true },
])("keeps missing, non-chat, and long replies out of cloud playback", async reply => {
  fixture.load.mockResolvedValue({ data: { reply } });
  expect((await speakArcTurn("saved-web-turn", request.signal)).status).toBe(422);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps cloud playback off without Arc's Gemini key or on provider failure", async () => {
  vi.stubEnv("ARC_GEMINI_TTS_KEY", "");
  expect((await speakArcTurn("saved-web-turn", request.signal)).status).toBe(503);
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv("ARC_GEMINI_TTS_KEY", "gemini-fixture-key");
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ steps: [] }));
  expect((await speakArcTurn("saved-web-turn", request.signal)).status).toBe(502);
});
