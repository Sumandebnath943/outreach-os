import "server-only";
import type { gmail_v1 } from "@googleapis/gmail";
import { formatInTimeZone } from "date-fns-tz";
import type { ArcReply } from "@/lib/arc";
import { effectiveDailyLimit } from "@/lib/funnel";
import { startOfTodayIn } from "@/lib/schedule";
import { classifyDsn } from "@/lib/signals";
import { db, getSettings, must } from "../db";
import { env } from "../env";
import { gmailClient } from "../gmail";
import { encodeHeader, formatAddress } from "../mime";
import { arcConfig } from "./config";
import { recordArcSendInFunnel } from "./funnel";
import { loadResume, type ArcFile, type Resume } from "./files";
import { ArcInputError } from "./model";

export const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

export function addresses(text: string): string[] {
  const candidates = text.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? [];
  return Array.from(new Set(candidates.filter(email => email.length <= 254 && EMAIL.test(email)).map(email => email.toLowerCase())));
}

type Draft = NonNullable<ArcReply["draft"]>;

export type DispatchOutcome = {
  reply: ArcReply;
  status: "sent" | "recent" | "pilot" | "draft_mode" | "blocked" | "error";
};

export function arcMime(draft: Draft, sender: { name: string; email: string }, id: string, file?: ArcFile): string {
  if (!EMAIL.test(draft.to) || !EMAIL.test(sender.email)) throw new ArcInputError("The sender or recipient address is invalid.");
  const token = id.replaceAll("-", "");
  const mixedBoundary = `arc_mix_${token}`;
  const altBoundary = `arc_alt_${token}`;
  const b64 = (bytes: Buffer) => bytes.toString("base64").match(/.{1,76}/g)?.join("\r\n") || "";
  const plainPart = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(Buffer.from(draft.body, "utf8")),
  ];
  const contentPart = draft.html
    ? [
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      "",
      `--${altBoundary}`,
      ...plainPart,
      `--${altBoundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      b64(Buffer.from(draft.html, "utf8")),
      `--${altBoundary}--`,
    ]
    : plainPart;

  const headers = [
    `From: ${formatAddress(sender.email, sender.name)}`, `To: ${draft.to}`, `Subject: ${encodeHeader(draft.subject)}`,
    `Message-ID: ${rfcId(id, sender.email)}`,
    ...(draft.inReplyTo ? [`In-Reply-To: ${draft.inReplyTo.replace(/[\r\n]+/g, " ").trim()}`] : []),
    ...(draft.references ? [`References: ${draft.references.replace(/[\r\n]+/g, " ").trim()}`] : []),
    `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0",
  ];
  const body = file ? [
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`, "", `--${mixedBoundary}`, ...contentPart, `--${mixedBoundary}`,
    "Content-Type: application/pdf", `Content-Disposition: attachment; filename="${file.name.replace(/[^a-z0-9 ._-]/gi, "_")}"`,
    "Content-Transfer-Encoding: base64", "", b64(file.bytes), `--${mixedBoundary}--`,
  ] : contentPart;
  return Buffer.from([...headers, ...body, ""].join("\r\n")).toString("base64url");
}

function rfcId(id: string, sender: string) {
  return `<arc.${id}@${sender.split("@")[1]}>`;
}

const BLOCK: Record<string, string> = {
  duplicate: "This request already has a send record. Check Arc email history.",
  blocked: "This address is on the OutreachOS suppression list.",
  campaign: "This address is blocked or is watched by the OutreachOS campaign. Check its lead record before contacting it.",
  inflight: "An earlier email to this address is still pending Gmail confirmation. Check Arc email history before trying again.",
  recent: "You already emailed this address within the last 24 hours.",
  arc_limit: "Arc has reached its daily send limit.",
  mailbox_limit: "The mailbox has reached its OutreachOS daily sending allowance.",
};

function gmailLink(thread: string) {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(thread)}`;
}

async function latestSendTo(recipient: string): Promise<{ subject: string; created_at: string; state: string } | null> {
  try {
    const res = await db().from("arc_sends")
      .select("subject,created_at,state")
      .eq("recipient", recipient)
      .neq("state", "failed")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return res.error ? null : (res.data as { subject: string; created_at: string; state: string } | null);
  } catch {
    return null;
  }
}

