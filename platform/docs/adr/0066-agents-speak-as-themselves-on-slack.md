# 0066 Agents speak as themselves on Slack

Status: accepted (2026-12-11)

## Context

ADR 0063 put agents on Slack through one app per Slack workspace. Its bot was the face of whichever agent each person chose, so every agent posted as "Admetos" with the app's icon, and decision 6 left per-agent names and pictures for later. In a team that uses several agents this hides who is speaking, and it routes badly: a reply to Atlas's message went to the person's chosen agent instead, and there was no way to talk to an agent other than the chosen one. The bot also heard channels only when it was mentioned, so a reply in an agent's thread without a mention never arrived.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Each agent posts under its own name and face.** `chat.postMessage` carries `username` (the agent's name, plain text, at most 80 characters) and `icon_url` (its face). The app asks for `chat:write.customize`. An install from before that scope cannot speak as anyone: Slack answers `missing_scope` and the adapter posts the same message as the app, once, until the workspace reinstalls. The service's own lines (codes, help, approval prompts) and products stay the app's. | People see who said it. The fallback never drops a message for want of a scope. |
| 2 | **The port carries a speaker** (`@admetos/contracts`, additive): `send` may take `speaker: {name, iconUrl?}`, which a channel that shows a sender per message draws and others ignore. The service fills it for agent senders from what it knows of the agent. | One send path for every channel; the face is Slack's concern only in the Slack adapter. |
| 3 | **The service learns an agent's name from the agent's own token** each time it calls the service's MCP tools (`agents` table, per workspace, written only when it changed). Its colour is a palette name an owner or admin chooses in Accounts, the one record of it (`PUT /v1/orgs/:org/agents/:agent/color` from the app's agent page; setup records the first agent's), which publishes `com.admetos.accounts.agent.updated` and hands it to the service through `POST /v1/lifecycle`; the service keeps it in `agent_colors` (migration 0004) only when its version is newer, and never takes a colour of its own. Null, or a name outside the palette, is the colour its id gives. Removing the agent or the workspace forgets both. | The name is whatever the workspace calls the agent today, with no second registry to keep in step. A colour is identity, so it is a choice from the shared palette, never a free value. |
| 4 | **The face is a still picture served by the service**: `GET /v1/faces/<agent id>.png` (or `.svg`), `?color=<palette name>` when one was chosen. It is the painted face of the web's `AgentFace` (the body's gradient from the swatch's light stop to its colour, two capsule eyes at rest), drawn from the id and the colour alone, the same bytes every time, cacheable for a year, with no lookup and no secret. The palette and seed rule are copied from `apps/web/src/components/orb/palette.ts` and a test holds the copy to it. The colour is in the address, so changing it changes the picture Slack shows. | Slack needs a URL it can fetch; the agent must look the same in Slack as in every product. Making it pure means it can be public, cached anywhere, and never leak anything. |
| 5 | **A reply in a thread goes to whoever started it.** Where a provider has threads (`isThread` on the port; Slack's `C…:<ts>` and `D…:<ts>`), a person's message in a thread is for the party of the thread's first message, or of the message the thread hangs under. A sender writing on its own uses its own last conversation with the person, else the person's direct message; it never writes into a thread someone else started. An agent answering a message answers in that message's thread. Approval prompts never go into a thread. | Threads are how Slack says who a conversation is with. |
| 6 | **`@AgentName` reaches that agent.** A person's message that names an agent of the workspace as `@Name` (whole name, case ignored, the earliest wins, the longer at a tie) goes to that agent instead of their chosen one, in a direct message, a mention of the bot, or a channel. | Talking to the agent you mean should not need a settings page. |
| 7 | **Naming an agent, or answering in its thread, lets it answer.** A sender may write to a person who wrote to it in the last conversation window, as well as to one who chose it or allowed it (ADR 0037 decision 9). | Otherwise the agent someone asked could not reply. |
| 8 | **The bot hears the channels it was added to, and keeps almost nothing.** The app asks for `channels:history` and `groups:history` and subscribes to `message.channels` and `message.groups`. Those messages reach the service marked `ambient`. One is kept only from a linked person, in a workspace that routes them, when it names an agent or answers in a thread an agent or product started; anything else is dropped with no record, no event and no answer, and codes, STOP and HELP are not read from it. A channel message that mentions the bot is read once, as `app_mention`. | Replies in an agent's thread do not mention the bot, so it has to see them; what it may keep is fixed by the service, not the channel. This narrows ADR 0063's rejection of reading channels to "reading them is not hearing them". |

No MCP tools change.

## Rejected

- **One Slack app per agent.** Still rejected (ADR 0063): `chat:write.customize` gives each agent its own face under one install.
- **Rendering the live shader orb, or calling a browser, for the icon.** A Worker draws the still face in a few milliseconds without either, and the still face is what the web draws for small faces anyway.
- **Taking the colour from the agent's own token, or from Slack.** The agent would choose its own identity; an owner or admin chooses it.
- **Routing a channel thread to the first agent anyone mentioned in the channel.** A thread belongs to its start, not to the channel.

## Going live (owner)

- Update the Slack app from `apps/messaging/slack-app-manifest.yaml` (three new bot scopes, two new events), then reinstall it in each Slack workspace from Accounts' Messaging page so the bot gets them. Until then agents post as the app and channel replies need a mention.
- Apply `migrations/0003_agent_identity.sql` to the messaging D1 database.
- `PUBLIC_URL` must be the service's public https origin (it is in `wrangler.toml`); faces are served from it.
- Apply `migrations/0004_agent_colors.sql` to the messaging D1 database and Accounts' `migrations/0017_agent_color.sql` to its own. A colour chosen before this (setup's first agent) moves into Accounts' record but reaches the service only when it is next changed.
