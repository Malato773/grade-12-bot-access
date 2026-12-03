import { beforeEach, describe, expect, it, vi } from "vitest";
import { ethiopiaTime, isGroupAdmin, MODERATION_OWNER_ID, MUTED_PERMISSIONS, telegramUpdateSchema, violationReason } from "@/lib/telegram-moderation-rules";

const state = vi.hoisted(() => ({ settings: new Map<string, string>(), calls: [] as { method: string; body: Record<string, unknown> }[], status: "member", failDelete: false, failMute: false, ownerAdmin: true, botPermission: true }));
vi.mock("@/lib/portal.server", () => ({
  getDb: async () => ({ from: (table: string) => {
    let key = "";
    const query = {
      select: () => query,
      eq: (_field: string, value: string) => { key = value; return query; },
      ilike: () => query,
      limit: async () => ({ data: [{ full_name: "Registered Student", grade: "12", section: "B", stream: "Natural", joined_at: "2026-11-01" }], error: null }),
      maybeSingle: async () => ({ data: table === "telegram_users" ? { username: "student" } : { value: state.settings.get(key) }, error: null }),
      upsert: async (row: { key: string; value: string }) => { state.settings.set(row.key, row.value); return { error: null }; },
      insert: async (row: { key: string; value: string }) => {
        if (state.settings.has(row.key)) return { error: { code: "23505" } };
        state.settings.set(row.key, row.value); return { error: null };
      },
      update: (row: { value: string }) => ({ eq: async (_field: string, value: string) => { state.settings.set(value, row.value); return { error: null }; } }),
    };
    return query;
  } }),
  telegramCall: async (method: string, body: Record<string, unknown>) => {
    state.calls.push({ method, body });
    if (method === "getChatMember") return { ok: true, result: { status: body["user_id"] === MODERATION_OWNER_ID ? (state.ownerAdmin ? "administrator" : "member") : body["user_id"] === 100 ? "administrator" : state.status, can_delete_messages: true, can_restrict_members: state.botPermission } };
    if (method === "getMe") return { ok: true, result: { id: 100 } };
    if (method === "getChat") return { ok: true, result: { permissions: { can_send_messages: true, can_send_photos: false } } };
    if (method === "deleteMessage" && state.failDelete) return { ok: false, description: "Missing delete permission" };
    if (method === "restrictChatMember" && state.failMute) return { ok: false, description: "Missing restrict permission" };
    return { ok: true };
  },
}));
import { handleGroupModeration, handleModerationCallback } from "@/lib/telegram-moderation.server";

const message = { message_id: 10, date: 1800000000, chat: { id: -100123, type: "supergroup" as const, title: "School group" }, from: { id: 200, username: "student" }, text: "https://example.com" };
beforeEach(() => { state.settings.clear(); state.calls.length = 0; state.status = "member"; state.failDelete = false; state.failMute = false; state.ownerAdmin = true; state.botPermission = true; });

const callback = (action: "u" | "r", id = 40, user = MODERATION_OWNER_ID) => ({ update_id: id, callback_query: { id: `callback-${id}`, from: { id: user }, data: `mod:${action}:3`, message: { ...message, chat: { id: MODERATION_OWNER_ID, type: "private" as const } } } });
async function prepareEvent() {
  state.settings.set("telegram_moderation_group:-100123", "enabled");
  await handleGroupModeration({ update_id: 3, message });
  state.calls.length = 0;
}

describe("Telegram moderation policy", () => {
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