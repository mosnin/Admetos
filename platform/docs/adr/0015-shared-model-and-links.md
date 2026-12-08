# 0015 Shared model and links

Status: accepted (2026-12-07)

## Context

The Admetos account works the way a Google Account does: one account is one person, the person belongs to workspaces (a personal one, and any number of team ones), and every product lives inside a workspace. Agents are members of workspaces too (ADR 0003, ADR 0011). What was missing is the layer that lets separate products behave as one system: a way for one product's record to be named, pointed at and opened by every other product, and by the people and agents who work across them.

Without it each pair of products invents its own integration: Operate learns Podium's URL scheme, Scalar learns Operate's task shape, and an agent has to be told, product by product, what a "deliverable" or an "action item" is. That does not scale past three products, and it makes an agent's view of a workspace depend on which integrations someone happened to write.

## Decision

### The workspace owns the data

- **Workspace is the product word for org.** Code, claims and APIs keep saying `org` (ADR 0002: the `org` claim, `orgid` on events, `organization` tables). Renaming them would be churn with no change in meaning. People see "workspace": a personal workspace (ADR 0014's personal space, slug `p-` and 12 characters) and team workspaces.
- **Everything belongs to exactly one workspace.** A token names one (ADR 0002). An installation is one per (workspace, app) (ADR 0010). An agent is bound to one forever (ADR 0011). A consent is stored per (person, app, workspace), so a person who moves to another workspace is asked again for an app they have not allowed there. An event carries `orgid` and the bus refuses one outside the publisher's workspace unless `consentid` names a grant. A record a product stores belongs to the workspace of the token that wrote it; products filter every read and write by it.
- **A person moves between workspaces in one session.** An app's workspace switcher sends `prompt=select_account` (or `org_hint=<slug>` when it knows where to go). Accounts shows the workspace chooser, personal first, and the next token names the one picked. The session remembers it, so silent sign-ins in other products follow, as Google's account chooser does. Nothing else about the session changes.
- **Products read and write workspace data with consent.** Today that consent is the person's (sign-in) or the workspace admin's (installation). Data crossing workspaces needs a consent grant (`consentid`), as before.

### Products keep their nouns, and declare what each one is

- Each product keeps its own nouns: Operate has tasks, Scalar has contacts and deals, Podium has calls and action items. A product declares, in its manifest `objects`, which **universal kind** each noun is, and the URL template that opens one on the product's own hosts.
- There are nine universal kinds: person, agent, work, document, thread, message, meeting, run, file (`UNIVERSAL_KINDS` in `@admetos/contracts`). (Later amended: `organization` was added, and ADR 0030 added `claim`, so there are eleven; adding a kind stays a decision recorded in an ADR.) A record is named everywhere by its URN, `urn:admetos:<app>:<kind>:<id>`, where `<kind>` is the product's own noun.
- An event about a record sets `subject` to the record's URN, and its `data` may carry `object` (the record's card as of the event: what any reader may rely on for that kind) and `links` (`EventObjectData`).

### Kinds and relations are closed

- **Kinds are closed** because a reader can only rely on a shape it knows. Nine kinds cover what people and agents actually do together: someone, something to do, something written, a conversation and its messages, a meeting, an execution, a file. An open set would let every product mint its own kind, and then no reader could draw, sort or reason over another product's records, which is the problem this layer exists to solve. A product with a noun that fits none of the nine does not declare it; that noun stays private to the product until the platform adds a kind, which is a decision here, not in a manifest.
- **Relations are closed** for the same reason: `from`, `about`, `part_of`, `blocks`, `mentions`, `result_of`, `same_as`. A relation nobody else understands is a private note, not a link. Seven relations say how work flows between products; anything finer belongs in the product's own data.
- **Cards carry little on purpose.** A card is enough to draw a row, a mention or a notification, never the record. The record stays in the product that owns it, behind that product's access checks.

### Links are how one product's output becomes another's input

- A link is a typed pointer from one record to another, in any product. It is the same thing for people and for agents: a person sees "from Weekly sync" on an Operate task and opens it; an agent reads `rel: "from"` on the task's event and knows where the work came from without knowing Podium exists.
- **Opening a link goes through Accounts.** `GET /l/<urn>` redirects to the URL the owning product declared; `GET /v1/resolve?urn=` answers `{urn, app, kind, is, url}` as JSON. A product never builds another product's URLs: it links to `/l/<urn>` (SDK `openUrl`), so a product can change its URLs, its domain or its owner without breaking a single link anywhere.
- The resolver says where a record opens, never whether it exists or who may see it. Accounts holds no records. The owning product checks the reader's workspace and access when the page opens. The resolver reads only what manifests already declare, so it is public and needs no token.
- A declared URL must be on a host the product already answers on (its homepage or a redirect URI host). This is checked when the manifest is validated (conformance, operator review, registration) and checked again on every resolve against the hosts registered for the product, so a link cannot send a person somewhere else under a product's name.

## Consequences

- Any product, and any agent, can follow work across products with one vocabulary: nine kinds, seven relations, one URN form, one resolver.
- The SDK builds the pieces (`urn`, `ref`, `link`, `objectEvent`, `openUrl`, `resolveUrn` in `@admetos/sdk`), and conformance checks them: declared objects open on the product's hosts, and every event a product sends about a record names it by URN, in a declared kind, with data that holds (`objects.urls-on-app-hosts`, `objects.events-name-their-record`).
- A product that declares nothing keeps working as before; its records just cannot be linked to by URN or opened through the resolver.
- Adding a kind or a relation is a change to `@admetos/contracts` and to this ADR, never a manifest field.
- The resolver is a public lookup of manifest data. It is cheap to answer and reveals nothing a manifest does not already publish.
- Accounts pages say "workspace": a person's own is their personal workspace ("<Name>'s workspace", marked "Personal"), the others are workspaces they belong to. Personal workspaces named "<Name>'s space" under ADR 0014 were renamed by migration 0006; names people chose themselves were left alone.

## Update (2026-12-07): a tenth kind

ADR 0016 (decision 17) added `organization`, a company, a customer account or a team outside the workspace, with its own card (`title`, optional `domain`); a `person` card may point at one through `organization`. There are now ten universal kinds; where this record says nine, read ten. The rule above held: the kind was added in `@admetos/contracts` and recorded here, not in a manifest.

## Rejected

- **Renaming `org` to `workspace` in claims, tables and events.** Every product verifies `org` today. The word changes nothing about the rule.
- **A shared object store.** Products keep their data and their access checks. A central copy would be a second source of truth and a second place to secure.
- **Open, product-defined kinds and relations.** See above: what a reader cannot rely on, it cannot use.
- **Products building each other's URLs.** Every URL change in one product would break links in all the others.

Spec: `specs/shared-model.md`.
