import { afterEach, expect, it, vi } from "vitest";
import { createArcVoiceDetector, encodeArcVoiceWav } from "@/lib/arc-audio";
import { ARC_VOICE_MAX_BYTES } from "@/lib/arc";
import { transcribeArcVoice } from "@/lib/server/arc/transcription";

const quiet = new Float32Array(960);
const speech = new Float32Array(960).fill(0.08);

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("captures a whole turn with its lead-in and completes once after a pause", () => {
  const detector = createArcVoiceDetector();
  for (let i = 0; i < 14; i++) expect(detector.push(quiet).recording).toBe(false);
  for (let i = 0; i < 12; i++) expect(detector.push(speech).turn).toBeUndefined();
  for (let i = 0; i < 41; i++) expect(detector.push(quiet).recording).toBe(true);
  const { turn } = detector.push(quiet);
  expect(turn).toHaveLength(28);
  expect(turn?.[0]).toBe(quiet);
  expect(detector.push(quiet).turn).toBeUndefined();
});

it("ignores a short noise and caps WAV output at the documented upload limit", () => {
  const detector = createArcVoiceDetector();
  for (let i = 0; i < 4; i++) detector.push(speech);
  for (let i = 0; i < 47; i++) expect(detector.push(quiet).turn).toBeUndefined();
  const wav = encodeArcVoiceWav([new Float32Array(48_000 * 25).fill(0.5)], 48_000);
  expect(wav.byteLength).toBe(ARC_VOICE_MAX_BYTES);
  const data = new DataView(wav);
  expect(data.getUint32(24, true)).toBe(16_000);
  expect(data.getInt16(44, true)).toBe(16_384);
});

function micRequest(body: BodyInit = encodeArcVoiceWav([speech], 48_000)) {
  return new Request("https://example.test/api/arc", { method: "POST", headers: { "Content-Type": "audio/wav" }, body });
}

it("submits only a PCM mic clip for Gemini transcription and returns the spoken words", async () => {
  vi.stubEnv("ARC_GEMINI_TTS_KEY", "synthetic-gemini-key");
  const call = vi.fn(async (_url: string, init: RequestInit) => {
    expect(_url).toContain("gemini-3.1-flash-lite:generateContent");
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe("synthetic-gemini-key");
    const input = JSON.parse(String(init.body));
    expect(input.contents[0].parts[0].inlineData).toMatchObject({ mimeType: "audio/wav" });
    return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: "Analysis" }, { text: "What did we send today?" }] } }] });
  });
  vi.stubGlobal("fetch", call);
  await expect(transcribeArcVoice(micRequest())).resolves.toBe("What did we send today?");
  await expect(transcribeArcVoice(micRequest("not a microphone clip"))).rejects.toThrow("unreadable");
  expect(call).toHaveBeenCalledOnce();
});

it("returns an empty turn for non-speech", async () => {
  vi.stubEnv("ARC_GEMINI_TTS_KEY", "synthetic-gemini-key");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ text: "NO_SPEECH" }] } }] })));
  await expect(transcribeArcVoice(micRequest())).resolves.toBe("");
});
