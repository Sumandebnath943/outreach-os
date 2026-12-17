import "server-only";
import type { ArcChannel, ArcReply, ArcSendMode, ArcTurn } from "@/lib/arc";
import { getSettings } from "../db";
import { findOosRecipients, loadOwnerContext, type OwnerContext } from "./context";
import { addresses, dispatch, EMAIL } from "./delivery";
import { arcImage, defaultResume, saveResume, type ArcFile, type Resume } from "./files";
import { arcLookup } from "./lookup";
import { arcJson, ArcInputError, modelText } from "./model";
import { clearChannelTurns, finishTurn, getSendMode, history, latestPending, peekTurn, resolveTurn, setSendMode, startTurn, updateTurnMessage } from "./store";

type Action = "send" | "draft" | "inspect";
type Draft = NonNullable<ArcReply["draft"]>;
type Context = {
  action: Action; request: string; source: string; recipients: string[]; recipientHint?: string;
  application: boolean; resume: Resume | null; requiresResume: boolean; subject: string;
};
type Choice = {
  label: string;
  action?: Action | "discard" | "set_mode";
  recipient?: string;
  skipResume?: boolean;
  allowRecent?: boolean;
  skipReview?: boolean;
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

const QUICK_COMMAND_RE = /^\s*(?:\/(?:pipeline|today|history|help|start|arc|mode|auto|approval|new|clear)|pipeline (?:summary|snapshot)|today['’]?s activity|arc (?:email|send) history)\s*[?.!]?\s*$/i;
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
  // Multi-line message where user says "apply" / "send" / "draft" on a short first line alongside a pasted address below.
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

function appendSignature(body: string, signature: string, senderName: string): string {
  const trimmed = body.trim();
  const escaped = senderName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // If the model accidentally appended the sender name at the end, replace it cleanly with the chosen signature.
  const withoutTrailingName = escaped
    ? trimmed.replace(new RegExp(`(?:\\n\\s*)+(?:(?:best(?:\\s+regards)?|regards|thanks|thank you|cheers|warm regards|sincerely),?\\s*\\n+)?${escaped}\\s*$`, "i"), match => {
      const signOff = match.match(/(best(?:\s+regards)?|regards|thanks|thank you|cheers|warm regards|sincerely),?/i)?.[0];
      return signOff ? `\n\n${signOff}` : "";
    }).trim()
    : trimmed;
  return `${withoutTrailingName}\n\n${signature}`;
}

function validateDraft(subject: string, body: string, to: string, approvedLinks: string[], hasResume: boolean): boolean {
  const bodyLinks = body.match(/https?:\/\/[^\s<>\])]+/gi) ?? [];
  return Boolean(
    subject && body
    && !/[\r\n\x00-\x1f\x7f]/.test(subject)
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)
    && !/\[[^\]]{1,80}\]|\{\{[^}]+\}\}|<\/?[a-z][^>]*>/i.test(body)
    && !bodyLinks.some(link => !approvedLinks.includes(link.replace(/[.,;)]+$/, "")))
    && !addresses(body).some(address => address !== to)
    && (hasResume || !/\battach\w*\b.{0,25}\b(?:resume|résumé|cv)\b|\b(?:resume|résumé|cv)\b.{0,25}\battach\w*\b/is.test(body)),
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
  // Keep draft active for easy edits/recipient change even when blocked (pilot/draft_mode/error).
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
    arcJson("Read this screenshot as a potential hiring notice. Return {company, role, summary, exactSubject, requiresResume, emails, unclear}. emails lists only literal readable addresses from the original pixels. Use [] and unclear=true for incomplete or ambiguous characters. requiresResume is true when the notice explicitly asks for a résumé or CV as a file. exactSubject is an explicitly required subject line or empty.", {}, image),
    arcJson("Independently transcribe every complete and legible email address visible in the image. Preserve each character; never repair or guess. Return {emails:[], unclear:boolean}. Mark unclear if a plausible address has any unreadable portion.", {}, image),
  ]) : null;

  let recipients = explicit.length ? explicit : addresses(message);
  if (!recipients.length && replyToText) recipients = addresses(replyToText);
  if (vision && !recipients.length) {
    const first = imageAddresses(vision[0].emails).sort();
    const second = imageAddresses(vision[1].emails).sort();
    if (vision.every(read => read.unclear === false) && JSON.stringify(first) === JSON.stringify(second)) recipients = first;
  }
  const sourceParts = vision
    ? [rest.join("\n"), replyToText ?? "", modelText(vision[0].company, 150), modelText(vision[0].role, 150), modelText(vision[0].summary, 2200)]
    : [rest.join("\n"), replyToText ?? ""];
  const source = sourceParts.filter(Boolean).join("\n");
  const requiresResume = vision?.[0].requiresResume === true
    || (!/\b(?:without|do not attach|don['’]t attach)\b[^\n]{0,25}\b(?:resume|résumé|cv)\b/i.test(firstLine)
      && /\b(?:attach|send|include|requires?|with|upload)\b[^\n]{0,65}\b(?:resume|résumé|cv)\b/i.test(message));
  const resume = file?.type === "application/pdf" ? await saveResume(file, id, false) : null;
  const requiredSubject = source.match(/^\s*(?:email subject(?: line)?|subject(?: line)?)\s*:\s*([^\r\n]+)$/im)?.[1];
  const hint = recipientHint || (!recipients.length ? extractRecipientHint(firstLine) : undefined);
  return {
    action, request: firstLine, source, recipients, recipientHint: hint,
    application, requiresResume, resume, subject: modelText(vision?.[0].exactSubject ?? requiredSubject, 170),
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
      "This email needs a résumé PDF. Attach the PDF in your next message, or tap below to send without it.",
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
  const candidate = await arcJson(`Write this one-off email. The chosen recipient and whether a résumé is attached are fixed.
Return JSON {subject, body, style, question}.
- style is "casual" for brief/informal/test notes (where a simple name sign-off fits) or "professional" for job applications, recruiter outreach, and networking.
- ALWAYS draft a complete, concise subject and plain-text body whenever the owner gave any topic, message, or job context—even a short one. Never ask for a subject or body when you can write one.
- Set question ONLY if the request genuinely has zero topic or purpose (leave subject/body empty in that case).
- For job applications or professional outreach, use relevant verified facts from approvedProfile. For casual or test notes, keep it brief and natural—do NOT insert career credentials.
- Do not include a signature, placeholders, HTML, or additional email addresses. Use approvedLinks only when they genuinely help the email.`, {
    ownerRequest: context.request, jobSource: context.source, recipient: to,
    approvedProfile: casualHint ? "" : owner.profile,
    senderName: settings.sender_name, approvedLinks: owner.approvedLinks,
    attachResume: Boolean(resume), requiredSubject: context.subject,
  });
  const question = modelText(candidate.question, 250);
  if (question) {
    return askForDetail(id, question, { ...context, recipients: [to], resume }, "detail", [{ label: "Discard", action: "discard" }]);
  }
  const subject = context.subject || modelText(candidate.subject, 170);
  const rawBody = modelText(candidate.body, 4500);
  if (!validateDraft(subject, rawBody, to, owner.approvedLinks, Boolean(resume))) {
    return finishTurn(id, { text: "The draft didn’t pass Arc’s send checks. Please restate the key details and try again." });
  }
  const style = modelText(candidate.style, 20).toLowerCase();
  const useFullSignature = !casualHint && (style === "professional" || context.application || Boolean(context.source.trim()));
  const signature = useFullSignature ? owner.fullSignature : owner.shortSignature;
  const draft: Draft = {
    to,
    subject,
    body: appendSignature(rawBody, signature, settings.sender_name || "Suman Debnath"),
    attachment: resume?.resume_name,
  };

  if (spoken) {
    return presentDraft(id, "Here’s your draft. Switch to text chat and select Send this draft when you’re ready.", context, draft, resume, { spoken: true });
  }
  if (context.action !== "send") {
    return presentDraft(id, "Here’s your draft. Tap Send now, or reply with any edits.", context, draft, resume);
  }
  if (sendMode === "approval") {
    return presentDraft(id, "Approval gate is on — review and tap Send now, or reply with any edits.", context, draft, resume);
  }
  return reviewAndSend(id, context, draft, resume, owner);
}

async function reviewAndSend(id: string, context: Context, draft: Draft, resume: Resume | null, owner: OwnerContext): Promise<ArcReply> {
  const review = await arcJson(`Review this proposed email against the owner's request, job source and approved profile.
Return {pass:boolean, question:string}.
- pass is true when the email fulfills the owner's request accurately without fabricating credentials, naming the wrong company/role, or breaking attachment/link consistency.
- Simple, casual, or test notes requested by the owner do NOT need a job source, role, or employer—pass them as long as they accurately reflect what the owner asked.
- Set pass=false ONLY for a genuine material defect (wrong role/company, unsupported factual claim, or missing critical detail) and give one short sentence in question.`, {
    request: context.request, source: context.source, profile: owner.profile, requiredSubject: context.subject, approvedLinks: owner.approvedLinks, draft,
  });
  if (review.pass !== true) {
    const note = modelText(review.question, 250) || "I flagged a detail on this draft. Tap Send anyway to send as-is, or reply with edits.";
    return presentDraft(id, note, context, draft, resume, { sendLabel: "Send anyway", skipReview: true });
  }
  return dispatchAndRecord(id, context, draft, resume);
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
Keep everything the owner did not ask to change. Do not add placeholders, HTML, or extra email addresses. Leave the signature to the server (do not include a signature block in body). style is "professional" or "casual".`, {
    currentDraft: current, instructions, recipient: to,
    approvedProfile: owner.profile, approvedLinks: owner.approvedLinks, attachResume: Boolean(resume),
  });
  const subject = modelText(updated.subject, 170) || current.subject;
  const rawBody = modelText(updated.body, 4500);
  if (!validateDraft(subject, rawBody, to, owner.approvedLinks, Boolean(resume))) {
    return presentDraft(id, "That edit didn’t pass Arc’s send checks—keeping your previous draft below. Try rephrasing the edit.", pending.context, current, pending.context.resume);
  }
  const style = modelText(updated.style, 20).toLowerCase();
  const wantsFull = /\bfull signature|include links|add links\b/i.test(instructions)
    || (!/\bshort signature|no signature|just my name\b/i.test(instructions) && (style === "professional" || pending.context.application));
  const signature = wantsFull ? owner.fullSignature : owner.shortSignature;
  const draft: Draft = {
    to,
    subject,
    body: appendSignature(rawBody, signature, settings.sender_name || "Suman Debnath"),
    attachment: resume?.resume_name,
  };
  const nextContext: Context = { ...pending.context, recipients: [to], resume, request: `${pending.context.request}\nEdit: ${instructions.slice(0, 400)}` };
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
  if (/^(?:draft|draft it|draft only|draft an email)$/.test(clean)) {
    const idx = choices.findIndex(c => c.action === "draft");
    if (idx >= 0) return idx;
  }
  if (/^(?:summarize|summary|summarize only)$/.test(clean)) {
    const idx = choices.findIndex(c => c.action === "inspect");
    if (idx >= 0) return idx;
  }
  return -1;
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
  const context = { ...pending.context, action: (selected.action as Action | undefined) ?? pending.context.action };
  if (pending.draft && selected.action === "send") {
    if (spoken) {
      // Keep the draft actionable when spoken.
      return presentDraft(id, "Switch to text chat and tap Send now when you’re ready to send that draft.", context, pending.draft, context.resume, { spoken: true });
    }
    const allowRecent = Boolean(selected.allowRecent || pending.allowRecent);
    // Explicit human click on a shown draft dispatches directly without nagging review.
    return dispatchAndRecord(id, context, pending.draft, context.resume, allowRecent);
  }
  if (selected.action === "inspect") return finishTurn(id, { text: context.source || "No readable job details were found." });
  if (selected.action === "send" && pending.context.action === "inspect") context.application = true;
  // When user clicked "Apply by email" on a poster in approval mode, honor approval mode cleanly.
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
  if (QUICK_COMMAND_RE.test(message) || parseModeCommand(message)) return null;
  // New image upload starts a fresh task instead of hijacking an older pending draft.
  if (file && file.type !== "application/pdf") return null;

  const trimmed = message.trim();
  const kind: PendingKind = pending.kind ?? (pending.draft ? "draft" : pending.choices?.length ? "choices" : "detail");

  if (DISCARD_RE.test(trimmed)) {
    await resolveTurn(channel, activeId);
    return finishTurn(id, { text: "Cancelled that request." });
  }

  // 1. Waiting for a recipient email address (no "Use " prefix needed!)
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

  // 2. Waiting for a résumé PDF (no "Use this résumé" caption needed!)
  if (kind === "resume") {
    if (file?.type === "application/pdf") {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      const resume = await saveResume(file, id, false);
      return compose(id, { ...resolved.context, resume }, undefined, false, spoken, sendMode);
    }
    if (/\b(?:skip|without|no)\b.*\b(?:resume|résumé|cv)?\b/i.test(trimmed)) {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      return compose(id, resolved.context, undefined, true, spoken, sendMode);
    }
    return null;
  }

  // 3. Waiting on a draft / confirm_recent (supports "Send it", "Yes", PDF attach, or natural edits!)
  if ((kind === "draft" || kind === "confirm_recent") && pending.draft) {
    if (file?.type === "application/pdf") {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved?.draft) return null;
      const resume = await saveResume(file, id, false);
      const draft: Draft = { ...resolved.draft, attachment: resume.resume_name };
      return presentDraft(id, `Attached ${resume.resume_name} to your draft. Tap Send now when ready.`, resolved.context, draft, resume, {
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
    // If user explicitly started a brand-new email request (with an email address and no edit words), don't hijack it as an edit.
    const newEmails = addresses(trimmed);
    if (newEmails.length > 0 && ownerAction(trimmed) !== "inspect" && !/\b(?:instead|change|switch|update|wrong)\b/i.test(trimmed)) {
      return null;
    }
    // Fast natural edit detection or LLM intent classification against the active draft.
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

  // 4. Waiting on a clarifying detail (no "Continue:" prefix needed!)
  if (kind === "detail") {
    const explicitDetail = trimmed.match(/^continue:\s*([\s\S]+)$/i)?.[1]?.trim();
    if (explicitDetail) {
      const resolved = await resolveTurn(channel, activeId) as Pending | undefined;
      if (!resolved) return null;
      const context = { ...resolved.context, request: `${resolved.context.request}\nOwner clarification: ${explicitDetail.slice(0, 1000)}` };
      return compose(id, context, undefined, false, spoken, sendMode);
    }
    // Check if the user answered our question vs switched to an unrelated topic.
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

  // 5. Waiting on multiple-choice selection (accepts natural text replies as well as button clicks!)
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

    // 2. Mode toggle commands (/mode, /auto, /approval, "switch to approval mode")
    const modeCmd = parseModeCommand(message);
    if (modeCmd) return handleModeCommand(id, modeCmd);

    const file = await input.file?.();

    // 3. Explicit default-résumé save (PDF with no caption or "save default resume")
    if (file?.type === "application/pdf" && (!message.trim() || /^(?:\/resume|save (?:my |this )?(?:default )?(?:resume|résumé|cv))\s*$/i.test(message.trim()))) {
      // Only treat bare PDF as default-resume save if we aren't currently waiting for a one-off email résumé!
      const active = await latestPending(channel, sessionId);
      const activePending = active?.pending as Pending | undefined;
      if (active && activePending?.kind === "resume") {
        const resolved = await resolveTurn(channel, active.id) as Pending | undefined;
        if (resolved) {
          const resume = await saveResume(file, id, false);
          return compose(id, { ...resolved.context, resume }, undefined, false, Boolean(input.spoken), sendMode);
        }
      }
      if (active && (activePending?.kind === "draft" || activePending?.kind === "confirm_recent") && activePending.draft && !message.trim()) {
        const resolved = await resolveTurn(channel, active.id) as Pending | undefined;
        if (resolved?.draft) {
          const resume = await saveResume(file, id, false);
          const draft: Draft = { ...resolved.draft, attachment: resume.resume_name };
          return presentDraft(id, `Attached ${resume.resume_name} to your draft. Tap Send now when ready.`, resolved.context, draft, resume, {
            spoken: Boolean(input.spoken),
            allowRecent: resolved.allowRecent,
          });
        }
      }
      const resume = await saveResume(file, id, true);
      return finishTurn(id, { text: `Saved ${resume.resume_name} as your default résumé PDF.` });
    }

    // 4. Natural follow-up to an active pending draft / prompt / choice (works without robotic prefixes!)
    const active = await latestPending(channel, sessionId);
    if (active?.pending) {
      const handled = await handlePendingFollowUp(id, channel, active.id, active.pending as Pending, message, file, Boolean(input.spoken), sendMode);
      if (handled) return handled;
    }

    // 5. Telegram swipe-to-reply to an older draft message (even if >30 min old)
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
      // Natural phrasing caught by router always drafts first with a 1-tap Send now button (preserving security boundary).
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
