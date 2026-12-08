import { beforeEach, describe, expect, it, vi } from "vitest";
import { ethiopiaTime, isGroupAdmin, MODERATION_OWNER_ID, TRUSTED_SCHOOL_ADMIN_ID, MUTED_PERMISSIONS, telegramUpdateSchema, violationReason, duringQuietHours, spamReason } from "@/lib/telegram-moderation-rules";

const state = vi.hoisted(() => ({ settings: new Map<string, string>(), calls: [] as { method: string; body: Record<string, unknown> }[], status: "member", failDelete: false, failMute: false, ownerAdmin: true, botPermission: true, invitePermission: true, tagPermission: true, failApprove: false, failTag: false, failAlert: false, identity: "student", students: [] as { full_name: string; grade: string; section: string; stream: string | null; joined_at: string }[] }));
vi.mock("@/lib/portal.server", () => ({
  getDb: async () => ({ from: (table: string) => {
    const filters = new Map<string, unknown>();
    let operation = "read";
    let row: { key?: string; value: string } | null = null;
    const execute = async () => {
      const key = String(filters.get("key") ?? row?.key ?? "");
      if (operation === "insert" && row?.key) {
        if (state.settings.has(row.key)) return { data: null, error: { code: "23505" } };
        state.settings.set(row.key, row.value); return { data: [{ key: row.key }], error: null };
      }
      if (operation === "update" && row) {
        if (filters.has("value") && state.settings.get(key) !== filters.get("value")) return { data: [], error: null };
        state.settings.set(key, row.value); return { data: [{ key }], error: null };
      }
      return { data: table === "telegram_users" ? [{ chat_id: 200, username: "student", first_name: "Student" }] : state.students, error: null };
    };
    const query = {
      select: () => query,
      eq: (field: string, value: unknown) => { filters.set(field, value); return query; },
      ilike: () => query,
      order: () => query,
      limit: execute,
      maybeSingle: async () => ({ data: table === "telegram_users" ? { username: state.identity } : state.settings.has(String(filters.get("key"))) ? { value: state.settings.get(String(filters.get("key"))) } : null, error: null }),
      upsert: async (value: { key: string; value: string }) => { state.settings.set(value.key, value.value); return { error: null }; },
      insert: (value: { key: string; value: string }) => { row = value; operation = "insert"; return query; },
      update: (value: { value: string }) => { row = value; operation = "update"; return query; },
      then: (resolve: (value: Awaited<ReturnType<typeof execute>>) => unknown, reject: (error: unknown) => unknown) => execute().then(resolve, reject),
    };
    return query;
  } }),
  telegramCall: async (method: string, body: Record<string, unknown>) => {
    state.calls.push({ method, body });
    if (method === "getChatMember") return { ok: true, result: { status: body["user_id"] === MODERATION_OWNER_ID ? (state.ownerAdmin ? "administrator" : "member") : body["user_id"] === 100 ? "administrator" : state.status, can_delete_messages: true, can_restrict_members: state.botPermission, can_invite_users: state.invitePermission, can_manage_tags: state.tagPermission } };
    if (method === "approveChatJoinRequest" && state.failApprove) return { ok: false, description: "Request unavailable" };
    if (method === "setChatMemberTag" && state.failTag) return { ok: false, description: "Tag permission missing" };
    if (method === "sendMessage" && state.failAlert) return { ok: false, description: "Alert failed" };
    if (method === "getMe") return { ok: true, result: { id: 100 } };
    if (method === "getChat") return { ok: true, result: { permissions: { can_send_messages: true, can_send_photos: false } } };
    if (method === "deleteMessage" && state.failDelete) return { ok: false, description: "Missing delete permission" };
    if (method === "restrictChatMember" && state.failMute) return { ok: false, description: "Missing restrict permission" };
    return { ok: true, result: method === "sendMessage" ? { message_id: 900 } : undefined };
  },
}));
import { handleGroupModeration, handleModerationCallback, handleStudentLookup } from "@/lib/telegram-moderation.server";

import { handleBotMembership, handleGroupFeatures } from "@/lib/telegram-group-features.server";

const message = { message_id: 10, date: 1800000000, chat: { id: -100123, type: "supergroup" as const, title: "School group" }, from: { id: 200, username: "student" }, text: "https://example.com" };
beforeEach(() => { state.settings.clear(); state.calls.length = 0; state.status = "member"; state.failDelete = false; state.failMute = false; state.ownerAdmin = true; state.botPermission = true; state.invitePermission = true; state.tagPermission = true; state.failApprove = false; state.failTag = false; state.failAlert = false; state.identity = "student"; state.students = [{ full_name: "Registered Student", grade: "12", section: "B", stream: "Natural", joined_at: "2026-11-01" }]; });

