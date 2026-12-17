export type ArcChannel = "web" | "telegram";
export type ArcSendMode = "auto" | "approval";
export type ArcLink = { label: string; href: string };
export type ArcSession = { id: string; title: string; updatedAt: string; legacy?: boolean };
export type ArcMemoryCategory = "identity" | "experience" | "projects" | "positioning" | "guardrails" | "note";
export type ArcMemoryItem = {
  id: string;
  category: ArcMemoryCategory;
  title: string;
  content: string;
  pinned: boolean;
  updatedAt: string;
};
export type ArcDraft = {
  to: string;
  subject: string;
  /** Plain-text email body (used in text/plain MIME and fallback previews). */
  body: string;
  /** Full HTML email body including hyperlinked anchor text and styled signature (used in text/html MIME). */
  html?: string;
  /** Clean Markdown-style body with [label](url) links for rich Web/Telegram rendering. */
  richBody?: string;
  /** Whether the full executive editorial signature is attached. */
  fullSignature?: boolean;
  /** Optional funnel tracking metadata for professional / application sends. */
  leadId?: string;
  company?: string;
  recipientName?: string;
  roleTitle?: string;
  /** Same-thread reply headers for Arc follow-ups. */
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  attachment?: string;
};
export type ArcReply = {
  text: string;
  conversation?: true;
  voiceMood?: "calm";
  links?: ArcLink[];
  choices?: string[];
  draft?: ArcDraft;
};
export type ArcTurn = { id: string; message: string; reply: ArcReply | null; sessionId?: string | null };

export const ARC_FILE_LIMIT = 8 * 1024 * 1024;
export const ARC_IMAGE_TYPES = ["image/jpeg", "image/png"];
export const ARC_MESSAGE_LIMIT = 14_000;
export const ARC_PUCK_TEXT_LIMIT = 1200;
export const ARC_VOICE_SAMPLE_RATE = 16_000;
export const ARC_VOICE_MAX_SECONDS = 20;
export const ARC_VOICE_MAX_BYTES = 44 + ARC_VOICE_SAMPLE_RATE * ARC_VOICE_MAX_SECONDS * 2;
