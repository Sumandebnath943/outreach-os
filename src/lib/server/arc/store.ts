import "server-only";
import type { ArcChannel, ArcReply, ArcTurn } from "@/lib/arc";
import { db, must } from "../db";

export async function startTurn(channel: ArcChannel, requestKey: string, message: string): Promise<{ turn: ArcTurn; fresh: boolean }> {
  const table = db().from("arc_turns");
  const inserted = await table.insert({ channel, request_key: requestKey, message }).select("id,message,reply").single();
  if (inserted.error?.code === "23505") {
    const existing = await db().from("arc_turns").select("id,message,reply").eq("channel", channel).eq("request_key", requestKey).single();
    return { turn: must(existing, "load Arc turn") as ArcTurn, fresh: false };
  }
  return { turn: must(inserted, "start Arc turn") as ArcTurn, fresh: true };
}

export async function finishTurn(id: string, reply: ArcReply, pending?: object) {
  must(await db().from("arc_turns").update({ reply, pending: pending ?? null }).eq("id", id), "finish Arc turn");
  return reply;
}

export async function resolveTurn(channel: ArcChannel, id: string) {
  const row = must(await db().from("arc_turns").update({ resolved_at: new Date().toISOString() })
    .eq("channel", channel).eq("id", id).is("resolved_at", null).not("pending", "is", null)
    .gte("created_at", new Date(Date.now() - 30 * 60_000).toISOString()).select("pending").maybeSingle(), "resolve Arc choice") as { pending: unknown } | null;
  return row?.pending;
}

export async function latestArcPrompt(channel: ArcChannel, kind: "recipient" | "resume" | "detail"): Promise<string | null> {
  const since = new Date(Date.now() - 30 * 60_000).toISOString();
  const row = must(await db().from("arc_turns").select("id,pending,resolved_at").eq("channel", channel).not("reply", "is", null)
    .gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle(), "find Arc prompt") as { id: string; pending: { kind?: string } | null; resolved_at: string | null } | null;
  return row && !row.resolved_at && row.pending?.kind === kind ? row.id : null;
}

export async function history(channel: ArcChannel, limit = 30): Promise<ArcTurn[]> {
  const rows = must(await db().from("arc_turns").select("id,message,reply,resolved_at,created_at").eq("channel", channel)
    .order("created_at", { ascending: false }).limit(limit), "load Arc history") as (ArcTurn & { resolved_at: string | null; created_at: string })[];
  return rows.reverse().map(({ id, message, reply, resolved_at, created_at }) => ({
    id, message, reply: reply && (resolved_at || Date.now() - Date.parse(created_at) > 30 * 60_000) ? { ...reply, choices: undefined } : reply,
  }));
}