const callback = (action: "u" | "r", id = 40, user = MODERATION_OWNER_ID) => ({ update_id: id, callback_query: { id: `callback-${id}`, from: { id: user }, data: `mod:${action}:3`, message: { ...message, chat: { id: MODERATION_OWNER_ID, type: "private" as const } } } });
async function prepareEvent() {
  state.settings.set("telegram_moderation_group:-100123", "enabled");
  await handleGroupModeration({ update_id: 3, message });
  state.calls.length = 0;
}

describe("Telegram moderation policy", () => {
  it("exempts the verified school admin from links and forwards, not a copied username", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupModeration({ update_id: 600, message: { ...message, from: { id: TRUSTED_SCHOOL_ADMIN_ID, username: "bhsss_admin" }, forward_origin: { type: "channel" } } });
    expect(state.calls.some(c => c.method === "deleteMessage" || c.method === "restrictChatMember")).toBe(false);
    await handleGroupModeration({ update_id: 601, message: { ...message, from: { id: 999, username: "bhsss_admin" } } });
    expect(state.calls.some(c => c.method === "restrictChatMember")).toBe(true);
  });
  it("detects links in captions and hidden Telegram entities", () => {
    expect(violationReason({ ...message, text: "", caption: "t.me/example" })).toBeTruthy();
    expect(violationReason({ ...message, text: "click here", entities: [{ type: "text_link" }] })).toBeTruthy();
  });
  it("detects explicit adult text without flagging educational sex discussion", () => {
    expect(violationReason({ ...message, text: "porn video" })).toBeTruthy();
    expect(violationReason({ ...message, text: "sex education class" })).toBeNull();
    expect(violationReason({ ...message, text: "" })).toBeNull();
  });
  it("restricts every sending permission without banning", () => {
    expect(MUTED_PERMISSIONS.can_send_messages).toBe(false);
    expect(MUTED_PERMISSIONS.can_send_videos).toBe(false);
    expect(MUTED_PERMISSIONS.can_send_photos).toBe(false);
    expect(Object.values(MUTED_PERMISSIONS).every((value) => value === false)).toBe(true);
  });
  it("exempts live Telegram admins", () => {
    expect(isGroupAdmin("administrator")).toBe(true);
    expect(isGroupAdmin("creator")).toBe(true);
    expect(isGroupAdmin("member")).toBe(false);
  });
  it("validates incoming updates", () => {
    expect(telegramUpdateSchema.safeParse({ update_id: 1, message }).success).toBe(true);
    expect(telegramUpdateSchema.safeParse({ update_id: 1, message: { ...message, message_id: "invalid" } }).success).toBe(false);
  });
  it("does nothing in groups without owner activation", async () => {
    await handleGroupModeration({ update_id: 1, message });
    expect(state.calls).toHaveLength(0);
  });
  it("only the pinned owner may activate even with their username copied", async () => {
    await handleGroupModeration({ update_id: 1, message: { ...message, from: { id: 999, username: "spaceanduniverse13" }, text: "/moderation_on" } });
    expect(state.settings.size).toBe(0);
    await handleGroupModeration({ update_id: 2, message: { ...message, from: { id: MODERATION_OWNER_ID }, text: "/moderation_on" } });
    expect(state.settings.get("telegram_moderation_group:-100123")).toBe("enabled");
  });
  it("deletes, mutes without banning, and privately sends registered grade and name once", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupModeration({ update_id: 3, message });
    await handleGroupModeration({ update_id: 3, message });
    expect(state.calls.filter((c) => c.method === "deleteMessage")).toHaveLength(1);
    expect(state.calls.find((c) => c.method === "restrictChatMember")?.body).toMatchObject({ user_id: 200, until_date: 0, permissions: MUTED_PERMISSIONS });
    expect(state.calls.some((c) => c.method === "banChatMember")).toBe(false);
    const alerts = state.calls.filter((c) => c.method === "sendMessage" && c.body["chat_id"] === MODERATION_OWNER_ID);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.body["chat_id"]).toBe(MODERATION_OWNER_ID);
    expect(alerts[0]?.body["text"]).toContain("Registered name: Registered Student\nGrade: 12\nSection: B");
  });
  it("does not delete or restrict admins", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled"); state.status = "administrator";
    await handleGroupModeration({ update_id: 4, message });
    expect(state.calls.map((c) => c.method)).toEqual(["getChatMember"]);
  });
  it("reports deletion failures honestly while still attempting a mute", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled"); state.failDelete = true;
    await handleGroupModeration({ update_id: 5, message });
    expect(state.calls.find((c) => c.method === "sendMessage" && c.body["chat_id"] === MODERATION_OWNER_ID)?.body["text"]).toContain("Message deletion: failed");
    expect(state.calls.some((c) => c.method === "restrictChatMember")).toBe(true);
  });
  it("lets the owner report uncaptioned media and unmute without broadening group permissions", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupModeration({ update_id: 6, message: { ...message, from: { id: MODERATION_OWNER_ID }, text: "/report", reply_to_message: { ...message, text: "" } } });
    expect(state.calls.some((c) => c.method === "deleteMessage")).toBe(true);
    state.calls.length = 0;
    await handleGroupModeration({ update_id: 7, message: { ...message, from: { id: MODERATION_OWNER_ID }, text: "/unmute", reply_to_message: message } });
    expect(state.calls.find((c) => c.method === "restrictChatMember")?.body["permissions"]).toEqual({ can_send_messages: true, can_send_photos: false });
  });
  it("uses Ethiopia time at UTC+3 across a date boundary", () => {
    expect(ethiopiaTime(new Date("2026-12-02T21:51:00Z"))).toBe("03 Dec 2026, 00:51 EAT (UTC+3)");
  });
  it("only posts a privacy-safe group warning after a successful restriction", async () => {
    await prepareEvent();
    const event = state.settings.get("telegram_moderation_update:3") ?? "";
    expect(JSON.parse(event).outcomes).toContain("Group warning: sent");
    state.failMute = true;
    await handleGroupModeration({ update_id: 4, message });
    expect(state.calls.filter((c) => c.method === "sendMessage" && c.body["chat_id"] === -100123)).toHaveLength(0);
  });
  it("does not publish registered student details in the group notice", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupModeration({ update_id: 3, message });
    const notice = state.calls.find((c) => c.method === "sendMessage" && c.body["chat_id"] === -100123);
    expect(notice).toBeDefined();
    expect(notice?.body["text"]).not.toContain("Registered Student");
    expect(notice?.body["text"]).not.toContain("@student");
  });
  it("rejects other users' callbacks even if they know an event ID", async () => {
    await prepareEvent();
    await handleModerationCallback(callback("u", 40, 999));
    expect(state.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });
  it("rejects an owner's action copied into a group chat", async () => {
    await prepareEvent();
    const update = callback("u");
    await handleModerationCallback({ ...update, callback_query: { ...update.callback_query, message } });
    expect(state.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });
  it("uses the stored target and group defaults, and repeated unmute is harmless", async () => {
    await prepareEvent();
    await handleModerationCallback(callback("u"));
    await handleModerationCallback(callback("u", 41));
    const restrictions = state.calls.filter((c) => c.method === "restrictChatMember");
    expect(restrictions).toHaveLength(1);
    expect(restrictions[0]?.body).toMatchObject({ chat_id: -100123, user_id: 200, permissions: { can_send_messages: true, can_send_photos: false } });
    expect(JSON.parse(state.settings.get("telegram_moderation_update:3") ?? "{}").unmuted).toBe(true);
  });
  it("rechecks live owner authorization before unmute or private review", async () => {
    await prepareEvent(); state.ownerAdmin = false;
    await handleModerationCallback(callback("u"));
    await handleModerationCallback(callback("r", 41));
    expect(state.calls.some((c) => ["restrictChatMember", "sendMessage"].includes(c.method))).toBe(false);
  });
  it("rejects unmute when bot permissions are missing", async () => {
    await prepareEvent(); state.botPermission = false;
    await handleModerationCallback(callback("u"));
    expect(state.calls.some((c) => c.method === "restrictChatMember")).toBe(false);
  });
  it("keeps failed unmute auditable without claiming the user was unmuted", async () => {
    await prepareEvent(); state.failMute = true;
    await handleModerationCallback(callback("u"));
    const saved = JSON.parse(state.settings.get("telegram_moderation_update:3") ?? "{}");
    expect(saved.unmuted).toBe(false);
    expect(saved.outcomes).toContain("Unmute failed: Missing restrict permission");
  });
  it("review sends stored student details only to the owner's private bot chat", async () => {
    await prepareEvent();
    await handleModerationCallback(callback("r"));
    const sent = state.calls.filter((c) => c.method === "sendMessage");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body["chat_id"]).toBe(MODERATION_OWNER_ID);
    expect(sent[0]?.body["text"]).toContain("Registered name: Registered Student");
    expect(state.calls.some((c) => c.method === "restrictChatMember")).toBe(false);
  });
});

