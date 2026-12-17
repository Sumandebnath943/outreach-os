import "server-only";
import { LEAD_ID_PARAM, utmSlug } from "@/lib/render";
import type { SystemSettings } from "@/lib/types";

export type ArcUtmContext = {
  leadId?: string;
  company?: string;
  recipientName?: string;
  recipientEmail: string;
  purpose: "application" | "outreach" | "casual";
};

export type ArcRenderedEmail = {
  /** Plain-text body + signature (sent as text/plain MIME). */
  text: string;
  /** Styled HTML body + editorial signature (sent as text/html MIME). */
  html: string;
  /** Clean Markdown-link body (for Web Chat & Telegram hyperlink rendering). */
  richBody: string;
};

type TaggedLinks = {
  portfolio?: string;
  resume?: string;
  linkedin?: string;
  portfolioBase?: string;
};

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function isHttps(url: string | null | undefined): url is string {
  return Boolean(url && /^https:\/\//i.test(url.trim()));
}

function stripTrailingPunct(url: string): { clean: string; trailing: string } {
  const m = url.match(/([.,;:!?)]+)$/);
  return m ? { clean: url.slice(0, -m[1].length), trailing: m[1] } : { clean: url, trailing: "" };
}

/**
 * Tags a portfolio / résumé URL with OutreachOS UTM parameters + readable `ref` label
 * (`<company>.<person>.arc-apply` or `arc-outreach`), matching `src/lib/render.ts` so the
 * owner's portfolio visitor beacon identifies the exact company and recipient.
 */
export function tagArcUrl(baseUrl: string, ctx: ArcUtmContext): string {
  const domainPart = ctx.recipientEmail.split("@")[1]?.split(".")[0] || "";
  const localPart = ctx.recipientEmail.split("@")[0] || "";
  const company = utmSlug(ctx.company) || utmSlug(domainPart) || "direct";
  const person = utmSlug(ctx.recipientName) || utmSlug(localPart) || "team";
  const content = ctx.purpose === "application" ? "arc-apply" : ctx.purpose === "outreach" ? "arc-outreach" : "arc-note";
  const ref = `${company}.${person}.${content}`;
  try {
    const u = new URL(baseUrl);
    if (ctx.leadId) u.searchParams.set(LEAD_ID_PARAM, ctx.leadId);
    u.searchParams.set("ref", ref);
    u.searchParams.set("utm_source", "outreachos");
    u.searchParams.set("utm_medium", "email");
    u.searchParams.set("utm_campaign", company);
    u.searchParams.set("utm_term", person);
    u.searchParams.set("utm_content", content);
    return u.toString();
  } catch {
    return baseUrl;
  }
}

export function buildArcTaggedLinks(settings: SystemSettings, ctx: ArcUtmContext): TaggedLinks {
  const portfolioBase = isHttps(settings.portfolio_base_url) ? settings.portfolio_base_url.trim().replace(/\/$/, "") : undefined;
  const resumeBase = isHttps(settings.resume_url) ? settings.resume_url.trim() : undefined;
  const linkedin = isHttps(settings.linkedin_url) ? settings.linkedin_url.trim() : undefined;
  return {
    portfolioBase,
    portfolio: portfolioBase ? tagArcUrl(portfolioBase, ctx) : undefined,
    resume: resumeBase ? tagArcUrl(resumeBase, ctx) : undefined,
    linkedin,
  };
}

function isSameOriginPortfolio(url: string, portfolioBase?: string): boolean {
  if (!portfolioBase) return false;
  try {
    return new URL(url).origin.toLowerCase() === new URL(portfolioBase).origin.toLowerCase();
  } catch {
    return false;
  }
}

function stripDuplicateTrailingSignOff(body: string, senderName: string): string {
  const trimmed = body.trim();
  const escaped = senderName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return trimmed;
  return trimmed
    .replace(
      new RegExp(`(?:\\n\\s*)+(?:(?:best(?:\\s+regards)?|regards|thanks|thank you|cheers|warm regards|sincerely),?\\s*\\n+)?${escaped}\\s*$`, "i"),
      match => {
        const signOff = match.match(/(best(?:\s+regards)?|regards|thanks|thank you|cheers|warm regards|sincerely),?/i)?.[0];
        return signOff ? `\n\n${signOff}` : "";
      },
    )
    .trim();
}

/**
 * Normalizes any OutreachOS link tokens (`{{tracked_portfolio_url|Label}}`), Markdown links
 * (`[Label](url)`), or stray bare approved URLs into `[Label](taggedUrl)` so every link is
 * cleanly hyperlinked with OutreachOS UTM tags.
 */
