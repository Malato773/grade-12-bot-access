import { z } from "zod";
import { getDb, telegramCall } from "./portal.server";
import { PORTAL_URL } from "./portal-links";
import { duringQuietHours, isGroupAdmin, MODERATION_OWNER_ID, spamReason, type ModerationMessage, type ModerationUpdate } from "./telegram-moderation-rules";

const optionsSchema = z.object({ quiet: z.tuple([z.number().min(0).max(1439), z.number().min(0).max(1439)]).nullable().default(null), forwards: z.boolean().default(true) });
const floodSchema = z.array(z.object({ id: z.number().int(), date: z.number(), text: z.string().max(4096) })).max(6);
const cleanupSchema = z.array(z.object({ id: z.number().int(), at: z.number() })).max(30);
function decode<T>(schema: z.ZodType<T>, value: string | undefined, fallback: T): T {
  try { const result = schema.safeParse(JSON.parse(value ?? "null")); return result.success ? result.data : fallback; } catch { return fallback; }
}
async function read(key: string) {
  const db = await getDb();
  const { data, error } = await db.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error("Cannot read group settings");
  return data?.value;
}
async function write(key: string, value: string) {
  const db = await getDb();
  const { error } = await db.from("app_settings").upsert({ key, value });
  if (error) throw new Error("Cannot save group settings");
}
async function claim(id: number) {
  const db = await getDb();
  const { error } = await db.from("app_settings").insert({ key: `telegram_group_event:${id}`, value: "processed" });
  if (error && error.code !== "23505") throw new Error("Cannot record group event");
  return !error;
}

/** An unapproved group gets no school records and no member enforcement. */
export async function handleBotMembership(update: ModerationUpdate) {
  const event = update.my_chat_member;
  if (!event || !["group", "supergroup"].includes(event.chat.type) || !["member", "administrator"].includes(event.new_chat_member.status)) return;
  const approved = await read(`telegram_moderation_approved:${event.chat.id}`);
  const active = await read(`telegram_moderation_group:${event.chat.id}`);
  if (approved === "yes" || active === "enabled" || !(await claim(update.update_id))) return;
  await telegramCall("sendMessage", { chat_id: event.chat.id, text: "🔒 This school bot requires approval from @spaceanduniverse13 before it can serve this group. Please contact the administrator for access. No moderation or student information is available here until approved." });
  await telegramCall("sendMessage", { chat_id: MODERATION_OWNER_ID, text: `Group access requested: ${event.chat.title ?? "Unnamed group"}\nGroup ID: ${event.chat.id}\nAdded by Telegram user: ${event.from.id}\nTo approve, join as an admin and send /moderation_on in that group. No access has been granted.` });
}

