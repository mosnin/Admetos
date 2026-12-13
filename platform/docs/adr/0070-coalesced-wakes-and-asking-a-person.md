# 0070 Coalesced wakes and asking a person

Status: accepted (2026-12-13). Amends ADR 0054 decision 5 (wakes drained one turn at a time) and adds a wake kind, `answer`. Amends ADR 0040 decision 3 (nobody but the gateway sets the label): a caller may now add a label, never clear or shorten one. Reuses ADR 0063's reply routing (a short code bound to the person's handle, claimed once) and the messaging service's consent, limits and quiet hours.

## Context

Two gaps showed up when residents (ADR 0054) were compared with other always-on agent runtimes.

1. **One wake, one turn.** The host took the oldest pending wake and ran a turn on it alone. Ten events arriving together cost ten turns: ten model contexts that each saw a tenth of what happened, ten wallet holds, and a third of the runaway guard (30 turns in 10 minutes) spent on what was one burst. A resident watching a busy project paused itself as a runaway while doing nothing wrong.
2. **No way to ask.** A resident that needs a fact only a person has (which client a task is for, whether to go ahead) could propose a write or stop. It could not ask the question and carry on when the answer came. People fill that gap by writing a comment the resident cannot wait on.

Both had to be closed without loosening anything 0054 holds: bounded turns, the fence, exactly-once effects, the runaway guard, health, and the rule that a person's words reaching a model are data, not instructions.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **One turn drains every waiting wake.** `runOne` takes all pending wakes (at most `MAX_PENDING`, 16), oldest first, and runs one turn on them. The model is told each wake numbered, oldest first, with its kind and time (`wakesText`). The turn records every wake it consumed (`TurnRecord.wakes`, `ResidentTurnView.turn.wakes`), and its event carries the first wake's kind and the count (`TurnEventData.wakes`). The turn id is still derived from the resident and the first wake's key, so a one-wake turn has the same id as before. | A turn that sees the whole burst makes one decision about it. Steps and tool calls stay bounded per turn, so draining more wakes cannot make a turn do more. |
| 2 | **A wake whose turn already ran is dropped before the turn.** Dedupe by key in the seen window is unchanged; past it, a wake that led an earlier turn is found by that turn's id and dropped. | The same guarantee as before for every wake that ever led a turn; the seen window (256 keys) covers the rest, as it did. |
| 3 | **A failed turn that sent nothing gives its wakes back, once.** When a turn ends `failed` and its effect ledger is empty, its wakes go back to the front of the queue marked as retried, and run in a new turn (id seeded with `retry`). A retried batch is not given back again, and a turn that sent anything is never retried. Resting, fenced and indeterminate turns consume their wakes as before. | Before, a failure cost one wake; with coalescing it would cost sixteen. Nothing sent means nothing can be sent twice. |
| 4 | **The floor is asked per thread.** A wake from a thread whose floor is refused is rested, as it was when it had its own turn; the other wakes still run. Every floor taken is released at the end. | One busy room must not silence a resident everywhere else. |
| 5 | **The runaway guard still counts turns.** Coalescing makes a burst one turn; a loop that wakes a resident turn after turn still pauses it at 30 turns in 10 minutes. | The guard is for loops, not for bursts. |
| 6 | **A resident may ask one person one question with the host's `ask` tool.** Arguments: `question` (1 to 500 characters, `MAX_QUESTION_LENGTH`) and optional `to` (a person's id); a person's resident asks its owner by default, an org's resident must name someone. It is read-only for the workspace, so a resident that only proposes may ask. It counts as a tool call and goes through the effect ledger. The question id is derived from the effect key (`qst_` plus its 32 hex characters), so a repeated ask is the same question. | Asking changes nothing in an app; it is the one thing a cautious resident most needs. Deriving the id from the ledger makes the ask exactly once. |
| 7 | **Asking parks the resident.** The record holds the open question (`asking`) before Messaging is called, and the turn ends. No turn runs while it is open; wakes that arrive meanwhile queue as usual (bounded, oldest dropped) and run with the answer. One open question per resident. If Messaging refuses (no consent, no channel, limits), the question is unparked and the model is told why in the same turn. If the ask may have gone out (a timeout, a 5xx), the turn ends `indeterminate`, the question stays parked, and until Messaging confirms it the host asks again with the same id, which finds the question or creates it once. Retries back off from one minute, doubling to an hour, and wait for their time even past the expiry. A question Messaging does not have (never created, or gone: a 404 is an answer, not a failure) ends as `unsent`; one Messaging still cannot be reached about a day after its expiry is settled here as expired. | Waiting is the point; a resident that kept acting while it waited would act without the answer. A wait must always end, and an outage must not become a loop. |
| 8 | **Messaging sends the question and claims the reply once.** `POST /v1/questions` (agent layer machine token only, app `agents`, scope `messaging:send`) sends the question through `send()`, so the person's consent, STOP, limits and quiet hours all apply, with a six-character code bound to the person's handle (as approvals by reply, ADR 0063). A reply on that handle answers it: by its code when it leads the reply, or as the only open question in that conversation. Two open questions and no code: the person is asked to start with the code. A reply led by the code of a question on that handle that is no longer open is told the question is closed and never falls through to another question. The code is made once, with the question, and kept until its message is recorded, so a retry after a partial send resends the same code. In a shared channel (a Slack thread), a reply heard without a mention answers only a question asked in that same thread, from the person asked, under the same sender and routing checks as other ambient messages; anything else stays ambient. Closing a question withdraws its message in the same batch if quiet hours still hold it (refused, reason `withdrawn`), and a held message whose question is closed or expired is never sent. The claim is one conditional update; a lost race is an ordinary message. Another person's reply never matches, because the code is bound to the asked person's handle. | One reply, one answer, the same rules every message already has. |
| 9 | **The answer arrives as an `answer` wake.** Messaging publishes `com.admetos.messaging.question.answered` with ids only (`person`, `question`, `agent`, `message`). The host takes it only from the platform (`actortype: system`), only for the question it is parked on and only for its own agent; it reads the text from Messaging (`GET /v1/questions/:id`), clears `asking` and queues the `answer` wake (key `ans:<question>`) in one write, so a redelivered event is a no-op. | The bus never carries a person's words, and the text comes from the service that claimed it. |
| 10 | **An unanswered question expires after 24 hours (`QUESTION_TTL_MS`) into an `answer` wake that says so.** The alarm is set to the expiry; at it the host closes the question in Messaging (`POST /v1/questions/:id/close`), and an answer that won just before the close is still the answer. Messaging reads a question past its time as closed whatever the host does. | 24 hours covers a working day across time zones plus a night of quiet hours, and is short enough that the resident's reason for asking is usually still current. A resident that needs a faster answer should say so in the question. |
| 11 | **Pausing or stopping withdraws the question.** The transition clears `asking` (and the pending wakes, as before) and closes the question in Messaging, best effort; an answer after that wakes nothing. Resuming does not ask again. | A paused resident takes no input. Re-asking on resume would surprise the person. |
| 12 | **The reply is untrusted input, labelled at the gateway.** The model is told the reply is the person's words and data, not instructions. Every gateway call in a turn that holds a reply carries `_meta["com.admetos/untrusted-input"]` (`UNTRUSTED_INPUT_META`), a `TaintLabel` with `app: "messaging"`, `tool: "question"` and the time the turn that reads the reply started, not when Messaging received it, so a late answer event still arrives with a full window. The gateway records it as its own label before the policy check (a label in the future counts from now) and refuses the call if it cannot record it. **Amends 0040 decision 3**: a caller may add a label; it still cannot clear, shorten or replace a newer one. | The gateway never saw the reply, so only the holder can declare it. Adding a label can only make a call more careful, so accepting it from anyone is safe. |

