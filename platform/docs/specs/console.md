# Console spec

The signed-in pages of Accounts (`apps/accounts`): the account and the orgs it belongs to. Roles are the platform's `owner | admin | member` (ADR 0002). Rules: `apps/accounts/src/members.ts`.

## Pages
- `/`: name, email, each org with your role, "Create organization" (name and handle; the handle is the token's `org.slug` and does not change), your unexpired sessions. Any session but the current one can be ended; the current one signs out.
- `/orgs/<slug>`: the org's members and installed apps, to everyone in it, and Leave for everyone but the last owner. Owners and admins also see pending invitations, the invite form, app removal and the name (rename). Anyone else gets 403, whether or not the org exists.
- `/invite/<id>`: join. Requires a signed-in user whose verified email is the invited address; signed out goes to `/login`, unverified to `/verify`, both returning here. A used invitation opens the org; an expired or withdrawn one says so.

## Roles
- Only owners and admins invite, change roles, remove members, withdraw invitations, remove apps and rename.
- Nobody invites or assigns a role above their own; only an owner changes or removes an owner.
- The last owner can be neither demoted, removed nor leave.
- Removing or leaving revokes the person's refresh tokens for the org and deletes their consents there, so app access ends at the next refresh at the latest (access tokens are not revocable and last 15 minutes). The plugin's JSON leave and remove do the same.
- Deleting an org is disabled (`/organization/delete` answers 404) until a delete that also removes installations, consents and refresh tokens exists.

## Invitations
Organization plugin invitations, 48 hours, `inv_` ids. Mail goes through the `Mailer` port (`specs/sign-in.md`, "Email delivery"); if sending fails the invitation is withdrawn and the page says so. Inviting the same address again resends. At most 20 invitations per sender per hour.

## Every post
Same origin (`Origin` equals the issuer), a verified session, membership and role in the org named in the path, and ids (member, invitation) that belong to that org. Ending a session revokes it through Better Auth, which sends back-channel logout (`specs/tokens.md`).
