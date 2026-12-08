# 0061 One person, one grader, and how an agent accepts a policy change

Status: accepted (2026-12-08). Builds on ADR 0056 (corrections), ADR 0030 (claims and verdicts), ADR 0012 (person subjects), ADR 0031 (mandates) and ADR 0048 and 0057 (an agent accepting a policy proposal). No new event type, scope or manifest field.

## Context

Corrections (ADR 0056) made every product publish a person undoing an agent's work as a refuted `claim.graded`. The contract said the grader is "their Admetos subject when the app knows it, else the app's URN for them". Each product read that differently:

- Pipes graded every person as `urn:admetos:pipes:member:<userId>`, even one who signed in with Admetos.
- Scalar used the Admetos subject only for a person who signed in with Admetos, and passed through whatever its identity row held.
- Operate graded by the raw identity subject: `usr_...` under Admetos, but a bare Clerk `user_...` id otherwise, which names nothing outside Operate.
- Nothing checked any of it, because the contract only required `grader.kind` to be `person`.

So the same person correcting agents in three products showed up as three unrelated graders, and a scorecard (ADR 0047) could not tell that one reviewer's judgments were one person's. One account opening every product is the platform's first promise (ADR 0001); a person's judgment has to follow them the same way.

Separately, Govern lets an agent accept a purely stricter policy proposal under a mandate (ADR 0057 decision 5) through one REST door. Two questions were open: whether an agent token should also reach `accept_policy_proposal` over MCP, and why that door built the call it checks the mandate against with `cardinality: {}` while Govern's manifest declares `{ records: 1 }` for the tool.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A person grader is exactly one of two shapes**: their Admetos subject (`usr_...`, the contract `UserId`), or the grading app's own member URN, `urn:admetos:<app>:member:<local id>`. Contract: `personGrader`, `memberUrn`, `personGraderProblems` in `packages/contracts/src/claims.ts`; `correctionProblems` refuses any other. | Two shapes and no third: a subject that follows the person everywhere, or a name that says explicitly "known only to this app". An unprefixed local id (a Clerk id, a database uuid) looks like a person and names no one. |
| 2 | **Linked means the subject wins.** A person whose product account is linked to Admetos (signed in with Admetos, or linked by account linking) is graded by their subject in every product. Unlinked, they stay the product's member, and the URN says so. | The `member` kind is the explicit, contract-legal statement that a grader is product-local, already used by Podium (`podiumUrn("member", id)`). |
| 3 | **The link is read from the product's stored identity link, never from the request.** Pipes reads its live `admetosIdentities` row for the configured issuer; Scalar its live `admetos_identities` row for the configured issuer; Operate the verified subject it stores as `users.clerkId` (a Clerk id is `user_...` and can never take the `usr_` shape, so the two cannot be confused). An erased or other-issuer link, or a subject not in the `UserId` shape, is not a link. | A grader taken from input would let anyone file judgments as someone else. The stored link is what the product already trusts for sign-in. |
| 4 | **No grader, no event.** When neither shape can be formed, the product does not publish the correction. | Publishing an unnamed or malformed grader would fail the contract downstream; dropping it locally is honest and loses nothing a consumer could have read. |
| 5 | **The kit checks both halves.** `claims.events-valid` runs `personGradersInClaimEvent` on every `claim.graded` and fails a grader in neither shape. A new rule, `claims.linked-person-graded-by-subject`, asks the app (adapter `linkedPersonClaimEvents(subject)`) to make a person linked to `LINKED_SUBJECT` correct an agent, and fails unless every person grader in what it publishes is that subject. Kit 0.8.0. | The format rule catches a malformed grader; only a behavioural rule catches a product that ignores the link it holds. |
| 6 | **Govern: no agent tokens on `accept_policy_proposal` over MCP.** An agent accepts only through `POST /api/v1/proposals/<id>/agent-accept`, with an Ed25519 assertion by its own registered key, single use by `jti`, and the mandate checked there. | See the alternatives below: every MCP path either adds a bearer replay window on the one write that changes policy, or spends the mandate twice, or adds a second authorization path. |
| 7 | **The REST door checks the call the manifest declares.** `acceptRequest` sends `cardinality: { records: 1 }`, what the contract's `callCardinality` derives from Govern's declaration, so a mandate with a records budget is spent one record per acceptance instead of being refused as `cardinality_unknown`. A test reads the manifest and pins the two together. | The same mandate must mean the same thing at the gateway and at Govern's own door. |

## Alternatives and failure modes

Person graders:

- **Always the product's member URN** (Pipes before). Failure mode: one reviewer is three graders, and nothing can join them without a lookup service every consumer must call.
- **Always the raw identity subject** (Operate before). Failure mode: a Clerk id on the bus names no one, and the bus cannot tell it from a typo.
- **Let the client send which subject it is.** Failure mode: grader spoofing; anyone can lower an agent's record as someone else.
- **A central identity map in Accounts that consumers resolve at read time.** Failure mode: every scorecard read becomes a cross-service join, and a product-local person who never linked has nothing to map to anyway. The product already holds the link at write time, which is when the name is cheapest and most correct.
- **Re-grade old events when a person links later.** Failure mode: events are immutable (ADR 0024). A person linked later is graded by subject from then on; earlier member-graded corrections stay as published.

