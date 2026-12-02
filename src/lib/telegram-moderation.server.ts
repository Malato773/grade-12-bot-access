import { getDb, telegramCall } from "./portal.server";
import { isGroupAdmin, MODERATION_OWNER_ID, MUTED_PERMISSIONS, violationReason, type ModerationMessage, type ModerationUpdate } from "./telegram-moderation-rules";

async function ownerAlert(text: string) {
  const result = await telegramCall("sendMessage", { chat_id: MODERATION_OWNER_ID, text, link_preview_options: { is_disabled: true } });
  if (!result.ok) throw new Error("Private moderation alert delivery failed");
}

async function registeredDetails(message: ModerationMessage) {
  const sender = message.from;
  if (!sender) return "Registration: Unknown sender";
  const db = await getDb();
  // The current update must agree with the private bot identity before joining school records.
  const { data: known, error: identityError } = await db.from("telegram_users").select("username").eq("chat_id", sender.id).maybeSingle();
  if (identityError) throw new Error("Cannot check sender identity");
  const header = `Telegram: ${sender.username ? `@${sender.username}` : "No username"}\nUser ID: ${sender.id}`;
  if (!known?.username || known.username.toLowerCase() !== sender.username?.toLowerCase()) return `${header}\nRegistration: Not matched to a private bot registration`;
  const handle = `@${known.username}`.replace(/[\\%_]/g, "\\$&");
  const { data: students, error } = await db.from("student_joins").select("full_name,grade,section,stream,joined_at").ilike("telegram_handle", handle).limit(2);
  if (error) throw new Error("Cannot check student registration");
  const student = students?.length === 1 ? students[0] : null;
  if (student) return `${header}\nRegistered name: ${student.full_name}\nGrade: ${student.grade ?? "Not recorded"}\nSection: ${student.section ?? "Not recorded"}\nStream: ${student.stream ?? "Not recorded"}\nRegistered: ${student.joined_at ?? "Not recorded"}`;
  return `${header}\nRegistration: ${students?.length ? "Multiple matches; manual review required" : "No matching student registration"}`;
}

export async function handleGroupModeration(update: ModerationUpdate) {
  const message = update.message ?? update.edited_message;
  if (!message || !["group", "supergroup"].includes(message.chat.type)) return;
  const db = await getDb();
  const groupKey = `telegram_moderation_group:${message.chat.id}`;
  const command = (message.text ?? "").trim().split(/\s/)[0]?.split("@")[0];
  const isCommand = ["/moderation_on", "/moderation_off", "/report", "/unmute"].includes(command ?? "");
  if (isCommand) {
    // No commands from other group members, bots, or anonymous admins.
    if (message.from?.id !== MODERATION_OWNER_ID || message.sender_chat) return;
    const member = await telegramCall("getChatMember", { chat_id: message.chat.id, user_id: MODERATION_OWNER_ID });
    if (!member.ok || !isGroupAdmin(member.result?.status)) return;
    if (command === "/moderation_on") {
      const me = await telegramCall("getMe");
      if (!me.ok || !me.result?.id) throw new Error("Cannot check bot identity");
      const bot = await telegramCall("getChatMember", { chat_id: message.chat.id, user_id: me.result.id });
      if (message.chat.type !== "supergroup" || !bot.ok || !bot.result?.can_delete_messages || !bot.result?.can_restrict_members) {
        await ownerAlert("Moderation was not enabled. Use a supergroup and give the bot Delete messages and Ban/Restrict users permissions.");
        return;
      }
      const { error } = await db.from("app_settings").upsert({ key: groupKey, value: "enabled" });
      if (error) throw new Error("Cannot activate moderation");
      await ownerAlert(`Moderation enabled in ${message.chat.title ?? message.chat.id}. Non-admin links and explicit adult text are deleted and muted until you unmute them. Uncaptioned photos/videos are not automatically classified; reply /report to remove and mute after reviewing. Reply /unmute to restore a member's group-default permissions. /moderation_off stops automatic checks.`);
      return;
    }
    if (command === "/moderation_off") {
      const { error } = await db.from("app_settings").upsert({ key: groupKey, value: "disabled" });
      if (error) throw new Error("Cannot disable moderation");
      await ownerAlert(`Moderation disabled in ${message.chat.title ?? message.chat.id}. Existing restrictions remain until manually lifted.`);
      return;
    }
  }
  const { data: setting, error } = await db.from("app_settings").select("value").eq("key", groupKey).maybeSingle();
  if (error) throw new Error("Cannot check moderation activation");
  if (setting?.value !== "enabled") return;
  const target = isCommand && update.message?.reply_to_message ? update.message.reply_to_message : message;
  if (isCommand && target === message) {
    await ownerAlert("Reply to the member's message with /report or /unmute.");
    return;
  }
  if (!target.from || target.from.is_bot || target.sender_chat || target.from.id === MODERATION_OWNER_ID) return;
  const reason = command === "/report" ? "Reviewed and reported by group owner" : violationReason(target);
  if (!reason && command !== "/unmute") return;
  const member = await telegramCall("getChatMember", { chat_id: message.chat.id, user_id: target.from.id });
  // Fail closed: never punish a member when their admin status cannot be checked.
  if (!member.ok || isGroupAdmin(member.result?.status)) return;
  // Persistent claim prevents Telegram retries from repeating enforcement and alerts.
  const eventKey = `telegram_moderation_update:${update.update_id}`;
  const claim = await db.from("app_settings").insert({ key: eventKey, value: "processing" });
  if (claim.error?.code === "23505") return;
  if (claim.error) throw new Error("Cannot record moderation event");
  const outcomes: string[] = [];
  try {
    if (command === "/unmute") {
      const chat = await telegramCall("getChat", { chat_id: message.chat.id });
      if (!chat.ok || !chat.result?.permissions) throw new Error("Cannot read group default permissions");
      const restored = await telegramCall("restrictChatMember", { chat_id: message.chat.id, user_id: target.from.id, permissions: chat.result.permissions, use_independent_chat_permissions: true });
      outcomes.push(restored.ok ? "Member unmuted (group defaults restored)" : `Unmute failed: ${restored.description ?? "Telegram error"}`);
    } else {
      for (const [method, body, label] of [
        ["deleteMessage", { chat_id: message.chat.id, message_id: target.message_id }, "Message deletion"],
        ["restrictChatMember", { chat_id: message.chat.id, user_id: target.from.id, permissions: MUTED_PERMISSIONS, use_independent_chat_permissions: true, until_date: 0 }, "Posting restriction (no ban)"],
      ] as const) {
        try {
          const result = await telegramCall(method, body);
          outcomes.push(`${label}: ${result.ok ? "successful" : `failed — ${result.description ?? "Telegram error"}`}`);
        } catch { outcomes.push(`${label}: network failure`); }
      }
    }
    const details = await registeredDetails(target).catch(() => `User ID: ${target.from?.id}\nRegistration lookup unavailable`);
    await ownerAlert(`Group moderation alert\nGroup: ${message.chat.title ?? message.chat.id}\n${outcomes.join("\n")}\nReason: ${reason ?? "Owner requested unmute"}\n${details}\nMessage ID: ${target.message_id}\nTime: ${new Date(target.date * 1000).toISOString()}`);
    const saved = await db.from("app_settings").update({ value: JSON.stringify({ outcomes, completed_at: new Date().toISOString() }) }).eq("key", eventKey);
    if (saved.error) throw new Error("Cannot save moderation outcome");
  } catch (error) {
    await db.from("app_settings").update({ value: JSON.stringify({ outcomes, failed: true }) }).eq("key", eventKey);
    throw error;
  }
}