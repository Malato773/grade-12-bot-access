import { beforeEach, describe, expect, it, vi } from "vitest";
import { isGroupAdmin, MODERATION_OWNER_ID, MUTED_PERMISSIONS, telegramUpdateSchema, violationReason } from "@/lib/telegram-moderation-rules";

const state = vi.hoisted(() => ({ settings: new Map<string, string>(), calls: [] as { method: string; body: Record<string, unknown> }[], status: "member", failDelete: false }));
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
    if (method === "getChatMember") return { ok: true, result: { status: body["user_id"] === MODERATION_OWNER_ID ? "administrator" : state.status, can_delete_messages: true, can_restrict_members: true } };
    if (method === "getMe") return { ok: true, result: { id: 100 } };
    if (method === "getChat") return { ok: true, result: { permissions: { can_send_messages: true, can_send_photos: false } } };
    if (method === "deleteMessage" && state.failDelete) return { ok: false, description: "Missing delete permission" };
    return { ok: true };
  },
}));
import { handleGroupModeration } from "@/lib/telegram-moderation.server";

const message = { message_id: 10, date: 1800000000, chat: { id: -100123, type: "supergroup" as const, title: "School group" }, from: { id: 200, username: "student" }, text: "https://example.com" };
beforeEach(() => { state.settings.clear(); state.calls.length = 0; state.status = "member"; state.failDelete = false; });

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
    const alerts = state.calls.filter((c) => c.method === "sendMessage");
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
    expect(state.calls.find((c) => c.method === "sendMessage")?.body["text"]).toContain("Message deletion: failed");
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
});