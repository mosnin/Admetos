---------------------------- MODULE McpWriter ------------------------------
EXTENDS Naturals, FiniteSets

\* Two event loops share one primary. Claims 1 and 3 duplicate a
\* fingerprint inside the first transaction. Claim 4 competes for the
\* same fingerprint in a second transaction. Claim 2 is independent.
CONSTANT Omit
Batches == {1, 2}
Calls == 1..4
Group(b) == IF b = 1 THEN {1,2,3} ELSE {4}
Key(i) == IF i = 2 THEN "B" ELSE "A"
Outcomes == {"saved","aborted","lost"}
Phases == Outcomes \cup {"queued","dispatched","released"}

VARIABLES phase, stopped, selected, spent, confirmed, visible, late
vars == <<phase, stopped, selected, spent, confirmed, visible, late>>

Init ==
  /\ phase = [b \in Batches |-> "queued"]
  /\ stopped = {} /\ selected = {} /\ spent = {}
  /\ confirmed = {} /\ visible = {} /\ late = FALSE

\* A deadline or a disconnect is local to one caller. Even if a
\* dispatched transaction outlives it, that caller cannot receive data.
Stop(i) ==
  /\ i \notin stopped /\ i \notin visible
  /\ stopped' = stopped \cup {i}
  /\ UNCHANGED <<phase, selected, spent, confirmed, visible, late>>

Dispatch(b) ==
  /\ phase[b] = "queued"
  /\ phase' = [phase EXCEPT ![b] = "dispatched"]
  /\ selected' = selected \cup (Group(b) \ stopped)
  /\ UNCHANGED <<stopped, spent, confirmed, visible, late>>

\* A transaction observes other commits and its own preceding inserts.
\* A primary can also drop an expired item within a submitted batch.
Winners(items) ==
  {i \in items :
    (Omit = "primary" \/ ~(\E j \in spent : Key(j) = Key(i))) /\
    (Omit = "local" \/ ~(\E j \in items : j < i /\ Key(j) = Key(i)))}

Settle(b, outcome, expired) ==
  /\ phase[b] = "dispatched"
  /\ phase' = [phase EXCEPT ![b] = outcome]
  /\ LET won == Winners((Group(b) \cap selected) \ expired)
     IN /\ spent' = IF outcome = "aborted" THEN spent ELSE spent \cup won
        /\ confirmed' = IF outcome = "saved" THEN confirmed \cup won ELSE confirmed
  /\ UNCHANGED <<stopped, selected, visible, late>>

\* No delivery without an affirmative acknowledgement at the same
\* position. Lost replies and failed commits are separate outcomes.
Release(b) ==
  /\ phase[b] \in Outcomes
  /\ LET rows == selected \cap Group(b)
         replies == confirmed \cap Group(b)
         offers == CASE Omit = "commit" /\ phase[b] = "aborted" -> rows
                      [] Omit = "ack" /\ phase[b] = "lost" -> spent \cap Group(b)
                      [] Omit = "position" /\ replies # {} -> rows
                      [] OTHER -> replies
         give == IF Omit = "fresh" THEN offers ELSE offers \ stopped
     IN /\ visible' = visible \cup give
        /\ late' = (late \/ give \cap stopped # {})
  /\ phase' = [phase EXCEPT ![b] = "released"]
  /\ UNCHANGED <<stopped, selected, spent, confirmed>>

Next ==
  \/ \E i \in Calls : Stop(i)
  \/ \E b \in Batches :
       \/ Dispatch(b)
       \/ \E outcome \in Outcomes, expired \in SUBSET (stopped \cap Group(b) \cap selected) :
             Settle(b, outcome, expired)
       \/ Release(b)

Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ phase \in [Batches -> Phases]
  /\ \A rows \in {selected, stopped, spent, confirmed, visible} : rows \subseteq Calls
  /\ late \in BOOLEAN
Committed == visible \subseteq spent
Acknowledged == visible \subseteq confirmed
Scoped == confirmed \subseteq spent /\ spent \subseteq selected
Current == ~late
Unique == Cardinality({Key(i) : i \in spent}) = Cardinality(spent)
Complete == \A b \in Batches : phase[b] = "released" =>
             ((confirmed \cap Group(b)) \ stopped) \subseteq visible

\* Reachability checks with all guards present.
NeverSplit == ~(visible = {2,4} /\ stopped = {})
NeverLost == ~(spent = {1,2} /\ confirmed = {} /\ phase[1] = "lost")
NeverPartial == ~(spent = {1,2} /\ stopped = {1} /\ visible = {2})
NeverRolledBack == ~(phase[1] = "aborted" /\ visible = {4})
=============================================================================
