import "server-only";
import type { ArcChannel, ArcDraft, ArcReply, ArcSendMode, ArcTurn } from "@/lib/arc";
import { getSettings } from "../db";
import { addMemory, findBannedPhraseViolation, listMemories } from "./brain";
import { findOosRecipients, isApprovedArcUrl, loadOwnerContext, type OwnerContext } from "./context";
import { addresses, dispatch, EMAIL } from "./delivery";
import { renderArcEmail, type ArcUtmContext } from "./email-format";
import { arcImage, defaultResume, saveResume, type ArcFile, type Resume } from "./files";
import { loadArcFollowUpLead, resolveArcLeadTarget } from "./funnel";
import { arcLookup } from "./lookup";
import { replySubject } from "../mime";
import { arcJson, ArcInputError, modelText } from "./model";
import { clearChannelTurns, finishTurn, getSendMode, history, latestPending, peekTurn, peekTurnRow, resolveTurn, setSendMode, startTurn, updatePendingTurn, updateTurnMessage } from "./store";

type Action = "send" | "draft" | "inspect";
type Draft = ArcDraft;
type Context = {
  action: Action;
  request: string;
  source: string;
  recipients: string[];
  recipientHint?: string;
  company?: string;
  recipientName?: string;
  roleTitle?: string;
  leadId?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  application: boolean;
  resume: Resume | null;
  requiresResume: boolean;
  subject: string;
  forceExploratory?: boolean;
};
type Choice = {
  label: string;
  action?: Action | "discard" | "set_mode" | "arc_followup";
  recipient?: string;
  leadId?: string;
  skipResume?: boolean;
  allowRecent?: boolean;
  skipReview?: boolean;
  forceExploratory?: boolean;
  mode?: ArcSendMode;
};
type PendingKind = "draft" | "choices" | "recipient" | "resume" | "detail" | "confirm_recent";
type Pending = {
  kind?: PendingKind;
  context: Context;
  choices?: Choice[];
  draft?: Draft;
  allowRecent?: boolean;
};
type ArcInput = {
  channel: ArcChannel;
  requestKey: string;
  message: string;
  sessionId?: string | null;
  spoken?: boolean;
  choice?: { id: string; index: number };
  attachmentName?: string;
  replyToText?: string;
  file?: () => Promise<ArcFile>;
};

