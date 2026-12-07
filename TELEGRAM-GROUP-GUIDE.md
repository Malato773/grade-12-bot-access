# School group bot controls

Publish the portal update to make the new features available in Telegram. Keep the bot's Delete Messages and Restrict Users permissions enabled.

## Included protections

- New members receive a welcome message and the official Lovable verification link. No registered student details are posted publicly.
- Join/leave service notices are removed. Welcome messages are queued for removal after two minutes, on the next group update; quiet groups may keep them longer.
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