describe("Additional school group features", () => {
  it("shows all ambiguous registered names without selecting an identity or deleting rows", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    state.students = [
      { full_name: "Biniyam Tadesse Hailu", grade: "12", section: "B", stream: null, joined_at: "2026-10-16" },
      { full_name: "Biniyam Tadese Hailu", grade: "12", section: "B", stream: null, joined_at: "2026-10-16" },
    ];
    await handleGroupModeration({ update_id: 80, message: { ...message, from: { id: 200, username: "student", first_name: "Biniyam" } } });
    const alert = state.calls.find((c) => c.method === "sendMessage" && c.body["chat_id"] === MODERATION_OWNER_ID)?.body["text"];
    expect(alert).toContain("Candidate name: Biniyam Tadesse Hailu");
    expect(alert).toContain("Candidate name: Biniyam Tadese Hailu");
    expect(alert).toContain("no record selected");
    expect(state.students).toHaveLength(2);
  });
  it("requires approval in a new group and never sends student records there", async () => {
    const update = { update_id: 81, my_chat_member: { chat: message.chat, from: { id: 999 }, new_chat_member: { status: "administrator" } } };
    await handleBotMembership(update); await handleBotMembership(update);
    const sends = state.calls.filter((c) => c.method === "sendMessage");
    expect(sends).toHaveLength(2);
    expect(sends[0]?.body["text"]).toContain("requires approval");
    expect(sends[0]?.body["text"]).not.toContain("Registered Student");
    expect(state.settings.get("telegram_moderation_group:-100123")).toBeUndefined();
    expect(state.calls.some((c) => c.method === "restrictChatMember")).toBe(false);
  });
  it("does not lock out an existing approved school group", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleBotMembership({ update_id: 82, my_chat_member: { chat: message.chat, from: { id: 999 }, new_chat_member: { status: "administrator" } } });
    expect(state.calls).toHaveLength(0);
  });
  it("welcomes new students once and removes the join notice without revealing registration", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    const update = { update_id: 83, message: { ...message, new_chat_members: [{ id: 400, first_name: "New Student" }] } };
    await handleGroupFeatures(update); await handleGroupFeatures(update);
    expect(state.calls.filter((c) => c.method === "deleteMessage")).toHaveLength(1);
    const welcome = state.calls.find((c) => c.method === "sendMessage");
    expect(welcome?.body["reply_markup"]).toEqual({ inline_keyboard: [[{ text: "Verify on the school portal", url: "https://bhsss-exam-bridge.lovable.app/" }]] });
    expect(welcome?.body["text"]).not.toContain("Registered Student");
  });
  it("removes leave service notices without restricting members", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupFeatures({ update_id: 84, message: { ...message, left_chat_member: { id: 400 } } });
    expect(state.calls.map((c) => c.method)).toEqual(["deleteMessage"]);
  });
  it("blocks incoming forwarded posts from ordinary members but not admins", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupModeration({ update_id: 85, message: { ...message, text: "Forwarded lesson", forward_origin: { type: "channel" } } });
    expect(state.calls.some((c) => c.method === "deleteMessage")).toBe(true);
    state.calls.length = 0; state.status = "administrator";
    await handleGroupModeration({ update_id: 86, message: { ...message, text: "Forwarded lesson", forward_origin: { type: "channel" } } });
    expect(state.calls.some((c) => c.method === "deleteMessage")).toBe(false);
  });
  it("quiet hours cannot be configured by another member", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupFeatures({ update_id: 87, message: { ...message, text: "/quiet_hours 23:00 06:00" } });
    expect(state.settings.get("telegram_group_options:-100123")).toBeUndefined();
  });
  it("saves owner-selected quiet hours and allows disabling them", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleGroupFeatures({ update_id: 88, message: { ...message, from: { id: MODERATION_OWNER_ID }, text: "/quiet_hours 23:00 06:00" } });
    expect(JSON.parse(state.settings.get("telegram_group_options:-100123") ?? "{}").quiet).toEqual([1380, 360]);
    await handleGroupFeatures({ update_id: 89, message: { ...message, from: { id: MODERATION_OWNER_ID }, text: "/quiet_off" } });
    expect(JSON.parse(state.settings.get("telegram_group_options:-100123") ?? "{}").quiet).toBeNull();
  });
  it("uses Ethiopia time with correct overnight boundaries", () => {
    expect(duringQuietHours(new Date("2026-12-05T20:00:00Z"), 1380, 360)).toBe(true);
    expect(duringQuietHours(new Date("2026-12-06T03:00:00Z"), 1380, 360)).toBe(false);
    expect(duringQuietHours(new Date("2026-12-05T19:59:00Z"), 1380, 360)).toBe(false);
  });
  it("flags six posts or three copies in ten seconds, not slower conversation", () => {
    const msg = { ...message, date: 100, text: "Same text" };
    expect(spamReason([0, 1, 2].map((id) => ({ id, date: 99, text: "same text" })), msg)).toContain("copy-paste");
    expect(spamReason([0, 1, 2, 3, 4, 5].map((id) => ({ id, date: 99, text: String(id) })), msg)).toContain("flood");
    expect(spamReason([0, 1, 2, 3, 4, 5].map((id) => ({ id, date: 90, text: "same text" })), msg)).toBeNull();
  });
  it("does not let other members use student lookup", async () => {
    await handleStudentLookup({ update_id: 90, message: { ...message, text: "/whois @student" } });
    expect(state.calls).toHaveLength(0);
  });
});


