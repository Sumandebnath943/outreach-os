import "server-only";

export const arcConfig = {
  enabled: () => process.env.ARC_ENABLED === "true",
  live: () => process.env.ARC_LIVE_SEND === "true",
  testRecipient: () => (process.env.ARC_TEST_RECIPIENT || "").trim().toLowerCase(),
  key: () => (process.env.ARC_GROQ_API_KEY || "").trim(),
  textModel: () => process.env.ARC_TEXT_MODEL || "openai/gpt-oss-20b",
  visionModel: () => process.env.ARC_VISION_MODEL || "qwen/qwen3.8-27b",
  speechKey: () => (process.env.ARC_GEMINI_TTS_KEY || "").trim(),
  telegramSecret: () => process.env.ARC_TELEGRAM_SECRET || "",
  telegramOwner: () => process.env.ARC_TELEGRAM_OWNER_ID || "",
  telegramChat: () => process.env.ARC_TELEGRAM_CHAT_ID || "",
  profile: () => (process.env.ARC_WRITING_PROFILE || "").trim().slice(0, 5000),
  dailyLimit: () => Math.min(5, Math.max(1, Number(process.env.ARC_DAILY_LIMIT) || 2)),
};
