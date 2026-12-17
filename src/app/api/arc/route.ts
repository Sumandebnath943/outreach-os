import type { NextRequest } from "next/server";
import { ARC_MESSAGE_LIMIT, type ArcMemoryCategory, type ArcTurn } from "@/lib/arc";
import { UUID_RE } from "@/lib/utils";
import { arcConfig } from "@/lib/server/arc/config";
import { editPendingDraft, runArc } from "@/lib/server/arc/agent";
import { addMemory, deleteMemory, listMemories, VALID_MEMORY_CATEGORIES } from "@/lib/server/arc/brain";
import { defaultResume, downloadArcUpload, removeArcUpload, saveResume, signedArcUpload } from "@/lib/server/arc/files";
import { ArcInputError } from "@/lib/server/arc/model";
import { createSession, deleteSession, getSendMode, history, listSessions, setSendMode } from "@/lib/server/arc/store";
import { transcribeArcVoice } from "@/lib/server/arc/transcription";
import { speakArcTurn } from "@/lib/server/arc/voice";
import { fail, ok } from "@/lib/server/http";
import { isSignedIn } from "@/middleware";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

function validSessionParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value === "legacy" || UUID_RE.test(value)) return value;
  return null;
}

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

export const GET = ownerRoute(async request => {
  const requested = request.nextUrl.searchParams.get("session");
  const [sessions, resume, sendMode, memories] = await Promise.all([listSessions("web"), defaultResume(), getSendMode(), listMemories()]);
  let activeSessionId: string | null = null;
  let turns: ArcTurn[] = [];
  if (requested === "new") {
    activeSessionId = null;
    turns = [];
  } else {
    const valid = validSessionParam(requested);
    const chosen = (valid && sessions.some(s => s.id === valid) ? valid : sessions[0]?.id) ?? null;
    activeSessionId = chosen;
    turns = chosen ? await history("web", 40, chosen) : await history("web", 40);
  }
  return ok({
    turns,
    sessions,
    activeSessionId,
    memories,
    resume: resume?.resume_name ?? null,
    mode: arcConfig.testRecipient() ? "pilot" : arcConfig.live() ? "live" : "draft",
    sendMode,
    puckVoice: Boolean(arcConfig.speechKey()),
  });
});

export const POST = ownerRoute(async request => {
  if (request.headers.get("content-type") === "audio/wav") {
    const id = request.headers.get("x-arc-turn-id");
    if (!id || !UUID_RE.test(id)) return fail("Start a voice turn in Arc first.");
    const message = await transcribeArcVoice(request);
    if (!message || request.signal.aborted) return new Response(null, { status: 204 });
    let sessionId = validSessionParam(request.headers.get("x-arc-session-id"));
    if (!sessionId) {
      const created = await createSession("web", message);
      sessionId = created?.id ?? null;
    }
    const { turn } = await runArc({ channel: "web", requestKey: id, message, sessionId, spoken: true });
    return ok(turn, { status: turn.reply ? 200 : 202 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Send an Arc request as JSON.");
  if (body.setSendMode === "auto" || body.setSendMode === "approval") {
    const sendMode = await setSendMode(body.setSendMode);
    return ok({ sendMode });
  }
  if (typeof body.deleteSession === "string") {
    const target = validSessionParam(body.deleteSession);
    if (!target) return fail("Select a valid chat to delete.");
    await deleteSession("web", target);
    return ok({ deleted: target });
  }
  if (body.addMemory && typeof body.addMemory === "object") {
    const rawCat = typeof body.addMemory.category === "string" ? body.addMemory.category : "note";
    const category: ArcMemoryCategory = (VALID_MEMORY_CATEGORIES as readonly string[]).includes(rawCat) ? rawCat as ArcMemoryCategory : "note";
    const title = typeof body.addMemory.title === "string" ? body.addMemory.title : "";
    const content = typeof body.addMemory.content === "string" ? body.addMemory.content : "";
    const memory = await addMemory({ category, title, content });
    return ok({ memory });
  }
  if (typeof body.deleteMemory === "string") {
    if (!UUID_RE.test(body.deleteMemory)) return fail("Select a valid memory to delete.");
    await deleteMemory(body.deleteMemory);
    return ok({ deleted: body.deleteMemory });
  }
  if (body.editDraft && typeof body.editDraft === "object") {
    const { turnId, to, subject, body: draftBody, sendNow, id: reqId, sessionId: reqSession } = body.editDraft;
    if (typeof turnId !== "string" || !UUID_RE.test(turnId)
      || typeof to !== "string" || typeof subject !== "string" || typeof draftBody !== "string") {
      return fail("Provide valid draft fields to save.");
    }
    const result = await editPendingDraft({
      channel: "web",
      turnId,
      to,
      subject,
      body: draftBody,
      sendNow: sendNow === true,
      requestKey: typeof reqId === "string" && UUID_RE.test(reqId) ? reqId : undefined,
      sessionId: validSessionParam(reqSession),
    });
    return ok(result);
  }
  if (body.saveDefaultResume && typeof body.saveDefaultResume === "object") {
    const path = typeof body.saveDefaultResume.path === "string" ? body.saveDefaultResume.path : "";
    const name = typeof body.saveDefaultResume.name === "string" ? body.saveDefaultResume.name : "Resume.pdf";
    if (!path || path.length > 60 || name.length > 200) return fail("Invalid résumé upload.");
    try {
      const file = await downloadArcUpload(path, name);
      const saved = await saveResume(file, crypto.randomUUID(), true);
      return ok({ resume: saved.resume_name });
    } finally {
      await removeArcUpload(path);
    }
  }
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

  let sessionId = validSessionParam(body.sessionId);
  if (!sessionId) {
    const created = await createSession("web", message || (name ? `Attached ${name}` : "New chat"));
    sessionId = created?.id ?? null;
  }
  const { turn } = await runArc({
    channel: "web",
    requestKey: id,
    message,
    sessionId,
    choice,
    attachmentName: name,
    file: path ? async () => {
      try { return await downloadArcUpload(path, name); }
      finally { await removeArcUpload(path); }
    } : undefined,
  });
  return ok(turn, { status: turn.reply ? 200 : 202 });
});

export const DELETE = ownerRoute(async request => {
  const target = validSessionParam(request.nextUrl.searchParams.get("session"));
  if (!target) return fail("Select a valid chat to delete.");
  await deleteSession("web", target);
  return ok({ deleted: target });
});
