import "server-only";
import type { Lead, SystemSettings } from "@/lib/types";
import { db } from "../db";
import { leadQuery } from "../lead-query";
import { buildArcBrain } from "./brain";
import { arcConfig } from "./config";

const ACTIVE_CAMPAIGN_STAGES = new Set(["LEAD_QUEUED", "OUTREACH_ACTIVE", "WARM_ENGAGED"]);

export type OwnerContext = {
  brain: string;
  approvedLinks: string[];
  portfolioOrigin: string | null;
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

export function isApprovedArcUrl(url: string, approvedLinks: string[], portfolioOrigin: string | null): boolean {
  const clean = url.replace(/[.,;:!?)]+$/, "");
  if (approvedLinks.some(link => clean.toLowerCase().startsWith(link.replace(/\/$/, "").toLowerCase()))) return true;
  if (portfolioOrigin) {
    try {
      return new URL(clean).origin.toLowerCase() === portfolioOrigin.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

export async function loadOwnerContext(settings: SystemSettings): Promise<OwnerContext> {
  const approvedLinks = approvedLinksFrom(settings);
  let portfolioOrigin: string | null = null;
  if (settings.portfolio_base_url && /^https:\/\//i.test(settings.portfolio_base_url)) {
    try { portfolioOrigin = new URL(settings.portfolio_base_url).origin; } catch { portfolioOrigin = null; }
  }
  const brain = await buildArcBrain(arcConfig.profile());
  return { brain, approvedLinks, portfolioOrigin };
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
