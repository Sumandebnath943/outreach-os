import "server-only";
import { auth as gauth, gmail as gmailApi, type gmail_v1 } from "@googleapis/gmail";
import { env } from "./env";
import { classifyDsn, decodeEntities, deliveryFailureReason, isAuthErrorMessage } from "../signals";
import type { Lead, SystemSettings } from "../types";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
];

export function oauthClient(redirectUri?: string) {
  return new gauth.OAuth2(env.googleClientId(), env.googleClientSecret(), redirectUri);
}

export function refreshTokenFor(settings: Pick<SystemSettings, "gmail_refresh_token">): string {
  return settings.gmail_refresh_token || env.gmailRefreshToken();
}

export function isGmailConfigured(settings: Pick<SystemSettings, "gmail_refresh_token">): boolean {
  return Boolean(env.googleClientId() && env.googleClientSecret() && refreshTokenFor(settings));
}

export function gmailClient(settings: Pick<SystemSettings, "gmail_refresh_token">): gmail_v1.Gmail | null {
  if (!isGmailConfigured(settings)) return null;
  const auth = oauthClient();
  auth.setCredentials({ refresh_token: refreshTokenFor(settings) });
  return gmailApi({ version: "v1", auth });
}

function header(msg: gmail_v1.Schema$Message, name: string): string | undefined {
  return msg.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? undefined;
}

