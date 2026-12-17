import "server-only";
import type { ArcChannel, ArcReply, ArcSendMode, ArcSession, ArcTurn } from "@/lib/arc";
import { db, must } from "../db";
import { ArcInputError } from "./model";

const PENDING_WINDOW_MS = 30 * 60_000;

function isSchemaLag(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return ["42703", "42P01", "PGRST204", "PGRST205"].includes(error.code ?? "")
    || /session_id|archived_at|arc_sessions|send_mode/i.test(error.message ?? "");
}

function makeTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "New chat";
  return clean.length > 52 ? `${clean.slice(0, 51)}…` : clean;
}

export async function listSessions(channel: ArcChannel, limit = 25): Promise<ArcSession[]> {
  const res = await db().from("arc_sessions")
    .select("id,title,updated_at")
    .eq("channel", channel)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (res.error) {
    if (isSchemaLag(res.error)) return [];
    throw new Error(`list Arc sessions: ${res.error.message}`);
  }
  const sessions: ArcSession[] = (res.data as { id: string; title: string; updated_at: string }[]).map(row => ({
    id: row.id,
    title: row.title || "New chat",
    updatedAt: row.updated_at,
  }));

  // Surface any unarchived legacy turns created before sessions existed so the user can view or delete them.
  const legacy = await db().from("arc_turns")
    .select("created_at,message")
    .eq("channel", channel)
    .is("session_id", null)
    .is("archived_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!legacy.error && legacy.data) {
    const row = legacy.data as { created_at: string; message: string };
    sessions.push({
      id: "legacy",
      title: makeTitle(row.message) || "Previous chat",
      updatedAt: row.created_at,
      legacy: true,
    });
  }
  return sessions;
}

export async function createSession(channel: ArcChannel, title = "New chat"): Promise<ArcSession | null> {
  const res = await db().from("arc_sessions")
    .insert({ channel, title: makeTitle(title) })
    .select("id,title,updated_at")
    .single();
  if (res.error) {
    if (isSchemaLag(res.error)) return null;
    throw new Error(`create Arc session: ${res.error.message}`);
  }
  const row = res.data as { id: string; title: string; updated_at: string };
  return { id: row.id, title: row.title, updatedAt: row.updated_at };
}

export async function touchSession(sessionId: string | null | undefined, firstMessage?: string) {
  if (!sessionId || sessionId === "legacy") return;
  try {
    const now = new Date().toISOString();
    await db().from("arc_sessions").update({ updated_at: now }).eq("id", sessionId);
    if (firstMessage?.trim()) {
      await db().from("arc_sessions")
        .update({ title: makeTitle(firstMessage), updated_at: now })
        .eq("id", sessionId)
        .eq("title", "New chat");
    }
  } catch { /* Cosmetic session timestamp/title updates must not break turns. */ }
}

export async function deleteSession(channel: ArcChannel, sessionId: string): Promise<void> {
  const now = new Date().toISOString();
  if (sessionId === "legacy") {
    const res = await db().from("arc_turns")
      .update({ archived_at: now, resolved_at: now })
      .eq("channel", channel)
      .is("session_id", null)
      .is("archived_at", null);
    if (res.error) {
      if (isSchemaLag(res.error)) throw new ArcInputError("Apply migration 018 in Supabase to delete chats.");
      throw new Error(`delete legacy Arc chat: ${res.error.message}`);
    }
    return;
  }
  const sessRes = await db().from("arc_sessions")
    .update({ deleted_at: now })
    .eq("id", sessionId)
    .eq("channel", channel);
  if (sessRes.error) {
    if (isSchemaLag(sessRes.error)) throw new ArcInputError("Apply migration 018 in Supabase to delete chats.");
    throw new Error(`delete Arc session: ${sessRes.error.message}`);
  }
  const turnRes = await db().from("arc_turns")
    .update({ archived_at: now, resolved_at: now })
    .eq("channel", channel)
    .eq("session_id", sessionId)
    .is("archived_at", null);
  if (turnRes.error && !isSchemaLag(turnRes.error)) {
    throw new Error(`archive Arc session turns: ${turnRes.error.message}`);
  }
}

