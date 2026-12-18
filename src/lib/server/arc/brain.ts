import "server-only";
import type { ArcMemoryItem, ArcMemoryCategory } from "@/lib/arc";
import { db } from "../db";
import { ArcInputError } from "./model";

export const VALID_MEMORY_CATEGORIES: readonly ArcMemoryCategory[] = [
  "identity",
  "experience",
  "projects",
  "positioning",
  "guardrails",
  "note",
];

/**
 * Verified baseline Brain built from Suman Debnath's Nov 2026 résumé, full portfolio
 * (sumandebnath.houseofnamus.com), and OutreachOS job-seeker templates (`012_job_seeker_copy.sql`).
 * Contains zero personal phone numbers or private emails.
 */
export const ARC_BASELINE_BRAIN = `## IDENTITY & TARGET ROLES
- Suman Debnath — Senior Brand Marketing Manager, AI-Native Product Marketing Leader & AI Product Builder.
- Location: Pune & Kolkata, India (IST). Open to roles across India (relocation OK) and international remote.
- Positioning: 9+ years leading brand, digital, performance marketing & GTM operations + 2+ years independently building and shipping 28+ AI-native products (House of Namus).
- Target roles: AI/Tech Product Marketing Manager, Senior Brand Marketing Manager, AI Product Manager (no strict CS degree), Digital Marketing Lead / Head of Marketing, AI Marketing / Transformation Lead, and strong brand/growth/digital/partnerships/GTM roles in adjacent industries via verified transferable strengths.

## VERIFIED EXPERIENCE (USE EXACT APPROVED PHRASING)
1. Senior Brand Marketing Manager — Pune Institute of Business Management (PIBM), Pune (Mar 2019–Present):
   - Led a 21-person cross-functional team (digital marketing, graphic design, web dev); structured briefs and workflows that cut revision cycles and improved consistency.
   - Executed end-to-end marketing for 20+ program/project launches (briefs, landing pages, SEO, Google & Meta lead campaigns) — 99%+ on time and within budget.
   - Delivered substantial traffic growth via SEO restructuring, content architecture redesign, and UX overhaul across a large multi-site web ecosystem; compressed redesign/launch cycles from weeks to hours with AI workflows.
   - Managed annual vendor budgets across print, OOH, and digital production; built structured publishing pipelines across social and print media.
   - Built GenAI ad creative pipelines saving hours daily and custom image workflows cutting manual design editing from days to near-instant turnaround.
2. Branding & Digital Marketing Manager — CBS Ventures, Pune (Jan–Oct 2018):
   - Led integrated digital marketing (SEO, SEM, paid social, organic growth), website UX/CRO, brand identity development, and creative agency/vendor management.
3. Early organic growth (2014):
   - Early experience with a solo page with 82K+ followers in 2014. (NEVER mention any page/brand name.)
4. Earlier: Marketing Executive at Aamrit; MBA internships at Nivea, RamanByte Pvt Ltd, and Aamrit.

## VERIFIED AI PRODUCTS & STACK (28+ SHIPPED INDEPENDENTLY)
- MIGI (Live): 46-agent autonomous operator OS (dashboard, 2FA, Telegram bot, private RAG brain, 500+ automated evals, 40–50 jobs/day under $5).
- ROASmind (In Testing): AI-native performance marketing OS unifying Meta, Google & LinkedIn ads (Next.js, FastAPI, Supabase, LLMs).
- IMPRINT (Live): AI identity preservation engine measuring cognitive drift; Google Startup Buildathon India 2026 "Prototype Shipper" badge.
- LEGATUS (Live): AES-256 / RSA-2048 encrypted digital inheritance vault with nominee access workflows.
- PentaCMD-47M & Pentashell CLI (Live): 47M-parameter SLM trained from scratch on 299K pairs (~87% exact match).
- Qdex-1.5B: QLoRA fine-tune of Qwen2.5-Coder-1.5B (HumanEval 1.2% → 42.1%).
- Banking RM Copilot (Live): Regulated-domain AI copilot (12 modules, deterministic explainable scoring, 38 security tests, 3 OWASP/DPDP/RBI audits).
- OutreachOS (Live): Private Gmail outreach CRM (8-stage pipeline, AI reply triage, prechecks, Telegram alerts, portfolio telemetry).
- That One Crawler (Live): SEO + GEO/AEO + AI readiness audit tool (207 unit tests).
- More builds: CITE, Milo, Finn, Aegis Vault, D-PE.ai, Brief Killer, Repurpose AI, Slide Doctor, EMBER, Geek Collectibles, PixelVille: Next Dimension, AR Video Resume, 34+ technical/GTM write-ups.
- Skills & stack: Brand strategy, PMM/GTM, campaign architecture, Google/Meta Ads, SEO/SEM/GEO/AEO, GA4, Next.js, React, TypeScript, Supabase, FastAPI, n8n, LLM orchestration, RAG, evals.

## EDUCATION & CREDENTIALS
- Generative & Agentic AI — Saïd Business School, University of Oxford (2026)
- PGP in Strategic Digital Marketing — Great Lakes Institute of Management (2023)
- MBA in Marketing — PIBM (2016–2018); BA English (Hons) — West Bengal State University (2013–2016)
- Certs: Anthropic Claude & Claude Code (2026), Microsoft & LinkedIn AI Leadership (2026), Google Analytics & Digital Marketing.

## TRANSFERABLE POSITIONING & GUARDRAILS
- Consumer/Retail/Hospitality/FMCG/Local Brand roles: Lead with 9+ yrs brand & growth leadership, 20+ program/project launches (99%+ on time & budget), annual vendor budgets across print/OOH/digital, Google & Meta Ads ROI, 21-person cross-functional team, substantial traffic growth, and AI creative workflows.
- AI PMM / Tech PMM / AI PM roles: Pair 9+ yrs brand/growth/GTM leadership with shipping 28+ AI products solo (ROASmind, MIGI, IMPRINT, Banking RM Copilot, OutreachOS).
- Unrelated licensed/specialized fields (medicine, civil engineering, CA, law, hardware firmware): flag fit="no_match" and ask owner.
- Non-negotiables: Use only verified facts; never apologize for gaps; never name PIBM in opening sentence; never volunteer notice period (90 days) or CTC unless JD asks (set asksForCtc=true if JD requires CTC).`;

