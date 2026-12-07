# The demo

Sign in, set up the company, add an agent, watch it work across apps. About five minutes, one browser window plus an MCP client (or a terminal standing in for one).

Status of each beat:

- **built**: the code exists in this workspace and the offline test runs it (`e2e/test/demo.test.ts`).
- **needs config**: built, but nothing works live until the named settings and founder actions are done.
- **not built**: does not exist yet. The closest real thing is named instead.

Product apps (Govern, Operate, Stored) live in their own repositories. Here they are faked at their edges, so "built" below means the platform side only.

## Before the demo (founder, once)

| Action | Where | Status |
|---|---|---|
| Create the D1 databases, put their ids in `wrangler.toml`, apply migrations | `apps/accounts`, `apps/events` | needs config |
| Accounts secrets: `BETTER_AUTH_SECRET`, `POSTMARK_TOKEN`; vars `MAIL_FROM`, `OPERATOR_USER_IDS`, `EVENTS_URL`, `REALTIME_FEED=ably` | `apps/accounts` | needs config |
| Bus: queue `admetos-events` and its dead-letter queue; secrets `WEBHOOK_SECRET_KEY`, `ABLY_API_KEY` | `apps/events` | needs config |
| Gateway: register the `mcp` manifest at `/operator/apps` (`specs/mcp-gateway.md`), set `MCP_CLIENT_ID` and the `MCP_CLIENT_SECRET` secret; custom domain `mcp.admetos.org` | `apps/mcp` | needs config |
| Sign in as an operator (your user id in `OPERATOR_USER_IDS`) and register each app at `/operator/apps`: Govern, Operate and Stored, from their origins or pasted manifests. Copy each client secret when it is shown; it is shown once | Accounts | needs config |
| Deploy Govern, Operate and Stored with their client ids and secrets, MCP endpoints and bus publishing | product repos | outside this repo |

## The script

**1. Sign in.** Open `accounts.admetos.org`, enter your email, then the 6-digit code that arrives by email, then your name. You land on the console: your name, email, your personal space, "Create a team".
Accounts (`/login`, `/welcome`, `/`; ADR 0014), mail through Postmark. **built**, needs config (`POSTMARK_TOKEN`, `MAIL_FROM`; without them a non-localhost issuer sends no email and nobody can sign in or reset a password by code).

**2. Create the company.** In the console, "Create a team": name "Acme", handle `acme`. You land on `/orgs/acme`, listing you as owner.
Accounts (`POST /orgs`). **built**.

**3. Describe the company.** **not built.** There is no page that asks what the company does, and nothing calls an app's `onboarding.intentUrl` (the manifest field exists in `@admetos/contracts`; no code reads it). Intent capture is a separate plan item. Closest real thing: the org's name and handle from beat 2. Say so on stage rather than skip it silently.

**4. Install the apps.** Open `/install?app=govern`, then `operate`, then `stored`. Each page names the app and the scopes it gets; choose the org and install. `/orgs/acme` now lists Govern, Operate and Stored.
Accounts (`/install`, ADR 0010). Only owners and admins can. **built**; needs the apps registered (`/operator/apps`) and deployed.

**5. Add an agent.** In Govern, register an agent ("Ops bot"). Govern authenticates the agent and asks Accounts for its token for the org's MCP address (`resource=urn:admetos:mcp`). Accounts checks Govern is installed with `agents:act`, binds the agent to Acme and signs a 5-minute token.
Govern (its own repo), Accounts (agent grant, ADR 0011). Accounts side **built**; Govern's side is in Govern's repo and is faked in the test. The org's console page lists the agent once Govern has bound it (gap 4, partly resolved).

**6. Connect the agent.** The agent's MCP client points at `https://mcp.admetos.org/acme` with that token. `tools/list` shows `operate_complete_task` and `stored_recall`: every installed app that declares `mcp.url`, filtered to what the agent may do.
MCP gateway (ADR 0012), Accounts catalog and token exchange. **built**, needs config (gateway client and domain). A person can do the same from Claude or an IDE: the client registers itself and the person signs in once.

**7. Watch it work across apps.** Ask the agent to complete a task. The gateway exchanges its token for an Operate token and calls Operate. Operate completes the task and publishes `com.admetos.operate.task.completed` to the bus. The bus delivers it, signed, to Stored's webhook; Stored remembers it and publishes `com.admetos.stored.memory.created`, pointing back with `causationid`.
Gateway, bus (publish, outbox, queue, signed webhooks), apps' backends with machine tokens (ADR 0010). Platform side **built**, needs config (`WEBHOOK_SECRET_KEY`, the queue). Operate and Stored must actually do this (product repos).

**8. See it.** Open `/orgs/acme/activity` (link on the org page). Two rows, newest first: "Stored memory.created mem_tsk_… App", "Operate task.completed tsk_… App". When the next event lands, the list updates without a reload. Payloads never show. Someone from another org who opens the URL gets 403.
Accounts activity page, bus `GET /v1/activity`, realtime nudge on `org:<id>:events` (Ably). **built**, needs config (`EVENTS_URL`, `REALTIME_FEED=ably`, `ABLY_API_KEY`; without realtime the page polls every 15 seconds). The rows say App, not Agent (gap 1).

## The test

`e2e/test/demo.test.ts` registers the four apps on `/operator/apps` as an operator, then runs beats 1, 2, 4, 5 (Accounts side), 6, 7 and 8 across the real Accounts, bus and gateway in one process, offline. Fakes only at the edges: mail (recording mailer), realtime (memory adapter instead of Ably), Govern (the test asks for agent tokens with Govern's client), and Operate and Stored (small MCP servers and a webhook receiver built only on `@admetos/sdk`). It also checks that a person in another org sees none of it: 403 on Acme's activity, an empty feed of their own, no realtime message on their channel, and the agent's token refused at their MCP address.

```sh
pnpm --filter @admetos/e2e test
```

## Gaps

1. **An agent's work shows as the app's.** Activity labels the actor from `actortype`, and nothing an agent does can produce `agent`. Agent tokens are only for an app's or the gateway's audience, never the bus's (`invalid_target`), and an app's machine token may publish only as `system` (`specs/events.md`, "Actor"). The bus's actor rule also expects an agent principal to start `agt_`, while agent tokens carry `sub` = `agent:agt_…`. So beat 8 reads "App", not "Agent". The test pins today's behaviour. Fixing it is a decision: either the bus accepts an app's machine token publishing `actortype: agent` with an agent id the app proves (for example by presenting the agent token it received), or agents get bus tokens of their own.
2. **"Describe the company" does not exist** (beat 3). Needs a page, a stored description, and a call to each installed app's `onboarding.intentUrl`.
3. ~~**Registering an app has no operator tool.**~~ Resolved: operators register and update apps at `/operator/apps` (`specs/console.md`, "Operators"), and the test registers all four apps through that page.
4. **Agents are added only in Govern.** The org's console page now lists every agent bound to it, revoked ones marked (`specs/console.md`), and the test checks the agent appears there. There is still no "add an agent" in Accounts; the person must go to Govern.
5. **Manifest subscriptions are not wired.** `events.subscribes` in a manifest creates nothing; the app must call `POST /v1/subscriptions` itself (the test does this for Stored). Proposed fix: ADR 0013. Installing creates the subscriptions, and the bus signs those deliveries with a published key, so no secret has to reach the app.
