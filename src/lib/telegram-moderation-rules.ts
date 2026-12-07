import { z } from "zod";

// Pin the owner's already-registered Telegram identity, not a transferable username.
export const MODERATION_OWNER_ID = 7960720502;
// Recorded private bot identity of bhsss_admin; usernames can be reassigned.
export const TRUSTED_SCHOOL_ADMIN_ID = 8604302925;
export const telegramMessageSchema = z.object({
  message_id: z.number().int().positive(),
  date: z.number().int().nonnegative(),
  chat: z.object({ id: z.number().int().safe(), type: z.enum(["private", "group", "supergroup", "channel"]), title: z.string().max(256).optional() }),
  from: z.object({ id: z.number().int().positive().safe(), is_bot: z.boolean().optional(), username: z.string().max(64).optional(), first_name: z.string().max(256).optional(), last_name: z.string().max(256).optional() }).optional(),
  sender_chat: z.object({ id: z.number().int().safe() }).optional(),
  message_thread_id: z.number().int().positive().optional(),
  forward_origin: z.object({ type: z.string() }).optional(),
  forward_date: z.number().int().optional(),
  new_chat_members: z.array(z.object({ id: z.number().int().safe(), is_bot: z.boolean().optional(), first_name: z.string().max(256) })).max(100).optional(),
  left_chat_member: z.object({ id: z.number().int().safe() }).optional(),
  text: z.string().max(4096).optional(),
  caption: z.string().max(4096).optional(),
  photo: z.array(z.object({ file_id: z.string().min(1).max(512), width: z.number(), height: z.number() })).max(20).optional(),
  document: z.object({ file_id: z.string().min(1).max(512) }).optional(),
  entities: z.array(z.object({ type: z.string().max(64) })).max(100).optional(),
  caption_entities: z.array(z.object({ type: z.string().max(64) })).max(100).optional(),
});
export const telegramUpdateSchema = z.object({
  update_id: z.number().int().nonnegative().safe(),
  chat_join_request: z.object({
    chat: telegramMessageSchema.shape.chat,
    from: z.object({ id: z.number().int().positive().safe(), is_bot: z.boolean().optional(), username: z.string().max(64).optional(), first_name: z.string().max(256), last_name: z.string().max(256).optional() }),
    user_chat_id: z.number().int().positive().safe(),
    date: z.number().int().nonnegative(),
  }).optional(),
  message: telegramMessageSchema.extend({ reply_to_message: telegramMessageSchema.optional() }).optional(),
  edited_message: telegramMessageSchema.optional(),
  my_chat_member: z.object({
    chat: telegramMessageSchema.shape.chat,
    from: z.object({ id: z.number().int().safe() }),
    new_chat_member: z.object({ status: z.string().max(64) }),
  }).optional(),
  callback_query: z.object({
    id: z.string().min(1).max(256),
    from: z.object({ id: z.number().int().positive().safe() }),
    data: z.string().max(64).optional(),
    message: telegramMessageSchema.optional(),
  }).optional(),
});
export type ModerationMessage = z.infer<typeof telegramMessageSchema>;
export type ModerationUpdate = z.infer<typeof telegramUpdateSchema>;

export function ethiopiaTime(date: Date) {
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Addis_Ababa", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date)} EAT (UTC+3)`;
}

export function violationReason(message: ModerationMessage): string | null {
  const text = `${message.text ?? ""} ${message.caption ?? ""}`.normalize("NFKC");
  const entities = [...(message.entities ?? []), ...(message.caption_entities ?? [])];
  if (entities.some((e) => e.type === "url" || e.type === "text_link") || /(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/|\b[a-z0-9-]+\.(?:com|net|org|xyz|me|io|site)\b)/i.test(text)) return "Link posted by a non-admin";
  // Deliberately narrow: no broad words such as 'sex' that punish school discussions.
  if (/\b(?:porn(?:ography|ographic|hub)?|xxx|xvideos|xnxx|onlyfans|nudes?)\b/i.test(text)) return "Explicit adult-content text or caption";
  return null;
}

export const MUTED_PERMISSIONS = {
  can_send_messages: false, can_send_audios: false, can_send_documents: false,
  can_send_photos: false, can_send_videos: false, can_send_video_notes: false,
  can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false,
  can_add_web_page_previews: false, can_change_info: false, can_invite_users: false, can_pin_messages: false, can_manage_topics: false,
};
export function isGroupAdmin(status: string | undefined) {
  return status === "creator" || status === "administrator";
}

export function duringQuietHours(date: Date, start: number, end: number) {
  const minute = ((date.getUTCHours() + 3) % 24) * 60 + date.getUTCMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function spamReason(events: { date: number; id: number; text: string }[], message: ModerationMessage) {
  const recent = events.filter((e) => e.date <= message.date && e.date > message.date - 10);
  if (recent.length >= 6) return "Message flood (6 messages within 10 seconds)";
  const text = (message.text ?? message.caption ?? "").normalize("NFKC").trim().toLowerCase();
  if (text && recent.filter((e) => e.text === text).length >= 3) return "Repeated copy-paste spam (3 copies within 10 seconds)";
  return null;
}