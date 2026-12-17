import "server-only";
import { toPlainText, type RenderLinks } from "@/lib/render";
import type { Lead, SystemSettings } from "@/lib/types";
import { db } from "../db";
import { leadQuery } from "../lead-query";
import { arcConfig } from "./config";

const ACTIVE_CAMPAIGN_STAGES = new Set(["LEAD_QUEUED", "OUTREACH_ACTIVE", "WARM_ENGAGED"]);

export type OwnerContext = {
  profile: string;
  approvedLinks: string[];
  fullSignature: string;
  shortSignature: string;
};

export type ResolvedContact = {
  email: string;
  label: string;
  campaignBlocked: boolean;
  stage?: string;
};

export function approvedLinksFrom(settings: SystemSettings): string[] {
  return [settings.portfolio_base_url, settings.linkedin_url, settings.resume_url]
    .filter((link): link is string => Boolean(link && /^https:\/\//i.test(link)));
}

export function formatArcSignature(settings: SystemSettings, full: boolean): string {
  const short = settings.sender_name?.trim() || "Suman Debnath";
  if (!full) return short;

  const links: RenderLinks = {};
  if (settings.portfolio_base_url && /^https:\/\//i.test(settings.portfolio_base_url)) {
    links.tracked_portfolio_url = { href: settings.portfolio_base_url, direct: settings.portfolio_base_url, label: "Portfolio" };
  }
  if (settings.resume_url && /^https:\/\//i.test(settings.resume_url)) {
    links.tracked_resume_url = { href: settings.resume_url, direct: settings.resume_url, label: "Résumé" };
  }
  if (settings.linkedin_url && /^https:\/\//i.test(settings.linkedin_url)) {
    links.tracked_linkedin_url = { href: settings.linkedin_url, direct: settings.linkedin_url, label: "LinkedIn" };
  }

  const raw = settings.email_signature?.trim();
  if (raw) return toPlainText(raw, links);

  const linkLine = [
    links.tracked_portfolio_url ? `Portfolio (${links.tracked_portfolio_url.direct})` : "",
    links.tracked_resume_url ? `Résumé (${links.tracked_resume_url.direct})` : "",
    links.tracked_linkedin_url ? `LinkedIn (${links.tracked_linkedin_url.direct})` : "",
  ].filter(Boolean).join(" · ");
  return linkLine ? `${short}\n${linkLine}` : short;
}

export async function loadOwnerContext(settings: SystemSettings): Promise<OwnerContext> {
  const envProfile = arcConfig.profile();
  const approvedLinks = approvedLinksFrom(settings);
  const fullSignature = formatArcSignature(settings, true);
  const shortSignature = formatArcSignature(settings, false);

  const parts: string[] = [];
  if (envProfile) parts.push(envProfile);
  if (settings.email_signature?.trim()) parts.push(`Signature identity:\n${fullSignature}`);

  // Pull verified career positioning & voice from OOS Touch 1 templates so Arc never needs spoon-feeding.
  try {
    const res = await db().from("sequence_templates")
      .select("role_track,subject_template,body_template")
      .eq("touch_number", 1)
      .eq("branch_variant", "STANDARD")
      .limit(4);
    if (!res.error && Array.isArray(res.data) && res.data.length) {
      const summaries = res.data.map((row: { role_track: string; body_template: string }) => {
        const clean = row.body_template
          .replace(/\{\{[^}]+\}\}/g, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
          .slice(0, 700);
        return `[${row.role_track}]\n${clean}`;
      });
      parts.push(`Verified OutreachOS owner background & voice:\n${summaries.join("\n\n")}`);
    }
  } catch { /* Unit tests or minimal DB fixtures may not expose sequence_templates. */ }

  return {
    profile: parts.join("\n\n").slice(0, 6500),
    approvedLinks,
    fullSignature,
    shortSignature,
  };
}

export async function findOosRecipients(query: string): Promise<ResolvedContact[]> {
  const needle = query.replace(/[%,().:*\\"']/g, " ").trim().slice(0, 80);
  if (!needle) return [];
  const found = new Map<string, ResolvedContact>();
  try {
    const res = await leadQuery({ q: needle }, "id,first_name,last_name,email,company_name,funnel_stage,sub_stage,email_check_status,archived_at")
      .order("updated_at", { ascending: false }).limit(5);
    if (!res.error && Array.isArray(res.data)) {
      for (const lead of res.data as unknown as Lead[]) {
        const email = lead.email?.trim().toLowerCase();
        if (!email) continue;
        const recentGhost = lead.funnel_stage === "CLOSED_ARCHIVE" && lead.sub_stage === "GHOSTED"
          && (!lead.archived_at || Date.now() - Date.parse(lead.archived_at) <= 30 * 24 * 60 * 60_000);
        const campaignBlocked = lead.email_check_status === "BLOCKED" || lead.sub_stage === "BOUNCED"
          || ACTIVE_CAMPAIGN_STAGES.has(lead.funnel_stage) || recentGhost;
        const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ");
        const label = [name, lead.company_name].filter(Boolean).join(" · ") || email;
        found.set(email, { email, label: `${label} (${email})`, campaignBlocked, stage: lead.funnel_stage });
      }
    }
  } catch { /* Graceful fallback when leads lookup is unavailable. */ }

  try {
    const res = await db().from("arc_sends")
      .select("recipient,subject")
      .ilike("recipient", `%${needle}%`)
      .order("created_at", { ascending: false })
      .limit(3);
    if (!res.error && Array.isArray(res.data)) {
      for (const row of res.data as { recipient: string; subject: string }[]) {
        const email = row.recipient?.trim().toLowerCase();
        if (email && !found.has(email)) found.set(email, { email, label: email, campaignBlocked: false });
      }
    }
  } catch { /* Ignore optional arc_sends lookup errors. */ }

  return Array.from(found.values()).slice(0, 3);
}
