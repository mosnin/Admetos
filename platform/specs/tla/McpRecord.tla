----------------------------- MODULE McpRecord ------------------------------
EXTENDS Naturals, FiniteSets

\* Two replicas serve the same signed call for one key on one primary.
\* A round is either a visible assignment (0,2) or a withdrawal (1).
\* A second predicate can independently close the product record.
\* Both checks are made in the projection snapshot, after the commit.
CONSTANT Omit
Replicas == {1,2}
Stages == {"waiting","admitted","rejected","duplicate","committed",
           "ready","lost","withheld","invalidated","visible"}

VARIABLES phase, first, round, source, ledger, receipts, obsolete, unlinked
vars == <<phase, first, round, source, ledger, receipts, obsolete, unlinked>>
authority == <<round, source>>
history == <<ledger, receipts, obsolete, unlinked>>
Assigned == round # 1
Eligible == Assigned /\ source
Shown == {i \in Replicas : phase[i] = "visible"}

Init ==
  /\ phase = [i \in Replicas |-> "waiting"]
  /\ first = [i \in Replicas |-> 0]
  /\ round = 0 /\ source = TRUE
  /\ ledger = {} /\ receipts = {}
  /\ obsolete = FALSE /\ unlinked = FALSE

\* An observed record authorization is local to this attempt.
Admit(i) ==
  /\ phase[i] = "waiting"
  /\ phase' = [phase EXCEPT ![i] = IF Eligible THEN "admitted" ELSE "rejected"]
  /\ first' = [first EXCEPT ![i] = round]
  /\ UNCHANGED <<authority, history>>

\* A lost return value cannot remove a committed insertion.
Claim(i) ==
  /\ phase[i] = "admitted"
  /\ LET won == ledger = {} \/ Omit = "once"
     IN /\ ledger' = IF won THEN ledger \cup {i} ELSE ledger
        /\ phase' = [phase EXCEPT ![i] = IF won THEN "committed" ELSE "duplicate"]
  /\ UNCHANGED <<authority, first, receipts, obsolete, unlinked>>

Acknowledge(i, ok) ==
  /\ phase[i] = "committed"
  /\ receipts' = IF ok THEN receipts \cup {i} ELSE receipts
  /\ phase' = [phase EXCEPT ![i] = IF ok THEN "ready" ELSE "lost"]
  /\ UNCHANGED <<authority, first, ledger, obsolete, unlinked>>

\* Track failures against the facts at release. A later revocation
\* cannot change a completed response retroactively.
Project(i) ==
  /\ phase[i] = "ready" \/ (phase[i] = "lost" /\ Omit = "receipt")
  /\ LET same == first[i] = round
         allow == Assigned /\ (source \/ Omit = "source")
                         /\ (same \/ Omit = "revision")
     IN /\ phase' = [phase EXCEPT ![i] = IF allow THEN "visible"
                    ELSE IF Eligible THEN "invalidated" ELSE "withheld"]
        /\ obsolete' = (obsolete \/ (allow /\ ~same))
        /\ unlinked' = (unlinked \/ (allow /\ ~Eligible))
  /\ UNCHANGED <<authority, first, ledger, receipts>>

\* Two statements may commit separately or in one transaction.
Change ==
  /\ round < 2 /\ round' \in (round+1)..2
  /\ UNCHANGED <<source, phase, first, history>>

Close ==
  /\ source /\ source' = FALSE
  /\ UNCHANGED <<round, phase, first, history>>

Next ==
  \/ Change \/ Close
  \/ \E i \in Replicas :
       \/ Admit(i) \/ Claim(i) \/ Project(i)
       \/ \E ok \in BOOLEAN : Acknowledge(i, ok)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ phase \in [Replicas -> Stages] /\ first \in [Replicas -> 0..2]
  /\ round \in 0..2 /\ source \in BOOLEAN
  /\ receipts \subseteq ledger /\ ledger \subseteq Replicas
  /\ obsolete \in BOOLEAN /\ unlinked \in BOOLEAN
  /\ \A i \in Replicas : first[i] <= round
Unique == Cardinality(ledger) <= 1 /\ Cardinality(Shown) <= 1
Acknowledged == Shown \subseteq receipts
Current == ~obsolete
Authorized == ~unlinked

\* Reachability controls eliminate a solution that refuses all calls.
NeverRaced == ~(phase[1] = "duplicate" /\ phase[2] = "visible")
NeverLost == ~(phase[1] = "lost" /\ phase[2] = "duplicate" /\ receipts = {})
NeverRestored == ~(phase[1] = "invalidated" /\ first[1] = 0 /\ round = 2 /\ source)
NeverFresh == ~(phase[2] = "visible" /\ first[2] = 2)
NeverClosed == ~(phase[2] = "withheld" /\ round = 0 /\ ~source)
=============================================================================
