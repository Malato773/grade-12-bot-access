<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- All portal data access goes through server functions in src/lib/portal.functions.ts using the admin client; tables have RLS on with no public policies, so the browser never touches them directly.
- Admin auth is a signed HMAC token (ADMIN_SESSION_SECRET) checked in every admin server function; credentials and the Telegram bot token live only in secrets.
- The effective roster is the embedded list (src/lib/school-data.ts) plus roster_entries minus roster_removals, always read via loadRoster() so admin edits never touch the embedded data or wipe join records. The embedded roster is server-only; browser components import src/lib/school-constants.ts instead so names never ship to the client.
- Failed verifications are tracked per normalized typed name in verification_attempts; reaching the limit bans on the public side and writes admin_alerts, and only admins clear it.
- The Telegram bot webhook lives at /api/public/telegram/webhook, verified by a secret derived from TELEGRAM_BOT_TOKEN; it records chat IDs in telegram_users so the server can message people by handle after they press /start.
- Parent-specific invite and normalized approved-child matching live in src/lib/parent-rules.ts and are shared by submission, admin decisions, and Telegram replies to keep parent access separate from student settings.

- All app bot sendMessage calls pass through telegramCall to persist a content-grouped notification and each delivery outcome before returning; this makes failed and blocked deliveries auditable. Out-of-app broadcasts must also write these records.
- Registration history is an append-preserved archive populated by database triggers and backfilled from existing registrations; resetting joins or deleting requests must not erase historical registration dates.
- Admin record views use token-validated paginated server functions and nullable explicit gender values; existing users are never assigned an inferred gender.
- The login screen shows a presence-only setup checklist (keys present + live database/bot check), never secret values.
- Vercel forwards all paths to this project's published Lovable app rather than building a separate server; this keeps server-function manifests, managed credentials, and existing data together without exporting inaccessible Cloud keys.
- Telegram start replies and optional broadcast buttons share portal-links.ts so their destinations cannot drift; the Grade 12 query opens the existing exam bot flow.
- Exam bot entries use insert-only normalized username keys to prevent public overwrites; matching rules are shared with admin status checks and resets remove only exam entries, not student registrations.
- Device confirmations use separate normalized-student-name settings keys; server-side checks require both Grade 12 group registration and an existing matching exam entry before every read or save.
- Removed portal features retain their stored records and unused server helpers; presentation removal must not erase historical data.
- Telegram group moderation lives in a server-only module; persist per-group activation and update claims in app_settings, verify the pinned owner and live Telegram admin permissions, and keep all notification sends on telegramCall so enforcement is scoped and auditable. Private callbacks reference persisted event IDs and recheck owner/group/bot permissions; group warnings contain no student records, so one-click actions cannot retarget members or disclose registration details.
- Group lifecycle, bounded spam windows, quiet-hour controls and traffic-driven welcome cleanup live in telegram-group-features.server.ts; use durable settings and compare-and-swap spam updates rather than process timers or memory. Only the pinned owner approves groups or receives lookup results, and ambiguous registrations show candidates without choosing or changing records.
- Student join approval lives in telegram-join-requests.server.ts and is scoped to the school group, not every owner-approved group; require live owner/bot permissions and matching private Telegram identity plus one complete student registration. Persist request outcomes and leases in app_settings, keep ambiguous requests pending, and set native grade tags only after approval so unrelated groups cannot expose school records.
- Telegram composer uses durable owner-ID sessions, secret passcode and leases; mark explicit posts before dispatch to prevent duplicates. AI edits use server Gateway SDK streams.
- Queue temporary group sends for 45-second cron-authenticated cleanup; announcements pass permanent:true, private alerts stay. Never use timers.
