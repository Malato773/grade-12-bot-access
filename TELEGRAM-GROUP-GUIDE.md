# School group bot controls

The Telegram composer update is published and the minute temporary-notice cleanup schedule is active. Its published endpoint was checked with and without authentication. Keep the bot's Delete Messages and Restrict Users permissions enabled.

## Included protections

- New members receive a welcome message and the official Lovable verification link. No registered student details are posted publicly.
- Join/leave service notices are removed. Temporary bot messages in groups (warnings, welcomes and access notices) become eligible for deletion after 45 seconds. A minute cleanup schedule removes them without needing new group activity, normally around 45–105 seconds after sending; scheduler delays, traffic and permission failures can take longer. Private reports and intentional announcements are kept.
- Non-admin incoming forwards are deleted and the member is muted until the owner unmutes them. Admins are exempt.
- Six posts within ten seconds or three identical texts within ten seconds trigger a ten-minute mute, never a ban. Edited posts are still checked for links, forwards and explicit text but do not count as extra spam posts.
- The existing school group has quiet hours set to 23:00–06:00 Ethiopia time (UTC+3). Non-admin posts during this time are deleted without muting solely for quiet hours. Other violations still apply. Admin announcements remain allowed.
- New groups receive an access-required notice and the owner receives a private request. They remain inactive until the pinned owner joins as an admin and activates them. The bot does not automatically leave, allowing the owner to approve it later.
- Conflicting registrations show candidate names and grades privately, marked as requiring review. The bot never guesses a student's identity or edits registrations.

## Verified student join requests

The school join-request handler is published, and Telegram's `chat_join_request` subscription is enabled. The published webhook URL, secret and existing allowed update types have been preserved without dropping pending updates. A genuine student join request still needs to verify approval and visible tagging end to end.

- Applies only to the Burka Harbu school supergroup, not other groups that have been approved for moderation.
- The bot needs **Invite Users** and **Manage Tags** permissions. The pinned owner must remain a group administrator, and moderation must remain enabled.
- New invite-link join requests are approved only when the applicant's Telegram user ID and current username match their private bot identity, with exactly one complete student registration.
- Approved members receive a real Telegram member tag such as **Student 12**, using their stored numeric grade. Their registered name and other school details are not posted in the group.
- Unregistered applicants, mismatched identities, duplicate registrations, or missing grades stay pending for manual review; they are not declined or banned.
- The owner receives a private status message. Approval and tagging outcomes are retained separately; a tagging failure does not undo successful approval.
- Tracking covers newly delivered requests, not Telegram's existing pending backlog. Students who joined earlier are not automatically retagged.
- Telegram needs an invite link with administrator approval enabled for a join-request event; ordinary direct joins follow the existing welcome flow.

## Owner commands

Only the pinned @spaceanduniverse13 Telegram account may use these commands. Group controls additionally require that account to be a live Telegram admin.

| Command | Effect |
| --- | --- |
| `/moderation_on` | Approve and activate this supergroup after permission checks |
| `/moderation_off` | Stop automatic moderation; existing mutes remain |
| `/whois @username` | Return registration details only to the owner's private bot chat; usable in private or an active approved group |
| `/quiet_hours 23:00 06:00` | Set this group's quiet hours in Ethiopia time |
| `/quiet_off` | Disable this group's quiet hours |
| `/forward_on` | Block incoming forwards by non-admins |
| `/forward_off` | Allow incoming forwards; other rules remain active |
| `/group_help` | Send the owner a private controls summary |
| `/report` as a reply | Delete and mute after the owner reviews a violation |
| `/unmute` as a reply | Restore the member's current group-default permissions |

Private moderation alerts retain the Unmute and Review buttons. The report distinguishes ten-minute spam mutes from mutes that require owner action.

## Block forwarding out of the group

The bot's incoming-forward filter does not stop people forwarding messages out. The group owner must enable Telegram's own content protection:

**Group Info → Edit → Group Type → Restrict Saving Content** (the label can differ by Telegram app).

This is a Telegram group setting, not a Bot API setting. See [Telegram's published instructions](https://telegram.org/blog/protected-content-delete-by-date-and-more). It is not a guarantee against someone recording the screen with another device.

Uncaptioned adult photos/videos still require owner review; automatic text/link checks do not classify the visual contents of media.
## Private owner announcement console

Only the pinned owner account gets the private console. Other bot users retain the normal verification flow. The registered stable Telegram identity of `@bhsss_admin` is trusted for group posts; a copied username does not grant this exemption.

1. Privately send `/start`, then enter the passcode saved as `TELEGRAM_ADMIN_PASSCODE` in Secrets. The bot attempts to delete that incoming passcode message. Sessions expire after two hours; five incorrect attempts lock entry for fifteen minutes.
2. Send announcement text, a photo, or a document with a caption. The bot sends a private preview only. Media captions are limited to 1,024 characters.
3. Say **edit it to look good**, use **Polish & Format**, or send **edit:** followed by your instructions. Polishing uses AI running credits, preserves the draft on failure, and does not post automatically. Review factual details before publishing.
4. Use **replace:** followed by new text/caption for a manual replacement; **preview** shows the current version. You can also edit your original Telegram message to make a new draft.
5. Say **post it on the group**, or select **Post to Group**. Posting is restricted to the school group and rechecks your and the bot's current admin status. Old preview buttons cannot publish a changed draft. Intentional announcements do not auto-delete.
6. Send **cancel** to discard the draft, or **logout** to lock the console and clear it. `/whois` remains available while unlocked.

If publishing has an uncertain delivery outcome, it will not automatically resend: check the group before creating another draft. Private moderation alerts remain available for review and unmuting.
