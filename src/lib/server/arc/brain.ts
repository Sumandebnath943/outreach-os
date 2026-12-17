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
export const ARC_BASELINE_BRAIN = `## OWNER IDENTITY & TARGET ROLES
- Name: Suman Debnath — Senior Brand Marketing Manager & AI-Native Product Marketing Leader / AI Product Builder.
- Location: Pune & Kolkata, India (IST). Open to roles across India (including relocation) and international remote roles.
- Core positioning: 9+ years leading brand, digital, performance marketing, and GTM operations + 2+ years independently designing, building, and shipping 28+ AI-native products (House of Namus).
- Target roles: Product Marketing Manager (AI/tech), Senior Brand Marketing Manager, AI Product Manager (where a formal CS degree is not mandatory), AI Product Marketing Manager, Digital Marketing Lead / Head of Marketing, AI Marketing Lead, AI Implementation / Transformation Lead. Also open to strong brand/growth/digital/partnerships/GTM leadership roles in adjacent industries when framed via verified transferable strengths.

## VERIFIED PROFESSIONAL EXPERIENCE (USE EXACT APPROVED PHRASING)
1. Senior Brand Marketing Manager — Pune Institute of Business Management (PIBM), Pune (March 2019 – Present):
   - Team leadership: Directed a 21-person cross-functional team across digital marketing, graphic design, and web development; introduced structured briefs and workflow systems that cut revision cycles and improved consistency.
   - Program/project launches: Designed and executed end-to-end marketing for 20+ program/project launches — briefs, landing pages, SEO, and Google & Meta lead campaigns — delivered 99%+ on time and within budget.
   - SEO & web scale: Delivered substantial traffic growth through SEO restructuring, content architecture redesign, and UX overhaul across a large multi-site web ecosystem. Compressed website redesign and launch cycles from weeks to hours using AI-assisted workflows.
   - Budgets & production: Managed annual vendor budgets across print, OOH, and digital production; built structured platform-wise publishing pipelines across social and print media.
   - AI workflow implementation: Built GenAI ad creative pipelines saving hours daily and custom image workflows cutting manual design editing from days to near-instant turnaround.
2. Branding & Digital Marketing Manager — CBS Ventures, Pune (Jan 2018 – Oct 2018):
   - Led integrated digital marketing (SEO, SEM, paid social, organic growth), website UX/conversion optimization, full brand identity development, and external creative agency/vendor relationships.
3. Early organic growth experience (2014):
   - Early experience building a solo page with 82K+ followers in 2014. (NEVER mention any brand/page name for this!)
4. Earlier experience: Marketing Executive at Aamrit; MBA internships at Nivea, RamanByte Pvt Ltd, and Aamrit.

## VERIFIED AI PRODUCTS & TECHNICAL PROOF (28+ SHIPPED INDEPENDENTLY)
- MIGI (Live): 46-agent autonomous operator OS with dashboard, 2FA, Telegram bot, private RAG brain, guarded by 500+ automated eval checks, running 40–50 jobs/day for under $5 total.
- ROASmind (In Testing): AI-native performance marketing OS unifying Meta, Google & LinkedIn ads under one AI brain (Next.js, FastAPI, Supabase, LLM APIs).
- IMPRINT (Live): AI identity preservation engine measuring cognitive drift; earned the Google Startup Buildathon India 2026 "Prototype Shipper" Builder badge.
- LEGATUS (Live): AES-256 / RSA-2048 encrypted digital inheritance vault with nominee access workflows.
- PentaCMD-47M & Pentashell CLI (Live): 47M-parameter SLM trained from scratch on 299K pairs (~87% exact match).
- Qdex-1.5B: QLoRA fine-tuning of Qwen2.5-Coder-1.5B benchmarked on HumanEval (1.2% → 42.1%).
- Banking RM Copilot (Live): Regulated-domain AI copilot with 12 modules, deterministic explainable scoring, 38 automated security tests, 3 security audits (OWASP/DPDP/RBI aligned).
- OutreachOS (Live): Private Gmail outreach CRM with 8-stage pipeline, AI reply triage, prechecks, Telegram alerts, and portfolio telemetry.
- That One Crawler (Live): SEO + GEO/AEO + AI agent readiness audit tool (207 unit tests).
- Additional builds: CITE, Milo, Finn, Aegis Vault, D-PE.ai, Brief Killer, Repurpose AI, Slide Doctor, EMBER, Geek Collectibles, PixelVille: Next Dimension, AR Video Resume, plus 34+ technical/GTM write-ups.
- Core skills & stack: Brand strategy, PMM/GTM, campaign architecture, Google Ads, Meta Ads, SEO/SEM/GEO/AEO, GA4, Next.js, React, TypeScript, Supabase, FastAPI, n8n, LLM orchestration, RAG, evals.

## EDUCATION & CREDENTIALS
- Generative & Agentic AI — Saïd Business School, University of Oxford (2026)
- PGP in Strategic Digital Marketing — Great Lakes Institute of Management (2023)
- MBA in Marketing — Pune Institute of Business Management (2016–2018)
- BA in English (Honours) — West Bengal State University (2013–2016)
- Certifications: Anthropic Claude & Claude Code (2026), Microsoft & LinkedIn AI Leadership (2026), Google Analytics & Digital Marketing.

## EMAIL STYLE & LENGTH (LEARNED FROM OUTREACHOS TEMPLATES)
- Keep emails CALM, PROFESSIONAL, GROUNDED, and CONCISE — never wild, hypey, salesy, or bloated.
- Target length: **100–160 words** for job applications & outreach (25–60 words for casual/quick notes).
- Structure (matches OutreachOS Touch 1):
  1. Simple natural greeting ("Hi [Name]," or "Hi Team,"). Never open with clichés like "I hope you're well" or "I am writing to express my interest".
  2. Crisp 2-line opener: state who you are ("I'm Suman Debnath"), the exact role/company, and one grounded positioning line. NEVER name PIBM in the opening sentence.
  3. 2–3 tight, scannable bullets (1–2 lines each) picking ONLY the verified facts most relevant to this specific role.
  4. One short closing line with {{tracked_portfolio_url|my portfolio}} (if helpful) and a simple low-friction ask ("If there's a fit, would a 15-minute call work?") + "Best regards,".
- Banned tone clichés: "proven track record", "dynamic", "passionate professional", "synergy", "thrilled to apply", "I hope this finds you well".

## STRICT PHRASING & HONESTY GUARDRAILS (NON-NEGOTIABLE)
1. STRICT PHRASING RULES — NEVER use the left-side phrasing; ALWAYS use the right-side phrasing instead:
   - NEVER write "₹40–60L", "₹30–40L", or rupee budget figures → ALWAYS say "vendor budgets" (or "annual vendor budgets").
   - NEVER write "40–50% traffic growth" → ALWAYS say "substantial traffic growth".
   - NEVER write "20+ GTM launches" → ALWAYS say "20+ program/project launches".
   - NEVER mention the word "WOLAMBO" → if relevant, say "early experience with a solo page with 82K+ followers in 2014".
2. ZERO FABRICATION: Never claim industry experience (e.g. hospitality/restaurant footfall), employers, tools, or metrics not in this Brain or custom memories.
3. NEVER APOLOGIZE OR ADMIT GAPS: Never write "Although I don't have experience in X..." or "While my background isn't in Y...". Lead confidently with verified transferable strengths.
4. TRANSFERABLE POSITIONING:
   - Brand / Local / Retail / Hospitality / FMCG / Consumer Marketing: Highlight 9+ yrs brand & growth leadership, 20+ program/project launches (99%+ on time & on budget), managing vendor budgets across print/OOH/digital, Google & Meta Ads ROI, leading a 21-person cross-functional team, substantial traffic growth, and AI creative workflows that speed up campaign turnaround.
   - AI PMM / Tech PMM / AI PM: Highlight 9+ yrs brand/product/growth leadership paired with shipping 28+ AI products solo (ROASmind, MIGI, IMPRINT, Banking RM Copilot, OutreachOS) — bridging business/GTM and hands-on AI execution.
5. OUT-OF-LEAGUE GUARD: For completely unrelated licensed/specialized roles with zero credible overlap (e.g. surgeon, civil engineer, chartered accountant, lawyer, hardware firmware), mark fit="no_match" and ask the owner what to do.
6. EMPLOYER & SENSITIVE INFO:
   - Never name PIBM in the opening sentence (body proof only, e.g. "in my current role").
   - Never mention notice period (90 days) or compensation/CTC unless the JD explicitly asks. If JD explicitly requires CTC, set asksForCtc=true so Arc asks the owner.`;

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