const QUICK_COMMAND_RE = /^\s*(?:\/(?:pipeline|today|history|help|start|arc|mode|auto|approval|new|clear|memory)|pipeline (?:summary|snapshot)|today['’]?s activity|arc (?:email|send) history)\s*[?.!]?\s*$/i;
const SEND_CONFIRM_RE = /^(?:(?:yes|yeah|yep|yup|ok|okay|sure|great|perfect|awesome|looks? good|lgtm)[,!\s.]*)?(?:send(?:\s+(?:it|this|that|now|anyway|the\s+(?:email|draft|mail)))?|go ahead|ship it|do it|confirm|approve[d]?|fire away|send\s+(?:this|that)\s+(?:email|draft|mail))(?:\s+(?:now|please|anyway))?[!.?]*$/i;
const SIMPLE_YES_RE = /^(?:yes|yep|yup|yeah|sure|go ahead|looks? good|lgtm|confirm|approve[d]?|send it|send|send now|send anyway)[!.?]*$/i;
const DISCARD_RE = /^(?:cancel|discard|never ?mind|forget it|stop|drop it|no|nope|don['’]t send|do not send|abort)(?:\s+(?:it|this|that|the\s+draft|the\s+email))?[!.?]*$/i;

export function ownerAction(message: string, hasFile = false): Action {
  const line = message.trim().split(/\r?\n/, 1)[0].replace(/^(?:arc[,\s]+|please\s+|can you\s+|could you\s+|would you\s+|hey arc[,\s]+)+/i, "");
  const allEmails = addresses(message);
  const lineEmails = addresses(line);
  const mail = /\b(?:e-?mail|mail|note|message|job application|cover letter)\b/i.test(line) || lineEmails.length > 0;
  if (/^(?:draft|write|compose|review|prepare)\s+(?:me\s+)?(?:(?:a|an|my|this|the)\s+)?(?:poem|limerick|essay|story|joke|article|haiku|riddle)\b/i.test(line)) return "inspect";
  if (/^(?:email status|email activity|email history|email marketing|send me|send your|email your|apply by|apply now|apply to this filter)\b/i.test(line)) return "inspect";
  if ((mail || hasFile) && (/^(?:draft|write|compose|review|prepare)\b/i.test(line) || /\b(?:do not|don['’]t|without)\s+send\b/i.test(line))) return "draft";
  if (/^apply\b/i.test(line) && (hasFile || /\b(?:job|role|opening|position|posting|for me|to the jd|to this)\b/i.test(line))) return "send";
  if (/^(?:send|shoot|fire off)\b/i.test(line) && (mail || hasFile)) return "send";
  if (/^(?:drop\s+(?:a\s+)?(?:quick\s+)?(?:note|line|email|mail)|reach\s+out|follow\s+up)\b/i.test(line) && (lineEmails.length > 0 || /\bto\s+[a-z]/i.test(line))) return "send";
  if (/^(?:email|mail)\s+(?:to\b|this\b|the\b|them\b|him\b|her\b)/i.test(line)
    || (/^(?:email|mail)\b/i.test(line) && (lineEmails.length > 0 || /\sabout\s|\ssaying\s/i.test(line)))) return "send";
  if (allEmails.length > 0 && /^(?:draft|write|compose)\b/i.test(line)) return "draft";
  return "inspect";
}

function parseModeCommand(message: string): "status" | ArcSendMode | null {
  const trimmed = message.trim();
  if (/^\/mode\s*$/i.test(trimmed) || /^(?:arc\s+)?send\s+mode[?.\s]*$/i.test(trimmed) || /^(?:what(?:'s| is)\s+(?:my|arc'?s)\s+(?:send\s+)?mode)[?.\s]*$/i.test(trimmed)) return "status";
  if (/^\/auto\s*$/i.test(trimmed) || /^(?:switch\s+to|set|enable|turn\s+on|use)\s+auto(?:\s*-?\s*(?:send|pilot|mode))?[.!\s]*$/i.test(trimmed) || /^auto(?:\s+send)?\s+mode[.!\s]*$/i.test(trimmed)) return "auto";
  if (/^\/approval\s*$/i.test(trimmed) || /^(?:switch\s+to|set|enable|turn\s+on|use)\s+approval(?:\s*-?\s*(?:gate[d]?|mode))?[.!\s]*$/i.test(trimmed) || /^approval(?:\s*-?\s*gate[d]?)?\s+mode[.!\s]*$/i.test(trimmed)) return "approval";
  return null;
}

function parseMemoryCommand(message: string): { kind: "list" } | { kind: "save"; content: string } | null {
  const trimmed = message.trim();
  if (/^(?:\/memory|show\s+(?:my\s+)?(?:arc\s+)?memor(?:y|ies)|what\s+do\s+you\s+remember(?:\s+about\s+me)?)[?.\s]*$/i.test(trimmed)) {
    return { kind: "list" };
  }
  const save = trimmed.match(/^(?:\/remember\s+|remember(?:\s+that|\s*:\s*)\s+)([\s\S]+)$/i);
  if (save?.[1]?.trim()) return { kind: "save", content: save[1].trim() };
  return null;
}

function modeLabel(mode: ArcSendMode) {
  return mode === "approval" ? "Approval gate" : "Auto send";
}

async function handleModeCommand(id: string, command: "status" | ArcSendMode): Promise<ArcReply> {
  if (command === "status") {
    const current = await getSendMode();
    const other: ArcSendMode = current === "auto" ? "approval" : "auto";
    const desc = current === "auto"
      ? "Direct “Send…” and “Apply…” requests dispatch right away when details are clear; “Draft…” still shows a 1-tap Send button."
      : "Every email pauses for a quick preview with a 1-tap Send now button before Gmail sends it.";
    const choices: Choice[] = [{ label: `Switch to ${modeLabel(other)}`, action: "set_mode", mode: other }];
    return finishTurn(id, { text: `Send mode: ${modeLabel(current)}.\n${desc}`, choices: choices.map(c => c.label) }, {
      kind: "choices",
      context: emptyContext(),
      choices,
    });
  }
  const saved = await setSendMode(command);
  const desc = saved === "auto"
    ? "Direct “Send…” and “Apply…” requests will send immediately when verified; “Draft…” still gives a 1-tap Send button."
    : "Every email will preview first with a 1-tap Send now button before Gmail sends it.";
  return finishTurn(id, { text: `Switched to ${modeLabel(saved)}. ${desc}` });
}

async function handleMemoryCommand(id: string, cmd: { kind: "list" } | { kind: "save"; content: string }): Promise<ArcReply> {
  if (cmd.kind === "save") {
    const note = cmd.content;
    const title = note.split(/[.!?\n]/, 1)[0].trim().slice(0, 70) || "Owner memory";
    const saved = await addMemory({ category: "note", title, content: note });
    return finishTurn(id, { text: `Saved to Arc’s Brain:\n• ${saved.content}` });
  }
  const items = await listMemories();
  if (!items.length) {
    return finishTurn(id, {
      text: "Arc is using your verified Nov 2026 résumé + full portfolio Brain (9+ yrs brand/growth, 28+ AI products, positioning & honesty guardrails).\n\nNo custom notes added yet. Tell me “Remember that …” anytime, or edit memories in /arc → Brain & Memory.",
      links: [{ label: "Open Arc", href: "/arc" }],
    });
  }
  return finishTurn(id, {
    text: `Arc’s Brain carries your verified résumé + portfolio profile plus ${items.length} custom memor${items.length === 1 ? "y" : "ies"}:\n\n${items.map(m => `• [${m.category}] ${m.content}`).join("\n")}\n\nTell me “Remember that …” to add more, or manage them in /arc.`,
    links: [{ label: "Manage in Arc", href: "/arc" }],
  });
}

function emptyContext(): Context {
  return { action: "inspect", request: "", source: "", recipients: [], application: false, resume: null, requiresResume: false, subject: "" };
}

async function ask(id: string, text: string, context: Context, choices: Choice[], kind: PendingKind = "choices") {
  return finishTurn(id, { text, choices: choices.map(choice => choice.label) }, { kind, context, choices });
}

async function askForDetail(id: string, text: string, context: Context, kind: "recipient" | "resume" | "detail", choices?: Choice[]) {
  return finishTurn(id, { text, ...(choices?.length ? { choices: choices.map(c => c.label) } : {}) }, { kind, context, choices });
}

function imageAddresses(value: unknown): string[] {
  return Array.isArray(value) ? addresses(value.filter(item => typeof item === "string").join(" ")) : [];
}

function extractRecipientHint(line: string): string | undefined {
  const match = line.match(/\b(?:to|email|mail|with)\s+([A-Z][a-zA-Z.-]+(?:\s+(?:at|from)\s+[A-Z][a-zA-Z0-9&.-]+|\s+[A-Z][a-zA-Z.-]+)?)/);
  return match?.[1]?.trim();
}

function parseDraftFromText(text: string): Draft | null {
  const to = text.match(/^To:\s*([^\r\n]+)$/im)?.[1]?.trim().toLowerCase();
  const subject = text.match(/^Subject:\s*([^\r\n]+)$/im)?.[1]?.trim();
  if (!to || !EMAIL.test(to) || !subject) return null;
  const idx = text.search(/^Subject:\s*[^\r\n]+$/im);
  const afterSubject = text.slice(idx).replace(/^Subject:\s*[^\r\n]+\r?\n?/i, "").replace(/^Attachment:\s*[^\r\n]+\r?\n?/i, "").trim();
  if (!afterSubject) return null;
  return { to, subject, body: afterSubject };
}

function looksCasualRequest(context: Context): boolean {
  if (context.application || context.requiresResume || context.source.trim().length > 80) return false;
  return /\b(?:test|testing|bot|tg|telegram|quick|casual|short|ping|check-?in|reminder|fyi|hello|hi)\b/i.test(context.request)
    && !/\b(?:job|role|position|opening|hiring|apply|application|career|opportunity|interview|recruiter|resume|résumé|cv|portfolio)\b/i.test(context.request);
}

const KNOWN_LINK_TOKEN_RE = /\{\{\s*(?:tracked_portfolio_url|tracked_resume_url|tracked_linkedin_url)(?:\|[^{}|]*)?\s*\}\}/gi;

function validateDraft(subject: string, rawBody: string, to: string, owner: OwnerContext, hasResume: boolean): boolean {
  // Strip approved OOS link tokens and Markdown link labels before checking for unresolved placeholders.
  const withoutKnownTokens = rawBody.replace(KNOWN_LINK_TOKEN_RE, "");
  const withoutMdLinks = withoutKnownTokens.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/gi, "$1");
  const bodyLinks = rawBody.match(/https?:\/\/[^\s<>\])]+/gi) ?? [];
  return Boolean(
    subject && rawBody
    && !/[\r\n\x00-\x1f\x7f]/.test(subject)
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(rawBody)
    && !/\[[^\]]{1,80}\]|\{\{[^}]+\}\}|<\/?[a-z][^>]*>/i.test(withoutMdLinks)
    && !bodyLinks.some(link => !isApprovedArcUrl(link, owner.approvedLinks, owner.portfolioOrigin))
    && !addresses(rawBody).some(address => address !== to)
    && (hasResume || !/\battach\w*\b.{0,25}\b(?:resume|résumé|cv)\b|\b(?:resume|résumé|cv)\b.{0,25}\battach\w*\b/is.test(rawBody)),
  );
}

async function presentDraft(
  id: string,
  text: string,
  context: Context,
  draft: Draft,
  resume: Resume | null,
  options: { spoken?: boolean; kind?: PendingKind; sendLabel?: string; allowRecent?: boolean; skipReview?: boolean; allowSend?: boolean } = {},
): Promise<ArcReply> {
  const sendLabel = options.sendLabel ?? (options.spoken ? "Send this draft" : "Send now");
  const allowSend = options.allowSend !== false;
  const choices: Choice[] = options.spoken
    ? [{ label: sendLabel, action: "send" }]
    : allowSend
      ? [{ label: sendLabel, action: "send", allowRecent: options.allowRecent, skipReview: options.skipReview }, { label: "Discard", action: "discard" }]
      : [{ label: "Discard", action: "discard" }];
  return finishTurn(
    id,
    { text, draft, choices: choices.map(c => c.label) },
    { kind: options.kind ?? "draft", context: { ...context, recipients: [draft.to], resume }, draft, choices, allowRecent: options.allowRecent },
  );
}

async function dispatchAndRecord(
  id: string,
  context: Context,
  draft: Draft,
  resume: Resume | null,
  allowRecent = false,
): Promise<ArcReply> {
  const outcome = await dispatch(id, draft, resume, { allowRecent });
  if (outcome.status === "sent") return finishTurn(id, outcome.reply);
  if (outcome.status === "recent") {
    return presentDraft(id, outcome.reply.text, context, draft, resume, {
      kind: "confirm_recent",
      sendLabel: "Send anyway",
      allowRecent: true,
      skipReview: true,
    });
  }
  const retryable = outcome.status === "error" && outcome.reply.text.includes("rejected");
  return presentDraft(id, outcome.reply.text, context, draft, resume, {
    kind: "draft",
    allowSend: retryable,
    sendLabel: "Retry send",
    allowRecent,
    skipReview: true,
  });
}

async function extract(message: string, file: ArcFile | undefined, id: string, replyToText?: string, forcedAction?: Action, recipientHint?: string): Promise<Context> {
  const image = arcImage(file);
  const action = forcedAction ?? ownerAction(message, Boolean(file));
  const [firstLine, ...rest] = message.split(/\r?\n/);
  const explicit = action !== "inspect" ? addresses(firstLine) : [];
  const application = /\bappl(?:y|ying|ication)\b/i.test(firstLine) || (action === "draft" && Boolean(image));
  const vision = image ? await Promise.all([
    arcJson("Read this screenshot as a potential hiring notice. Return {company, role, contactName, summary, exactSubject, requiresResume, emails, unclear}. emails lists only literal readable addresses from the original pixels. Use [] and unclear=true for incomplete or ambiguous characters. requiresResume is true when the notice explicitly asks for a résumé or CV as a file. exactSubject is an explicitly required subject line or empty. contactName is the poster or hiring contact first name if visible.", {}, image),
    arcJson("Independently transcribe every complete and legible email address visible in the image. Preserve each character; never repair or guess. Return {emails:[], unclear:boolean}. Mark unclear if a plausible address has any unreadable portion.", {}, image),
  ]) : null;

  let recipients = explicit.length ? explicit : addresses(message);
  if (!recipients.length && replyToText) recipients = addresses(replyToText);
  if (vision && !recipients.length) {
    const first = imageAddresses(vision[0].emails).sort();
    const second = imageAddresses(vision[1].emails).sort();
    if (vision.every(read => read.unclear === false) && JSON.stringify(first) === JSON.stringify(second)) recipients = first;
  }
  const company = modelText(vision?.[0].company, 120) || undefined;
  const recipientName = modelText(vision?.[0].contactName, 80) || undefined;
  const roleTitle = modelText(vision?.[0].role, 120) || undefined;
  const sourceParts = vision
    ? [rest.join("\n"), replyToText ?? "", company ?? "", roleTitle ?? "", modelText(vision[0].summary, 2200)]
    : [rest.join("\n"), replyToText ?? ""];
  const source = sourceParts.filter(Boolean).join("\n");
  const requiresResume = vision?.[0].requiresResume === true
    || (!/\b(?:without|do not attach|don['’]t attach)\b[^\n]{0,25}\b(?:resume|résumé|cv)\b/i.test(firstLine)
      && /\b(?:attach|send|include|requires?|with|upload)\b[^\n]{0,65}\b(?:resume|résumé|cv)\b/i.test(message));
  const resume = file?.type === "application/pdf" ? await saveResume(file, id, false) : null;
  const requiredSubject = source.match(/^\s*(?:email subject(?: line)?|subject(?: line)?)\s*:\s*([^\r\n]+)$/im)?.[1];
  const hint = recipientHint || (!recipients.length ? extractRecipientHint(firstLine) : undefined);
  return {
    action, request: firstLine, source, recipients, recipientHint: hint, company, recipientName, roleTitle,
    application, requiresResume, resume, subject: modelText(vision?.[0].exactSubject ?? requiredSubject, 170),
  };
}

function buildDraftObject(
  rawBody: string,
  subject: string,
  to: string,
  settings: Awaited<ReturnType<typeof getSettings>>,
  context: Context,
  resume: Resume | null,
  useFullSignature: boolean,
  company?: string,
  recipientName?: string,
  roleTitle?: string,
): Draft {
  const finalCompany = company || context.company;
  const finalRecipientName = recipientName || context.recipientName;
  const finalRole = roleTitle || context.roleTitle;
  const utmCtx: ArcUtmContext = {
    leadId: useFullSignature ? context.leadId : undefined,
    company: finalCompany,
    recipientName: finalRecipientName,
    recipientEmail: to,
    purpose: context.application ? "application" : useFullSignature ? "outreach" : "casual",
  };
  const rendered = renderArcEmail(rawBody, settings, utmCtx, useFullSignature);
  return {
    to,
    subject,
    body: rendered.text,
    html: rendered.html,
    richBody: rendered.richBody,
    fullSignature: useFullSignature,
    leadId: useFullSignature ? context.leadId : undefined,
    company: finalCompany,
    recipientName: finalRecipientName,
    roleTitle: finalRole,
    threadId: context.threadId ?? null,
    inReplyTo: context.inReplyTo ?? null,
    references: context.references ?? null,
    attachment: resume?.resume_name,
  };
}

async function compose(
  id: string,
  context: Context,
  selected?: string,
  skipResume = false,
  spoken = false,
  sendMode: ArcSendMode = "auto",
): Promise<ArcReply> {
  if (spoken) context = { ...context, action: "draft" };
  let to = selected ?? (context.recipients.length === 1 ? context.recipients[0] : "");
  if (!to && context.recipients.length > 1) {
    const candidates = context.recipients.slice(0, 3);
    return ask(id, "Which address should I use?", context, candidates.map(recipient => ({ label: recipient, recipient })));
  }
  if (!to && context.recipientHint) {
    const matches = await findOosRecipients(context.recipientHint);
    if (matches.length === 1) {
      if (matches[0].campaignBlocked) {
        return askForDetail(
          id,
          `Found ${matches[0].label}, which is currently managed by the OutreachOS campaign. Reply with a different email address, or tap Discard.`,
          context,
          "recipient",
          [{ label: "Discard", action: "discard" }],
        );
      }
      to = matches[0].email;
    } else if (matches.length > 1) {
      return ask(id, `Found ${matches.length} matching contacts. Which one?`, context, matches.map(m => ({ label: m.label.slice(0, 75), recipient: m.email })));
    }
  }
  if (!to || !EMAIL.test(to)) {
    return askForDetail(
      id,
      "I couldn’t verify the recipient. Just reply with the email address you want to send to.",
      context,
      "recipient",
      [{ label: "Discard", action: "discard" }],
    );
  }
  const resume = context.resume ?? (context.application || context.requiresResume ? await defaultResume() : null);
  if (!resume && context.requiresResume && !skipResume) {
    return askForDetail(
      id,
      "This email needs a résumé PDF. Attach the PDF in your next message (I’ll also save it as your default résumé), or tap below to send without it.",
      { ...context, recipients: [to] },
      "resume",
      [{ label: "Continue without résumé", skipResume: true }, { label: "Discard", action: "discard" }],
    );
  }
  if (!resume && context.application && context.action === "send" && !skipResume) {
    return ask(id, "There’s no résumé PDF saved. You can continue without an attachment, or save one first.", { ...context, recipients: [to] }, [
      { label: "Send without résumé", skipResume: true }, { label: "Draft only", action: "draft", skipResume: true },
    ]);
  }
  const settings = await getSettings();
  const owner = await loadOwnerContext(settings);
  const casualHint = looksCasualRequest(context);
  const candidate = await arcJson(`Write this one-off email using the owner's verified Brain. The chosen recipient and whether a résumé PDF is attached are fixed.
Return JSON {fit, fitReason, company, recipientName, role, asksForCtc, subject, body, style, question}.
- fit: "strong" (direct match), "transferable" (adjacent industry/level where verified marketing, brand, GTM, growth, product, or AI strengths transfer cleanly), or "no_match" (completely unrelated field like medicine, civil engineering, chartered accounting, law, or hardware firmware with zero genuine overlap).
- If fit is "no_match" AND forceExploratory is false: explain briefly in fitReason and leave subject/body empty so Arc asks the owner what to do.
- If the job description explicitly requires current or expected CTC/salary and it is NOT in ownerRequest or Brain: set asksForCtc=true and leave subject/body empty.
- ZERO FABRICATION: Never claim industry experience (e.g. hospitality/restaurant footfall), employers, tools, or metrics not in the Brain.
- NEVER APOLOGIZE OR ADMIT GAPS: Never say "Although I haven't worked in..." or "While I don't have X experience...". Confidently lead with verified transferable strengths from the Brain.
- CONCISE OOS STYLE: Calm, professional, grounded, and concise (**100–160 words** for applications/outreach, 25–60 words for casual notes). Crisp 2-line opener, 2–3 short concrete bullets, one simple low-friction ask, "Best regards,". No wild claims or hype clichés ("I hope you're well", "proven track record", "dynamic", "passionate").
- STRICT PHRASING: Say "vendor budgets" (never ₹30–40L / ₹40–60L), "substantial traffic growth" (never 40–50%), "20+ program/project launches" (never 20+ GTM launches), and "early experience with a solo page with 82K+ followers in 2014" (NEVER mention WOLAMBO).
- NEVER name PIBM in the opening sentence; cite it in body proof only when helpful. Never mention notice period or CTC unless the JD explicitly asks.
- HYPERLINKED LINKS ONLY: When referencing the portfolio or résumé page in the body, ALWAYS write {{tracked_portfolio_url|my portfolio}} or {{tracked_resume_url|my résumé}} (and {{tracked_linkedin_url|LinkedIn}} if needed) — NEVER paste raw https:// URLs in prose.
- style is "casual" for brief/informal/test notes or "professional" for applications and outreach. For casual notes, keep it brief and natural without career credentials.
- company: employer/company name if known (for UTM tagging), else "". recipientName: recipient's first name if known, else "".
- Leave the signature to the server (do not write a signature block). Do not include placeholders, HTML, or additional email addresses.
- Set question ONLY if the request genuinely has zero topic/purpose.`, {
    ownerRequest: context.request,
    jobSource: context.source,
    recipient: to,
    brain: casualHint ? "" : owner.brain,
    senderName: settings.sender_name,
    approvedLinks: owner.approvedLinks,
    attachResume: Boolean(resume),
    requiredSubject: context.subject,
    forceExploratory: Boolean(context.forceExploratory),
  });

  const fit = modelText(candidate.fit, 20).toLowerCase();
  const fitReason = modelText(candidate.fitReason, 260);
  const company = modelText(candidate.company, 120) || context.company;
  const recipientName = modelText(candidate.recipientName, 80) || context.recipientName;
  const roleTitle = modelText(candidate.role, 120) || context.roleTitle;
  const leadTarget = !casualHint ? await resolveArcLeadTarget(to) : null;
  const enrichedContext: Context = {
    ...context,
    recipients: [to],
    resume,
    company,
    recipientName,
    roleTitle,
    leadId: context.leadId || leadTarget?.leadId,
  };

  if (fit === "no_match" && !context.forceExploratory) {
    const why = fitReason || "there’s no clear match with your verified marketing, product, or AI background";
    return ask(
      id,
      `Heads up — this role doesn’t match your profile (${why}). I didn’t want to invent claims. What would you like to do?`,
      enrichedContext,
      [{ label: "Draft exploratory note", action: "draft", forceExploratory: true }, { label: "Discard", action: "discard" }],
    );
  }
  if (candidate.asksForCtc === true && !/\b(?:ctc|lpa|salary|compensation|skip ctc)\b/i.test(context.request)) {
    return askForDetail(
      id,
      "This role asks for CTC/compensation details. Reply with what you’d like me to include (or say “skip CTC” to apply without mentioning it).",
      enrichedContext,
      "detail",
      [{ label: "Discard", action: "discard" }],
    );
  }
  const question = modelText(candidate.question, 250);
  if (question) {
    return askForDetail(id, question, enrichedContext, "detail", [{ label: "Discard", action: "discard" }]);
  }

  let subject = context.subject || modelText(candidate.subject, 170);
  let rawBody = modelText(candidate.body, 4500);
  if (!validateDraft(subject, rawBody, to, owner, Boolean(resume))) {
    return finishTurn(id, { text: "The draft didn’t pass Arc’s send checks. Please restate the key details and try again." });
  }
  const style = modelText(candidate.style, 20).toLowerCase();
  const useFullSignature = !casualHint && (style === "professional" || context.application || Boolean(context.source.trim()));
  // Deterministic check for forbidden phrases/figures before showing or sending any draft.
  const phraseIssue = findBannedPhraseViolation(`${subject}\n${rawBody}`);
  if (phraseIssue) {
    const fixed = await arcJson(`Rewrite this draft strictly following this phrasing rule: ${phraseIssue}
Keep the email concise (100–160 words), calm, professional, and accurate to the Brain. Keep body links as {{tracked_portfolio_url|my portfolio}} / {{tracked_resume_url|my résumé}}. Leave the signature to the server. Return JSON {subject, body}.`, {
      brain: owner.brain, previousDraft: { subject, body: rawBody },
    });
    const fixedSubject = context.subject || modelText(fixed.subject, 170) || subject;
    const fixedBody = modelText(fixed.body, 4500);
    if (fixedBody && validateDraft(fixedSubject, fixedBody, to, owner, Boolean(resume)) && !findBannedPhraseViolation(`${fixedSubject}\n${fixedBody}`)) {
      subject = fixedSubject;
      rawBody = fixedBody;
    }
  }
  const draft = buildDraftObject(rawBody, subject, to, settings, enrichedContext, resume, useFullSignature, company, recipientName, roleTitle);
  const fitBanner = fit === "transferable" && fitReason ? `Positioned via transferable strengths (${fitReason}).\n\n` : "";

  if (spoken) {
    return presentDraft(id, "Here’s your draft. Switch to text chat and select Send this draft when you’re ready.", enrichedContext, draft, resume, { spoken: true });
  }
  if (context.action !== "send") {
    return presentDraft(id, `${fitBanner}Here’s your draft. Tap Send now, or reply with any edits.`, enrichedContext, draft, resume);
  }
  if (sendMode === "approval") {
    return presentDraft(id, `${fitBanner}Approval gate is on — review and tap Send now, or reply with any edits.`, enrichedContext, draft, resume);
  }
  return reviewAndSend(id, enrichedContext, draft, rawBody, resume, owner, settings, useFullSignature);
}

async function reviewDraftOnce(context: Context, draft: Draft, owner: OwnerContext): Promise<{ pass: boolean; question: string }> {
  const banned = findBannedPhraseViolation(`${draft.subject}\n${draft.body}`);
  if (banned) return { pass: false, question: banned };
  const review = await arcJson(`Review this proposed email against the owner's request, job source and verified Brain.
Return {pass:boolean, question:string}.
- pass is true when the email fulfills the owner's request accurately without:
  1. fabricating industry experience, employers, or metrics not in the Brain,
  2. apologizing or admitting lack of experience ("although I don't have..."),
  3. naming PIBM in the opening sentence,
  4. mentioning notice period or CTC when not asked,
  5. using forbidden phrasing (WOLAMBO, ₹30–40L / ₹40–60L, 40–50%, 20+ GTM launches),
  6. wrong role/company or broken attachment/link consistency.
- Simple, casual, or test notes requested by the owner do NOT need a job source, role, or employer—pass them as long as they accurately reflect what the owner asked.
- Set pass=false ONLY for a genuine material defect and describe the exact defect in one concise sentence in question.`, {
    request: context.request, source: context.source, brain: owner.brain, requiredSubject: context.subject, approvedLinks: owner.approvedLinks,
    draft: { to: draft.to, subject: draft.subject, body: draft.body, attachment: draft.attachment },
  });
  return { pass: review.pass === true, question: modelText(review.question, 250) };
}

async function reviewAndSend(
  id: string,
  context: Context,
  draft: Draft,
  rawBody: string,
  resume: Resume | null,
  owner: OwnerContext,
  settings: Awaited<ReturnType<typeof getSettings>>,
  useFullSignature: boolean,
): Promise<ArcReply> {
  const first = await reviewDraftOnce(context, draft, owner);
  if (first.pass) return dispatchAndRecord(id, context, draft, resume);

  // Auto-rewrite ONCE to remove any fabricated claim or gap-apology using verified transferable strengths!
  const defect = first.question || "Remove any unsupported claim and reframe using only verified strengths from the Brain.";
  const rewritten = await arcJson(`Rewrite this draft to fix the flagged issue strictly using verified facts from the Brain.
Issue to fix: ${defect}
Rules:
- ZERO fabrication: remove every unsupported claim completely.
- NEVER apologize or admit lack of experience (no "Although I haven't worked in...").
- Frame the owner's verified transferable strengths confidently.
- Never name PIBM in the opening sentence.
- Keep links hyperlinked using {{tracked_portfolio_url|my portfolio}} / {{tracked_resume_url|my résumé}} (no raw URLs).
- Leave the signature to the server.
Return JSON {subject, body}.`, {
    request: context.request,
    source: context.source,
    brain: owner.brain,
    previousDraft: { subject: draft.subject, body: rawBody },
    attachResume: Boolean(resume),
  });
  const nextSubject = context.subject || modelText(rewritten.subject, 170) || draft.subject;
  const nextRawBody = modelText(rewritten.body, 4500);
  if (nextRawBody && validateDraft(nextSubject, nextRawBody, draft.to, owner, Boolean(resume))) {
    const fixedDraft = buildDraftObject(nextRawBody, nextSubject, draft.to, settings, context, resume, useFullSignature);
    const second = await reviewDraftOnce(context, fixedDraft, owner);
    if (second.pass) return dispatchAndRecord(id, context, fixedDraft, resume);
    const note = second.question || defect;
    return presentDraft(id, note, context, fixedDraft, resume, { sendLabel: "Send anyway", skipReview: true });
  }

  return presentDraft(id, defect, context, draft, resume, { sendLabel: "Send anyway", skipReview: true });
}

async function reviseDraft(
  id: string,
  pending: Pending,
  instructions: string,
  opts: { newRecipient?: string; toggleResume?: "attach" | "remove" | null; andSend?: boolean; spoken?: boolean; sendMode: ArcSendMode },
): Promise<ArcReply> {
  const current = pending.draft!;
  const to = opts.newRecipient && EMAIL.test(opts.newRecipient) ? opts.newRecipient.toLowerCase() : current.to;
  let resume = pending.context.resume;
  if (opts.toggleResume === "remove") resume = null;
  if (opts.toggleResume === "attach" && !resume) {
    resume = await defaultResume();
    if (!resume) {
      return askForDetail(id, "There’s no default résumé PDF saved yet. Attach a PDF here and I’ll add it to this draft.", { ...pending.context, recipients: [to] }, "resume", [{ label: "Discard", action: "discard" }]);
    }
  }
  const settings = await getSettings();
  const owner = await loadOwnerContext(settings);
  const updated = await arcJson(`Revise this existing email draft according to the owner's instructions. Return JSON {subject, body, style}.
- Keep everything the owner did not ask to change.
- Never fabricate claims or apologize for gaps; use only verified facts from brain.
- Keep any body links hyperlinked using {{tracked_portfolio_url|my portfolio}}, {{tracked_resume_url|my résumé}}, or {{tracked_linkedin_url|LinkedIn}} (no raw URLs).
- Leave the signature to the server (do not include a signature block in body). style is "professional" or "casual".`, {
    currentDraft: { to: current.to, subject: current.subject, body: current.richBody || current.body, attachment: current.attachment },
    instructions,
    recipient: to,
    brain: owner.brain,
    approvedLinks: owner.approvedLinks,
    attachResume: Boolean(resume),
  });
  const subject = modelText(updated.subject, 170) || current.subject;
  const rawBody = modelText(updated.body, 4500);
  if (!validateDraft(subject, rawBody, to, owner, Boolean(resume))) {
    return presentDraft(id, "That edit didn’t pass Arc’s send checks—keeping your previous draft below. Try rephrasing the edit.", pending.context, current, pending.context.resume);
  }
  const style = modelText(updated.style, 20).toLowerCase();
  const wantsFull = /\bfull signature|include links|add links\b/i.test(instructions)
    || (!/\bshort signature|no signature|just my name\b/i.test(instructions) && (style === "professional" || pending.context.application || Boolean(current.fullSignature)));
  const nextContext: Context = { ...pending.context, recipients: [to], resume, request: `${pending.context.request}\nEdit: ${instructions.slice(0, 400)}` };
  const draft = buildDraftObject(rawBody, subject, to, settings, nextContext, resume, wantsFull);
  if (opts.andSend && !opts.spoken && opts.sendMode === "auto") {
    return dispatchAndRecord(id, nextContext, draft, resume, Boolean(pending.allowRecent));
  }
  return presentDraft(id, "Updated your draft. Tap Send now, or reply with more edits.", nextContext, draft, resume, {
    spoken: opts.spoken,
    allowRecent: pending.allowRecent,
  });
}

function matchChoiceByText(message: string, choices: Choice[]): number {
  const clean = message.trim().toLowerCase().replace(/[.!?]+$/, "");
  if (!clean) return -1;
  const exact = choices.findIndex(c => c.label.toLowerCase() === clean);
  if (exact >= 0) return exact;
  if (/^[1-6]$/.test(clean) && Number(clean) <= choices.length) return Number(clean) - 1;
  if (EMAIL.test(clean)) {
    const byEmail = choices.findIndex(c => c.recipient?.toLowerCase() === clean);
    if (byEmail >= 0) return byEmail;
  }
  if (/^(?:apply|send|send it|apply now|apply by email)$/.test(clean)) {
    const idx = choices.findIndex(c => c.action === "send" || c.skipResume);
    if (idx >= 0) return idx;
  }
  if (/^(?:draft|draft it|draft only|draft an email|draft exploratory note)$/.test(clean)) {
    const idx = choices.findIndex(c => c.action === "draft");
    if (idx >= 0) return idx;
  }
  if (/^(?:summarize|summary|summarize only)$/.test(clean)) {
    const idx = choices.findIndex(c => c.action === "inspect");
    if (idx >= 0) return idx;
  }
  return -1;
}

async function draftArcFollowUp(id: string, leadId: string, spoken: boolean): Promise<ArcReply> {
  const ctx = await loadArcFollowUpLead(leadId);
  if (!ctx) return finishTurn(id, { text: "Couldn’t find that lead in your pipeline—it may have been deleted." });
  const { lead, previousSubject, previousBodyText } = ctx;
  const settings = await getSettings();
  const owner = await loadOwnerContext(settings);
  const person = lead.first_name && lead.first_name !== "Team" ? lead.first_name : "";
  const warmNote = (lead.portfolio_visit_count > 0 || lead.click_count > 0)
    ? `Engagement observed: ${lead.portfolio_visit_count} portfolio visits, ${lead.click_count} clicks.`
    : "No portfolio visit recorded yet.";

  const candidate = await arcJson(`Write a short, calm, professional same-thread follow-up email (60–95 words) for this Arc pipeline lead.
Return JSON {body}.
- Reference the exact role/company from the previous email naturally without repeating the whole first email.
- Never mention that you tracked their clicks or portfolio visits; if engagement was observed, simply keep the note warm and offer a quick 15-minute call.
- Zero fabrication, zero hype, zero apologies, strict phrasing guardrails (vendor budgets, substantial traffic growth, 20+ program/project launches, never WOLAMBO).
- Use {{tracked_portfolio_url|my portfolio}} only if helpful; leave signature to server.`, {
    company: lead.company_name,
    recipientName: person || "Team",
    roleTitle: lead.target_role_opening || "",
    touchNumber: (lead.current_touch || 1) + 1,
    previousSubject,
    previousEmailSummary: previousBodyText,
    engagement: warmNote,
    brain: owner.brain,
  });

  const rawBody = modelText(candidate.body, 2500);
  const subject = replySubject(previousSubject || `${lead.target_role_opening || "Application"} — ${settings.sender_name || "Suman Debnath"}`);
  const to = lead.email.trim().toLowerCase();
  if (!rawBody || !validateDraft(subject, rawBody, to, owner, false)) {
    return finishTurn(id, { text: "Couldn’t generate a clean follow-up draft. Try asking Arc directly with a note." });
  }
  const followContext: Context = {
    action: "draft",
    request: `Follow up with ${lead.company_name}`,
    source: previousBodyText,
    recipients: [to],
    company: lead.company_name,
    recipientName: person || undefined,
    roleTitle: lead.target_role_opening || undefined,
    leadId: lead.id,
    threadId: lead.gmail_thread_id,
    inReplyTo: lead.last_message_id_header,
    references: lead.references_header || lead.last_message_id_header,
    application: true,
    resume: null,
    requiresResume: false,
    subject,
  };
  const draft = buildDraftObject(rawBody, subject, to, settings, followContext, null, true, lead.company_name, person || undefined, lead.target_role_opening || undefined);
  return presentDraft(
    id,
    `Here’s your Touch ${(lead.current_touch || 1) + 1} same-thread follow-up for ${lead.company_name}. Tap Send now, or reply with edits.`,
    followContext,
    draft,
    null,
    { spoken, allowRecent: true },
  );
}

async function executeChoice(
  id: string,
  channel: ArcChannel,
  pending: Pending,
  selected: Choice,
  spoken: boolean,
  sendMode: ArcSendMode,
): Promise<ArcReply> {
  if (selected.action === "discard") return finishTurn(id, { text: "Discarded that draft." });
  if (selected.action === "set_mode" && selected.mode) return handleModeCommand(id, selected.mode);
  if (selected.action === "arc_followup" && selected.leadId) return draftArcFollowUp(id, selected.leadId, spoken);
  const context: Context = {
    ...pending.context,
    action: (selected.action as Action | undefined) ?? pending.context.action,
    forceExploratory: selected.forceExploratory || pending.context.forceExploratory,
  };
  if (pending.draft && selected.action === "send") {
    if (spoken) {
      return presentDraft(id, "Switch to text chat and tap Send now when you’re ready to send that draft.", context, pending.draft, context.resume, { spoken: true });
    }
    const allowRecent = Boolean(selected.allowRecent || pending.allowRecent);
    return dispatchAndRecord(id, context, pending.draft, context.resume, allowRecent);
  }
  if (selected.action === "inspect") return finishTurn(id, { text: context.source || "No readable job details were found." });
  if (selected.action === "send" && pending.context.action === "inspect") context.application = true;
  const effectiveMode = selected.action === "send" && pending.context.action === "inspect" ? sendMode : (selected.skipResume ? "auto" : sendMode);
  void channel;
  return compose(id, context, selected.recipient, selected.skipResume, spoken, effectiveMode);
}

async function handlePendingFollowUp(
  id: string,
  channel: ArcChannel,
  activeId: string,
  pending: Pending,
  message: string,
  file: ArcFile | undefined,
  spoken: boolean,
  sendMode: ArcSendMode,
): Promise<ArcReply | null> {
  if (QUICK_COMMAND_RE.test(message) || parseModeCommand(message) || parseMemoryCommand(message)) return null;
  if (file && file.type !== "application/pdf") return null;

  const trimmed = message.trim();
  const kind: PendingKind = pending.kind ?? (pending.draft ? "draft" : pending.choices?.length ? "choices" : "detail");

  if (DISCARD_RE.test(trimmed)) {
    await resolveTurn(channel, activeId);
    return finishTurn(id, { text: "Cancelled that request." });
  }

  if (kind === "recipient") {
    const typed = trimmed.match(/^use\s+([^\s]+@[^\s]+)[.!]?$/i)?.[1]?.replace(/[.!]$/, "").toLowerCase();
    const found = typed && EMAIL.test(typed) ? [typed] : addresses(trimmed);
    if (found.length) {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      return compose(id, { ...resolved.context, recipients: found }, undefined, false, spoken, sendMode);
    }
    if (trimmed && trimmed.length <= 60 && !/[?]/.test(trimmed)) {
      const matches = await findOosRecipients(trimmed);
      if (matches.length) {
        const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
        if (!resolved) return null;
        return compose(id, { ...resolved.context, recipientHint: trimmed }, undefined, false, spoken, sendMode);
      }
    }
    return null;
  }

  if (kind === "resume") {
    if (file?.type === "application/pdf") {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      const existingDefault = await defaultResume();
      // If no default résumé exists yet, save this PDF as the default automatically so the owner never has to re-upload it.
      const resume = await saveResume(file, id, !existingDefault);
      return compose(id, { ...resolved.context, resume }, undefined, false, spoken, sendMode);
    }
    if (/\b(?:skip|without|no)\b.*\b(?:resume|résumé|cv)?\b/i.test(trimmed)) {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      return compose(id, resolved.context, undefined, true, spoken, sendMode);
    }
    return null;
  }

  if ((kind === "draft" || kind === "confirm_recent") && pending.draft) {
    if (file?.type === "application/pdf") {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved?.draft) return null;
      const existingDefault = await defaultResume();
      const resume = await saveResume(file, id, !existingDefault);
      const draft: Draft = { ...resolved.draft, attachment: resume.resume_name };
      return presentDraft(id, `Attached ${resume.resume_name}${!existingDefault ? " (and saved as your default résumé)" : ""}. Tap Send now when ready.`, resolved.context, draft, resume, {
        spoken,
        allowRecent: resolved.allowRecent,
      });
    }
    if (SEND_CONFIRM_RE.test(trimmed) || SIMPLE_YES_RE.test(trimmed)) {
      if (spoken) {
        return finishTurn(id, { text: "Switch to text chat and tap Send now when you’re ready to send that draft." });
      }
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved?.draft) return finishTurn(id, { text: "That draft expired or was already sent." });
      const allowRecent = Boolean(resolved.allowRecent || kind === "confirm_recent" || /\banyway\b/i.test(trimmed));
      return dispatchAndRecord(id, resolved.context, resolved.draft, resolved.context.resume, allowRecent);
    }
    const newEmails = addresses(trimmed);
    if (newEmails.length > 0 && ownerAction(trimmed) !== "inspect" && !/\b(?:instead|change|switch|update|wrong)\b/i.test(trimmed)) {
      return null;
    }
    const classified = await arcJson(`The owner has an active email draft and just sent a follow-up message.
Classify what they mean and return JSON {intent, newRecipient, toggleResume, andSend}.
- intent is one of: "send_draft", "edit_draft", "discard_draft", "new_request".
- Use "send_draft" if they approve sending the current draft as-is (e.g. "fire it off", "go for it", "send that").
- Use "edit_draft" if they want to tweak the draft (shorter, friendlier, change subject, add/remove detail, change recipient, attach/remove resume, or pasted a revised version).
- Use "discard_draft" if they want to cancel/drop the draft.
- Use "new_request" if they are asking an unrelated question (pipeline, leads, chat, joke, or a totally different task).
- newRecipient: valid email address if they want to change the recipient, otherwise "".
- toggleResume: "attach", "remove", or "".
- andSend: true ONLY if they both asked for an edit AND explicitly said to send it right away (e.g. "change subject to X and send").`, {
      activeDraft: { to: pending.draft.to, subject: pending.draft.subject, attachment: pending.draft.attachment ?? null },
      message: trimmed.slice(0, 2000),
    });
    const intent = modelText(classified.intent, 24);
    if (intent === "send_draft") {
      if (spoken) return finishTurn(id, { text: "Switch to text chat and tap Send now when you’re ready to send that draft." });
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved?.draft) return null;
      return dispatchAndRecord(id, resolved.context, resolved.draft, resolved.context.resume, Boolean(resolved.allowRecent || kind === "confirm_recent"));
    }
    if (intent === "discard_draft") {
      await resolveTurn(channel, activeId);
      return finishTurn(id, { text: "Discarded that draft." });
    }
    if (intent === "edit_draft") {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved?.draft) return null;
      const toggleRaw = modelText(classified.toggleResume, 16);
      const toggleResume = toggleRaw === "attach" || toggleRaw === "remove" ? toggleRaw : null;
      const newRecipient = modelText(classified.newRecipient, 254) || undefined;
      return reviseDraft(id, resolved, trimmed, {
        newRecipient,
        toggleResume,
        andSend: classified.andSend === true,
        spoken,
        sendMode,
      });
    }
    return null;
  }

  if (kind === "detail") {
    const explicitDetail = trimmed.match(/^continue:\s*([\s\S]+)$/i)?.[1]?.trim();
    if (explicitDetail) {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      const context = { ...resolved.context, request: `${resolved.context.request}\nOwner clarification: ${explicitDetail.slice(0, 1000)}` };
      return compose(id, context, undefined, false, spoken, sendMode);
    }
    const classified = await arcJson(`Arc asked the owner a clarifying question to finish an email request, and the owner replied. Return JSON {intent} where intent is "answer" if the reply provides info/clarification for the email, "discard" to cancel, or "new_request" if they switched to an unrelated topic.`, {
      originalRequest: pending.context.request.slice(0, 500),
      recipient: pending.context.recipients[0] ?? "",
      reply: trimmed.slice(0, 1000),
    });
    const intent = modelText(classified.intent, 20);
    if (intent === "discard") {
      await resolveTurn(channel, activeId);
      return finishTurn(id, { text: "Cancelled that email request." });
    }
    if (intent === "answer") {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      const context = { ...resolved.context, request: `${resolved.context.request}\nOwner clarification: ${trimmed.slice(0, 1000)}` };
      return compose(id, context, undefined, false, spoken, sendMode);
    }
    return null;
  }

  if (kind === "choices" && pending.choices?.length) {
    const idx = matchChoiceByText(trimmed, pending.choices);
    if (idx >= 0) {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      const chosen = resolved?.choices?.[idx];
      if (!resolved || !chosen) return null;
      return executeChoice(id, channel, resolved, chosen, spoken, sendMode);
    }
  }

  return null;
}

export async function runArc(input: ArcInput): Promise<{ turn: ArcTurn; fresh: boolean }> {
  const { channel, requestKey, message, sessionId } = input;
  const isClearCmd = !input.choice && /^\s*(?:\/new|\/clear|new chat|clear chat)\s*[?.!]?\s*$/i.test(message);
  if (isClearCmd) {
    await clearChannelTurns(channel, sessionId);
  }
  const initialLabel = input.choice ? "Selected an option" : message || (input.attachmentName ? `Attached ${input.attachmentName}` : "Attachment");
  const { turn, fresh } = await startTurn(channel, requestKey, initialLabel, sessionId);
  if (!fresh) return { turn, fresh };
  const { id } = turn;

  async function respond(): Promise<ArcReply> {
    if (isClearCmd) {
      return finishTurn(id, { text: "Started a fresh chat. Your Arc email history is still saved." });
    }
    const sendMode = await getSendMode();

    // 1. Explicit button / inline-keyboard click
    if (input.choice) {
      if (input.choice.index < 0 || input.choice.index > 5) return finishTurn(id, { text: "Choose one of the options Arc offered." });
      if (input.spoken) {
        const peeked = await peekTurn(channel, input.choice.id) as Pending | undefined;
        if (peeked?.draft && peeked.choices?.[input.choice.index]?.action === "send") {
          return finishTurn(id, { text: "Switch to text chat and tap Send now when you’re ready to send that draft." });
        }
      }
      const pending = await resolveTurn(channel, input.choice.id) as Pending | undefined;
      const selected = pending?.choices?.[input.choice.index];
      if (!pending || !selected) return finishTurn(id, { text: "That option expired or was already used." });
      turn.message = selected.label;
      await updateTurnMessage(id, selected.label);
      return executeChoice(id, channel, pending, selected, Boolean(input.spoken), sendMode);
    }

    // 2. Mode toggle and Brain/Memory commands
    const modeCmd = parseModeCommand(message);
    if (modeCmd) return handleModeCommand(id, modeCmd);
    const memCmd = parseMemoryCommand(message);
    if (memCmd) return handleMemoryCommand(id, memCmd);

    const file = await input.file?.();

    // 3. Explicit default-résumé save (PDF with no caption or "save default resume")
    if (file?.type === "application/pdf" && (!message.trim() || /^(?:\/resume|save (?:my |this )?(?:default )?(?:resume|résumé|cv))\s*$/i.test(message.trim()))) {
      const active = await latestPending(channel, sessionId);
      const activePending = active?.pending as Pending | undefined;
      if (active && activePending?.kind === "resume") {
        const resolved = await resolveTurn(channel, active.id) as Pending | undefined;
        if (resolved) {
          const existingDefault = await defaultResume();
          const resume = await saveResume(file, id, !existingDefault);
          return compose(id, { ...resolved.context, resume }, undefined, false, Boolean(input.spoken), sendMode);
        }
      }
      if (active && (activePending?.kind === "draft" || activePending?.kind === "confirm_recent") && activePending.draft && !message.trim()) {
        const resolved = await resolveTurn(channel, active.id) as Pending | undefined;
        if (resolved?.draft) {
          const existingDefault = await defaultResume();
          const resume = await saveResume(file, id, !existingDefault);
          const draft: Draft = { ...resolved.draft, attachment: resume.resume_name };
          return presentDraft(id, `Attached ${resume.resume_name}${!existingDefault ? " (and saved as your default résumé)" : ""}. Tap Send now when ready.`, resolved.context, draft, resume, {
            spoken: Boolean(input.spoken),
            allowRecent: resolved.allowRecent,
          });
        }
      }
      const resume = await saveResume(file, id, true);
      return finishTurn(id, { text: `Saved ${resume.resume_name} as your default résumé PDF. Arc will attach it automatically whenever a role asks for one.` });
    }

    // 4. Natural follow-up to an active pending draft / prompt / choice
    const active = await latestPending(channel, sessionId);
    if (active?.pending) {
      const handled = await handlePendingFollowUp(id, channel, active.id, active.pending as Pending, message, file, Boolean(input.spoken), sendMode);
      if (handled) return handled;
    }

    // 5. Telegram swipe-to-reply to an older draft message
    if (input.replyToText && !file) {
      const repliedDraft = parseDraftFromText(input.replyToText);
      if (repliedDraft && (SEND_CONFIRM_RE.test(message.trim()) || SIMPLE_YES_RE.test(message.trim()))) {
        if (input.spoken) return finishTurn(id, { text: "Switch to text chat and tap Send now when you’re ready." });
        const resume = await defaultResume();
        const attach = /\nAttachment:/i.test(input.replyToText) ? resume : null;
        return dispatchAndRecord(id, { ...emptyContext(), action: "send", recipients: [repliedDraft.to], resume: attach }, repliedDraft, attach);
      }
    }

    // 6. New email / attachment request
    const directAction = ownerAction(message, Boolean(file));
    if (file || directAction !== "inspect") {
      const context = await extract(message, file, id, input.replyToText);
      if (context.action !== "inspect") return compose(id, context, undefined, false, Boolean(input.spoken), sendMode);
      return ask(id, [context.source, context.recipients.length ? `Address found: ${context.recipients.join(", ")}` : "No address verified.", "What would you like to do?"].filter(Boolean).join("\n\n"), context, [
        { label: "Apply by email", action: "send" }, { label: "Draft an email", action: "draft" }, { label: "Summarize only", action: "inspect" },
      ]);
    }

    // 7. Workspace lookup, help, natural email fallback, or casual chat
    const recent = (await history(channel, 6, sessionId)).filter(item => item.id !== id && item.reply);
    const previous = recent.at(-1)?.message.slice(0, 400);
    const conversation = recent.filter(item => item.reply?.conversation).slice(-3).map(item => ({
      user: item.message.slice(0, 600), arc: item.reply!.text.slice(0, 1000),
    }));
    const lookedUp = await arcLookup(message, previous, conversation);
    if (lookedUp.kind === "email") {
      const context = await extract(message, undefined, id, input.replyToText, "draft", lookedUp.recipientHint);
      return compose(id, context, undefined, false, Boolean(input.spoken), sendMode);
    }
    return finishTurn(id, lookedUp.reply);
  }

  let reply: ArcReply;
  try {
    reply = await respond();
  } catch (error) {
    if (!(error instanceof ArcInputError)) console.error("[arc] request failed", channel);
    reply = await finishTurn(id, { text: error instanceof ArcInputError ? error.message : "Arc couldn’t complete this request. Check Arc email history if you requested a send." });
  }
  return { turn: { ...turn, reply }, fresh };
}

/** Direct manual draft edit from the Web Chat inline editor (with optional immediate send). */
export async function editPendingDraft(input: {
  channel: ArcChannel;
  turnId: string;
  to: string;
  subject: string;
  body: string;
  sendNow?: boolean;
  requestKey?: string;
  sessionId?: string | null;
}): Promise<{ draft?: Draft; turn?: ArcTurn }> {
  const to = input.to.trim().toLowerCase();
  const subject = input.subject.trim().slice(0, 170);
  const rawBody = input.body.trim().slice(0, 4500);
  if (!EMAIL.test(to)) throw new ArcInputError("Enter a valid recipient email address.");
  if (!subject || /[\r\n\x00-\x1f\x7f]/.test(subject)) throw new ArcInputError("Enter a single-line subject.");
  if (!rawBody) throw new ArcInputError("Email body cannot be empty.");

  const row = await peekTurnRow(input.channel, input.turnId);
  const pending = row?.pending as Pending | undefined;
  if (!row?.reply || !pending?.draft) throw new ArcInputError("This draft expired or was already sent.");

  const settings = await getSettings();
  const owner = await loadOwnerContext(settings);
  const resume = pending.context.resume;
  if (!validateDraft(subject, rawBody, to, owner, Boolean(resume))) {
    throw new ArcInputError("Check that the email has no HTML tags, unapproved links, or unresolved placeholders.");
  }

  const useFullSignature = Boolean(pending.draft.fullSignature);
  const nextContext: Context = { ...pending.context, recipients: [to] };
  const updatedDraft = buildDraftObject(rawBody, subject, to, settings, nextContext, resume, useFullSignature);

  if (input.sendNow) {
    const resolved = await resolveTurn(input.channel, input.turnId) as Pending | undefined;
    if (!resolved?.draft) throw new ArcInputError("This draft expired or was already sent.");
    const reqKey = input.requestKey || crypto.randomUUID();
    const { turn, fresh } = await startTurn(input.channel, reqKey, "Edited & sent draft", input.sessionId);
    if (!fresh) return { turn };
    const reply = await dispatchAndRecord(turn.id, nextContext, updatedDraft, resume, Boolean(resolved.allowRecent));
    return { turn: { ...turn, reply } };
  }

  const nextReply: ArcReply = { ...row.reply, draft: updatedDraft };
  const nextPending: Pending = { ...pending, context: nextContext, draft: updatedDraft };
  const saved = await updatePendingTurn(input.channel, input.turnId, nextReply, nextPending);
  if (!saved) throw new ArcInputError("This draft expired or was already sent.");
  return { draft: updatedDraft };
}
