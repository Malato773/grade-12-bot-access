import { getDb, telegramCall } from "./portal.server";
import { z } from "zod";
import { additionalViolation, handleGroupFeatures } from "./telegram-group-features.server";
import { ethiopiaTime, isGroupAdmin, MODERATION_OWNER_ID, TRUSTED_SCHOOL_ADMIN_ID, MUTED_PERMISSIONS, violationReason, type ModerationMessage, type ModerationUpdate } from "./telegram-moderation-rules";

async function ownerAlert(text: string, extras: Record<string, unknown> = {}) {
  const result = await telegramCall("sendMessage", { ...extras, chat_id: MODERATION_OWNER_ID, text, link_preview_options: { is_disabled: true } });
  if (!result.ok) throw new Error("Private moderation alert delivery failed");
}

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const eventSchema = z.object({
  group_id: z.number().int().safe().negative(),
  user_id: z.number().int().positive().safe(),
  alert: z.string().max(4096),
  outcomes: z.array(z.string()),
  completed_at: z.string(),
  unmuted: z.boolean().optional(),
});

/** Callbacks reference a persisted event, never client-supplied target IDs. */
export async function handleModerationCallback(update: ModerationUpdate) {
  const callback = update.callback_query;
  if (!callback) return;
  const answer = async (text: string) => {
    await telegramCall("answerCallbackQuery", { callback_query_id: callback.id, text, show_alert: true });
  };
  if (callback.from.id !== MODERATION_OWNER_ID || callback.message?.chat.type !== "private" || callback.message.chat.id !== MODERATION_OWNER_ID) {
    await answer("Only the moderation owner can use this private action.");
    return;
  }
  const match = /^mod:(u|r):(\d{1,16})$/.exec(callback.data ?? "");
  if (!match) { await answer("Unknown moderation action."); return; }
  const db = await getDb();
  const eventKey = `telegram_moderation_update:${match[2]}`;
  const { data: row, error } = await db.from("app_settings").select("value").eq("key", eventKey).maybeSingle();
  let raw: unknown = null;
  try { raw = JSON.parse(row?.value ?? "null"); } catch { /* Old or incomplete event. */ }
  const parsed = eventSchema.safeParse(raw);
  if (error || !parsed.success) { await answer("This moderation record is unavailable."); return; }
  const event = parsed.data;
  // Recheck the owner's live group role, including for private student-record review.
  const owner = await telegramCall("getChatMember", { chat_id: event.group_id, user_id: MODERATION_OWNER_ID });
  if (!owner.ok || !isGroupAdmin(owner.result?.status)) { await answer("You must still be an admin of this group."); return; }
  if (match[1] === "r") {
    await ownerAlert(event.alert, { parse_mode: "HTML" });
    await answer("The saved moderation details were sent privately.");
    return;
  }
  if (event.unmuted) { await answer("This member was already unmuted."); return; }
  const { data: active } = await db.from("app_settings").select("value").eq("key", `telegram_moderation_group:${event.group_id}`).maybeSingle();
  if (active?.value !== "enabled") { await answer("Moderation is disabled; use Telegram's member controls to unmute."); return; }
  const me = await telegramCall("getMe");
  const bot = me.ok && me.result?.id ? await telegramCall("getChatMember", { chat_id: event.group_id, user_id: me.result.id }) : null;
  if (!bot?.ok || !isGroupAdmin(bot.result?.status) || !bot.result?.can_restrict_members) { await answer("The bot needs Restrict Users permission."); return; }
  const target = await telegramCall("getChatMember", { chat_id: event.group_id, user_id: event.user_id });
  if (!target.ok || isGroupAdmin(target.result?.status) || !["restricted", "member"].includes(target.result?.status)) { await answer("This member cannot be changed safely."); return; }
  const chat = await telegramCall("getChat", { chat_id: event.group_id });
  if (!chat.ok || !chat.result?.permissions) { await answer("Cannot read the group's current permissions."); return; }
  const claim = await db.from("app_settings").insert({ key: `telegram_moderation_update:${update.update_id}`, value: "callback_processing" });
  if (claim.error?.code === "23505") { await answer("This action was already processed."); return; }
  if (claim.error) throw new Error("Cannot record moderation callback");
  const result = await telegramCall("restrictChatMember", { chat_id: event.group_id, user_id: event.user_id, permissions: chat.result.permissions, use_independent_chat_permissions: true });
  const outcome = result.ok ? "Member unmuted (group defaults restored)" : `Unmute failed: ${result.description ?? "Telegram error"}`;
  const saved = await db.from("app_settings").update({ value: JSON.stringify({ ...event, alert: `${event.alert}\n\n${escapeHtml(outcome)}\n🕒 ${ethiopiaTime(new Date())}`, unmuted: result.ok, outcomes: [...event.outcomes, outcome] }) }).eq("key", eventKey);
  if (saved.error) throw new Error("Cannot save unmute outcome");
  await ownerAlert(`${outcome}\nGroup ID: ${event.group_id}\nTelegram user ID: ${event.user_id}\nTime: ${ethiopiaTime(new Date())}`);
  if (result.ok) await telegramCall("editMessageReplyMarkup", { chat_id: MODERATION_OWNER_ID, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [[{ text: "🔎 Review", callback_data: `mod:r:${match[2]}` }]] } });
  await answer(result.ok ? "Member unmuted. Group-default permissions restored." : "Unmute failed; the member remains restricted.");
}

