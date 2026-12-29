--------------------------- MODULE McpTickets -------------------------------
EXTENDS Naturals, FiniteSets

\* Two request identities share one credential. Each member of a group
\* has its own downstream delivery identity. The issuer and product have
\* different atomic steps. Model a rolled-up final authorization epoch
\* and one product-local entitlement that can disappear irreversibly.
CONSTANT Omit
Callers == {1, 2}
Slots == {1, 2, 3}
Kinds == {"named", "shared", "bound"}
Stages == {"start", "seen", "checked", "denied", "debited", "lost", "sent"}
VARIABLES kind, phase, active, local, paid, pending, closed, visible, stale, twice, late
vars == <<kind, phase, active, local, paid, pending, closed, visible, stale, twice, late>>
delivery == <<pending, closed, visible, twice, late>>
identity == <<kind, active, local>>
empty == [i \in Callers |-> {}]

\* In the bound case a direct single-member attempt competes with the
\* required pair. It must be refused even if a client skips its preview.
Want(i) == IF i = 1 THEN {1, 2} ELSE IF kind = "bound" THEN {2} ELSE {2, 3}
Used == paid[1] \cup paid[2]
Debits == Cardinality(paid[1]) + Cardinality(paid[2])
Available(group) ==
  IF kind = "shared"
  THEN IF Debits + Cardinality(group) <= 3 THEN group
       ELSE IF Debits = 2 THEN {CHOOSE t \in group : TRUE} ELSE {}
  ELSE group \ Used
Current(i) == Available(Want(i)) = Want(i)

Init ==
  /\ kind \in Kinds /\ phase = [i \in Callers |-> "start"]
  /\ active = TRUE /\ local = TRUE
  /\ paid = empty /\ pending = empty /\ closed = empty /\ visible = empty
  /\ stale = FALSE /\ twice = FALSE /\ late = FALSE

\* A positive availability observation has no effect on capacity.
Observe(i) ==
  /\ phase[i] = "start" /\ active /\ Current(i)
  /\ phase' = [phase EXCEPT ![i] = "seen"]
  /\ UNCHANGED <<identity, paid, delivery, stale>>

\* Called with validated inputs, policy and issuer subject. Keep a
\* separate transition so a withdrawal can race the final statement.
Verify(i) ==
  /\ phase[i] = "seen" /\ active
  /\ phase' = [phase EXCEPT ![i] = "checked"]
  /\ UNCHANGED <<identity, paid, delivery, stale>>

\* One conditional write. Count a lost issuance as a debit. No refund.
Debit(i) ==
  /\ phase[i] = "checked"
  /\ LET group == Want(i)
         allowed == (active \/ Omit = "authority")
                  /\ (kind # "bound" \/ group = {1, 2} \/ Omit = "bound")
         slots == IF Omit = "fresh" THEN group ELSE Available(group)
         issue == IF allowed /\ (slots = group \/ Omit = "whole") THEN slots ELSE {}
     IN /\ paid' = [paid EXCEPT ![i] = issue]
        /\ phase' = [phase EXCEPT ![i] = IF issue = {} THEN "denied" ELSE "debited"]
        /\ stale' = (stale \/ (~active /\ issue # {}))
  /\ UNCHANGED <<identity, delivery>>

Forward(i) ==
  /\ phase[i] = "debited" /\ paid[i] = Want(i)
  /\ phase' = [phase EXCEPT ![i] = "sent"]
  /\ UNCHANGED <<identity, paid, delivery, stale>>

\* The observer cannot tell whether a timeout preceded commitment.
Lose(i) ==
  /\ phase[i] \in {"checked", "debited"}
  /\ phase' = [phase EXCEPT ![i] = "lost"]
  /\ UNCHANGED <<identity, paid, delivery, stale>>

\* The product atomically records one redemption per envelope member.
\* Allow a second delivery attempt at any point, including while the
\* first one waits for the final linked-record check.
Claim(i, t) ==
  /\ phase[i] = "sent" /\ t \in paid[i]
  /\ LET duplicate == t \in (pending[i] \cup closed[i])
     IN /\ (~duplicate \/ Omit = "once")
        /\ twice' = (twice \/ duplicate)
        /\ pending' = IF duplicate THEN pending ELSE [pending EXCEPT ![i] = @ \cup {t}]
  /\ UNCHANGED <<identity, phase, paid, closed, visible, stale, late>>

\* Only product 2 can lose its link here. A host may keep other results.
Release(i, t) ==
  /\ t \in pending[i]
  /\ pending' = [pending EXCEPT ![i] = @ \ {t}]
  /\ closed' = [closed EXCEPT ![i] = @ \cup {t}]
  /\ LET ok == t # 2 \/ local
     IN /\ visible' = IF ok \/ Omit = "link" THEN [visible EXCEPT ![i] = @ \cup {t}] ELSE visible
        /\ late' = (late \/ (~ok /\ Omit = "link"))
  /\ UNCHANGED <<identity, phase, paid, stale, twice>>

Revoke ==
  /\ active /\ active' = FALSE
  /\ UNCHANGED <<kind, local, phase, paid, delivery, stale>>
Withdraw ==
  /\ local /\ (\E i \in Callers : 2 \in pending[i])
  /\ local' = FALSE
  /\ UNCHANGED <<kind, active, phase, paid, delivery, stale>>

Next ==
  \/ Revoke \/ Withdraw
  \/ \E i \in Callers :
       \/ Observe(i) \/ Verify(i) \/ Debit(i) \/ Forward(i) \/ Lose(i)
       \/ \E t \in Slots : Claim(i,t) \/ Release(i,t)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ kind \in Kinds /\ phase \in [Callers -> Stages]
  /\ active \in BOOLEAN /\ local \in BOOLEAN
  /\ stale \in BOOLEAN /\ twice \in BOOLEAN /\ late \in BOOLEAN
  /\ \A sets \in {paid,pending,closed,visible} : sets \in [Callers -> SUBSET Slots]
Coherent ==
  \A i \in Callers :
    /\ visible[i] \subseteq closed[i]
    /\ pending[i] \cap closed[i] = {}
    /\ (pending[i] \cup closed[i]) \subseteq paid[i]
    /\ phase[i] # "sent" => pending[i] \cup closed[i] = {}
    /\ (phase[i] \in {"debited","sent"}) => paid[i] # {}
    /\ paid[i] # {} => phase[i] \in {"debited","sent","lost"}
Whole == \A i \in Callers : paid[i] = {} \/ paid[i] = Want(i)
Bound == kind = "bound" => paid[2] = {}
Capacity == IF kind = "shared" THEN Debits <= 3 ELSE paid[1] \cap paid[2] = {}
Authorized == ~stale
SingleUse == ~twice
FinalLink == ~late

\* These negative reachability claims must all fail in the safe system.
NoRace == ~(kind = "named" /\ phase[1] = "sent" /\ phase[2] = "denied" /\ active)
NeverLost == ~(kind = "shared" /\ phase[1] = "lost" /\ Debits = 2 /\ visible = empty)
NeverUnpaid == ~(kind = "shared" /\ phase[1] = "lost" /\ Debits = 0 /\ visible = empty)
NeverPartial == ~(kind = "bound" /\ closed[1] = {1,2} /\ visible[1] = {1})
NeverRevoked == ~(phase[1] = "denied" /\ ~active /\ paid = empty)
=============================================================================