export async function clearChannelTurns(channel: ArcChannel, sessionId?: string | null): Promise<void> {
  const now = new Date().toISOString();
  let req = db().from("arc_turns")
    .update({ archived_at: now, resolved_at: now })
    .eq("channel", channel)
    .is("archived_at", null);
  if (sessionId === "legacy") req = req.is("session_id", null);
  else if (sessionId) req = req.eq("session_id", sessionId);
  const res = await req;
  if (res.error) {
    // Pre-018 fallback: at least resolve active pending turns so the user starts fresh.
    if (isSchemaLag(res.error)) {
      await db().from("arc_turns").update({ resolved_at: now }).eq("channel", channel).is("resolved_at", null);
      return;
    }
    throw new Error(`clear Arc turns: ${res.error.message}`);
  }
}

export async function startTurn(
  channel: ArcChannel,
  requestKey: string,
  message: string,
  sessionId?: string | null,
): Promise<{ turn: ArcTurn; fresh: boolean }> {
  const table = db().from("arc_turns");
  const normalizedSession = sessionId && sessionId !== "legacy" ? sessionId : null;
  let inserted = await table
    .insert(normalizedSession ? { channel, request_key: requestKey, message, session_id: normalizedSession } : { channel, request_key: requestKey, message })
    .select("id,message,reply")
    .single();
  if (inserted.error && normalizedSession && isSchemaLag(inserted.error)) {
    inserted = await table.insert({ channel, request_key: requestKey, message }).select("id,message,reply").single();
  }
  if (inserted.error?.code === "23505") {
    const existing = await db().from("arc_turns").select("id,message,reply").eq("channel", channel).eq("request_key", requestKey).single();
    return { turn: { ...(must(existing, "load Arc turn") as ArcTurn), sessionId: normalizedSession }, fresh: false };
  }
  const turn = { ...(must(inserted, "start Arc turn") as ArcTurn), sessionId: normalizedSession };
  if (normalizedSession) await touchSession(normalizedSession, message);
  return { turn, fresh: true };
}

export async function updateTurnMessage(id: string, message: string) {
  try {
    await db().from("arc_turns").update({ message }).eq("id", id);
  } catch { /* Cosmetic label update must not block the turn. */ }
}

export async function finishTurn(id: string, reply: ArcReply, pending?: object) {
  must(await db().from("arc_turns").update({ reply, pending: pending ?? null }).eq("id", id), "finish Arc turn");
  return reply;
}

export async function updatePendingTurn(channel: ArcChannel, id: string, reply: ArcReply, pending: object): Promise<boolean> {
  const row = must(await db().from("arc_turns")
    .update({ reply, pending })
    .eq("channel", channel)
    .eq("id", id)
    .is("resolved_at", null)
    .not("pending", "is", null)
    .gte("created_at", new Date(Date.now() - PENDING_WINDOW_MS).toISOString())
    .select("id")
    .maybeSingle(), "update pending Arc draft") as { id: string } | null;
  return Boolean(row?.id);
}

export async function peekTurnRow(channel: ArcChannel, id: string): Promise<{ reply: ArcReply | null; pending: unknown } | null> {
  const row = must(await db().from("arc_turns")
    .select("reply,pending")
    .eq("channel", channel)
    .eq("id", id)
    .is("resolved_at", null)
    .not("pending", "is", null)
    .gte("created_at", new Date(Date.now() - PENDING_WINDOW_MS).toISOString())
    .maybeSingle(), "peek Arc turn row") as { reply: ArcReply | null; pending: unknown } | null;
  return row;
}

export async function peekTurn(channel: ArcChannel, id: string): Promise<unknown> {
  const row = must(await db().from("arc_turns").select("pending").eq("channel", channel).eq("id", id)
    .is("resolved_at", null).not("pending", "is", null)
    .gte("created_at", new Date(Date.now() - PENDING_WINDOW_MS).toISOString()).maybeSingle(), "peek Arc choice") as { pending: unknown } | null;
  return row?.pending;
}