export async function registeredDetails(message: ModerationMessage) {
  const sender = message.from;
  if (!sender) return "Registration: Unknown sender";
  const db = await getDb();
  // The current update must agree with the private bot identity before joining school records.
  const { data: known, error: identityError } = await db.from("telegram_users").select("username").eq("chat_id", sender.id).maybeSingle();
  if (identityError) throw new Error("Cannot check sender identity");
  const header = `Telegram display name: ${[sender.first_name, sender.last_name].filter(Boolean).join(" ") || "Not provided"}\nTelegram: ${sender.username ? `@${sender.username}` : "No username"}\nUser ID: ${sender.id}`;
  if (!known?.username || known.username.toLowerCase() !== sender.username?.toLowerCase()) return `${header}\nRegistration: Not matched to a private bot registration`;
  const handle = `@${known.username}`.replace(/[\\%_]/g, "\\$&");
  const { data: students, error } = await db.from("student_joins").select("full_name,grade,section,stream,joined_at").ilike("telegram_handle", handle).order("joined_at", { ascending: false }).limit(10);
  if (error) throw new Error("Cannot check student registration");
  const student = students?.length === 1 ? students[0] : null;
  if (student) return `${header}\nRegistered name: ${student.full_name}\nGrade: ${student.grade ?? "Not recorded"}\nSection: ${student.section ?? "Not recorded"}\nStream: ${student.stream ?? "Not recorded"}\nRegistered: ${student.joined_at ? ethiopiaTime(new Date(student.joined_at)) : "Not recorded"}`;
  if (students?.length) return `${header}\nRegistration: Multiple matching records; identity needs review (no record selected)\n${students.map((s) => `Candidate name: ${s.full_name} | Grade: ${s.grade ?? "Not recorded"} | Section: ${s.section ?? "Not recorded"}`).join("\n")}\n${students.length === 10 ? "More matches may exist. Review in the portal." : ""}`;
  return `${header}\nRegistration: No matching student registration`;
}