describe("Group enforcement and cleanup integration", () => {
  it("temporarily mutes a flood for ten minutes, not forever", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    for (let i = 0; i < 6; i++) await handleGroupModeration({ update_id: 100 + i, message: { ...message, message_id: 100 + i, date: 100 + i, text: `Lesson ${i}` } });
    const mute = state.calls.find((c) => c.method === "restrictChatMember");
    expect(mute?.body["until_date"]).toBeGreaterThan(Math.floor(Date.now() / 1000) + 590);
    expect(mute?.body["until_date"]).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 600);
  });
  it("does not double-count a retried ordinary message as spam", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    for (let i = 0; i < 4; i++) await handleGroupModeration({ update_id: 110, message: { ...message, text: "Hello" } });
    expect(state.calls.some((c) => c.method === "restrictChatMember")).toBe(false);
  });
  it("deletes quiet-hour posts without muting and exempts admins", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T20:00:00Z"));
    try {
      state.settings.set("telegram_moderation_group:-100123", "enabled");
      state.settings.set("telegram_group_options:-100123", JSON.stringify({ quiet: [1380, 360], forwards: true }));
      await handleGroupModeration({ update_id: 111, message: { ...message, text: "Hello" } });
      expect(state.calls.some((c) => c.method === "deleteMessage")).toBe(true);
      expect(state.calls.some((c) => c.method === "restrictChatMember")).toBe(false);
      state.calls.length = 0; state.status = "administrator";
      await handleGroupModeration({ update_id: 112, message: { ...message, text: "Announcement" } });
      expect(state.calls.some((c) => c.method === "deleteMessage")).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("cleans an expired welcome on the next update", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    state.settings.set("telegram_group_cleanup:-100123", JSON.stringify([{ id: 900, at: Date.now() - 1 }]));
    await handleGroupFeatures({ update_id: 113, message: { ...message, text: "Hello" } });
    expect(state.calls.find((c) => c.method === "deleteMessage")?.body["message_id"]).toBe(900);
    expect(JSON.parse(state.settings.get("telegram_group_cleanup:-100123") ?? "[]")).toEqual([]);
  });
  it("returns owner lookup only privately even when invoked from the group", async () => {
    state.settings.set("telegram_moderation_group:-100123", "enabled");
    await handleStudentLookup({ update_id: 114, message: { ...message, from: { id: MODERATION_OWNER_ID }, text: "/whois @student" } });
    const sends = state.calls.filter((c) => c.method === "sendMessage");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.body["chat_id"]).toBe(MODERATION_OWNER_ID);
    expect(sends[0]?.body["text"]).toContain("Registered name: Registered Student");
  });
});


