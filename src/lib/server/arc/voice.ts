import "server-only";
import { ARC_PUCK_TEXT_LIMIT, type ArcReply } from "@/lib/arc";
import { db, must } from "../db";
import { fail } from "../http";
import { arcConfig } from "./config";

const SPEECH_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MAX_WAV_BYTES = 4 * 1024 * 1024;

type SpeechOutput = { steps?: { type: string; content?: { type: string; data?: string }[] }[] };

export async function speakArcTurn(id: string, clientSignal: AbortSignal): Promise<Response> {
  const key = arcConfig.speechKey();
  if (!key) return fail("Puck is not configured.", 503);
  const row = must(await db().from("arc_turns").select("reply").eq("id", id).eq("channel", "web").maybeSingle(),
    "load Arc voice reply") as { reply: ArcReply | null } | null;
  const reply = row?.reply;
  if (reply?.conversation !== true || reply.draft || !reply.text || reply.text.length > ARC_PUCK_TEXT_LIMIT) {
    return fail("Puck is available for short chat replies.", 422);
  }

  const style = reply.voiceMood === "calm"
    ? "Speak gently and sincerely with a warm, steady pace and room for pauses."
    : "Bright, youthful and energetic. Use quick, clear phrasing, lively pitch changes and a playful grin. Sound delighted by a challenge. Keep the energy friendly and the words easy to follow. Avoid shouting or forcing a laugh.";
  try {
    const result = await fetch(SPEECH_URL, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gemini-3.8-flash-tts",
        store: false,
        input: [{ type: "user_input", content: [{ type: "text", text: reply.text, annotations: [{ type: "speech_metadata", style }] }] }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice: "Puck" }] },
      }),
      signal: AbortSignal.any([clientSignal, AbortSignal.timeout(35_000)]),
    });
    if (!result.ok) return fail("Puck could not play this reply.", 502);
    const output: SpeechOutput = await result.json();
    const encoded = output.steps?.flatMap(step => step.type === "model_output" ? step.content ?? [] : [])
      .filter(item => item.type === "audio").at(-1)?.data;
    if (!encoded || encoded.length > Math.ceil(MAX_WAV_BYTES / 3) * 4) return fail("Puck returned an unavailable audio file.", 502);
    const wav = Buffer.from(encoded, "base64");
    if (wav.length <= 44 || wav.length > MAX_WAV_BYTES || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
      return fail("Puck returned an invalid audio file.", 502);
    }
    return new Response(new Uint8Array(wav), { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store" } });
  } catch {
    return fail("Puck could not play this reply.", 502);
  }
}
