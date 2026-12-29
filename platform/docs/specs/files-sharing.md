# Sharing in Admetos Files

Open **Share** on a file or folder. Before granting anything, check the account name, the audience, what each person can already do and when the new permission ends. A folder grant can apply to current and future contents.

## Choose the audience

| Goal | What to do | What changes |
| --- | --- | --- |
| Send a colleague a reference | Copy the item link or attach it from Files | Recipients still need access. A link can follow the current revision or identify a specific one. |
| Add a person, team, agent or workspace | Choose the target, role and optional expiry. Review inherited access. | A direct grant can coexist with access through another source. |
| Invite another account | Choose the email option, verify the address, role, message and expiry | The matching verified Admetos account receives an invitation in Files. They must accept. There is no ordinary invitation email. |
| Give a guest temporary access | If enabled, choose a single file, Viewer and **Allow guest access by email code**. Copy and send the guest link. | The guest requests a code from the link and must receive it at the invited address. They can view and download. |
| Let anyone with a URL see an item | Create a view link only if that audience is appropriate | Anyone who gets the link can use it subject to its expiry and delivery policy. Folder links cover eligible descendants. |
| Collect uploads | Create an upload link on a folder. Set expiry, size and submission limits. | Visitors can contribute without listing existing files. Review receipts before closing the request. |
| Ask for access | Follow a restricted item link and request access when offered | The authorized reviewer can grant a role or decline. An unavailable target can stay unidentified. |

**Viewer**, **Commenter** and **Editor** have different rights. Workspace policy, limited folders, explicit delivery restrictions, freezes and retention can narrow available actions. **Access sources** shows where permissions come from. Remove the grant at its source. Removing one grant can leave other access intact. A downloaded file or a copy held elsewhere stays with the recipient.

Under **Download, copy and print**, choose the affected roles and restrict actions independently. Restricting **Make copies** also disables offline copies, exporting a page layout as PDF and exporting captions as WebVTT. Readers who can download originals can still open them in other software. Restrict **Download originals** to limit the preview to an available text excerpt or thumbnail. Files checks the exact revision and current policy again when exporting a layout or caption track, including from an older tab. Reopen the file if its prepared layout expires or someone changes the captions.

Guest links accept codes for up to seven days or until the invitation expires or is accepted. Codes last ten minutes and allow five attempts. A visit lasts up to 30 minutes, tied to the file version. The owner can turn off codes separately or revoke the invitation. Enabling this feature requires a private mail service, a secret, HTTPS and a workspace policy allowing it. The sender still has to send the guest link. Never send a verification code to the sender.

In **Inbox**, review unexpected invitations before opening. Moving one to spam interrupts access. Restore it to review, delete it, or report and block the sender. Spam expires after 30 days or at an earlier invitation expiry.

## Share with several members

1. Choose **Person → Share with several people**. If you’ve already picked someone, choose **Add another person**. The option appears in a workspace with at least two other members.
2. Find each colleague by name or paste up to eight workspace email addresses. Use commas, semicolons or line breaks. If an address has no unique active match, the whole paste is skipped. Duplicates count once.
3. Set one role for everyone or a different role for each person. Choose an optional end time. Enable **Notify new recipients in their Files inbox** to include an optional message.
4. Choose **Review access**. Check the item name, the current and proposed rights, and who will get a new grant. Folder permissions cover current and future contents subject to limited access. **Share** adds the reviewed grants together. Confirm within ten minutes or before the end time, whichever comes first.

Existing direct grants keep their role and expiry. Use **Change** on a grant to edit it. Files also skips people with sufficient inherited rights and anyone whose library role prevents the requested change. Only new grants trigger an inbox notice. If directory, item or permission changes invalidate the review, check the updated details and review again.

## Share with meeting attendees

1. Choose **Share → Share with meeting attendees**. Use **Linked calendar**, **Choose .ics** on your device or **From Files**. The invitation picker supports one UTF-8 calendar file up to 1 MiB.
2. For a linked calendar, select a personal Google Calendar connection and a date. **Find meetings** reads one day of your primary calendar in the displayed time zone. Choose the meeting before reviewing addresses. Connect or reconnect through **Manage connections in Accounts**.
3. Check the address for each participant. No one starts selected. Select up to 20 people, choose each role, set the duration and optionally write a message. Only unambiguous current members match the workspace directory. Other addresses need an allowed, verified-account invitation. No guest links are issued here.
4. Review the proposed change and confirm. Files checks the directory, current grants and linked meeting again. If the meeting changed or the connection is unavailable, select it again. Review individual outcomes after submission. Use **Revoke** to undo an individual grant or invitation.

A calendar read never edits the event or synchronizes future changes. The picker shows up to 100 events across two pages and ignores incomplete or ineligible guest lists. It excludes declined participants, resources, duplicates and the linked calendar owner. The initial list contains summaries and counts. Addresses appear only after selecting a meeting. Files does not save the calendar feed. Permission changes persist independently of the event.

## Make a meeting folder

Choose **New → Meeting folder**. Pick the meeting or start with a folder name. Add files as live links or as independent copies. An imported invitation can suggest same-workspace Files attachments. The reader ignores unrelated URLs, inaccessible files and outdated versions. A linked calendar supplies the title, date and participant suggestions. Choose the files explicitly.

Review exactly which originals remain inaccessible to the selected members. A folder grant cannot make a live link readable. Copies use storage, keep the revision shown at review and become available to the folder audience. The initial member list is empty. Add up to 12 members and review access before creating. Use **Share** on the resulting folder for other invitations.

## Verification

The Accounts and Connections tests exercise ownership, provider failures, rechecking and revocation. The browser tests in [meeting.mjs](../../e2e/files/meeting.mjs), [linked-meeting.mjs](../../e2e/files/linked-meeting.mjs), [project.mjs](../../e2e/files/project.mjs) and [visitor.mjs](../../e2e/files/visitor.mjs) use local files, synthetic people and a simulated calendar or mailbox. Before enabling a real provider, confirm a private test meeting, a cancelled meeting, a changed participant, a disconnected calendar, mail delivery and visit revocation with controlled accounts.
