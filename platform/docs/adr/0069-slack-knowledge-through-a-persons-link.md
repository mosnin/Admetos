# 0069 Slack becomes knowledge only through a person's own link

Status: accepted (2026-12-13). Builds on ADR 0035 (connections belong to the account), 0063 and 0066 (agents on Slack), 0020 (lifecycle and erasure) and 0067 (the Graph).

## Context

The owner asked for a direct Slack integration for the Admetos ecosystem, built from what already exists rather than from scratch. Two Slack paths already exist and see different things:

| Path | Where | What it sees | On whose authority |
|---|---|---|---|
| The Admetos Slack bot | `apps/messaging` (`src/slack.ts`, `slack-app-manifest.yaml`), ADR 0063 and 0066 | Direct messages to it, mentions of it, and every message in channels it was added to (`channels:history`, `groups:history`) | The Slack workspace admin who installed it, for the whole Admetos workspace |
| A person's Slack link | `apps/connections`, the `slack` toolkit of `CONNECTIONS_CATALOG`, ADR 0035 | What that person can read in Slack (`slack_fetch_conversation_history`) | That person, with their own Slack OAuth grant |

Neither puts Slack content into knowledge today: the messaging service keeps only messages addressed to an agent, for seven days (`MESSAGE_RETENTION_MS`), and its events carry ids, never text; the Graph (ADR 0067) holds cards products publish, not message bodies. The next step, Slack in search, agent memory and Stored, has to choose which of the two paths feeds it, before anything does.

The bot is the wrong source. It sees a channel because an admin added it, not because anyone in the channel agreed that what they say there becomes searchable memory, and it sees it on the workspace's behalf, not with any one person's access. Knowledge built from it would let an agent recall a private channel to someone who was never in it, and nobody could take their channel back out except by removing the bot from Slack. Other products already apply the rule we want here: what a person brings in carries that person's consent and is read with their access.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Slack content becomes knowledge only through a person's own Slack link in Connections.** Knowledge means anything kept to be found or recalled later: search indexes, agent memory, Stored, the Graph, embeddings, summaries. The link must be `active`, owned by a person (never the org), and the one the content was fetched through. | Consent and access are the person's, recorded in the one place connections already live (ADR 0035). |
| 2 | **Only from the channels that person chose, and can still read.** The link carries the channels its owner selected; none is selected by default. A channel is ingested only while it is both selected and readable by the owner, as Slack last answered with the owner's own token. | Linking Slack is consent to use Slack, not to remember all of it. Leaving a channel in Slack ends access in Admetos too. |
| 3 | **The Admetos Slack bot is never a source of knowledge.** It is for commands, notifications, unfurls and replies (ADR 0063, 0066). What it receives stays in the messaging service under that service's rules: kept only when addressed to an agent, for seven days, and published as ids. No ingester may read the messaging service's messages, or ask the bot's token for history, to build knowledge. | The bot sees channels on the workspace's behalf; knowledge must carry a person's consent and that person's access. |
| 4 | **Revoking stops ingestion and removes the content.** When the link is revoked, fails or is deleted (by the person, by `member.removed`, `person.erased`, `organization.deleted` or removing Connections, ADR 0035 decision 8), or a channel is deselected or no longer readable, nothing more is ingested from it and every item that came from it is deleted. Reads check the same rule, so the content is unreadable at once, before the deletion runs. | Taking a channel back must be real, and must not wait on a cleanup job. |
| 5 | **Agents and products read it through the person's grant, never the bot's.** A stored item is readable by the link's owner, and by an agent or product only where the owner granted the link to it (`mayUse`, ADR 0035 decision 4), a product only on the owner's behalf. A person's link is never granted to other people, so no other member reads it; a teammate in the same channel brings it in by linking their own Slack and choosing it. | The reader's access is the link's access, with no second permission model. |
| 6 | **One choke point** in `@admetos/contracts` (`knowledge.ts`): `slackKnowledgeRefusal` before anything is kept, `slackKnowledgeToForget` whenever a link or its choices change, `mayReadSlackKnowledge` on every read. Every ingester and every reader goes through them and keeps, per item, the link id and channel it came from. `packages/contracts/test/knowledge.test.ts` holds the rule. | One source of truth, testable offline, and the same answer in every product. |

## What is and is not allowed

Allowed: a person links Slack in Connections, chooses channels, and a product or the platform fetches those channels' history with that link (the connections service's `execute`, with the person as the actor) and keeps it as knowledge for them and for the agents and products they granted the link to.