export async function handleGroupFeatures(update: ModerationUpdate): Promise<boolean> {
  const message = update.message ?? update.edited_message;
  if (!message) return false;
  const active = await read(`telegram_moderation_group:${message.chat.id}`);
  if (active !== "enabled") return false;
  const optionsKey = `telegram_group_options:${message.chat.id}`;
  const command = (message.text ?? "").trim().split(/\s/)[0]?.split("@")[0];
  if (["/quiet_hours", "/quiet_off", "/forward_on", "/forward_off", "/group_help"].includes(command ?? "")) {
    if (message.from?.id !== MODERATION_OWNER_ID || message.sender_chat) return true;
    const member = await telegramCall("getChatMember", { chat_id: message.chat.id, user_id: MODERATION_OWNER_ID });
    if (!member.ok || !isGroupAdmin(member.result?.status) || !(await claim(update.update_id))) return true;
    const options = decode(optionsSchema, await read(optionsKey), { quiet: null, forwards: true });
    let response = "Owner controls: /quiet_hours HH:MM HH:MM (Ethiopia time), /quiet_off, /forward_on (block incoming forwards), /forward_off, /whois @username. Quiet hours delete non-admin posts without muting. Spam thresholds: 6 posts or 3 identical texts in 10 seconds, muted for 10 minutes. Welcome messages are cleaned after two minutes on the next group update.";
    if (command === "/quiet_hours") {
      const match = /^\/quiet_hours(?:@\w+)?\s+([01]\d|2[0-3]):([0-5]\d)\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(message.text ?? "");
      if (!match) response = "Use /quiet_hours HH:MM HH:MM, for example /quiet_hours 23:00 06:00 (Ethiopia time).";
      else {
        const start = Number(match[1]) * 60 + Number(match[2]); const end = Number(match[3]) * 60 + Number(match[4]);
        if (start === end) response = "Start and end must differ.";
        else { options.quiet = [start, end]; response = "Quiet hours saved in Ethiopia time. Admin posts remain allowed."; }
      }
    } else if (command === "/quiet_off") { options.quiet = null; response = "Quiet hours disabled."; }
    else if (command === "/forward_on" || command === "/forward_off") { options.forwards = command === "/forward_on"; response = options.forwards ? "Incoming forwarded posts from non-admins will be deleted and muted." : "Incoming-forward filtering disabled. Other rules remain active."; }
    await write(optionsKey, JSON.stringify(options));
    await telegramCall("sendMessage", { chat_id: MODERATION_OWNER_ID, text: response });
    return true;
  }
  // Durable cleanup, run only on incoming group activity, never an unreliable process timer.
  const cleanupKey = `telegram_group_cleanup:${message.chat.id}`;
  const queue = decode(cleanupSchema, await read(cleanupKey), []);
  const now = Date.now();
  const remaining = [] as typeof queue;
  for (const item of queue) {
    if (item.at > now) remaining.push(item);
    else {
      const deleted = await telegramCall("deleteMessage", { chat_id: message.chat.id, message_id: item.id });
      if (!deleted.ok) remaining.push(item);
    }
  }
  if (remaining.length !== queue.length) await write(cleanupKey, JSON.stringify(remaining));
  if (!message.new_chat_members && !message.left_chat_member) return false;
  if (!(await claim(update.update_id))) return true;
  await telegramCall("deleteMessage", { chat_id: message.chat.id, message_id: message.message_id });
  const names = message.new_chat_members?.filter((m) => !m.is_bot).map((m) => m.first_name).join(", ");
  if (names) {
    const welcome = await telegramCall("sendMessage", { chat_id: message.chat.id, ...(message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}), text: `👋 Welcome ${names.slice(0, 600)} to ${message.chat.title ?? "our school group"}!\n\nPlease verify using the official portal. Keep posts school-related: no links, forwarded posts, adult content or spam. Your school records stay private.`, reply_markup: { inline_keyboard: [[{ text: "Verify on the school portal", url: PORTAL_URL }]] } });
    if (welcome.ok && welcome.result?.message_id) await write(cleanupKey, JSON.stringify([...remaining.slice(-29), { id: welcome.result.message_id, at: now + 120000 }]));
  }
  return true;
}

export async function additionalViolation(message: ModerationMessage, edited: boolean) {
  const options = decode(optionsSchema, await read(`telegram_group_options:${message.chat.id}`), { quiet: null, forwards: true });
  if (options.forwards && (message.forward_origin || message.forward_date)) return { reason: "Forwarded post by a non-admin", quiet: false, temporary: false };
  if (options.quiet && duringQuietHours(new Date(), ...options.quiet)) return { reason: "Post during group quiet hours", quiet: true, temporary: false };
  if (edited || !message.from) return null;
  const key = `telegram_group_flood:${message.chat.id}:${message.from.id}`;
  const db = await getDb();
  for (let attempt = 0; attempt < 3; attempt++) {
    const old = await read(key);
    const events = decode(floodSchema, old, []).filter((e) => e.date > message.date - 10 && e.id !== message.message_id);
    const text = (message.text ?? message.caption ?? "").normalize("NFKC").trim().toLowerCase();
    const next = [...events, { id: message.message_id, date: message.date, text }].slice(-6);
    const result = old === undefined
      ? await db.from("app_settings").insert({ key, value: JSON.stringify(next) }).select("key")
      : await db.from("app_settings").update({ value: JSON.stringify(next) }).eq("key", key).eq("value", old).select("key");
    if (result.error?.code === "23505") continue;
    if (result.error) throw new Error("Cannot record spam checks");
    if (!result.data?.length) continue;
    const reason = spamReason(next, message);
    return reason ? { reason, quiet: false, temporary: true } : null;
  }
  return null;
}