import { handleStudentJoinRequest, SCHOOL_JOIN_GROUP_ID } from "@/lib/telegram-join-requests.server";
const joinRequest = () => ({ update_id: 500, chat_join_request: { chat: { id: SCHOOL_JOIN_GROUP_ID, type: "supergroup" as const, title: "School group" }, from: { id: 200, username: "student", first_name: "Student" }, user_chat_id: 200, date: 1796500000 } });
const approved = () => state.calls.filter((c) => c.method === "approveChatJoinRequest");
describe("Verified school join requests", () => {
  beforeEach(() => { state.settings.set(`telegram_moderation_group:${SCHOOL_JOIN_GROUP_ID}`, "enabled"); });
  it("approves a uniquely registered Telegram identity and sets Student 12", async () => {
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toEqual([{ method: "approveChatJoinRequest", body: { chat_id: SCHOOL_JOIN_GROUP_ID, user_id: 200 } }]);
    expect(state.calls.find((c) => c.method === "setChatMemberTag")?.body).toEqual({ chat_id: SCHOOL_JOIN_GROUP_ID, user_id: 200, tag: "Student 12" });
    expect(state.calls.filter((c) => c.method === "sendMessage").every((c) => c.body["chat_id"] === MODERATION_OWNER_ID)).toBe(true);
  });
  it("does not approve or tag duplicate registrations", async () => {
    state.students.push({ ...state.students[0]!, full_name: "Another student" });
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
    expect(state.calls.some((c) => c.method === "setChatMemberTag")).toBe(false);
    expect(JSON.parse(state.settings.get("telegram_student_join:500")!).status).toBe("pending");
  });
  it("leaves unregistered applicants pending without declining", async () => {
    state.students = [];
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
    expect(state.calls.some((c) => c.method === "declineChatJoinRequest")).toBe(false);
    expect(JSON.parse(state.settings.get("telegram_student_join:500")!).status).toBe("pending");
  });
  it("rejects mismatched or missing private bot identities", async () => {
    state.identity = "someone_else";
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
  });
  it("does not grant school access to other owner-approved groups", async () => {
    const update = joinRequest(); update.chat_join_request.chat.id = -1006095674149;
    state.settings.set("telegram_moderation_group:-1006095674149", "enabled");
    await handleStudentJoinRequest(update);
    expect(state.calls).toHaveLength(0);
  });
  it("requires active moderation and live owner authority", async () => {
    state.ownerAdmin = false;
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
    state.ownerAdmin = true; state.settings.clear();
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
  });
  it("requires Telegram invite permission", async () => {
    state.invitePermission = false;
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
  });
  it("does not repeat approval or notifications for retried updates", async () => {
    await handleStudentJoinRequest(joinRequest());
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(1);
    expect(state.calls.filter((c) => c.method === "sendMessage")).toHaveLength(1);
  });
  it("reports missing tag permissions without undoing student approval", async () => {
    state.tagPermission = false;
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(1);
    expect(state.calls.some((c) => c.method === "setChatMemberTag")).toBe(false);
    expect(JSON.parse(state.settings.get("telegram_student_join:500")!).tag_result).toContain("Manage Tags");
  });
  it("does not tag someone whose approval failed", async () => {
    state.failApprove = true;
    await handleStudentJoinRequest(joinRequest());
    expect(state.calls.some((c) => c.method === "setChatMemberTag")).toBe(false);
    expect(JSON.parse(state.settings.get("telegram_student_join:500")!).status).toBe("approval_failed");
  });
  it("preserves approval when owner notification fails then retries notification only", async () => {
    state.failAlert = true;
    await expect(handleStudentJoinRequest(joinRequest())).rejects.toThrow("owner alert failed");
    state.failAlert = false;
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(1);
    expect(state.calls.filter((c) => c.method === "setChatMemberTag")).toHaveLength(1);
    expect(JSON.parse(state.settings.get("telegram_student_join:500")!).notified).toBe(true);
  });
  it("reports a failed Telegram tag without claiming success", async () => {
    state.failTag = true;
    await handleStudentJoinRequest(joinRequest());
    expect(JSON.parse(state.settings.get("telegram_student_join:500")!).tag_result).toContain("Tag failed");
  });
  it("does not invent a grade for an incomplete registration", async () => {
    state.students[0]!.grade = "unknown";
    await handleStudentJoinRequest(joinRequest());
    expect(approved()).toHaveLength(0);
  });
  it("validates join requests and rejects unsafe identifiers", () => {
    expect(telegramUpdateSchema.safeParse(joinRequest()).success).toBe(true);
    const update = joinRequest(); update.chat_join_request.from.id = -1;
    expect(telegramUpdateSchema.safeParse(update).success).toBe(false);
  });
});
