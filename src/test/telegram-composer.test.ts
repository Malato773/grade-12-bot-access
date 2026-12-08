import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { MODERATION_OWNER_ID } from "@/lib/telegram-moderation-rules";
const state = vi.hoisted(() => ({ rows: new Map<string, string>(), calls: [] as { method: string; body: Record<string, unknown>; options?: { permanent?: boolean } }[], admin: true, generated: 0 }));
vi.mock("@/lib/portal.server", () => ({
  getDb: async () => ({ from: () => {
    const filters = new Map<string, unknown>(); let op = "read"; let row = { key: "", value: "" };
    const run = async () => {
      const key = String(filters.get("key") ?? row.key);
      if (filters.has("value") && state.rows.get(key) !== filters.get("value")) return { data: [], error: null };
      if (op === "insert" && state.rows.has(key)) return { data: [], error: { code: "23505" } };
      if (op === "delete") state.rows.delete(key);
      if (op === "insert" || op === "update") state.rows.set(key, row.value);
      return { data: [{ key }], error: null };
    };
    const q = { select: () => q, eq: (k: string, v: unknown) => { filters.set(k,v); return q; },
      maybeSingle: async () => ({ data: state.rows.has(String(filters.get("key"))) ? { value: state.rows.get(String(filters.get("key"))) } : null, error: null }),
      insert: (r: typeof row) => { row = r; op = "insert"; return q; }, update: (r: {value:string}) => { row.value = r.value; op = "update"; return q; },
      delete: () => { op = "delete"; return q; },
      upsert: async (r: typeof row) => { state.rows.set(r.key,r.value); return { error: null }; },
      then: (resolve: (v: Awaited<ReturnType<typeof run>>) => unknown) => run().then(resolve),
    }; return q;
  }}),
  telegramCall: async (method: string, body: Record<string, unknown> = {}, options?: { permanent?: boolean }) => {
    state.calls.push({ method, body, ...(options ? { options } : {}) });
    return { ok: true, result: method === "getMe" ? { id: 1 } : method === "getChatMember" ? { status: state.admin ? "administrator" : "member" } : { message_id: 321 } };
  },
}));
vi.mock("@lovable.dev/ai-gateway", () => ({ GatewayError: class extends Error {}, streamResponse: async () => {
  state.generated++; return (async function* () { yield { type: "response.output_text.delta", delta: "School announcement\nPlease bring your books tomorrow." }; yield { type: "response.completed" }; })();
}}));
import { handleOwnerComposer, CONSOLE_TTL_MS } from "@/lib/telegram-composer.server";
const group = -1003992749034;
const update = (id: number, text: string, user = MODERATION_OWNER_ID) => ({ update_id: id, message: { message_id: id, date: 1800000000, chat: { id: user, type: "private" as const }, from: { id: user }, text } });
const unlocked = () => state.rows.set("telegram_owner_console", JSON.stringify({ expires: Date.now()+CONSOLE_TTL_MS }));
const posts = () => state.calls.filter(c => c.body["chat_id"] === group && ["sendMessage", "sendPhoto", "sendDocument"].includes(c.method));
beforeEach(() => { state.rows.clear(); state.calls.length=0; state.generated=0; state.admin=true; vi.stubEnv("TELEGRAM_ADMIN_PASSCODE","test-passcode"); state.rows.set(`telegram_moderation_group:${group}`,"enabled"); });
afterEach(() => vi.unstubAllEnvs());
it("never gives ordinary users console access, even with its passcode", async () => {
  expect(await handleOwnerComposer(update(1,"test-passcode",999))).toBe(false); expect(state.calls).toHaveLength(0);
});
it("requires the passcode, deletes its incoming message, and unlocks only the owner", async () => {
  await handleOwnerComposer(update(1,"/start")); expect(state.rows.has("telegram_owner_console")).toBe(false);
  await handleOwnerComposer(update(2,"wrong")); expect(JSON.parse(state.rows.get("telegram_owner_console") ?? "{}").expires).toBe(0);
  await handleOwnerComposer(update(3,"test-passcode")); expect(JSON.parse(state.rows.get("telegram_owner_console") ?? "{}").expires).toBeGreaterThan(Date.now());
  expect(state.calls.some(c=>c.method==="deleteMessage" && c.body["message_id"]===3)).toBe(true);
});
it("locks after five incorrect attempts", async () => {
  for(let id=1;id<=5;id++) await handleOwnerComposer(update(id,"wrong"));
  await handleOwnerComposer(update(6,"test-passcode")); expect(JSON.parse(state.rows.get("telegram_owner_console")??"{}").expires).toBe(0);
});
it("previews a draft without posting and logout clears it", async () => {
  unlocked(); await handleOwnerComposer(update(1,"Please bring books")); expect(posts()).toHaveLength(0);
  await handleOwnerComposer(update(2,"logout")); const s=JSON.parse(state.rows.get("telegram_owner_console")??"{}"); expect(s.expires).toBe(0); expect(s.draft).toBeNull();
  await handleOwnerComposer(update(3,"post it on the group")); expect(posts()).toHaveLength(0);
});
it("posts explicitly once, preserving the school announcement", async () => {
  unlocked(); await handleOwnerComposer(update(1,"Bring books")); await handleOwnerComposer(update(2,"post it on the group")); await handleOwnerComposer(update(2,"post it on the group")); await handleOwnerComposer(update(3,"post it on the group"));
  expect(posts()).toHaveLength(1); expect(posts()[0]?.options?.permanent).toBe(true);
});
it("rechecks live group admin authority before posting", async () => {
  unlocked(); await handleOwnerComposer(update(1,"Bring books")); state.admin=false; await handleOwnerComposer(update(2,"post")); expect(posts()).toHaveLength(0);
});
it("handles photos and edited captions, preserving the file", async () => {
  unlocked(); const u=update(1,""); await handleOwnerComposer({ ...u,message:{...u.message,caption:"Bring books",photo:[{file_id:"photo-file",width:100,height:100}]}});
  await handleOwnerComposer(update(2,"replace: Bring books tomorrow")); await handleOwnerComposer(update(3,"post"));
  expect(posts()[0]?.method).toBe("sendPhoto"); expect(posts()[0]?.body).toMatchObject({photo:"photo-file",caption:"Bring books tomorrow"});
});
it("supports documents with captions", async () => {
  unlocked(); const u=update(1,""); await handleOwnerComposer({...u,message:{...u.message,caption:"Timetable",document:{file_id:"doc-file"}}}); await handleOwnerComposer(update(2,"post"));
  expect(posts()[0]?.body).toMatchObject({document:"doc-file",caption:"Timetable"});
});
it("polishes only on request and shows a new preview without posting", async () => {
  unlocked(); await handleOwnerComposer(update(1,"bring books tomorrow")); expect(state.generated).toBe(0);
  await handleOwnerComposer(update(2,"edit it to look good")); expect(state.generated).toBe(1); expect(posts()).toHaveLength(0);
  expect(JSON.parse(state.rows.get("telegram_owner_console")??"{}").draft.text).toContain("School announcement");
});
it("rejects old preview buttons and expires sessions", async () => {
  unlocked(); await handleOwnerComposer(update(1,"First")); await handleOwnerComposer(update(2,"Second"));
  const u=update(3,""); await handleOwnerComposer({update_id:3,callback_query:{id:"cb",from:{id:MODERATION_OWNER_ID},message:u.message,data:"compose:post:1"}}); expect(posts()).toHaveLength(0);
  state.rows.set("telegram_owner_console",JSON.stringify({expires:Date.now()-1})); await handleOwnerComposer(update(4,"post")); expect(posts()).toHaveLength(0);
});