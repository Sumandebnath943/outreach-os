export type ArcChannel = "web" | "telegram";
export type ArcSendMode = "auto" | "approval";
export type ArcLink = { label: string; href: string };
export type ArcSession = { id: string; title: string; updatedAt: string; legacy?: boolean };
export type ArcReply = {
  text: string;
  conversation?: true;
  voiceMood?: "calm";
  links?: ArcLink[];
  choices?: string[];
  draft?: { to: string; subject: string; body: string; attachment?: string };
};
export type ArcTurn = { id: string; message: string; reply: ArcReply | null; sessionId?: string | null };

export const ARC_FILE_LIMIT = 8 * 1024 * 1024;
export const ARC_IMAGE_TYPES = ["image/jpeg", "image/png"];
export const ARC_MESSAGE_LIMIT = 14_000;
export const ARC_PUCK_TEXT_LIMIT = 1200;
export const ARC_VOICE_SAMPLE_RATE = 16_000;
export const ARC_VOICE_MAX_SECONDS = 20;
export const ARC_VOICE_MAX_BYTES = 44 + ARC_VOICE_SAMPLE_RATE * ARC_VOICE_MAX_SECONDS * 2;
