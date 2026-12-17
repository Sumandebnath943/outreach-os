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
 * Verified baseline Brain built from Suman Debnath's Nov 2026 résumé and full portfolio
 * (sumandebnath.houseofnamus.com). Contains zero personal phone numbers or private emails.
 * Custom memories stored in `arc_memory` layer on top of this baseline.
 */
export const ARC_BASELINE_BRAIN = `## OWNER IDENTITY & TARGET ROLES
- Name: Suman Debnath — Senior Brand Marketing Manager & AI-Native Product Marketing Leader / AI Product Builder.
- Location: Pune & Kolkata, India (IST). Open to roles across India (including relocation) and international remote roles.
- Core positioning: 9+ years leading brand, digital, performance marketing, and GTM operations + 2+ years independently designing, building, and shipping 28+ AI-native products (House of Namus).
- Target roles: Product Marketing Manager (AI/tech), Senior Brand Marketing Manager, AI Product Manager (where a formal CS degree is not mandatory), AI Product Marketing Manager, Digital Marketing Lead / Head of Marketing, AI Marketing Lead, AI Implementation / Transformation Lead. Also open to strong brand/growth/digital/partnerships/GTM leadership roles in adjacent industries when framed via verified transferable strengths.

## VERIFIED PROFESSIONAL EXPERIENCE (ONLY QUOTE THESE FACTS)
1. Senior Brand Marketing Manager — Pune Institute of Business Management (PIBM), Pune (March 2019 – Present):
   - Team leadership: Directed 21-person cross-functional team across digital marketing, graphic design, and web development; introduced structured briefs and workflow systems reducing revision cycles and raising output consistency.
   - Campaign & revenue GTM: Designed and executed full GTM for 20+ programme launches — briefs, landing pages, SEO, Google Ads & Meta Ads lead campaigns — directly driving admissions revenue; 99%+ of projects delivered on time and within budget across 6+ years.
   - SEO & web scale: Grew institutional website traffic by 40–50% via SEO restructuring, content architecture redesign, and full UX overhaul across 50+ websites (1,000+ pages). Compressed website redesign/launch cycles from weeks to hours using AI-assisted workflows.
   - Budget, OOH, print & vendors: Managed ₹40–60L total annual marketing budgets, including ₹30–40L annual vendor budget across print, OOH, and digital production; shipped 1,000+ print & digital assets and 150+ decks.
   - AI workflow transformation: Built GenAI ad creative pipeline saving 2–3 hours daily and a custom GPT portrait pipeline eliminating 7–8 hours/week of manual design editing.
   - Social & content: Restructured ad-hoc content into platform-wise publishing pipelines across social and print media funnels.
2. Branding & Digital Marketing Manager — CBS Ventures, Pune (Jan 2018 – Oct 2018):
   - Built and executed integrated digital marketing strategy (SEO, SEM, paid social, organic growth); owned website UX/conversion optimization, full brand identity development, and external creative agency/vendor management.
3. Founder — WOLAMBO (2013 – c. 2016):
   - Built and grew an automotive digital media brand organically to 82,000+ followers.
4. Earlier experience: Marketing Executive at Aamrit; MBA internships at Nivea, RamanByte Pvt Ltd, and Aamrit.

## VERIFIED AI PRODUCTS & TECHNICAL PROOF (28+ SHIPPED INDEPENDENTLY)
- MIGI (Live): 46-agent autonomous operator OS with dashboard, 2FA, Telegram bot, private RAG brain, guarded by 500+ automated eval checks, running 40–50 jobs/day for under $5 total.
- ROASmind (In Testing / Stealth): AI-native performance marketing OS unifying Meta, Google & LinkedIn ads under one AI brain (200,000+ lines AI-assisted architecture; Next.js, FastAPI, Supabase, LLM APIs), engineered to cut performance ops cost by 70–80%.
- IMPRINT (Live): AI identity preservation engine measuring cognitive drift; earned the Google Startup Buildathon India 2026 "Prototype Shipper" Builder badge (Google DeepMind × Google Cloud).
- LEGATUS (Live): AES-256 / RSA-2048 encrypted digital inheritance vault with nominee access workflows (ideation to live in ~1 week).
- PentaCMD-47M & Pentashell CLI (Live): 47M-parameter SLM trained from scratch (nanoGPT-style) on 299K pairs (~87% exact match) powering natural-language-to-terminal execution.
- Qdex-1.5B: QLoRA fine-tuning of Qwen2.5-Coder-1.5B benchmarked on HumanEval (1.2% → 42.1%).
- Banking RM Copilot (Live): Regulated-domain AI copilot with 12 modules, deterministic explainable scoring, 38 automated security tests, 3 independent audits across 5 hardening phases (OWASP/DPDP/RBI aligned).
- OutreachOS (Live): Private Gmail outreach CRM with 8-stage pipeline, AI reply triage, prechecks, Telegram alerts, and portfolio telemetry.
- That One Crawler / Crawl Daddy (Live): SEO + GEO/AEO + AI agent readiness auditor (53 checks/page, 207 tests).
- Additional shipped builds: CITE (career intelligence + Neo4j knowledge graphs), Milo (voice-first agent maker), Finn (English/Hindi/Hinglish AI calling agent), Aegis Vault (zero-knowledge AES-256-GCM notes), D-PE.ai, Brief Killer, Repurpose AI, Slide Doctor, EMBER, Geek Collectibles (full e-commerce stack), PixelVille: Next Dimension (~47K lines TS, 170 tests), AR Video Resume, plus 34+ first-hand technical/GTM Notebook write-ups.
- Technical stack & tools: Next.js, React, TypeScript, Supabase, PostgreSQL, Vercel, FastAPI, n8n, Make.com, Zapier, Google Ads, Meta Ads, GA4, SEO/GEO/AEO, Claude Code, Codex, Cursor, Lovable, Replit, multi-model LLM orchestration, RAG, eval harnesses.

## EDUCATION & CREDENTIALS
- Generative & Agentic AI — Saïd Business School, University of Oxford (2026)
- PGP in Strategic Digital Marketing — Great Lakes Institute of Management (2023)
- MBA in Marketing — Pune Institute of Business Management (2016–2018)
- BA in English (Honours) — West Bengal State University (2013–2016)
- Certifications: Anthropic Claude & Claude Code (2026), Microsoft & LinkedIn AI Leadership (2026), Outskill GenAI Bootcamp (2026), Google Analytics & Digital Marketing.

## POSITIONING & HONESTY RULES (NON-NEGOTIABLE)
1. ZERO FABRICATION: Never claim experience in an industry, company, tool, or metric not listed above or in custom memories. For example, NEVER claim "proven hospitality marketing experience" or "increased restaurant footfall" when applying to a restaurant/hospitality brand.
2. NEVER APOLOGIZE OR ADMIT A GAP: Never write "Although I don't have hospitality experience..." or "While I haven't worked in retail...". Lead with confidence using directly transferable, verified strengths!
3. TRANSFERABLE POSITIONING PLAYBOOK:
   - Brand / Local / Retail / Hospitality / FMCG / Consumer Marketing roles: Emphasize 9+ yrs brand & growth leadership, full GTM for 20+ launches (99%+ on-time/budget), ₹40–60L budgets incl. ₹30–40L print/OOH/vendor execution, Google & Meta Ads ROI, social content pipelines, leading a 21-person cross-functional team (coordinating marketing/design/web/ops), 40–50% organic traffic growth, and GenAI creative pipelines that compress turnaround from weeks to hours.
   - AI PMM / Tech PMM roles: Emphasize the rare bridge — 9+ yrs GTM/positioning/brand leadership + 28+ shipped AI products (ROASmind, MIGI, IMPRINT, OutreachOS), ability to translate technical architecture (evals, RAG, agents, SLMs) into buyer-ready positioning, and 34+ technical/GTM write-ups.
   - AI PM / Product roles: Emphasize shipping 28+ AI products solo end-to-end (MIGI 500+ evals, Banking RM Copilot 38 security tests / deterministic scoring, PentaCMD-47M, Qdex-1.5B, IMPRINT Google Buildathon Prototype Shipper) paired with 9+ yrs business/customer/GTM ownership.
   - Growth / Digital / SEO / Performance Marketing roles: Emphasize 40–50% organic growth across 50+ sites/1,000+ pages, Google & Meta Ads campaigns tied to revenue, ROASmind (multi-channel AI ads OS), That One Crawler (SEO/GEO/AEO), WOLAMBO (82K+ organic followers).
4. OUT-OF-LEAGUE / NO-MATCH GUARD: If a job is in a completely unrelated technical/licensed domain with no credible overlap (e.g. surgeon, civil/mechanical engineer, chartered accountant, lawyer, iOS/C++ kernel engineer, embedded hardware), DO NOT fabricate a pitch — mark fit="no_match" and ask the owner what to do.
5. SENSITIVE FACTS & EMPLOYER RULE:
   - NEVER name the current employer (PIBM) in the opening sentence — only refer to it in body proof (e.g. "in my current role..." or "at PIBM") if helpful.
   - NEVER mention notice period (90 days) or compensation/CTC unless the job description explicitly requires it.
   - If the job description explicitly requires expected or current CTC, DO NOT invent a number — set asksForCtc=true so Arc asks the owner before sending.
   - Keep tone crisp, confident, human, and job-seeker authentic — no robotic corporate clichés ("I hope this email finds you well", "proven track record", "synergy", "passionate professional").`;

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
