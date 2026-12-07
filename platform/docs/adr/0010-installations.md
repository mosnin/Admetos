# 0010 Installations: an org grants an app, and its backend acts on that grant

Status: accepted (2026-12-07)

- An installation is (org, app manifest id, granted scopes, installed by, status `active | removed`, timestamps), stored by Accounts (`appInstallation`, one row per org and app, so never two active). Installing again reactivates the row with the scopes the app declares then; removing marks it removed.
- Only an org's owners and admins install and remove apps (`/install`, `/orgs/<slug>/apps`), on a consent page with the same look and copy rules as sign-in consent. Members cannot. Operators may seed a first-party app's installation, one org at a time, for nothing else.
- An installation grants the app's declared scopes less those that belong to a person: `openid`, `profile`, `email`, `offline_access`, and `org:admin` (an unattended backend never manages the org that installed it). Declaring more later grants nothing until an admin installs again.
- What it unlocks: the app's confidential (web) client may use `client_credentials` with `org` (id or slug) to get a machine token for its own audience or the event bus's. Scopes are requested ∩ granted (∩ `EVENTS_SCOPES` for the bus). Public (native) clients never can. Spec: `specs/tokens.md`, "Machine tokens".
- A machine token's `sub` is the client id (RFC 9068 2.2: no resource owner), it carries `app` and `org` with role `app`, never a person's role, and no `sid`, `act` or refresh token. It lives 5 minutes: removing an installation refuses the next token at once and does not reach issued ones.
- On the bus a machine token can only be `actortype: system`, `actorid: <app>`, in the installing org, in the app's own namespace (`specs/events.md`, "Actor").
- Sign-in is unchanged: a person's consent still authorizes user tokens without an installation. Requiring an installation for user sign-in too, and the store listing on top of installations, are later decisions.