/** Deterministic guard catching forbidden phrases or figures before an email can leave Arc. */
export const BANNED_PHRASE_CHECKS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bwolambo\b/i, reason: "Never mention WOLAMBO; refer to it as early experience with a solo page with 82K+ followers in 2014." },
  { pattern: /(?:₹|rs\.?|inr)\s*(?:30|40)\s*[–—-]\s*(?:40|60)\s*(?:l|lakh|lakhs)\b/i, reason: "Never state rupee budget figures (₹30–40L / ₹40–60L); say 'vendor budgets' instead." },
  { pattern: /\b40\s*[–—-]\s*50\s*%/i, reason: "Never state '40–50%' traffic growth; say 'substantial traffic growth' instead." },
  { pattern: /\b20\+\s+gtm\s+launch(?:es)?\b/i, reason: "Never say '20+ GTM launches'; say '20+ program/project launches' instead." },
];

export function findBannedPhraseViolation(text: string): string | null {
  for (const check of BANNED_PHRASE_CHECKS) {
    if (check.pattern.test(text)) return check.reason;
  }
  return null;
}

function isMissingMemoryTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return ["42P01", "PGRST205"].includes(error.code ?? "") || /arc_memory/i.test(error.message ?? "");
}

export async function listMemories(): Promise<ArcMemoryItem[]> {
  try {
    const res = await db().from("arc_memory")
      .select("id,category,title,content,pinned,updated_at")
      .order("pinned", { ascending: false })
      .order("updated_at", { ascending: false })
      .limit(40);
    if (res.error) {
      if (isMissingMemoryTable(res.error)) return [];
      throw new Error(`list Arc memories: ${res.error.message}`);
    }
    return (res.data as { id: string; category: ArcMemoryCategory; title: string; content: string; pinned: boolean; updated_at: string }[])
      .map(row => ({
        id: row.id,
        category: row.category,
        title: row.title,
        content: row.content,
        pinned: row.pinned,
        updatedAt: row.updated_at,
      }));
  } catch {
    return [];
  }
}

export async function addMemory(input: { category?: ArcMemoryCategory; title: string; content: string }): Promise<ArcMemoryItem> {
  const category: ArcMemoryCategory = input.category && VALID_MEMORY_CATEGORIES.includes(input.category) ? input.category : "note";
  const title = input.title.trim().slice(0, 120) || "Owner note";
  const content = input.content.trim().slice(0, 2000);
  if (!content) throw new ArcInputError("Enter a memory note to save.");
  const res = await db().from("arc_memory")
    .insert({ category, title, content, pinned: true })
    .select("id,category,title,content,pinned,updated_at")
    .single();
  if (res.error) {
    if (isMissingMemoryTable(res.error)) {
      throw new ArcInputError("Apply migration 019 in Supabase to save custom Arc memories.");
    }
    throw new Error(`save Arc memory: ${res.error.message}`);
  }
  const row = res.data as { id: string; category: ArcMemoryCategory; title: string; content: string; pinned: boolean; updated_at: string };
  return { id: row.id, category: row.category, title: row.title, content: row.content, pinned: row.pinned, updatedAt: row.updated_at };
}

export async function deleteMemory(id: string): Promise<void> {
  const res = await db().from("arc_memory").delete().eq("id", id);
  if (res.error) {
    if (isMissingMemoryTable(res.error)) throw new ArcInputError("Apply migration 019 in Supabase to manage Arc memories.");
    throw new Error(`delete Arc memory: ${res.error.message}`);
  }
}

export async function buildArcBrain(envProfile?: string): Promise<string> {
  const memories = await listMemories();
  const blocks: string[] = [ARC_BASELINE_BRAIN];
  if (envProfile?.trim()) {
    blocks.push(`## ADDITIONAL ENVIRONMENT PROFILE\n${envProfile.trim()}`);
  }
  if (memories.length) {
    const formatted = memories.map(m => `- [${m.category}] ${m.title}: ${m.content}`).join("\n");
    blocks.push(`## OWNER CUSTOM MEMORIES (HIGHEST PRIORITY — ALWAYS RESPECT)\n${formatted}`);
  }
  return blocks.join("\n\n").slice(0, 11_000);
}