export async function handleGroupModeration(update: ModerationUpdate) {
  const message = update.message ?? update.edited_message;
  if (!message || !["group", "supergroup"].includes(message.chat.type)) return;
  const db = await getDb();
  const groupKey = `telegram_moderation_group:${message.chat.id}`;
  const command = (message.text ?? "").trim().split(/\s/)[0]?.split("@")[0];
  if (command === "/whois") { await handleStudentLookup(update); return; }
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
      const approved = await db.from("app_settings").upsert({ key: `telegram_moderation_approved:${message.chat.id}`, value: "yes" });
      if (approved.error) throw new Error("Cannot save group approval");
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
  if (!isCommand && await handleGroupFeatures(update)) return;
  const target = isCommand && update.message?.reply_to_message ? update.message.reply_to_message : message;
  if (isCommand && target === message) {
    await ownerAlert("Reply to the member's message with /report or /unmute.");
    return;
  }
  if (!target.from || target.from.is_bot || target.sender_chat || target.from.id === MODERATION_OWNER_ID || target.from.id === TRUSTED_SCHOOL_ADMIN_ID) return;
  let reason = command === "/report" ? "Reviewed and reported by group owner" : violationReason(target);
  const member = await telegramCall("getChatMember", { chat_id: message.chat.id, user_id: target.from.id });
  // Fail closed: never punish a member when their admin status cannot be checked.
  if (!member.ok || isGroupAdmin(member.result?.status)) return;
  const extra = !reason && command !== "/unmute" ? await additionalViolation(target, !!update.edited_message) : null;
  reason ??= extra?.reason ?? null;
  if (!reason && command !== "/unmute") return;
  // Persistent claim prevents Telegram retries from repeating enforcement and alerts.
  const eventKey = `telegram_moderation_update:${update.update_id}`;
  const claim = await db.from("app_settings").insert({ key: eventKey, value: "processing" });
  if (claim.error?.code === "23505") return;
  if (claim.error) throw new Error("Cannot record moderation event");
  const outcomes: string[] = [];
  let restricted = false;
  let unmuted = false;
  try {
    if (command === "/unmute") {
      const chat = await telegramCall("getChat", { chat_id: message.chat.id });
      if (!chat.ok || !chat.result?.permissions) throw new Error("Cannot read group default permissions");
      const restored = await telegramCall("restrictChatMember", { chat_id: message.chat.id, user_id: target.from.id, permissions: chat.result.permissions, use_independent_chat_permissions: true });
      unmuted = restored.ok;
      outcomes.push(restored.ok ? "Member unmuted (group defaults restored)" : `Unmute failed: ${restored.description ?? "Telegram error"}`);
    } else if (extra?.quiet) {
      const deleted = await telegramCall("deleteMessage", { chat_id: message.chat.id, message_id: target.message_id });
      outcomes.push(deleted.ok ? "Quiet-hours message deletion: successful (member not muted)" : "Quiet-hours message deletion: failed");
    } else {
      for (const [method, body, label] of [
        ["deleteMessage", { chat_id: message.chat.id, message_id: target.message_id }, "Message deletion"],
        ["restrictChatMember", { chat_id: message.chat.id, user_id: target.from.id, permissions: MUTED_PERMISSIONS, use_independent_chat_permissions: true, until_date: extra?.temporary ? Math.floor(Date.now() / 1000) + 600 : 0 }, extra?.temporary ? "Posting restriction (10 minutes, no ban)" : "Posting restriction (until owner unmute, no ban)"],
      ] as const) {
        try {
          const result = await telegramCall(method, body);
          if (method === "restrictChatMember") restricted = result.ok;
          outcomes.push(`${label}: ${result.ok ? "successful" : `failed — ${result.description ?? "Telegram error"}`}`);
        } catch { outcomes.push(`${label}: network failure`); }
      }
      if (restricted) {
        try {
          // No student identity or school records are disclosed to the group.
          const notice = await telegramCall("sendMessage", { chat_id: message.chat.id, text: "⚠️ A member was muted for breaking group rules. Please keep posts appropriate and do not share links.", link_preview_options: { is_disabled: true } });
          outcomes.push(notice.ok ? "Group warning: sent" : "Group warning: delivery failed");
        } catch { outcomes.push("Group warning: network failure"); }
      }
    }
    const details = await registeredDetails(target).catch(() => `User ID: ${target.from?.id}\nRegistration lookup unavailable`);
    const alert = `<b>🛡️ BURKA HARBU SCHOOL</b>\n<b>Group moderation alert</b>\n\n📍 ${escapeHtml(String(message.chat.title ?? message.chat.id))}\n⚠️ ${escapeHtml(reason ?? "Owner requested unmute")}\n\n<b>Actions</b>\n${escapeHtml(outcomes.join("\n"))}\n\n<b>👤 Registration details</b>\n${escapeHtml(details)}\n\n<b>Reviewed message</b>\n${escapeHtml((target.text ?? target.caption ?? "Media without a caption").slice(0, 800))}\nMessage ID: ${target.message_id}\n🕒 ${ethiopiaTime(new Date(target.date * 1000))}`;
    const saved = await db.from("app_settings").update({ value: JSON.stringify({ group_id: message.chat.id, user_id: target.from.id, alert, outcomes, completed_at: new Date().toISOString(), unmuted }) }).eq("key", eventKey);
    if (saved.error) throw new Error("Cannot save moderation outcome");
    await ownerAlert(alert, { parse_mode: "HTML", reply_markup: { inline_keyboard: [[...(restricted ? [{ text: "🔓 Unmute User", callback_data: `mod:u:${update.update_id}` }] : []), { text: "🔎 Review", callback_data: `mod:r:${update.update_id}` }]] } });
  } catch (error) {
    // Keep a saved event intact if delivery failed, so existing buttons stay reviewable.
    if (!(await db.from("app_settings").select("value").eq("key", eventKey).maybeSingle()).data?.value?.startsWith("{")) {
      await db.from("app_settings").update({ value: JSON.stringify({ outcomes, failed: true }) }).eq("key", eventKey);
    }
    throw error;
  }
}
/** Owner-only lookup always replies privately, even when invoked in a group. */
export async function handleStudentLookup(update: ModerationUpdate) {
  const message = update.message;
  if (!message || message.from?.id !== MODERATION_OWNER_ID || message.sender_chat) return;
  if (message.chat.type !== "private") {
    const role = await telegramCall("getChatMember", { chat_id: message.chat.id, user_id: MODERATION_OWNER_ID });
    const db = await getDb();
    const { data } = await db.from("app_settings").select("value").eq("key", `telegram_moderation_group:${message.chat.id}`).maybeSingle();
    if (!role.ok || !isGroupAdmin(role.result?.status) || data?.value !== "enabled") return;
  } else if (message.chat.id !== MODERATION_OWNER_ID) return;
  const match = /^\/whois(?:@\w+)?\s+@?([a-zA-Z0-9_]{5,32})$/.exec((message.text ?? "").trim());
  if (!match?.[1]) { await ownerAlert("Use /whois @username. Student information is returned only in your private bot chat."); return; }
  const db = await getDb();
  const handle = match[1].replace(/[\\%_]/g, "\\$&");
  const { data, error } = await db.from("telegram_users").select("chat_id,username,first_name").ilike("username", handle).limit(2);
  if (error) throw new Error("Cannot look up bot identity");
  if (data?.length !== 1 || !data[0]?.username) { await ownerAlert("No unique private bot identity found. Ask the member to send /start to the bot; no student record was guessed."); return; }
  const known = data[0];
  const details = await registeredDetails({ ...message, from: { id: Number(known.chat_id), ...(known.username ? { username: known.username } : {}), ...(known.first_name ? { first_name: known.first_name } : {}) } });
  await ownerAlert(details.slice(0, 4000));
}
