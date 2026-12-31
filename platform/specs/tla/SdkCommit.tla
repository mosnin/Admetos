---------------------------- MODULE SdkCommit ----------------------------
(*
 One logical record, one principal, two operation keys and up to two
 admitted proposals. A proposal remembers the grant revision, observed
 version and routing cut. Two writers may have seen the same version.
 Each accepted operation has a distinct version. Atomic commit includes
 the receipt and, for this record kind, an outbox row. An answer may be lost.
 We retain the committed order as a ghost log to test its correspondence
 to the receipt index, the local version and the queue. No liveness assumption.

 Grant 1 changes to 2 (withdrawn) then 3 (same scopes granted again).
 The cut changes from 0 to 1 (split), then 2 (merge). Only the load group
 changes, never the physical binding. Any two of these actions may interleave.
 Fault selects exactly one omitted guard for the negative controls.
*)
EXTENDS Naturals, FiniteSets, Sequences
CONSTANT Fault
Keys == {"A", "B"}
Cuts == 0..2
Live == {1, 3}
Home == "v1/31ab02"
Address(c) == IF Fault = "routing" /\ c = 1 THEN "left-child" ELSE Home

VARIABLES grant, cut, pending, history, receipts, outbox, confirmed
vars == <<grant, cut, pending, history, receipts, outbox, confirmed>>
version == Len(history)
Request == [key: Keys, expected: 0..2, stamp: Live, issued: Cuts]
Record == [request: Request, authorized: Live, owner: {Home, "left-child"}]

Init ==
    /\ grant = 1 /\ cut = 0 /\ pending = {}
    /\ history = <<>> /\ receipts = {} /\ outbox = {} /\ confirmed = {}

Admit ==
    /\ grant \in Live /\ Cardinality(pending) < 2
    /\ \E k \in Keys, v \in 0..version:
        LET p == [key |-> k, expected |-> v, stamp |-> grant, issued |-> cut]
        IN /\ p \notin pending
           /\ pending' = pending \cup {p}
    /\ UNCHANGED <<grant, cut, history, receipts, outbox, confirmed>>

Drop(p) ==
    /\ pending' = pending \ {p}
    /\ UNCHANGED <<grant, cut, history, receipts, outbox, confirmed>>

Commit(p) ==
    /\ version < 2 /\ grant \in Live
    /\ (Fault = "grant"   \/ p.stamp = grant)
    /\ (Fault = "version" \/ p.expected = version)
    /\ (Fault = "key"     \/ p.key \notin receipts)
    /\ history' = Append(history, [request |-> p, authorized |-> grant, owner |-> Address(cut)])
    /\ receipts' = receipts \cup {p.key}
    /\ outbox' = IF Fault = "atomicity" THEN outbox ELSE outbox \cup {version + 1}
    /\ pending' = pending \ {p}
    /\ UNCHANGED <<grant, cut, confirmed>>

(* A response, an exact retry or a read of the receipt can make the
   result known. Confirming is optional, even for a successful mutation. *)
Confirm ==
    /\ grant \in Live
    /\ \E i \in 1..version:
          /\ history[i].request.stamp = grant
          /\ history[i].request.key \in receipts
          /\ i \notin confirmed
          /\ confirmed' = confirmed \cup {i}
    /\ UNCHANGED <<grant, cut, pending, history, receipts, outbox>>

ChangeGrant ==
    /\ grant < 3 /\ grant' = grant + 1
    /\ UNCHANGED <<cut, pending, history, receipts, outbox, confirmed>>

ChangeCut ==
    /\ cut < 2 /\ cut' = cut + 1
    /\ UNCHANGED <<grant, pending, history, receipts, outbox, confirmed>>

Next == Admit \/ Confirm \/ ChangeGrant \/ ChangeCut
        \/ (\E p \in pending: Commit(p) \/ Drop(p))

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ grant \in 1..3 /\ cut \in Cuts /\ version \in 0..2
    /\ pending \subseteq Request /\ Cardinality(pending) <= 2
    /\ history \in Seq(Record) /\ receipts \subseteq Keys
    /\ confirmed \subseteq 1..version /\ outbox \subseteq 1..version
LatestGrant == \A i \in 1..version: history[i].request.stamp = history[i].authorized
OnePerVersion == \A i \in 1..version: history[i].request.expected + 1 = i
OnePerKey == Cardinality(receipts) = version
OneOwner == \A i \in 1..version: history[i].owner = Home
AtomicEvent == outbox = 1..version
Evidence == \A i \in confirmed: history[i].request.key \in receipts /\ i \in outbox

(* Each predicate must fail in the correct configuration. *)
NoRace == ~(\E p,q \in pending: p.key # q.key /\ p.expected = q.expected)
NoOldWork == ~(grant = 3 /\ \E p \in pending: p.stamp = 1)
NoReversal == ~(cut = 2 /\ \E i \in confirmed: history[i].request.issued = 0)
NoLostPair == ~(version = 2 /\ confirmed = {})
=============================================================================
