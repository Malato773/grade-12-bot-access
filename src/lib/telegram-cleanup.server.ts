import { z } from "zod";
import { getDb, telegramCall } from "./portal.server";

export const NOTICE_TTL_MS = 45000;
const itemSchema = z.object({ chat: z.number().int().negative(), message: z.number().int().positive(), due: z.number(), expires: z.number() });
export async function queueTemporaryNotice(chat: number, message: number) {
  const db = await getDb();
  const due = Date.now() + NOTICE_TTL_MS;
  const { error } = await db.from("app_settings").upsert({ key: `telegram_notice:${String(due).padStart(13, "0")}:${chat}:${message}`, value: JSON.stringify({ chat, message, due, expires: due + 47 * 3600000 }) });
  if (error) throw new Error("Cannot schedule temporary notice cleanup");
}
export async function cleanupTemporaryNotices() {
  const db = await getDb();
  const now = Date.now();
  const { data, error } = await db.from("app_settings").select("key,value").like("key", "telegram_notice:%").lt("key", `telegram_notice:${String(now + 1).padStart(13, "0")}:`).order("key").limit(20);
  if (error) throw new Error("Cannot read temporary notices");
  for (const row of data ?? []) {
    const item = itemSchema.safeParse(JSON.parse(row.value));
    if (!item.success || item.data.due > now) continue;
    const result = await telegramCall("deleteMessage", { chat_id: item.data.chat, message_id: item.data.message });
    if (result.ok || item.data.expires < now || result.description?.toLowerCase().includes("message to delete not found")) {
      const removed = await db.from("app_settings").delete().eq("key", row.key).eq("value", row.value);
      if (removed.error) throw new Error("Cannot complete notice cleanup");
    }
  }
}