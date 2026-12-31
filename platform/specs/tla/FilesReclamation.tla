-------------------------- MODULE FilesReclamation --------------------------
(***************************************************************************)
(* One retired, single-use R2 key. The first Worker might never learn the  *)
(* outcome of its PUT. Deletion of a missing object succeeds, and its D1  *)
(* reply can arrive after a second worker has claimed the scheduled pass. *)
(*                                                                          *)
(* The real scheduler waits one ticket lifetime (24h) before claiming an   *)
(* ambiguous PUT. WITHIN_WINDOW means R2 has resolved that PUT by then.    *)
(* The model counts no units of time. It checks what ordering is needed.   *)
(* In-flight deletes can be left unfinished. Failed scheduled deletes may  *)
(* be retried. Liveness requires explicit progress assumptions below.       *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS DEFER, CAPTURE, GENERATION, WITHIN_WINDOW
Workers == {"eager", "cron"}

VARIABLES
  pending,       \* R2 can still apply the retired PUT
  present,       \* the object physically exists
  job,           \* waiting for the second pass, immediately ready, claimed, gone
  generation,    \* an initial obligation or one replacement
  pc,            \* delete split at the network and acknowledgement boundaries
  ticket,        \* generation observed when the delete started, zero if ineligible
  wrongAck,      \* a response removed a different generation
  late,          \* witness that the PUT landed after an eager delete
  retired,       \* witness that the scheduled pass reclaimed a late arrival
  stale          \* a replacement arrived before an old acknowledgement

vars == <<pending, present, job, generation, pc, ticket, wrongAck, late, retired, stale>>

TypeOK ==
  /\ pending \in BOOLEAN /\ present \in BOOLEAN
  /\ job \in {"waiting", "ready", "claimed", "gone"} /\ generation \in 1..2
  /\ pc \in [Workers -> {"idle", "deleting", "reply"}]
  /\ ticket \in [Workers -> 0..2]
  /\ wrongAck \in BOOLEAN /\ late \in BOOLEAN /\ retired \in BOOLEAN /\ stale \in BOOLEAN

Init ==
  /\ pending = TRUE /\ present = FALSE
  /\ job = IF DEFER THEN "waiting" ELSE "ready"
  /\ generation = 1
  /\ pc = [w \in Workers |-> "idle"] /\ ticket = [w \in Workers |-> 0]
  /\ wrongAck = FALSE /\ late = FALSE /\ retired = FALSE /\ stale = FALSE

(* R2 can apply a PUT after the Worker saw an error or stopped. *)
Settle ==
  /\ pending /\ pending' = FALSE /\ present' \in BOOLEAN
  /\ late' = (present' /\ pc["eager"] = "reply")
  /\ UNCHANGED <<job, generation, pc, ticket, wrongAck, retired, stale>>

(* Optional final response to the original writer. A confirmed PUT replaces
   the old job with an immediate delete. An interrupted writer need never run. *)
Requeue ==
  /\ ~pending /\ generation = 1
  /\ generation' = 2 /\ job' = "ready"
  /\ UNCHANGED <<pending, present, pc, ticket, wrongAck, late, retired, stale>>

(* Local preparation for R2. The Worker must decide at this point whether
   its acknowledgement can ever count. Re-reading only on reply is unsafe. *)
Begin(w) ==
  /\ pc[w] = "idle" /\ job # "gone"
  /\ w = "eager" \/ (job # "waiting" \/ ~pending \/ ~WITHIN_WINDOW)
  /\ job' = IF w = "cron" THEN "claimed" ELSE job
  /\ ticket' = [ticket EXCEPT ![w] =
       IF CAPTURE /\ job = "waiting" /\ w = "eager" THEN 0 ELSE generation]
  /\ pc' = [pc EXCEPT ![w] = "deleting"]
  /\ UNCHANGED <<pending, present, generation, wrongAck, late, retired, stale>>

Delete(w) ==
  /\ pc[w] = "deleting"
  /\ present' = FALSE /\ pc' = [pc EXCEPT ![w] = "reply"]
  /\ retired' = (retired \/ (w = "cron" /\ late /\ present))
  /\ UNCHANGED <<pending, job, generation, ticket, wrongAck, late, stale>>

Ack(w) ==
  /\ pc[w] = "reply"
  /\ LET eligible == job \in {"ready", "claimed"} /\ ticket[w] # 0
         different == ticket[w] # generation
         clear == eligible /\ (~GENERATION \/ ~different)
     IN /\ job' = IF clear THEN "gone" ELSE job
        /\ wrongAck' = (wrongAck \/ (clear /\ different))
        /\ stale' = (stale \/ (eligible /\ different))
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<pending, present, generation, ticket, late, retired>>

(* An expired claim can be attempted again after a lost reply or crash. *)
Interrupted ==
  /\ pc["cron"] # "idle"
  /\ pc' = [pc EXCEPT !["cron"] = "idle"]
  /\ UNCHANGED <<pending, present, job, generation, ticket, wrongAck, late, retired, stale>>

Work(w) == Begin(w) \/ Delete(w) \/ Ack(w)
Next == Settle \/ Requeue \/ Interrupted \/ \E w \in Workers : Work(w)
Spec == Init /\ [][Next]_vars

Tracked == present => job # "gone"
MatchingReceipt == ~wrongAck
(* Delivery is conditional. An unresolved provider call or a permanent
   outage can prevent cleanup. No fairness is assumed of the eager caller. *)
Recovers ==
  (WF_vars(Settle) /\ WF_vars(Begin("cron")) /\
   SF_vars(Delete("cron")) /\ SF_vars(Ack("cron")))
    => <>[](job = "gone" /\ ~present)
NeverReclaimedLate == ~retired
NeverSawStaleAck == ~stale

=============================================================================