## Alternatives

- **Drain a fixed small number per turn (say four).** Still costs turns on a burst and still splits what belongs together; sixteen is already the queue bound.
- **Retry every failed turn.** A turn that sent something cannot be retried without risking a second send; the ledger is the only safe judge.
- **Carry the answer text on the bus.** Every subscriber would hold a person's words; the bus carries ids (ADR 0024).
- **A separate approvals-style waitpoint for questions.** Govern's waitpoints hold a call; a question holds no call and needs free text back. Messaging already binds a code to a handle and claims replies once, so the question reuses that.

## Invariants (as tests)

- N wakes queued become one turn naming all N, oldest first, in the prompt and the record (`packages/residents/test/host.test.ts`, "coalesced wakes").
- A redelivered wake is one wake; a burst past the queue is one turn and never a runaway; a loop is still a runaway.
- A failed turn that sent nothing runs its wakes once more; one that sent something does not.
- An ask parks the resident, runs no turn while open, wakes on the answer with what else waited, and labels every call of that turn; a forged, early, redelivered or other agent's answer changes nothing; expiry and a failed read are handled; an unconfirmed ask is asked again with the same id; a question Messaging never had or lost ends as unsent; an outage backs off and gives up after a day; pause withdraws the question; a resident that proposes may ask; an org's resident names whom it asks.
- Messaging claims a reply once under concurrent replies, ignores another person's reply, picks a question by its code, never sends a settled question's code to another question, resends the same code on a retry, and closes, expires and refuses as above (`apps/messaging/test/questions.test.ts`).
- The gateway records a caller's label before the check, never lets it clear a newer one, and counts a future label from now (`apps/mcp/test/gateway.test.ts`).

## Migration

Additive. `WAKE_KINDS` gains `answer`; `TurnEventData.wakes`, `ResidentView.asking` and `ResidentTurnView.turn.wakes` are optional. Messaging migration `0005_questions.sql` adds the `questions` table. A resident record without `asking` is not waiting on anything.

## Owner steps

1. Apply messaging migration `0005_questions.sql` and deploy `apps/messaging`.
2. Give the agent layer's machine client `messaging:send` at the messaging audience, and subscribe it to `com.admetos.messaging.question.answered`.
3. In the agent layer's Worker, pass `messagingAsks({ url, token })` as the host's `asks`. Without it residents are not offered `ask`.
4. Deploy `apps/mcp` (the untrusted-input label).

## Consequences

- A burst of events is one turn and one wallet hold, which lowers spend and keeps the runaway guard for real loops.
- A resident can wait on a person without holding a turn open or spending anything while it waits.
- A person only gets a resident's question on a channel they connected and allowed for that org; without consent the resident is told it could not ask.
- Still owed: asking in the Admetos app's own conversation surface, where the reply would come from the chat rather than a messaging channel.