Govern and agent tokens:

- **Admit agent tokens (ADR 0011) on Govern's MCP endpoint for this tool.** Govern's manifest declares no `auth.agents`, so Accounts would mint a Govern token on Govern's own vouching, which is circular. The token is a five minute bearer with no proof of possession. Failure mode: a leaked token accepts policy changes for five minutes; the REST door's single-use signed assertion cannot be replayed at all.
- **Re-check the mandate at Govern for a call the gateway already let through.** The gateway's policy plane (`handleEnforce`) already consumes a mandate the call context names. Failure mode: the budget is spent twice per acceptance, or Govern must trust a gateway receipt to skip its own spend, which is a second authorization path to keep in step forever.
- **Leave `cardinality: {}`.** Failure mode: any mandate with a records budget refuses every acceptance as `cardinality_unknown`, and a mandate with only a calls budget counts zero records here but one at the gateway.

Known failure modes of the chosen option: a person who uses a product before linking it is a member grader for those corrections; a product that keeps a stale link after an erasure would grade by an erased subject, which is why each product reads only live, unerased links.

## Invariants, as tests

- Contracts (`packages/contracts/test/corrections.test.ts`, "person graders"): a subject or the app's own member URN passes; another app's member URN, an unprefixed id and an over-long id are refused; `personGrader` prefers a valid subject and falls back to the member URN; `personGradersInClaimEvent` reads only `claim.graded` with a person grader. The property test now draws graders as subjects.
- Conformance (`packages/conformance/test/claims-and-declarations.test.ts`): `claims.events-valid` fails a malformed person grader; `claims.linked-person-graded-by-subject` passes a subject, fails a member URN, fails an empty answer, and is not applicable to an app that publishes no `claim.graded`.
- Pipes (`tests/unit/person-grader.test.ts`, `tests/unit/run-corrections.test.ts`, `tests/unit/admetos-conformance.test.ts`): a person who signed in with Admetos is graded by subject; one who did not is the member URN; a link for another issuer is ignored; the kit rule runs.
- Scalar (`tests/admetos-corrections.test.ts`, `tests/admetos-conformance.test.ts`): linked, unlinked, other-issuer, erased and non-`usr_` links; the kit rule runs under full accounting.
- Operate (`tests/admetos-corrections.test.ts`): a Clerk subject is graded as `urn:admetos:operate:member:<id>`, an Admetos subject as itself, an unusable one publishes nothing; the kit rule runs against a person signed in with the kit's subject.
- Govern (`src/lib/improvement/agent-accept.test.ts`): `acceptRequest`'s cardinality equals what the manifest declaration implies; a mandate with a records budget accepts and spends one record, and a spent one refuses before the set changes.

## Migration path

- No schema change anywhere. Events already published keep their graders (events are immutable); new corrections use the rule from deploy.
- Pipes adds a Convex query (`admetos.admetosSubjectOfUser`); it needs a Convex deploy before the Next deploy, or the read returns nothing and the person is graded as a member, which is safe.
- Products vendor kit 0.8.0 with their existing vendoring script. An app that publishes no `claim.graded` sees the new rule as not applicable; an app that does must supply the adapter or name the rule in `notApplicable` with a reason.

## Security boundary

- The grader comes only from the product's stored, issuer-checked, unerased link or its own user id. No request field can change it.
- A member URN carries an opaque local id, never a name or address (ADR 0018). The subject was already on the bus in ADR 0056.
- Govern's only agent door for accepting policy stays the signed, single-use assertion plus the mandate, checked once. People keep accepting over MCP with their person token, and the kit's `token.agent-refused-for-people` keeps agent tokens off person paths.

## Solo account

Zero steps. A solo person who signed in with Admetos is graded by their subject in every product without doing anything; one who signed in another way is graded as that product's member, as before.

## Product adoption

- **Pipes**: `markWrong` resolves the subject through `UsersRepository.admetosSubject` (mock and Convex), only for a run an agent made.
- **Scalar**: `publishEnrichmentCorrection` maps through `personGrader` and drops a correction it cannot name. Also: `update_segment` declares its tool annotations, which the kit's client rules now check.
- **Operate**: `correctionClaim` maps the stored subject through `personGrader`; both correction paths (`plans.retract`, `tasks.revertAgentChange`) get it.
- **Podium**: already grades by `podiumUrn("member", id)` for its own people; adopting the subject for linked people is the same one-line mapping, left to Podium's next kit vendoring.
- **Govern**: reads verdicts unchanged; the REST acceptance door sends the declared cardinality.

## Owner steps

- Pipes: `npx convex deploy` (new query), then deploy the app.
- Scalar, Operate, Govern: deploy as usual; no environment variable, migration or OAuth registration.
- Podium: re-vendor the kit at 0.8.0 when convenient and supply `linkedPersonClaimEvents`.

## Not yet

- Scalar does not yet run the kit's AI client profile rules (ADR 0058); it names them as not applicable with that reason.
- A person linking an existing product account later is graded by subject only from then on; there is no re-attribution of earlier corrections, by design.