export async function dispatch(
  id: string,
  draft: Draft,
  resume: Resume | null,
  options: { allowRecent?: boolean } = {},
): Promise<DispatchOutcome> {
  const pilot = arcConfig.testRecipient();
  if (pilot ? draft.to !== pilot : !arcConfig.live()) {
    return {
      status: pilot ? "pilot" : "draft_mode",
      reply: {
        text: pilot
          ? `Pilot mode only allows sending to ${pilot}. Here’s your draft.`
          : "Live sending is disabled. Here’s your draft.",
        draft,
      },
    };
  }
  const settings = await getSettings();
  const gmail = gmailClient(settings);
  if (!gmail) return { status: "blocked", reply: { text: "Connect Gmail before sending. Here’s your draft.", draft } };
  const attachment = resume ? await loadResume(resume) : undefined;
  const raw = arcMime(draft, { name: settings.sender_name, email: settings.sender_email }, id, attachment);
  const timezone = env.ownerTimezone();
  const allowRecent = Boolean(options.allowRecent || (pilot && draft.to === pilot));
  const rpcArgs = {
    turn_id: id, target: draft.to, title: draft.subject, filename: attachment?.name ?? null,
    message_id: rfcId(id, settings.sender_email), day_start: startOfTodayIn(timezone).toISOString(),
    arc_limit: Math.floor(arcConfig.dailyLimit()), mailbox_limit: effectiveDailyLimit(settings, new Date(), timezone).cap,
    ...(allowRecent ? { allow_recent: true } : {}),
  };
  let claimRes = await db().rpc("arc_claim_send", rpcArgs);
  // Pre-migration-018 fallback: retry without allow_recent if Postgres hasn't been migrated yet.
  if (claimRes.error && allowRecent && /allow_recent|PGRST202/i.test(`${claimRes.error.code ?? ""} ${claimRes.error.message ?? ""}`)) {
    const legacyArgs = { ...rpcArgs };
    delete (legacyArgs as { allow_recent?: boolean }).allow_recent;
    claimRes = await db().rpc("arc_claim_send", legacyArgs);
    if (!claimRes.error && claimRes.data === "recent") {
      return {
        status: "blocked",
        reply: {
          text: "Arc already emailed this address within the last 24 hours. Apply migration 018 in Supabase to allow repeat sends (including to your pilot inbox).",
          draft,
        },
      };
    }
  }
  const claim = must(claimRes, "claim Arc send") as string;
  if (claim === "recent") {
    const prior = await latestSendTo(draft.to);
    const when = prior ? formatInTimeZone(prior.created_at, timezone, "dd MMM, HH:mm zzz") : "within the last 24 hours";
    const priorNote = prior?.subject ? ` (“${prior.subject}”)` : "";
    return {
      status: "recent",
      reply: {
        text: `You already emailed ${draft.to} on ${when}${priorNote}. Send this email anyway?`,
        draft,
      },
    };
  }
  if (claim !== "claimed") {
    return { status: "blocked", reply: { text: BLOCK[claim] || "Arc could not reserve a send. Here’s your draft.", draft } };
  }

  let sent: gmail_v1.Schema$Message;
  try {
    const requestBody: { raw: string; threadId?: string } = { raw };
    if (draft.threadId) requestBody.threadId = draft.threadId;
    const result = await gmail.users.messages.send({ userId: "me", requestBody }, { retry: false, timeout: 10_000 });
    sent = result.data;
    if (!sent.id || !sent.threadId) throw new Error("Missing Gmail receipt");
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    const rejected = status !== undefined && [400, 401, 403, 404, 413, 429].includes(status);
    await db().from("arc_sends").update({ state: rejected ? "failed" : "unknown" }).eq("id", id).eq("state", "sending");
    return {
      status: "error",
      reply: {
        text: rejected
          ? "Gmail rejected the send. Your draft is still here if you want to edit or retry."
          : "Gmail acceptance is unknown. Arc will check Sent when you ask for Arc email history. It will not retry this send automatically.",
        draft,
      },
    };
  }
  const stored = await db().from("arc_sends").update({ state: "sent", gmail_id: sent.id, gmail_thread: sent.threadId, accepted_at: new Date().toISOString() }).eq("id", id);
  const funnelLeadId = await recordArcSendInFunnel({
    turnId: id,
    draft,
    rfcId: rfcId(id, settings.sender_email),
    gmailMessageId: sent.id,
    gmailThreadId: sent.threadId,
    settings,
  });
  const links = [{ label: "Open in Gmail", href: gmailLink(sent.threadId!) }];
  if (funnelLeadId) links.push({ label: "Open in Pipeline", href: `/leads/${funnelLeadId}` });
  return {
    status: "sent",
    reply: {
      text: `Gmail accepted the email to ${draft.to}.\nSubject: ${draft.subject}${attachment ? `\nAttached: ${attachment.name}` : ""}${funnelLeadId ? "\nTracked in Pipeline (Outreach Active)." : ""}${stored.error ? "\nThe receipt could not be saved. Check Gmail before trying again." : ""}`,
      links,
    },
  };
}