function normalizeLinksToMarkdown(rawBody: string, settings: SystemSettings, links: TaggedLinks, ctx: ArcUtmContext): string {
  // 1. Expand OOS link tokens {{tracked_*_url|Optional Label}}
  let text = rawBody.replace(/\{\{\s*(tracked_portfolio_url|tracked_resume_url|tracked_linkedin_url)\s*(?:\|([^{}|]*))?\}\}/gi, (_m, key: string, label?: string) => {
    const k = key.toLowerCase();
    if (k === "tracked_portfolio_url" && links.portfolio) return `[${label?.trim() || "my portfolio"}](${links.portfolio})`;
    if (k === "tracked_resume_url" && links.resume) return `[${label?.trim() || "my résumé"}](${links.resume})`;
    if (k === "tracked_linkedin_url" && links.linkedin) return `[${label?.trim() || "LinkedIn"}](${links.linkedin})`;
    return label?.trim() || "";
  });

  // 2. Tag any Markdown links pointing at the portfolio/résumé/LinkedIn
  text = text.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/gi, (full, label: string, url: string) => {
    const clean = url.trim();
    if (links.resume && clean.replace(/\/$/, "").toLowerCase() === (settings.resume_url || "").trim().replace(/\/$/, "").toLowerCase()) {
      return `[${label.trim()}](${links.resume})`;
    }
    if (isSameOriginPortfolio(clean, links.portfolioBase)) {
      return `[${label.trim()}](${tagArcUrl(clean, ctx)})`;
    }
    if (links.linkedin && clean.toLowerCase().startsWith(links.linkedin.toLowerCase())) {
      return `[${label.trim()}](${links.linkedin})`;
    }
    return full;
  });

  // 3. Convert any remaining bare approved URLs (outside Markdown `](url)`) into clean hyperlinked text
  text = text.replace(/(?<!\]\()https?:\/\/[^\s<>\])]+/gi, rawUrl => {
    const { clean, trailing } = stripTrailingPunct(rawUrl);
    const lower = clean.replace(/\/$/, "").toLowerCase();
    const resumeLower = (settings.resume_url || "").trim().replace(/\/$/, "").toLowerCase();
    const portfolioLower = (settings.portfolio_base_url || "").trim().replace(/\/$/, "").toLowerCase();
    const linkedinLower = (settings.linkedin_url || "").trim().replace(/\/$/, "").toLowerCase();
    if (resumeLower && lower === resumeLower && links.resume) return `[my résumé](${links.resume})${trailing}`;
    if (portfolioLower && lower === portfolioLower && links.portfolio) return `[my portfolio](${links.portfolio})${trailing}`;
    if (isSameOriginPortfolio(clean, links.portfolioBase)) {
      const slug = clean.split("/").filter(Boolean).at(-1)?.replace(/-/g, " ") || "my portfolio";
      return `[${slug}](${tagArcUrl(clean, ctx)})${trailing}`;
    }
    if (linkedinLower && lower.startsWith(linkedinLower) && links.linkedin) return `[LinkedIn](${links.linkedin})${trailing}`;
    return rawUrl;
  });

  return text;
}