Not allowed: ingesting from the bot's events or token; ingesting from an org-owned Slack connection; ingesting a channel nobody chose, or one the person can no longer read; letting a member read Slack knowledge from someone else's link; keeping content after its link or channel choice is gone.

## Built

The Admetos side of the choice (2026-12-13):

- **Stored in the connections service** (`apps/connections/src/slack.ts`, migration `0003_slack_channels.sql`): one `slack_channels` row per chosen channel of a person's own active Slack link, ids only, with whether its owner can read it. Nothing is chosen by default; at most `SLACK_CHANNEL_CAP` (200). Each change moves `choice_revision`, and a write is refused unless it names the revision it was made on; the write and its event go in one batch that lands only if that conditional write did.
- **Only the owner sees or changes it**: `GET` and `PUT /v1/manage/connections/:id/slack/channels`, through Accounts' manage token. Anyone else, an admin included, and any org-owned, unfinished or revoked link, is answered `not_found`; agents and products never reach the manage API. The list is Slack's own answer to the owner's link (`SLACK_LIST_ALL_CHANNELS` through `executeTool`, a receipt per page), a page of at most 200 at a time, readable meaning the owner is in the channel. A page holding none of the owner's channels is read past (up to ten pages), so an empty answer means there are none left, or comes with where to go on. A channel being added is checked readable when chosen (up to ten pages walked); dropping one is always allowed, and one already chosen that the owner can no longer read may be kept, stored as not readable, so it never blocks a save. The cron asks again every six hours, a few links a run, and a new choice at once; only the cron records that it asked, so saving never postpones it. A link Slack calls dead on any page is an error to the owner and makes every chosen channel unreadable on the cron, never a partial list; a cursor or page that could hide what comes after is an unreadable answer, never the end.
- **Events, ids only**: `com.admetos.connections.connection.channels_changed` (`SlackChannelsChanged`: the selection, which of it is readable, the revision and whether the owner chose or Slack answered differently) on every change; `connection.disconnected` when the link ends, by its owner, an admin, `member.removed`, `person.erased`, `organization.deleted` or removing Connections, which also deletes the choice. `slackKnowledgeToForgetOnEvent` in `knowledge.ts` turns either event into the items to delete, through `slackKnowledgeToForget`.
- **Products read the choice** at `GET /v1/slack/links?actor=person:<id>` (`connections:read`): the links they may use for that person, in `SlackKnowledgeLinkView`, which is what `slackKnowledgeRefusal` and `mayReadSlackKnowledge` take.
- **The screen**: the connection sheet in `apps/web` (Connections) lists the channels on the viewer's own active Slack link and saves the choice under the revision the edit started on, so a choice changed elsewhere meanwhile is refused and the edit discarded, never merged. A chosen channel the owner can no longer read is a row labelled Unavailable, to drop. It is live (2026-12-13): the app's Worker reaches the choice through Accounts as the person (`/v1/orgs/:org/connections/:id/slack/channels`, accounts audience; ADR 0051), and Accounts calls the manage routes above with its own token for that person, passing the revision through unchanged. The rest of the screen, the person's connections, is live the same way (`docs/specs/connections.md`).

## Not built yet

An ingester. It reads the links from `GET /v1/slack/links`, fetches history with the owner's link through `execute`, asks `slackKnowledgeRefusal` before keeping anything, and deletes what `slackKnowledgeToForgetOnEvent` names on every `channels_changed` and `connection.disconnected`.

## Rejected

- **Ingesting what the bot sees.** Cheaper, since the bot already receives channel messages, but it is the workspace's view, not a person's consent.
- **An admin choosing channels for the whole workspace.** That is the bot's authority under another name.
- **Keeping content after revocation for the agents that already used it.** Revoking would then mean nothing.
- **Treating Heat Ray's Slack sync as the pattern.** Heat Ray (`apps/web/convex/everest_connect_slack.ts` in its repository) syncs channels an admin chooses, with a bot token, into its own searchable store, readable by members of the channel and by agents an admin names. It predates this decision and stays inside Heat Ray; it does not feed knowledge shared across the ecosystem. Bringing it in line is a separate change to Heat Ray. Its Slack Web API adapter (`lib/heat-ray/connect/adapters/slack.ts`: history pages, threads, plain text) is the code to reuse for an ingester here, run on a person's token instead of a bot's.
- **Building an ingester from scratch now.** Stored's integrations adapter (`web/src/lib/integrations` in its repository) is where a Stored ingester would plug in, through these functions.