type SendRecord = {
  id: string; recipient: string; subject: string; attachment: string | null; rfc_id: string;
  gmail_id: string | null; gmail_thread: string | null; state: string; accepted_at: string | null; created_at: string; checked_at: string | null;
};

async function refreshSend(gmail: gmail_v1.Gmail, record: SendRecord): Promise<boolean> {
  // Claim the read as well to bound Gmail traffic across simultaneous web and Telegram requests.
  const checked = new Date().toISOString();
  const previous = db().from("arc_sends").update({ checked_at: checked }).eq("id", record.id).eq("state", record.state);
  const claim = await (record.checked_at ? previous.eq("checked_at", record.checked_at) : previous.is("checked_at", null)).select("id");
  if (claim.error || !claim.data.length) return false;
  try {
    const request = { retry: false, timeout: 5000 };
    let { gmail_thread, gmail_id, state, accepted_at } = record;
    if (!gmail_thread || !gmail_id) {
      const response = await gmail.users.messages.list({ userId: "me", q: `in:sent rfc822msgid:${record.rfc_id}`, maxResults: 2 }, request);
      const hit = response.data.messages;
      if (hit?.length === 1 && hit[0].threadId && hit[0].id) {
        gmail_id = hit[0].id;
        gmail_thread = hit[0].threadId;
        state = "sent";
        accepted_at = record.created_at;
        must(await db().from("arc_sends").update({ state, gmail_id, gmail_thread, accepted_at }).eq("id", record.id).eq("checked_at", checked), "reconcile Arc receipt");
        Object.assign(record, { state, gmail_id, gmail_thread, accepted_at });
      } else return false;
    }
    const thread = await gmail.users.threads.get({ userId: "me", id: gmail_thread, format: "metadata", metadataHeaders: ["From", "Subject", "Auto-Submitted", "Precedence"] }, request);
    const messages = thread.data.messages ?? [];
    const baseline = messages.find(message => message.id === record.gmail_id);
    if (!baseline) return false;
    for (const message of messages) {
      if (message.labelIds?.some(label => label === "SENT" || label === "DRAFT") || Number(message.internalDate) <= Number(baseline.internalDate)) continue;
      const header = (name: string) => message.payload?.headers?.find(item => item.name?.toLowerCase() === name)?.value || "";
      const automatic = (header("auto-submitted") && header("auto-submitted").toLowerCase() !== "no") || /^(?:bulk|junk|list)$/i.test(header("precedence"));
      if (addresses(header("from")).includes(record.recipient) && !automatic && state !== "bounced") state = "replied";
      if (/mailer-daemon|postmaster/i.test(header("from")) && classifyDsn(header("subject"), message.snippet || "") === "FAILURE") state = "bounced";
    }
    must(await db().from("arc_sends").update({ state, gmail_id, gmail_thread, accepted_at }).eq("id", record.id).eq("checked_at", checked), "record Arc delivery state");
    Object.assign(record, { state, gmail_id, gmail_thread, accepted_at });
    return true;
  } catch {
    return false;
  }
}

export async function arcEmailHistory(refresh: boolean): Promise<ArcReply> {
  const rows = must(await db().from("arc_sends").select("*").order("created_at", { ascending: false }).limit(8), "read Arc email history") as SendRecord[];
  if (!rows.length) return { text: "Arc has no recorded email attempts yet." };
  let checked = 0;
  if (refresh) {
    const gmail = gmailClient(await getSettings());
    if (gmail) {
      const candidates = rows.filter(row => ["sending", "unknown", "sent"].includes(row.state)
        && Date.now() - Date.parse(row.created_at) > 90_000 && (!row.checked_at || Date.now() - Date.parse(row.checked_at) > 5 * 60_000)).slice(0, 3);
      checked = (await Promise.all(candidates.map(row => refreshSend(gmail, row)))).filter(Boolean).length;
    }
  }
  const labels: Record<string, string> = { sent: "Gmail accepted", sending: "Acceptance pending or unconfirmed", unknown: "Acceptance unknown", replied: "Reply observed", bounced: "Bounce observed", failed: "Rejected" };
  return { text: `Recent Arc emails${refresh ? ` · ${checked} refreshed from Gmail` : " · recorded status"}\n\n${rows.map(row => `${new Date(row.created_at).toLocaleString("en-IN", { timeZone: env.ownerTimezone() })} · ${labels[row.state]}\n${row.recipient} · ${row.subject}${row.attachment ? ` · ${row.attachment}` : ""}`).join("\n\n")}` };
}
