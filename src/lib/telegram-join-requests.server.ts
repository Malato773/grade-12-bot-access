import { z } from "zod";
import { getDb, telegramCall } from "./portal.server";
import { GRADES } from "./school-constants";
import { MODERATION_OWNER_ID, isGroupAdmin, type ModerationUpdate } from "./telegram-moderation-rules";

// Group approval elsewhere does not authorize use of school registrations.
export const SCHOOL_JOIN_GROUP_ID = -1003992749034;
const recordSchema = z.object({
  group_id: z.number(), user_id: z.number(), requested_at: z.number(),
  status: z.enum(["processing", "pending", "approved", "approval_failed"]),
  lease_until: z.number(), approved: z.boolean(), tag: z.string().nullable(),
  tag_result: z.string().nullable(), reason: z.string(), notified: z.boolean(),
});

export async function handleStudentJoinRequest(update: ModerationUpdate) {
  const request = update.chat_join_request;
  if (!request || request.chat.id !== SCHOOL_JOIN_GROUP_ID || request.chat.type !== "supergroup") return;
  const db = await getDb();
  const { data: active, error: activeError } = await db.from("app_settings").select("value").eq("key", `telegram_moderation_group:${request.chat.id}`).maybeSingle();
  if (activeError) throw new Error("Cannot read join approval activation");
  if (active?.value !== "enabled") return;
  // Recheck live owner authority and bot invite permission before reading records.
  const owner = await telegramCall("getChatMember", { chat_id: request.chat.id, user_id: MODERATION_OWNER_ID });
  if (!owner.ok || !isGroupAdmin(owner.result?.status)) return;
  const me = await telegramCall("getMe");
  const bot = me.ok && me.result?.id ? await telegramCall("getChatMember", { chat_id: request.chat.id, user_id: me.result.id }) : null;
  if (!bot?.ok || !isGroupAdmin(bot.result?.status) || !bot.result?.can_invite_users) return;

  const key = `telegram_student_join:${update.update_id}`;
  const { data: saved, error: readError } = await db.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (readError) throw new Error("Cannot read join request record");
  let record: z.infer<typeof recordSchema> = { group_id: request.chat.id, user_id: request.from.id, requested_at: request.date, status: "processing", lease_until: 0, approved: false, tag: null, tag_result: null, reason: "", notified: false };
  if (saved) {
    record = recordSchema.parse(JSON.parse(saved.value));
    if (record.notified || record.lease_until > Date.now()) return;
  }
  record.lease_until = Date.now() + 30000;
  const claimed = saved
    ? await db.from("app_settings").update({ value: JSON.stringify(record) }).eq("key", key).eq("value", saved.value).select("key")
    : await db.from("app_settings").insert({ key, value: JSON.stringify(record) }).select("key");
  if (claimed.error?.code === "23505" || !claimed.data?.length && !claimed.error) return;
  if (claimed.error) throw new Error("Cannot claim join request");
  const persist = async () => {
    const { error } = await db.from("app_settings").update({ value: JSON.stringify(record) }).eq("key", key);
    if (error) throw new Error("Cannot save join request outcome");
  };
  try {
    if (record.status === "processing" && !record.approved) {
      const { data: identity, error } = await db.from("telegram_users").select("username").eq("chat_id", request.from.id).maybeSingle();
      if (error) throw new Error("Cannot verify Telegram identity");
      if (request.from.is_bot || !request.from.username || !identity?.username || identity.username.toLowerCase() !== request.from.username.toLowerCase()) {
        record.status = "pending"; record.reason = "Telegram identity not matched to a private bot registration. Ask the student to send /start and verify on the portal.";
      } else {
        const handle = `@${identity.username}`.replace(/[\\%_]/g, "\\$&");
        const { data: students, error: studentError } = await db.from("student_joins").select("full_name,grade").ilike("telegram_handle", handle).limit(2);
        if (studentError) throw new Error("Cannot verify student registration");
        const student = students?.length === 1 ? students[0] : null;
        if (!student || !student.full_name.trim() || !GRADES.some((grade) => grade === student.grade)) {
          record.status = "pending"; record.reason = students?.length ? "Conflicting or incomplete student registration; manual review required." : "No matching student registration; verify on the portal first.";
        } else {
          record.tag = `Student ${student.grade}`;
          const approval = await telegramCall("approveChatJoinRequest", { chat_id: request.chat.id, user_id: request.from.id });
          record.approved = approval.ok;
          record.status = approval.ok ? "approved" : "approval_failed";
          record.reason = approval.ok ? `Verified student: ${student.full_name}` : `Approval failed: ${approval.description ?? "Telegram error"}`;
          await persist(); // A retry after notification failure must not approve twice.
        }
      }
    }
    if (record.approved && record.tag && record.tag_result === null) {
      if (!bot.result?.can_manage_tags) record.tag_result = "Not set: enable Manage Tags for the bot in Telegram.";
      else {
        const tag = await telegramCall("setChatMemberTag", { chat_id: request.chat.id, user_id: request.from.id, tag: record.tag });
        record.tag_result = tag.ok ? "Tag set successfully" : `Tag failed: ${tag.description ?? "Telegram error"}`;
      }
    }
    await persist();
    const notification = await telegramCall("sendMessage", { chat_id: MODERATION_OWNER_ID, text: `School group join request\nTelegram: ${request.from.username ? `@${request.from.username}` : "No username"}\nDisplay name: ${request.from.first_name}\nUser ID: ${request.from.id}\nStatus: ${record.status === "pending" ? "Pending manual review (not declined)" : record.status}\n${record.reason}\n${record.approved ? `Member tag: ${record.tag}\n${record.tag_result}` : "Review pending requests in Telegram group settings."}` });
    if (!notification.ok) throw new Error("Join request owner alert failed");
    record.notified = true;
    record.lease_until = 0;
    await persist();
  } catch (error) {
    record.lease_until = 0;
    await persist();
    throw error;
  }
}