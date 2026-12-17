import "server-only";
import { randomUUID } from "node:crypto";
import type { ArcDraft } from "@/lib/arc";
import { isWarm } from "@/lib/funnel";
import { addBusinessDaysInTz } from "@/lib/schedule";
import type { Lead, RoleTrack, SystemSettings } from "@/lib/types";
import { db } from "../db";
import { env } from "../env";
import { appendReference } from "../mime";
import { arcConfig } from "./config";

const ARC_FOLLOWUP_WAIT_DAYS = 4;
const MAX_ARC_TOUCHES = 3;

function isSchemaLag(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return ["42703", "PGRST204"].includes(error.code ?? "")
    || /lead_source|arc_followup_nudged_at|lead_id/i.test(error.message ?? "");
}

function inferCompanyFromEmail(email: string): string {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  const generic = new Set(["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "proton.me", "protonmail.com"]);
  if (!domain || generic.has(domain)) return "Direct Outreach";
  const root = domain.split(".")[0] || domain;
  return root.replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function inferTrack(roleTitle?: string, subject?: string): RoleTrack {
  const text = `${roleTitle ?? ""} ${subject ?? ""}`.toLowerCase();
  if (/\bai\b.*\bproduct\s*manager\b|\bai\s*pm\b/.test(text)) return "AI_PM";
  if (/\bproduct\s*marketing\b|\bpmm\b/.test(text)) return "AI_PMM";
  if (/\bbrand\b|\bmarketing\b|\bgrowth\b|\bdigital\b/.test(text)) return "BRAND";
  return "HYBRID_DEFAULT";
}

function inferGeo(email: string, company?: string): Lead["geo_region"] {
  const text = `${email} ${company ?? ""}`.toLowerCase();
  if (/\.in$|\bindia\b|\bpune\b|\bmumbai\b|\bbengaluru\b|\bbangalore\b|\bhyderabad\b|\bkolkata\b|\bdelhi\b|\bgurugram\b|\bnoida\b/.test(text)) {
    return "INDIA";
  }
  return "INDIA";
}

/**
 * Resolves the OutreachOS `leadId` for a professional Arc email before rendering links,
 * so Portfolio/Résumé URLs carry `?oid=<leadId>` alongside `ref=` + UTMs for portfolio telemetry.
 */
export async function resolveArcLeadTarget(email: string): Promise<{ leadId: string; existingArcLead: Lead | null; blockedByCampaign: boolean }> {
  const clean = email.trim().toLowerCase();
  try {
    const res = await db().from("leads")
      .select("*")
      .ilike("email", clean)
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (!res.error && res.data) {
      const row = res.data as Lead;
      if (row.lead_source === "ARC") return { leadId: row.id, existingArcLead: row, blockedByCampaign: false };
      return { leadId: row.id, existingArcLead: null, blockedByCampaign: true };
    }
  } catch { /* Graceful fallback in mocked or minimal DB environments. */ }
  return { leadId: randomUUID(), existingArcLead: null, blockedByCampaign: false };
}

export async function recordArcSendInFunnel(params: {
  turnId: string;
  draft: ArcDraft;
  rfcId: string;
  gmailMessageId: string;
  gmailThreadId: string;
  settings: SystemSettings;
}): Promise<string | null> {
  const { turnId, draft, rfcId, gmailMessageId, gmailThreadId, settings } = params;
  // Casual/quick notes stay out of the job-search funnel.
  if (!draft.fullSignature && !draft.threadId) return null;

  const email = draft.to.trim().toLowerCase();
  const now = new Date();
  try {
    const existingRes = await db().from("leads")
      .select("*")
      .ilike("email", email)
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (existingRes.error && isSchemaLag(existingRes.error)) return null;

    const existing = (!existingRes.error && existingRes.data) ? (existingRes.data as Lead) : null;
    const geo = existing?.geo_region ?? inferGeo(email, draft.company);
    let leadId: string;
    let touchNumber: number;
    let branchVariant: "STANDARD" | "WARM" = "STANDARD";

    if (existing) {
      leadId = existing.id;
      touchNumber = Math.min(4, (existing.current_touch || 0) + 1);
      if (isWarm(existing)) branchVariant = "WARM";
      const nextDue = touchNumber < MAX_ARC_TOUCHES
        ? addBusinessDaysInTz(now, ARC_FOLLOWUP_WAIT_DAYS, geo, settings).toISOString()
        : null;
      const patch: Record<string, unknown> = {
        current_touch: touchNumber,
        gmail_thread_id: gmailThreadId,
        last_message_id_header: rfcId,
        references_header: appendReference(existing.references_header || existing.last_message_id_header, rfcId),
        original_subject: existing.original_subject || draft.subject,
        next_touch_due_at: nextDue,
        arc_followup_nudged_at: null,
        sequence_active: false,
      };
      if (existing.funnel_stage === "LEAD_QUEUED") patch.funnel_stage = "OUTREACH_ACTIVE";
      const upd = await db().from("leads").update(patch).eq("id", leadId);
      if (upd.error && isSchemaLag(upd.error)) return null;
    } else {
      leadId = draft.leadId || randomUUID();
      touchNumber = 1;
      const nextDue = addBusinessDaysInTz(now, ARC_FOLLOWUP_WAIT_DAYS, geo, settings).toISOString();
      const company = draft.company?.trim() || inferCompanyFromEmail(email);
      const firstName = draft.recipientName?.trim() || "Team";
      const insertRes = await db().from("leads").insert({
        id: leadId,
        first_name: firstName,
        last_name: null,
        email,
        company_name: company,
        target_role_opening: draft.roleTitle?.trim() || null,
        geo_region: geo,
        role_track: inferTrack(draft.roleTitle, draft.subject),
        funnel_stage: "OUTREACH_ACTIVE",
        sequence_active: false,
        current_touch: 1,
        next_touch_due_at: nextDue,
        approval_status: "PENDING",
        lead_source: "ARC",
        arc_followup_nudged_at: null,
        gmail_thread_id: gmailThreadId,
        last_message_id_header: rfcId,
        references_header: rfcId,
        original_subject: draft.subject,
        email_check_status: "PASSED",
        notes: "Sent via Arc",
      });
      if (insertRes.error) {
        if (isSchemaLag(insertRes.error)) return null;
        console.error("[arc] funnel lead insert failed", insertRes.error.code);
        return null;
      }
    }

    await db().from("email_logs").insert({
      lead_id: leadId,
      touch_number: touchNumber,
      branch_variant: branchVariant,
      subject: draft.subject,
      body_html: draft.html || draft.body,
      provider: "GMAIL",
      provider_message_id: gmailMessageId,
      rfc_message_id: rfcId,
      gmail_thread_id: gmailThreadId,
      status: "SENT",
      sent_at: now.toISOString(),
      error: null,
    });

    await db().from("arc_sends").update({ lead_id: leadId }).eq("id", turnId);
    return leadId;
  } catch (error) {
    console.error("[arc] funnel tracking skipped", error instanceof Error ? error.message : "error");
    return null;
  }
}

export type ArcFollowUpContext = {
  lead: Lead;
  previousSubject: string;
  previousBodyText: string;
};

export async function loadArcFollowUpLead(leadId: string): Promise<ArcFollowUpContext | null> {
  const leadRes = await db().from("leads").select("*").eq("id", leadId).is("deleted_at", null).maybeSingle();
  if (leadRes.error || !leadRes.data) return null;
  const lead = leadRes.data as Lead;
  let previousBodyText = "";
  let previousSubject = lead.original_subject || "";
  const logRes = await db().from("email_logs")
    .select("subject,body_html")
    .eq("lead_id", lead.id)
    .in("status", ["SENT", "BOUNCED"])
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!logRes.error && logRes.data) {
    const row = logRes.data as { subject: string; body_html: string };
    previousSubject = previousSubject || row.subject;
    previousBodyText = (row.body_html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1200);
  }
  return { lead, previousSubject, previousBodyText };
}

/**
 * Worker hook (Approach 1): nudges the owner on Telegram when an Arc-sourced lead has gone
 * 4+ business days without a reply, offering a 1-tap "Draft follow-up" button that writes a
 * tailored same-thread reply instead of firing a generic cold-outreach template.
 */
export async function nudgeDueArcFollowUps(now = new Date()): Promise<number> {
  const token = env.telegramBotToken();
  const chatId = arcConfig.telegramChat() || env.telegramChatId();
  if (!arcConfig.enabled() || !token || !chatId) return 0;

  const dueRes = await db().from("leads")
    .select("id,first_name,last_name,email,company_name,target_role_opening,funnel_stage,current_touch,open_count,click_count,portfolio_visit_count,original_subject,gmail_thread_id")
    .is("deleted_at", null)
    .eq("lead_source", "ARC")
    .in("funnel_stage", ["OUTREACH_ACTIVE", "WARM_ENGAGED"])
    .gte("current_touch", 1)
    .lt("current_touch", MAX_ARC_TOUCHES)
    .is("arc_followup_nudged_at", null)
    .lte("next_touch_due_at", now.toISOString())
    .order("next_touch_due_at", { ascending: true })
    .limit(3);

  if (dueRes.error) {
    if (isSchemaLag(dueRes.error)) return 0;
    console.error("[arc] due follow-up lookup failed", dueRes.error.code);
    return 0;
  }

  const leads = (dueRes.data as Lead[] | null) ?? [];
  let nudged = 0;

  for (const lead of leads) {
    // Claim the nudge atomically so overlapping runs never double-nudge.
    const claim = await db().from("leads")
      .update({ arc_followup_nudged_at: now.toISOString() })
      .eq("id", lead.id)
      .is("arc_followup_nudged_at", null)
      .select("id");
    if (claim.error || !claim.data?.length) continue;

    const person = [lead.first_name !== "Team" ? lead.first_name : "", lead.last_name ?? ""].filter(Boolean).join(" ") || lead.email;
    const roleNote = lead.target_role_opening ? ` (${lead.target_role_opening})` : "";
    const warmSignals = [
      lead.portfolio_visit_count > 0 ? `${lead.portfolio_visit_count} portfolio visit${lead.portfolio_visit_count > 1 ? "s" : ""}` : "",
      lead.click_count > 0 ? `${lead.click_count} click${lead.click_count > 1 ? "s" : ""}` : "",
      lead.open_count > 0 ? `${lead.open_count} open${lead.open_count > 1 ? "s" : ""}` : "",
    ].filter(Boolean);
    const engagementNote = warmSignals.length ? `\nEngagement: ${warmSignals.join(", ")}.` : "";
    const text = `Follow-up due for ${person} at ${lead.company_name}${roleNote}.\nTouch ${lead.current_touch} sent with no reply yet.${engagementNote}\n\nWant me to draft a short same-thread follow-up?`;

    const choices = [
      { label: "Draft follow-up", action: "arc_followup", leadId: lead.id },
      { label: "Skip", action: "discard" },
    ];
    const pending = {
      kind: "choices",
      context: {
        action: "draft",
        request: `Draft a follow-up for ${person} at ${lead.company_name}`,
        source: "",
        recipients: [lead.email.toLowerCase()],
        company: lead.company_name,
        recipientName: lead.first_name !== "Team" ? lead.first_name : undefined,
        roleTitle: lead.target_role_opening ?? undefined,
        application: true,
        resume: null,
        requiresResume: false,
        subject: "",
      },
      choices,
    };

    const turnRes = await db().from("arc_turns")
      .insert({
        channel: "telegram",
        request_key: `arc-nudge-${lead.id}-t${lead.current_touch}-${now.toISOString().slice(0, 10)}`,
        message: `Follow-up check · ${lead.company_name}`,
        reply: { text, choices: choices.map(c => c.label), links: [{ label: "Open Dossier", href: `/leads/${lead.id}` }] },
        pending,
      })
      .select("id")
      .single();

    if (turnRes.error || !turnRes.data) continue;
    const turnId = (turnRes.data as { id: string }).id;

    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
          reply_markup: {
            inline_keyboard: [
              [
                { text: "Draft follow-up", callback_data: `a:${turnId}:0` },
                { text: "Skip", callback_data: `a:${turnId}:1` },
              ],
              [{ text: "Open Dossier", url: `${env.appBaseUrl()}/leads/${lead.id}` }],
            ],
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      nudged++;
    } catch {
      /* Telegram outage must not fail the worker run. */
    }
  }
  return nudged;
}
