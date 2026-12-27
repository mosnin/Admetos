-------------------------- MODULE McpOperation -----------------------------
EXTENDS Naturals, FiniteSets

\* Two independent, possibly approved attempts at ONE business key. An
\* approval can cover the wrong request. Revocation is linearized at the
\* authoritative exchange read. A permit already issued may still reach a
\* product after that event. No assumption of network reliability, product
\* idempotency, or rollback on a lost response. Within one retention window.
CONSTANTS CAS, LIVE, BIND
Attempts == {1, 2}
Phases == {"ready", "issued", "owner", "sent", "ack", "lost", "blocked"}
VARIABLES phase, validApproval, live, stale, registry, postedAfterRevocation
vars == <<phase, validApproval, live, stale, registry, postedAfterRevocation>>

Init ==
  /\ phase = [i \in Attempts |-> "ready"]
  /\ validApproval \in SUBSET Attempts
  /\ live = TRUE
  /\ stale = {}
  /\ registry = "absent"
  /\ postedAfterRevocation = FALSE

Revoke ==
  /\ live
  /\ live' = FALSE
  /\ UNCHANGED <<phase, validApproval, stale, registry, postedAfterRevocation>>

Issue(i) ==
  /\ phase[i] = "ready"
  /\ LET ok == (~LIVE \/ live) /\ (~BIND \/ i \in validApproval)
     IN /\ phase' = [phase EXCEPT ![i] = IF ok THEN "issued" ELSE "blocked"]
        /\ stale' = IF ok /\ ~live THEN stale \cup {i} ELSE stale
  /\ UNCHANGED <<live, validApproval, registry, postedAfterRevocation>>

Reserve(i) ==
  /\ phase[i] = "issued"
  /\ LET first == (~CAS \/ registry = "absent")
     IN /\ phase' = [phase EXCEPT ![i] = IF first THEN "owner" ELSE "blocked"]
        /\ registry' = IF first THEN "submitted" ELSE registry
  /\ UNCHANGED <<live, validApproval, stale, postedAfterRevocation>>

Dispatch(i) ==
  /\ phase[i] = "owner"
  /\ phase' = [phase EXCEPT ![i] = "sent"]
  /\ postedAfterRevocation' = (postedAfterRevocation \/ ~live)
  /\ UNCHANGED <<live, validApproval, stale, registry>>

\* A crash before dispatch leaves the record submitted. A lost reply
\* afterwards leaves it in exactly the same state from a retry's viewpoint.
Finish(i) ==
  /\ phase[i] \in {"owner", "sent"}
  /\ \E answer \in (IF phase[i] = "sent" THEN {"ack", "lost"} ELSE {"lost"}):
       /\ phase' = [phase EXCEPT ![i] = answer]
       /\ registry' = IF answer = "ack" THEN "complete" ELSE registry
  /\ UNCHANGED <<live, validApproval, stale, postedAfterRevocation>>

Next == Revoke \/ \E i \in Attempts: Issue(i) \/ Reserve(i) \/ Dispatch(i) \/ Finish(i)
Spec == Init /\ [][Next]_vars

Claimed == {i \in Attempts: phase[i] \in {"owner", "sent", "ack", "lost"}}
TypeOK ==
  /\ phase \in [Attempts -> Phases]
  /\ registry \in {"absent", "submitted", "complete"}
  /\ live \in BOOLEAN /\ stale \subseteq Attempts
  /\ validApproval \subseteq Attempts /\ postedAfterRevocation \in BOOLEAN
SingleOwner == Cardinality(Claimed) <= 1
CurrentAtExchange == stale = {}
BoundApproval == Claimed \subseteq validApproval
Completion == (registry = "complete") <=> (\E i \in Attempts: phase[i] = "ack")
Quarantine == (\E i \in Attempts: phase[i] = "lost") => registry = "submitted"
\* Reachability witnesses. Each must produce a counterexample.
NeverCompletes == registry # "complete"
NeverQuarantines == ~(\E i \in Attempts: phase[i] = "lost" /\ phase[3-i] = "blocked")
NoInflightRace == ~postedAfterRevocation
============================================================================
