---------------------------- MODULE EventDelivery ----------------------------
(***************************************************************************)
(* The event bus's delivery to one app's webhook subscription in one org  *)
(* (apps/events, specs/events.md, ADR 0006, 0010, 0013, 0020), and the     *)
(* consumer's dedupe on (org, event id).                                   *)
(*                                                                         *)
(*  - Delivery is at least once: the queue may redeliver a fan-out, an    *)
(*    attempt may reach the app and still count as failed (lost ack), and *)
(*    a failed attempt retries up to MaxAttempts.                          *)
(*  - The app may be uninstalled (Accounts removes the installation, then *)
(*    publishes installation.removed) and installed again.                 *)
(*  - A removed app is owed one thing: the installation.removed about the *)
(*    installation that was removed (the "final" path, queue.ts).          *)
(*  - The consumer applies an event id once (Operate's                    *)
(*    admetosInboundEvents, the SDK's DedupeStore, conformance inbound).   *)
(*                                                                         *)
(* ATOMIC_CHECK models whether the installation check and the send of one *)
(* attempt are one step. In the code they are two (deliver() reads        *)
(* grant(), then sendAttempt() POSTs), so EventDelivery_window.cfg sets it *)
(* FALSE and TLC shows the window; EventDelivery.cfg sets it TRUE and the  *)
(* strict invariants hold. See README.md.                                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  NEvents,       \* ordinary events other apps publish
  MaxInstalls,   \* installations of the app over the run (reinstalls)
  MaxAttempts,   \* MAX_DELIVERY_ATTEMPTS
  MaxCopies,     \* times the queue may hand the same fan-out message over
  ATOMIC_CHECK   \* installation check and send in one step

EvIds  == {<<"ev", n>> : n \in 1..NEvents}
RmIds  == {<<"rm", i>> : i \in 1..MaxInstalls}
AllIds == EvIds \cup RmIds
IsRemoval(id) == id[1] = "rm"
RemovedInst(id) == id[2]

Phases == {"queued", "checked"}
Msg == [id : AllIds, copy : 1..MaxCopies, attempts : 0..MaxAttempts, phase : Phases]

VARIABLES
  inst,       \* the app's current installation id, 0 when not installed
  installs,   \* installations created so far
  removed,    \* installation ids that were removed
  pub,        \* event ids published (stored by the bus)
  fanned,     \* how many times each event's fan-out ran
  sub,        \* the app's subscription: "active", "disabled" (uninstalled), "deleted" (final delivery over)
  msgs,       \* delivery messages in the queue
  recv,       \* what reached the app: [id, inst] with the installation current when it landed
  applied,    \* event ids the consumer applied
  applyCount, \* times the consumer applied each id (must stay <= 1)
  landCount   \* times each id landed at the app, saturating at 2 (for the reachability check)

vars == <<inst, installs, removed, pub, fanned, sub, msgs, recv, applied, applyCount, landCount>>

TypeOK ==
  /\ inst \in 0..MaxInstalls
  /\ installs \in 1..MaxInstalls
  /\ removed \subseteq 1..MaxInstalls
  /\ pub \subseteq AllIds
  /\ fanned \in [AllIds -> 0..MaxCopies]
  /\ sub \in {"active", "disabled", "deleted"}
  /\ msgs \subseteq Msg
  /\ recv \subseteq [id : AllIds, inst : 0..MaxInstalls]
  /\ applied \subseteq AllIds
  /\ applyCount \in [AllIds -> 0..MaxCopies * MaxAttempts]
  /\ landCount \in [AllIds -> 0..2]

Init ==
  /\ inst = 1
  /\ installs = 1
  /\ removed = {}
  /\ pub = {}
  /\ fanned = [id \in AllIds |-> 0]
  /\ sub = "active"
  /\ msgs = {}
  /\ recv = {}
  /\ applied = {}
  /\ applyCount = [id \in AllIds |-> 0]
  /\ landCount = [id \in AllIds |-> 0]

(* Some other app publishes an ordinary event. *)
Publish(id) ==
  /\ id \in EvIds \ pub
  /\ pub' = pub \cup {id}
  /\ UNCHANGED <<inst, installs, removed, fanned, sub, msgs, recv, applied, applyCount, landCount>>

(* Accounts removes the installation, then publishes installation.removed about it. *)
Uninstall ==
  /\ inst # 0
  /\ removed' = removed \cup {inst}
  /\ pub' = pub \cup {<<"rm", inst>>}
  /\ inst' = 0
  /\ UNCHANGED <<installs, fanned, sub, msgs, recv, applied, applyCount, landCount>>

(* An org admin installs the app again; it turns its subscription back on (or makes a new one). *)
Reinstall ==
  /\ inst = 0
  /\ installs < MaxInstalls
  /\ installs' = installs + 1
  /\ inst' = installs + 1
  /\ sub' = "active"
  /\ UNCHANGED <<removed, pub, fanned, msgs, recv, applied, applyCount, landCount>>

(* finalDeliveryAllowed: the removed installation granted the filter, and the *)
(* subscription is on, or was turned off by a delivery that met the app       *)
(* uninstalled (not deleted by an earlier final delivery).                     *)
FinalAllowed(id) == RemovedInst(id) \in removed /\ sub \in {"active", "disabled"}

(* fanout(): one queue message per matching subscription. The queue may run it more than once. *)
Fanout(id) ==
  /\ id \in pub
  /\ fanned[id] < MaxCopies
  /\ fanned' = [fanned EXCEPT ![id] = @ + 1]
  /\ LET m == [id |-> id, copy |-> fanned[id] + 1, attempts |-> 0, phase |-> "queued"] IN
       IF IsRemoval(id)
       THEN IF inst = 0 /\ FinalAllowed(id)
              THEN /\ msgs' = msgs \cup {m} /\ UNCHANGED sub
              ELSE /\ msgs' = msgs
                   /\ sub' = IF inst = 0 /\ sub = "active" THEN "disabled" ELSE sub
       ELSE IF inst # 0 /\ sub = "active"
              THEN /\ msgs' = msgs \cup {m} /\ UNCHANGED sub
              ELSE /\ msgs' = msgs
                   /\ sub' = IF inst = 0 /\ sub = "active" THEN "disabled" ELSE sub
  /\ UNCHANGED <<inst, installs, removed, pub, recv, applied, applyCount, landCount>>

(* The per-attempt check: deliver() asks grant(); deliverFinal() asks grant() is null and FinalAllowed. *)
Passes(m) ==
  IF IsRemoval(m.id) THEN inst = 0 /\ FinalAllowed(m.id)
                      ELSE inst # 0 /\ sub = "active"

(* What a message that fails its check does to the subscription. *)
OnRefusal(m) ==
  IF inst = 0 /\ sub = "active" THEN "disabled" ELSE sub

(* The app's endpoint: it receives, applies once (dedupe on the event id), and answers. *)
Land(m) ==
  /\ recv' = recv \cup {[id |-> m.id, inst |-> inst]}
  /\ applyCount' = IF m.id \in applied THEN applyCount ELSE [applyCount EXCEPT ![m.id] = @ + 1]
  /\ applied' = applied \cup {m.id}
  /\ landCount' = [landCount EXCEPT ![m.id] = IF @ < 2 THEN @ + 1 ELSE 2]

(* After an attempt: acked, or retried while attempts remain; a final delivery that ends deletes the subscription. *)
Settle(m, ok) ==
  LET next == [m EXCEPT !.attempts = @ + 1, !.phase = "queued"] IN
  IF ~ok /\ next.attempts < MaxAttempts
    THEN /\ msgs' = (msgs \ {m}) \cup {next} /\ UNCHANGED sub
    ELSE /\ msgs' = msgs \ {m}
         /\ sub' = IF IsRemoval(m.id) THEN "deleted" ELSE sub

Check(m) ==
  /\ m \in msgs
  /\ m.phase = "queued"
  /\ ~ATOMIC_CHECK
  /\ IF Passes(m)
       THEN /\ msgs' = (msgs \ {m}) \cup {[m EXCEPT !.phase = "checked"]} /\ UNCHANGED sub
       ELSE /\ msgs' = msgs \ {m} /\ sub' = OnRefusal(m)
  /\ UNCHANGED <<inst, installs, removed, pub, fanned, recv, applied, applyCount, landCount>>

(* outcome: "ok" (landed and acked), "lost" (landed, the ack never came back), "down" (did not land). *)
Send(m, outcome) ==
  /\ m \in msgs
  /\ IF ATOMIC_CHECK THEN m.phase = "queued" /\ Passes(m) ELSE m.phase = "checked"
  /\ IF outcome \in {"ok", "lost"} THEN Land(m) ELSE UNCHANGED <<recv, applied, applyCount, landCount>>
  /\ Settle(m, outcome = "ok")
  /\ UNCHANGED <<inst, installs, removed, pub, fanned>>

(* With the check and send as one step, a message that fails its check is dropped here. *)
Refuse(m) ==
  /\ ATOMIC_CHECK
  /\ m \in msgs
  /\ m.phase = "queued"
  /\ ~Passes(m)
  /\ msgs' = msgs \ {m}
  /\ sub' = OnRefusal(m)
  /\ UNCHANGED <<inst, installs, removed, pub, fanned, recv, applied, applyCount, landCount>>

Next ==
  \/ \E id \in EvIds : Publish(id)
  \/ Uninstall
  \/ Reinstall
  \/ \E id \in AllIds : Fanout(id)
  \/ \E m \in msgs : Check(m) \/ Refuse(m) \/ \E o \in {"ok", "lost", "down"} : Send(m, o)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Safety properties. README.md maps each to the code that implements it. *)

(* The consumer applies every event once, however often it lands. *)
AppliedOnce == \A id \in AllIds : applyCount[id] <= 1

(* While the app is not installed, the only thing that reaches it is an installation.removed. *)
OnlyRemovalWhileUninstalled == \A r \in recv : r.inst = 0 => IsRemoval(r.id)

(* An installation.removed reaches the app only while it is not installed (installed again, it gets nothing on this path). *)
RemovalOnlyWhileUninstalled == \A r \in recv : IsRemoval(r.id) => r.inst = 0

(* Every installation.removed that reaches the app is about one of its installations that was removed. *)
RemovalIsAboutARemovedInstallation == \A r \in recv : IsRemoval(r.id) => RemovedInst(r.id) \in removed

(* Nothing the bus did not store is ever delivered. *)
OnlyPublished == \A r \in recv : r.id \in pub

Safety ==
  /\ AppliedOnce
  /\ RemovalIsAboutARemovedInstallation
  /\ OnlyPublished

Strict ==
  /\ OnlyRemovalWhileUninstalled
  /\ RemovalOnlyWhileUninstalled

(* Reachability: TLC must find each of these false (run.sh), or the model never exercises the case. *)
NoRemovalLands    == \A r \in recv : ~IsRemoval(r.id)
NoDuplicateLands  == \A id \in AllIds : landCount[id] <= 1
NoRemovalAfterReinstall == ~(installs = 2 /\ inst = 0 /\ \E r \in recv : r.id = <<"rm", 2>>)
=============================================================================
