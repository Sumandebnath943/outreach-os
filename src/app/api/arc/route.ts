import type { NextRequest } from "next/server";
import { ARC_MESSAGE_LIMIT } from "@/lib/arc";
import { UUID_RE } from "@/lib/utils";
import { arcConfig } from "@/lib/server/arc/config";
import { runArc } from "@/lib/server/arc/agent";
import { defaultResume, downloadArcUpload, removeArcUpload, signedArcUpload } from "@/lib/server/arc/files";
import { ArcInputError } from "@/lib/server/arc/model";
import { history } from "@/lib/server/arc/store";
import { transcribeArcVoice } from "@/lib/server/arc/transcription";
import { speakArcTurn } from "@/lib/server/arc/voice";
import { fail, ok } from "@/lib/server/http";
import { isSignedIn } from "@/middleware";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

function ownerRoute(action: (request: NextRequest) => Promise<Response>) {
  return async (request: NextRequest) => {
    if (!arcConfig.enabled()) return fail("Arc is disabled.", 404);
    if (!await isSignedIn(request)) return fail("Sign in to use Arc.", 401);
    try {
      return await action(request);
    } catch (error) {
      if (error instanceof ArcInputError) return fail(error.message);
      console.error("[arc] dashboard request failed");
      return fail("Arc could not complete the request. Check that the Arc migration has been applied.", 500);
    }
  };
}

export const GET = ownerRoute(async () => {
  const [turns, resume] = await Promise.all([history("web"), defaultResume()]);
  return ok({ turns, resume: resume?.resume_name ?? null, mode: arcConfig.testRecipient() ? "pilot" : arcConfig.live() ? "live" : "draft", puckVoice: Boolean(arcConfig.speechKey()) });
});

export const POST = ownerRoute(async request => {
  if (request.headers.get("content-type") === "audio/wav") {
    const id = request.headers.get("x-arc-turn-id");
    if (!id || !UUID_RE.test(id)) return fail("Start a voice turn in Arc first.");
    const message = await transcribeArcVoice(request);
    if (!message || request.signal.aborted) return new Response(null, { status: 204 });
    const { turn } = await runArc({ channel: "web", requestKey: id, message, spoken: true });
    return ok(turn, { status: turn.reply ? 200 : 202 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Send an Arc request as JSON.");
  if (body.speech === true) {
    if (typeof body.id !== "string" || !UUID_RE.test(body.id)) return fail("Select an Arc reply to read aloud.");
    return speakArcTurn(body.id, request.signal);
  }
  if (body.upload === true) {
    const upload = await signedArcUpload(body.type, body.size);
    return ok({ path: upload.path, url: upload.signedUrl });
  }
  const { id, path, name, choice } = body;
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (typeof id !== "string" || !UUID_RE.test(id) || message.length > ARC_MESSAGE_LIMIT
    || (path != null && (typeof path !== "string" || path.length > 60 || typeof name !== "string" || name.length > 200))
    || (choice != null && (typeof choice.id !== "string" || !UUID_RE.test(choice.id) || !Number.isInteger(choice.index)))
    || (!message && !path && !choice)) return fail("Enter a message, attach a file, or choose an option.");
  const { turn } = await runArc({ channel: "web", requestKey: id, message, choice, attachmentName: name,
    file: path ? async () => {
      try { return await downloadArcUpload(path, name); }
      finally { await removeArcUpload(path); }
    } : undefined,
  });
  return ok(turn, { status: turn.reply ? 200 : 202 });
});
