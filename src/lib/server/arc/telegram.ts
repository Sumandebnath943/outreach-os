import "server-only";
import { ARC_FILE_LIMIT, ARC_MESSAGE_LIMIT } from "@/lib/arc";
import { safeEqual } from "@/lib/session";
import { env } from "../env";
import { runArc } from "./agent";
import { arcConfig } from "./config";
import { richTextToTelegramHtml } from "./email-format";
import { readArcFile } from "./files";
import { ArcInputError } from "./model";

type TelegramFile = { file_id: string; file_size?: number; file_name?: string };
type TelegramReplyRef = { text?: string; caption?: string };
type TelegramMessage = {
  message_id?: number;
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  caption?: string;
  photo?: TelegramFile[];
  document?: TelegramFile;
  reply_to_message?: TelegramReplyRef;
};
type Update = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: { id: string; data?: string; from: { id: number }; message?: TelegramMessage };
};

export function telegramSecretMatches(candidate: string | null): boolean {
  const secret = arcConfig.telegramSecret();
  return Boolean(arcConfig.enabled() && secret && candidate && safeEqual(secret, candidate));
}

export function isArcTelegramOwner(message: TelegramMessage | undefined, sender?: number): boolean {
  const owner = arcConfig.telegramOwner();
  return Boolean(message?.chat?.type === "private" && owner && String(message.chat.id) === (arcConfig.telegramChat() || env.telegramChatId())
    && String(sender ?? message.from?.id) === owner);
}

async function telegramCall<T>(method: string, body: object): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${env.telegramBotToken()}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok || result.ok !== true) throw new Error("Telegram did not accept Arc request");
  return result.result as T;
}

async function download(file: TelegramFile) {
  if (!file.file_id || (file.file_size ?? 0) > ARC_FILE_LIMIT) throw new ArcInputError("Please send a PNG, JPEG or PDF up to 8 MB.");
  const remote = await telegramCall<{ file_path?: string }>("getFile", { file_id: file.file_id });
  if (!remote.file_path || !/^[a-z0-9_./-]+$/i.test(remote.file_path) || remote.file_path.includes("..")) throw new ArcInputError("Telegram couldn’t provide that file. Please upload it again.");
  const response = await fetch(`https://api.telegram.org/file/bot${env.telegramBotToken()}/${remote.file_path}`, { signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!response.ok || !response.body) throw new ArcInputError("Telegram couldn’t download that file. Please upload it again.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > ARC_FILE_LIMIT) {
      await reader.cancel();
      throw new ArcInputError("Please send a smaller file, up to 8 MB.");
    }
    chunks.push(chunk.value);
  }
  return readArcFile(Buffer.concat(chunks), file.file_name || "Telegram screenshot");
}

type TgButton = { text: string; callback_data?: string; url?: string };

function buildChoiceRows(turnId: string, choices: string[] | undefined): TgButton[][] {
  if (!choices?.length) return [];
  const items: TgButton[] = choices.slice(0, 6).map((label, i) => ({ text: label.slice(0, 64), callback_data: `a:${turnId}:${i}` }));
  // Put 2 short action buttons (e.g. "Send now" + "Discard") side-by-side for faster mobile tapping.
  if (items.length === 2 && items.every(item => item.text.length <= 22)) return [items];
  return items.map(item => [item]);
}

export async function receiveArcTelegram(update: Update) {
  if (!env.telegramBotToken() || !Number.isSafeInteger(update?.update_id)) return;
  const callback = update.callback_query;
  const message = callback ? callback.message : update.message;
  if (!message || !isArcTelegramOwner(message, callback?.from?.id)) return;
  const selection = callback?.data?.match(/^a:([0-9a-f-]{36}):([0-5])$/);
  if (callback && !selection) return;
  if (callback) {
    await telegramCall("answerCallbackQuery", { callback_query_id: callback.id, text: "Working…" }).catch(() => undefined);
    if (message.message_id) {
      void telegramCall("editMessageReplyMarkup", {
        chat_id: message.chat.id,
        message_id: message.message_id,
        reply_markup: { inline_keyboard: [] },
      }).catch(() => undefined);
    }
  }
  const choice = selection ? { id: selection[1], index: Number(selection[2]) } : undefined;
  const file = callback ? undefined : message.document || message.photo?.at(-1);
  const text = callback ? "" : (message.text || message.caption || "").slice(0, ARC_MESSAGE_LIMIT);
  const replyToText = callback ? undefined : (message.reply_to_message?.text || message.reply_to_message?.caption || "").slice(0, 4000) || undefined;
  if (!text && !file && !choice) return;

  // Show typing indicator while Arc thinks or calls Gmail.
  void telegramCall("sendChatAction", { chat_id: message.chat.id, action: "typing" }).catch(() => undefined);

  const { turn, fresh } = await runArc({
    channel: "telegram",
    requestKey: String(update.update_id),
    message: text,
    choice,
    replyToText,
    attachmentName: file?.file_name,
    file: file ? () => download(file) : undefined,
  });
  if (!fresh || !turn.reply) return;
  const { draft, links, choices } = turn.reply;
  if (/^\/arc\s*$/i.test(text)) {
    await telegramCall("sendMessage", { chat_id: message.chat.id, text: "Meet Arc ✨", reply_markup: { inline_keyboard: [[{ text: "Open Arc and meet your mascot", url: `${env.appBaseUrl()}/arc` }]] } }).catch(() => undefined);
  }
  const buttons: TgButton[][] = buildChoiceRows(turn.id, choices);
  for (const link of (links ?? []).slice(0, 3)) buttons.push([{ text: link.label.slice(0, 64), url: link.href.startsWith("/") ? `${env.appBaseUrl()}${link.href}` : link.href }]);

  const useRichHtml = Boolean(draft?.richBody);
  const draftPlain = draft ? `\n\nTo: ${draft.to}\nSubject: ${draft.subject}${draft.attachment ? `\nAttachment: ${draft.attachment}` : ""}\n\n${draft.body}` : "";
  const draftRich = draft?.richBody ? `\n\nTo: ${draft.to}\nSubject: ${draft.subject}${draft.attachment ? `\nAttachment: ${draft.attachment}` : ""}\n\n${draft.richBody}` : "";
  const htmlReply = useRichHtml ? richTextToTelegramHtml(`${turn.reply.text}${draftRich}`) : "";

  if (useRichHtml && htmlReply.length <= 3900) {
    try {
      await telegramCall("sendMessage", {
        chat_id: message.chat.id,
        text: htmlReply,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
      });
      return;
    } catch { /* Fallback to plain text if Telegram rejects HTML formatting. */ }
  }

  const reply = `${turn.reply.text}${draftPlain}`;
  const parts = reply.match(/[\s\S]{1,3800}/gu) ?? [];
  for (const [index, part] of parts.entries()) await telegramCall("sendMessage", {
    chat_id: message.chat.id, text: part, link_preview_options: { is_disabled: true },
    ...(index === parts.length - 1 && buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
}
