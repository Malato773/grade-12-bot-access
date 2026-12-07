import { createFileRoute } from "@tanstack/react-router";
import { createHash, timingSafeEqual } from "crypto";
import { PARENT_GROUP_LINK } from "@/lib/parent-rules";
import { PORTAL_BUTTONS } from "@/lib/portal-links";
import { telegramUpdateSchema } from "@/lib/telegram-moderation-rules";

function expectedSecret(token: string) {
  return createHash("sha256").update(`tg-webhook:${token}`).digest("base64url");
}

export const Route = createFileRoute("/api/public/telegram/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = process.env["TELEGRAM_BOT_TOKEN"];
        if (!token) return new Response("Not configured", { status: 500 });
        const got = Buffer.from(request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "");
        const want = Buffer.from(expectedSecret(token));
        if (got.length !== want.length || !timingSafeEqual(got, want)) return new Response("Unauthorized", { status: 401 });

        const parsed = telegramUpdateSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return new Response("Invalid update", { status: 400 });
        const update = parsed.data;
        if (update.chat_join_request) {
          const { handleStudentJoinRequest } = await import("@/lib/telegram-join-requests.server");
          await handleStudentJoinRequest(update);
          return Response.json({ ok: true });
        }
        if (update.my_chat_member) {
          const { handleBotMembership } = await import("@/lib/telegram-group-features.server");
          await handleBotMembership(update);
          return Response.json({ ok: true });
        }
        if (update.callback_query) {
          if (update.callback_query.data?.startsWith("compose:")) {
            const { handleOwnerComposer } = await import("@/lib/telegram-composer.server");
            await handleOwnerComposer(update);
            return Response.json({ ok: true });
          }
          const { handleModerationCallback } = await import("@/lib/telegram-moderation.server");
          await handleModerationCallback(update);
          return Response.json({ ok: true });
        }
        const groupMessage = update.message ?? update.edited_message;
        if (groupMessage && ["group", "supergroup"].includes(groupMessage.chat.type)) {
          const { handleGroupModeration } = await import("@/lib/telegram-moderation.server");
          await handleGroupModeration(update);
          return Response.json({ ok: true });
        }
        const msg = update.message ?? update.edited_message;
        if (!msg?.chat?.id || msg.chat.type !== "private") return Response.json({ ok: true });
        const { handleOwnerComposer } = await import("@/lib/telegram-composer.server");
        if (await handleOwnerComposer(update)) return Response.json({ ok: true });

        const { getDb, telegramCall } = await import("@/lib/portal.server");
        const db = await getDb();
        const chatId = msg.chat.id as number;
        const username: string | null = msg.from?.username ?? null;
        await db.from("telegram_users").upsert({ chat_id: chatId, username, first_name: msg.from?.first_name ?? null });

        const text: string = (msg.text ?? "").trim();
        if (/^\/whois(?:@\w+)?(?:\s|$)/.test(text)) {
          const { handleStudentLookup } = await import("@/lib/telegram-moderation.server");
          await handleStudentLookup(update);
          return Response.json({ ok: true });
        }
        if (!text.startsWith("/start")) {
          await telegramCall("sendMessage", {
            chat_id: chatId,
            text: "Please verify on the official portal.",
            reply_markup: PORTAL_BUTTONS,
          });
          return Response.json({ ok: true });
        }

        const name = msg.from?.first_name ?? "there";
        await telegramCall("sendMessage", {
          chat_id: chatId,
          text: `👋 Welcome ${name}, to the official Burka Harbu Special Secondary School bot.\n\nStudents, teachers and parents can verify using the button below.`,
          reply_markup: PORTAL_BUTTONS,
        });

        if (username) {
          const h = `@${username}`;
          const [{ data: parent }, { data: student }] = await Promise.all([
            db.from("parent_requests").select("parent_name").ilike("telegram_handle", h).eq("status", "approved").limit(1),
            db.from("student_joins").select("full_name").ilike("telegram_handle", h).limit(1),
          ]);
          if (parent && parent.length > 0) {
            await telegramCall("sendMessage", { chat_id: chatId, text: `✅ Your parent request is approved.\n\nJoin the parents-only group: ${PARENT_GROUP_LINK}` });
          } else if (student && student.length > 0) {
            await telegramCall("sendMessage", { chat_id: chatId, text: "You have successfully joined the Burka Harbu student network!" });
          }
        }
        return Response.json({ ok: true });
      },
    },
  },
});