function signatureParts(settings: SystemSettings, links: TaggedLinks) {
  const name = settings.sender_name?.trim() || "Suman Debnath";
  const rawSig = (settings.email_signature || "").replace(/\r\n/g, "\n").trim();
  const lines = rawSig.split("\n").map(l => l.trim()).filter(Boolean);
  const headline = lines[1] && !/\{\{/.test(lines[1])
    ? lines[1]
    : "Senior Brand Marketing Manager & AI-Native Product Marketing Leader";
  const credsRaw = lines[2] && !/\{\{/.test(lines[2])
    ? lines[2]
    : "Marketer who builds with AI · 9+ yrs brand & growth · 28+ AI products shipped solo";
  // Keep product count fresh (28+ AI products per portfolio).
  const credentials = credsRaw.replace(/\b21\+\s+AI\s+products\b/i, "28+ AI products");
  const locationLine = lines.find(l => /pune|india|ist/i.test(l))?.split("·")[0]?.trim() || "Pune, India (IST)";

  const linkItems: { label: string; href: string }[] = [];
  if (links.portfolio) linkItems.push({ label: "Portfolio", href: links.portfolio });
  if (links.resume) linkItems.push({ label: "Résumé", href: links.resume });
  if (links.linkedin) linkItems.push({ label: "LinkedIn", href: links.linkedin });

  return { name, headline, credentials, locationLine, linkItems };
}

function renderEditorialSignatureHtml(settings: SystemSettings, links: TaggedLinks, full: boolean): string {
  const { name, headline, credentials, locationLine, linkItems } = signatureParts(settings, links);
  if (!full) {
    return `<p style="margin:16px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;color:#202124">${esc(name)}</p>`;
  }
  const linksHtml = linkItems
    .map(item => `<a href="${esc(item.href)}" style="color:#1a56db;text-decoration:none;font-weight:500" target="_blank">${esc(item.label)}</a>`)
    .join(" &middot; ");

  return [
    `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin-top:20px;border-collapse:collapse;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif">`,
    `<tr>`,
    `<td style="border-left:3px solid #334155;padding:2px 0 2px 14px">`,
    `<div style="font-size:15px;font-weight:700;color:#111827;line-height:1.35">${esc(name)}</div>`,
    `<div style="font-size:13px;font-weight:500;color:#374151;line-height:1.4;margin-top:2px">${esc(headline)}</div>`,
    `<div style="font-size:12px;color:#6b7280;line-height:1.45;margin-top:3px">${esc(credentials)}</div>`,
    `<div style="font-size:12px;color:#6b7280;line-height:1.45;margin-top:6px">${esc(locationLine)}${linksHtml ? ` &middot; ${linksHtml}` : ""}</div>`,
    `</td>`,
    `</tr>`,
    `</table>`,
  ].join("");
}

function renderSignaturePlain(settings: SystemSettings, links: TaggedLinks, full: boolean): string {
  const { name, headline, credentials, locationLine, linkItems } = signatureParts(settings, links);
  if (!full) return name;
  const linkStr = linkItems.map(item => `${item.label} (${item.href})`).join(" · ");
  return [name, headline, credentials, [locationLine, linkStr].filter(Boolean).join(" · ")].join("\n");
}

function renderSignatureRich(settings: SystemSettings, links: TaggedLinks, full: boolean): string {
  const { name, headline, credentials, locationLine, linkItems } = signatureParts(settings, links);
  if (!full) return name;
  const linkStr = linkItems.map(item => `[${item.label}](${item.href})`).join(" · ");
  return [name, headline, credentials, [locationLine, linkStr].filter(Boolean).join(" · ")].join("\n");
}

function markdownLineToHtml(line: string): string {
  const parts: string[] = [];
  const re = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/gi;
  let last = 0;
  for (const match of line.matchAll(re)) {
    const idx = match.index ?? 0;
    if (idx > last) parts.push(esc(line.slice(last, idx)));
    parts.push(`<a href="${esc(match[2])}" style="color:#1a56db;text-decoration:underline" target="_blank">${esc(match[1])}</a>`);
    last = idx + match[0].length;
  }
  if (last < line.length) parts.push(esc(line.slice(last)));
  return parts.join("");
}

function markdownToPlain(md: string): string {
  return md.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/gi, "$1 ($2)");
}

function markdownBodyToHtml(md: string): string {
  const BULLET_RE = /^\s*(?:[-•*])\s+/;
  const blocks = md.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  const out: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    let para: string[] = [];
    let list: string[] = [];
    const flushPara = () => {
      if (para.length) out.push(`<p style="margin:0 0 14px">${para.join("<br>")}</p>`);
      para = [];
    };
    const flushList = () => {
      if (list.length) {
        out.push(`<ul style="margin:0 0 14px;padding-left:20px">${list.map(li => `<li style="margin:0 0 6px">${li}</li>`).join("")}</ul>`);
      }
      list = [];
    };
    for (const raw of lines) {
      if (BULLET_RE.test(raw)) {
        flushPara();
        list.push(markdownLineToHtml(raw.replace(BULLET_RE, "")));
      } else {
        flushList();
        para.push(markdownLineToHtml(raw));
      }
    }
    flushPara();
    flushList();
  }
  return out.join("");
}

export function renderArcEmail(
  rawBody: string,
  settings: SystemSettings,
  ctx: ArcUtmContext,
  useFullSignature: boolean,
): ArcRenderedEmail {
  const links = buildArcTaggedLinks(settings, ctx);
  const cleaned = stripDuplicateTrailingSignOff(rawBody, settings.sender_name || "Suman Debnath");
  const mdBody = normalizeLinksToMarkdown(cleaned, settings, links, ctx);

  const plainBody = markdownToPlain(mdBody);
  const plainSig = renderSignaturePlain(settings, links, useFullSignature);
  const text = `${plainBody}\n\n${plainSig}`;

  const richSig = renderSignatureRich(settings, links, useFullSignature);
  const richBody = `${mdBody}\n\n${richSig}`;

  const htmlBody = markdownBodyToHtml(mdBody);
  const htmlSig = renderEditorialSignatureHtml(settings, links, useFullSignature);
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#202124">${htmlBody}${htmlSig}</div>`;

  return { text, html, richBody };
}

/** Converts Arc's Markdown-link text into safe Telegram HTML (`<a>` anchors only, everything else escaped). */
export function richTextToTelegramHtml(rich: string): string {
  const parts: string[] = [];
  const re = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/gi;
  let last = 0;
  for (const match of rich.matchAll(re)) {
    const idx = match.index ?? 0;
    if (idx > last) parts.push(esc(rich.slice(last, idx)));
    parts.push(`<a href="${esc(match[2])}">${esc(match[1])}</a>`);
    last = idx + match[0].length;
  }
  if (last < rich.length) parts.push(esc(rich.slice(last)));
  return parts.join("");
}
