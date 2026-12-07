import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
export const Route = createFileRoute("/api/public/telegram/cleanup")({ server: { handlers: {
  POST: async ({ request }) => {
    const { authenticateCronRequest } = await import("@/integrations/supabase/cron-auth");
    const denied = await authenticateCronRequest(request);
    if (denied) return denied;
    if (!z.object({}).strict().safeParse(await request.json().catch(() => null)).success) return new Response("Invalid request", { status: 400 });
    const { cleanupTemporaryNotices } = await import("@/lib/telegram-cleanup.server");
    await cleanupTemporaryNotices();
    return Response.json({ ok: true });
  },
} } });