export async function resolveTurn(channel: ArcChannel, id: string) {
  const row = must(await db().from("arc_turns").update({ resolved_at: new Date().toISOString() })
    .eq("channel", channel).eq("id", id).is("resolved_at", null).not("pending", "is", null)
    .gte("created_at", new Date(Date.now() - PENDING_WINDOW_MS).toISOString()).select("pending").maybeSingle(), "resolve Arc choice") as { pending: unknown } | null;
  return row?.pending;
}

export async function latestPending(channel: ArcChannel, sessionId?: string | null): Promise<{ id: string; pending: unknown } | null> {
  const since = new Date(Date.now() - PENDING_WINDOW_MS).toISOString();
  let req = db().from("arc_turns").select("id,pending").eq("channel", channel)
    .not("reply", "is", null).not("pending", "is", null).is("resolved_at", null).is("archived_at", null)
    .gte("created_at", since);
  if (sessionId === "legacy") req = req.is("session_id", null);
  else if (sessionId) req = req.eq("session_id", sessionId);
  let res = await req.order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (res.error && isSchemaLag(res.error)) {
    res = await db().from("arc_turns").select("id,pending").eq("channel", channel)
      .not("reply", "is", null).not("pending", "is", null).is("resolved_at", null)
      .gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  }
  const row = must(res, "find active Arc pending turn") as { id: string; pending: unknown } | null;
  return row?.pending ? { id: row.id, pending: row.pending } : null;
}

export async function latestArcPrompt(channel: ArcChannel, kind: "recipient" | "resume" | "detail"): Promise<string | null> {
  const active = await latestPending(channel);
  const pending = active?.pending as { kind?: string } | undefined;
  return active && pending?.kind === kind ? active.id : null;
}

export async function getSendMode(): Promise<ArcSendMode> {
  try {
    const res = await db().from("arc_profile").select("send_mode").eq("id", 1).maybeSingle();
    if (res.error) return "auto";
    return (res.data as { send_mode?: string } | null)?.send_mode === "approval" ? "approval" : "auto";
  } catch {
    return "auto";
  }
}

export async function setSendMode(mode: ArcSendMode): Promise<ArcSendMode> {
  const res = await db().from("arc_profile").upsert({ id: 1, send_mode: mode }, { onConflict: "id" }).select("send_mode").single();
  if (res.error) {
    if (res.error.code === "42703" || res.error.code === "23502") {
      throw new ArcInputError("Apply migration 018 in Supabase to enable switching between Auto and Approval-gated mode.");
    }
    throw new Error(`update Arc send mode: ${res.error.message}`);
  }
  return (res.data as { send_mode?: string } | null)?.send_mode === "approval" ? "approval" : "auto";
}

export async function history(channel: ArcChannel, limit = 30, sessionId?: string | null): Promise<ArcTurn[]> {
  let req = db().from("arc_turns").select("id,message,reply,resolved_at,created_at").eq("channel", channel).is("archived_at", null);
  if (sessionId === "legacy") req = req.is("session_id", null);
  else if (sessionId) req = req.eq("session_id", sessionId);
  let res = await req.order("created_at", { ascending: false }).limit(limit);
  if (res.error && isSchemaLag(res.error)) {
    res = await db().from("arc_turns").select("id,message,reply,resolved_at,created_at").eq("channel", channel)
      .order("created_at", { ascending: false }).limit(limit);
  }
  const rows = must(res, "load Arc history") as (ArcTurn & { resolved_at: string | null; created_at: string })[];
  return rows.reverse().map(({ id, message, reply, resolved_at, created_at }) => ({
    id, message, reply: reply && (resolved_at || Date.now() - Date.parse(created_at) > PENDING_WINDOW_MS) ? { ...reply, choices: undefined } : reply,
  }));
}
