------------------------------ MODULE HeldReport -----------------------------
(***************************************************************************)
(* The outcome report of a single approved call. The terminal transition    *)
(* and first lease are one durable write. A caller may stop before delivery *)
(* or after Govern has accepted the outcome. Two recovery readers can see   *)
(* the same due report. A GET may observe but only stutters on this state.  *)
(* Time is the number of distinct backoff thresholds crossed, not seconds.  *)
(* The old outcome, including its reason and hashes, is one immutable value.*)
(* See HeldCall for approval, dispatch and downstream projection races.     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets
CONSTANTS Max, ATOMIC, FENCED, ONLY_REPORT, CLAIM_CAS

None == "none"
Terminal == {"executed", "failed", "refused"}
Last == 1..Max
Readers == {1, 2}

VARIABLES state, runs, message, attempt, delivered, confirmed, inFlight, awaiting,
          due, thresholds, snapshot, lost, lostReply, staleAck, conflict

vars == <<state, runs, message, attempt, delivered, confirmed, inFlight, awaiting,
          due, thresholds, snapshot, lost, lostReply, staleAck, conflict>>

Init ==
  /\ state = "approved" /\ runs = 0
  /\ message = None /\ delivered = None /\ confirmed = 0
  /\ attempt = 0 /\ inFlight = {} /\ awaiting = {}
  /\ due = FALSE /\ thresholds = 0 /\ snapshot = [r \in Readers |-> 0]
  /\ lost = FALSE /\ lostReply = FALSE /\ staleAck = FALSE /\ conflict = FALSE

\* A failed outcome includes the case in which a write may already have arrived.
Finish ==
  /\ state = "approved"
  /\ state' \in Terminal
  /\ runs' \in (CASE state' = "refused" -> {0}
                  [] state' = "executed" -> {1}
                  [] OTHER -> {0, 1})
  /\ attempt' = 1
  /\ message' = IF ATOMIC THEN state' ELSE None
  /\ inFlight' = {1}
  /\ UNCHANGED <<delivered, confirmed, awaiting, due, thresholds, snapshot,
                 lost, lostReply, staleAck, conflict>>

Elapsed ==
  /\ message # None /\ ~due /\ attempt < Max
  /\ due' = TRUE /\ thresholds' = thresholds + 1
  /\ UNCHANGED <<state, runs, message, attempt, delivered, confirmed, inFlight,
                 awaiting, snapshot, lost, lostReply, staleAck, conflict>>

\* An explicit resume or a due alarm may read for a claim. A plain observer
\* cannot cause this action. A local copy may outlive a competing lease.
Resume(r) ==
  /\ message # None /\ due /\ snapshot[r] = 0
  /\ snapshot' = [snapshot EXCEPT ![r] = attempt]
  /\ UNCHANGED <<state, runs, message, attempt, delivered, confirmed, inFlight,
                 awaiting, due, thresholds, lost, lostReply, staleAck, conflict>>

Claim(r) ==
  /\ message # None /\ snapshot[r] > 0 /\ attempt < Max
  /\ LET eligible == ~CLAIM_CAS \/ due
     IN /\ attempt' = IF eligible THEN attempt + 1 ELSE attempt
        /\ inFlight' = IF eligible THEN inFlight \cup {attempt'} ELSE inFlight
        /\ runs' = IF eligible /\ ~ONLY_REPORT THEN runs + 1 ELSE runs
        /\ conflict' = (conflict \/ ~eligible)
  /\ due' = FALSE
  /\ snapshot' = [snapshot EXCEPT ![r] = 0]
  /\ UNCHANGED <<state, message, delivered, confirmed, awaiting, thresholds,
                 lost, lostReply, staleAck>>

\* A response may be lost independently of what Govern has committed.
Transport(i) ==
  /\ i \in inFlight
  /\ inFlight' = inFlight \ {i}
  /\ \/ /\ lost' = (lost \/ (confirmed = 0 /\ i = attempt)) /\ UNCHANGED <<delivered, awaiting>>
     \/ /\ delivered' = state
        /\ awaiting' = awaiting \cup {i}
        /\ UNCHANGED lost
  /\ UNCHANGED <<state, runs, message, attempt, confirmed, due, thresholds,
                 snapshot, lostReply, staleAck, conflict>>

Response(i) ==
  /\ i \in awaiting
  /\ awaiting' = awaiting \ {i}
  /\ \/ /\ lostReply' = (lostReply \/ (confirmed = 0 /\ i = attempt)) /\ UNCHANGED <<confirmed, message, staleAck>>
     \/ /\ LET match == message # None /\ (i = attempt \/ ~FENCED)
           IN /\ confirmed' = IF match THEN i ELSE confirmed
              /\ message' = IF match THEN None ELSE message
        /\ staleAck' = (staleAck \/ (message # None /\ i # attempt))
        /\ UNCHANGED lostReply
  /\ UNCHANGED <<state, runs, attempt, delivered, inFlight, due, thresholds,
                 snapshot, lost, conflict>>

Next ==
  \/ Finish \/ Elapsed
  \/ \E r \in Readers : Resume(r) \/ Claim(r)
  \/ \E i \in Last : Transport(i) \/ Response(i)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ state \in Terminal \cup {"approved"} /\ runs \in 0..Max
  /\ message \in Terminal \cup {None} /\ delivered \in Terminal \cup {None}
  /\ attempt \in 0..Max /\ confirmed \in 0..Max
  /\ inFlight \subseteq 1..attempt /\ awaiting \subseteq 1..attempt
  /\ inFlight \cap awaiting = {}
  /\ due \in BOOLEAN /\ thresholds \in 0..Max /\ snapshot \in [Readers -> 0..attempt]
  /\ {lost, lostReply, staleAck, conflict} \subseteq BOOLEAN
SameOutcome == delivered = None \/ (state \in Terminal /\ delivered = state)
ConfirmedOrPending == state \in Terminal =>
    (message = state \/ (delivered = state /\ confirmed > 0))
CurrentAck == confirmed = 0 \/ (confirmed = attempt /\ message = None)
OnePerThreshold == attempt <= 1 + thresholds
SingleEffect == runs <= 1
NoRecovery == ~(lost /\ confirmed >= 2)
NoLostReply == ~(lostReply /\ confirmed >= 2)
NoStaleAck == ~staleAck
NoContention == ~conflict
NoOverlap == Cardinality(inFlight) < 2
NoAmbiguity == ~(state = "failed" /\ runs = 1 /\ delivered = "failed")
=============================================================================
