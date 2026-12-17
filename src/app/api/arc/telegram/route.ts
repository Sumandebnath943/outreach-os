import { receiveArcTelegram, telegramSecretMatches } from "@/lib/server/arc/telegram";
import { fail, ok } from "@/lib/server/http";

export const maxDuration = 90;

export async function POST(request: Request) {
  if (!telegramSecretMatches(request.headers.get("X-Telegram-Bot-Api-Secret-Token"))) return fail("Unauthorized", 401);
  try {
    const update = await request.json();
    await receiveArcTelegram(update);
    return ok({ ok: true });
  } catch {
    console.error("[arc] Telegram request failed");
    return fail("Arc could not process this update.", 500);
  }
}