function addressOf(from: string | undefined): string {
  if (!from) return "";
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

export async function sendViaGmail(
  gmail: gmail_v1.Gmail,
  raw: string,
  threadId?: string | null,
): Promise<{ id: string; threadId: string; messageIdHeader: string | null }> {
  const sent = await gmail.users.messages.send({
    userId: "me",
    requestBody: { raw, ...(threadId ? { threadId } : {}) },
  }, { retry: false });
  const id = sent.data.id!;
  // Gmail may rewrite Message-ID; read back the authoritative header for In-Reply-To chaining.
  let messageIdHeader: string | null = null;
  try {
    const meta = await gmail.users.messages.get({
      userId: "me",
      id,
      format: "metadata",
      metadataHeaders: ["Message-ID", "Message-Id"],
    });
    messageIdHeader = header(meta.data, "Message-ID") ?? null;
  } catch (e) {
    console.warn("[gmail] could not read back Message-ID", e);
  }
  return { id, threadId: sent.data.threadId!, messageIdHeader };
}

export type ReplyCheck =
  | { kind: "NONE" }
  | { kind: "REPLY"; snippet: string; at: string; from: string; gmailMessageId: string; gmailThreadId: string | null; body?: string }
  | { kind: "BOUNCE"; snippet: string; at: string; reason?: string };

const BOUNCE_RE = /mailer-daemon|postmaster|mail delivery (sub)?system/i;

// https://developers.google.com/workspace/gmail/api/guides/quotas#per-method-quota-unit-costs
const THREAD_METADATA_UNITS = 40;
const THREAD_FULL_UNITS = 120;
const MESSAGE_METADATA_UNITS = 20;
const MESSAGE_FULL_UNITS = 60;
const MESSAGE_LIST_UNITS = 5;
const NO_RETRY = { retry: false };

function toIso(internalDate?: string | null): string {
  return internalDate ? new Date(Number(internalDate)).toISOString() : new Date().toISOString();
}

/** True when the message arrived strictly after `since` (unknown dates count as new). */
function isAfter(internalDate: string | null | undefined, since: Date): boolean {
  return !internalDate || Number(internalDate) > since.getTime();
}

/**
 * Plain-text body of a message (text/plain part, else tags stripped from text/html), at most
 * 4,000 characters. Used only to understand a reply; never stored in full.
 */
function messageText(message?: gmail_v1.Schema$Message): string | undefined {
  const parts: gmail_v1.Schema$MessagePart[] = [];
  const walk = (p?: gmail_v1.Schema$MessagePart) => {
    if (!p) return;
    parts.push(p);
    p.parts?.forEach(walk);
  };
  walk(message?.payload ?? undefined);
  const decode = (p?: gmail_v1.Schema$MessagePart) => (p?.body?.data ? Buffer.from(p.body.data, "base64url").toString("utf8") : "");
  const text = decode(parts.find((p) => p.mimeType === "text/plain"));
  const html = text ? "" : decode(parts.find((p) => p.mimeType === "text/html"));
  const body = text || html.replace(/<(br|\/p|\/div)\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ");
  return body.trim().slice(0, 4000) || undefined;
}

type GmailErrorBody = {
  code?: number;
  status?: string;
  message?: string;
  errors?: { reason?: string }[];
  details?: { reason?: string }[];
};

type GmailError = {
  code?: number | string;
  status?: number;
  message?: string;
  errors?: GmailErrorBody["errors"];
  response?: { status?: number; data?: { error?: string | GmailErrorBody } };
};

function gmailStatus(error?: GmailError): number {
  const data = error?.response?.data?.error;
  return Number(error?.response?.status ?? error?.status ?? (typeof data === "object" ? data?.code : undefined) ?? error?.code);
}

export function isGmailRateLimitError(e: unknown): boolean {
  const error = e as GmailError | undefined;
  const status = gmailStatus(error);
  if (status === 429) return true;
  if (status !== 403 && !Number.isNaN(status)) return false;
  const data = error?.response?.data?.error;
  const details = [error?.message, error?.code, ...(error?.errors ?? []).map(({ reason }) => reason)];
  if (typeof data === "object" && data) {
    details.push(data.status, data.message, ...[...(data.errors ?? []), ...(data.details ?? [])].map(({ reason }) => reason));
  } else {
    details.push(data);
  }
  return /rate[\s_-]*limit|quota[\s_-]*exceeded|daily[\s_-]*limit[\s_-]*exceeded|resource_exhausted|total query cost|units per minute per user/i.test(details.join(" "));
}

/** Gmail/OAuth errors that mean the stored credentials are unusable (revoked, expired, wrong client). */
export function isGmailAuthError(e: unknown): boolean {
  const error = e as GmailError | undefined;
  if (gmailStatus(error) === 401) return true;
  const data = error?.response?.data?.error;
  return isAuthErrorMessage(`${error?.message ?? e} ${typeof data === "string" ? data : data?.message ?? ""}`);
}

/**
 * Detects inbound activity for a lead that arrived after `since`:
 *  1. scans the lead's Gmail thread for any non-SENT message (reply or bounce), then
 *  2. searches the mailbox for mail from the lead (replies that started a new thread,
 *     or replies to Resend-sent mail), then
 *  3. searches for delivery-failure notices that mention the lead's address.
 */
export async function checkInbound(
  gmail: gmail_v1.Gmail,
  lead: Pick<Lead, "email" | "gmail_thread_id">,
  senderEmail: string,
  since: Date,
  spendQuota?: (units: number) => void,
): Promise<ReplyCheck> {
  const me = senderEmail.toLowerCase();
  const listMessages = (q: string, maxResults: number) => {
    spendQuota?.(MESSAGE_LIST_UNITS);
    return gmail.users.messages.list({ userId: "me", q, maxResults }, NO_RETRY);
  };
  const getMetadata = (id: string, metadataHeaders: string[]) => {
    spendQuota?.(MESSAGE_METADATA_UNITS);
    return gmail.users.messages.get({ userId: "me", id, format: "metadata", metadataHeaders }, NO_RETRY);
  };
  const getText = async (id: string, optional = false) => {
    spendQuota?.(MESSAGE_FULL_UNITS);
    try {
      const res = await gmail.users.messages.get({ userId: "me", id, format: "full" }, NO_RETRY);
      return messageText(res.data);
    } catch (e) {
      if (!optional || isGmailRateLimitError(e) || isGmailAuthError(e)) throw e;
      return undefined; // the reply was already detected and its snippet is available
    }
  };

  if (lead.gmail_thread_id) {
    spendQuota?.(THREAD_METADATA_UNITS);
    let messages: gmail_v1.Schema$Message[] = [];
    try {
      const t = await gmail.users.threads.get({
        userId: "me",
        id: lead.gmail_thread_id,
        format: "metadata",
        metadataHeaders: ["From", "Subject"],
      }, NO_RETRY);
      messages = t.data.messages ?? [];
    } catch (e) {
      if (gmailStatus(e as GmailError) !== 404) throw e;
    }
    let fullThread: Map<string | null | undefined, gmail_v1.Schema$Message> | undefined;
    for (const msg of messages) {
      const labels = msg.labelIds ?? [];
      if (labels.includes("SENT") || labels.includes("DRAFT")) continue;
      if (!isAfter(msg.internalDate, since)) continue;
      const from = header(msg, "From") ?? "";
      if (addressOf(from) === me) continue;
      const snippet = decodeEntities(msg.snippet ?? "");
      if (BOUNCE_RE.test(from)) {
        // A thread can have many delay notices. Read their bodies in one bounded request.
        if (!fullThread) {
          spendQuota?.(THREAD_FULL_UNITS);
          const t = await gmail.users.threads.get({ userId: "me", id: lead.gmail_thread_id, format: "full" }, NO_RETRY);
          fullThread = new Map(t.data.messages?.map((message) => [message.id, message]));
        }
        const detail = messageText(fullThread.get(msg.id));
        // a "still retrying" delay notice is not a bounce — keep looking
        if (classifyDsn(header(msg, "Subject") ?? "", detail || snippet) === "DELAY") continue;
        return { kind: "BOUNCE", snippet, at: toIso(msg.internalDate), reason: deliveryFailureReason(detail || snippet) };
      }
      return {
        kind: "REPLY",
        snippet,
        at: toIso(msg.internalDate),
        from,
        gmailMessageId: msg.id!,
        gmailThreadId: msg.threadId ?? lead.gmail_thread_id,
        body: fullThread ? messageText(fullThread.get(msg.id)) : await getText(msg.id!, true),
      };
    }
  }

  // Gmail's `after:` has 1-second resolution; the newest hit is re-checked against `since` below.
  const after = Math.floor(since.getTime() / 1000);
  const fromSearch = await listMessages(`from:${lead.email} after:${after}`, 1);
  const hit = fromSearch.data.messages?.[0];
  if (hit?.id) {
    const msg = await getMetadata(hit.id, ["From"]);
    if (isAfter(msg.data.internalDate, since)) {
      return {
        kind: "REPLY",
        snippet: decodeEntities(msg.data.snippet ?? ""),
        at: toIso(msg.data.internalDate),
        from: header(msg.data, "From") ?? lead.email,
        gmailMessageId: hit.id,
        gmailThreadId: msg.data.threadId ?? hit.threadId ?? null,
        body: await getText(hit.id, true),
      };
    }
  }

  // Newest first; delay notices ("still retrying") are skipped — only a final failure is a bounce.
  const bounceSearch = await listMessages(`from:(mailer-daemon OR postmaster) after:${after} "${lead.email}"`, 5);
  for (const hitDsn of bounceSearch.data.messages ?? []) {
    if (!hitDsn.id) continue;
    const msg = await getMetadata(hitDsn.id, ["Subject"]);
    if (!isAfter(msg.data.internalDate, since)) break;
    const snippet = decodeEntities(msg.data.snippet ?? "");
    const detail = await getText(hitDsn.id);
    if (classifyDsn(header(msg.data, "Subject") ?? "", detail || snippet) === "FAILURE") {
      return { kind: "BOUNCE", snippet, at: toIso(msg.data.internalDate), reason: deliveryFailureReason(detail || snippet) };
    }
  }

  return { kind: "NONE" };
}
