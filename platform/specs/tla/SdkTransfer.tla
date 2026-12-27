--------------------------- MODULE SdkTransfer ---------------------------
(*
 One source and a disjoint pair of destination files per attempt. Both
 attempts use the same parent and review. A canceled promise and even its
 in-flight receipt can outlive that attempt. A second stop may observe
 either the same image or a later edit of identical length.

 Each step is one durable local commit or one change to volatile knowledge.
 A restart forgets acknowledgements or the result of a decision read.
 A delayed reply may be observed again. Delivery need not be ordered.
 Partial and wrong stand for arbitrary incomplete or different contents.
 Exact includes all keys, values, queues and due times for that side.
 No cloned files, lost stable storage, identity reuse or forged observations.

 A stable promise survives until the destination serves and a committed
 source cannot serve again. We check liveness only after that decision
 and only under fairness of independent retries to read and open.
*)
EXTENDS Naturals
CONSTANT Fault
Sides == {"L", "R"}
Attempts == 1..2
Files == Attempts \X Sides
Pair(a) == {<<a, s>> : s \in Sides}
Modes == {"serving", "held", "retired", "canceled"}
Images == {"empty", "seed", "partial", "wrong", "exact"}
VARIABLES mode, era, revision, held, stage, sealed, seen, decision, allowed, live, lost
vars == <<mode, era, revision, held, stage, sealed, seen, decision, allowed, live, lost>>

Fresh == [s \in Sides |-> "empty"]
Init ==
    /\ mode = "serving" /\ era = 1 /\ decision = 0
    /\ revision = 0 /\ held = 0 /\ stage = Fresh
    /\ sealed = {} /\ seen = {} /\ allowed = {} /\ live = {} /\ lost = FALSE

(* Even a previously opened product handle must consult the local header. *)
Edit ==
    /\ revision = 0
    /\ mode = "serving" \/ Fault = "cached"
    /\ revision' = 1
    /\ UNCHANGED <<mode, era, held, stage, sealed, seen, decision, allowed, live, lost>>

Seed(s) ==
    /\ mode = "serving" /\ stage[s] = "empty"
    /\ stage' = [stage EXCEPT ![s] = "seed"]
    /\ UNCHANGED <<mode, era, revision, held, sealed, seen, decision, allowed, live, lost>>

Stop ==
    /\ mode = "serving"
    /\ mode' = "held" /\ held' = revision
    /\ UNCHANGED <<era, revision, stage, sealed, seen, decision, allowed, live, lost>>

(* Only the exact stop may be canceled. Retain all old seals and replies.
   The final canceled state is terminal for this maintenance operation. *)
Cancel ==
    /\ mode = "held"
    /\ mode' = IF era = 1 THEN "serving" ELSE "canceled"
    /\ era' = 2 /\ stage' = Fresh
    /\ UNCHANGED <<revision, held, sealed, seen, decision, allowed, live, lost>>

Copy(s) ==
    /\ mode = "held" /\ <<era, s>> \notin sealed
    /\ stage[s] # "exact"
    /\ \E next \in (CASE stage[s] = "empty" -> {"partial"}
                       [] stage[s] = "seed" -> {"partial", "wrong", "exact"}
                       [] stage[s] = "partial" -> {"wrong", "exact"}
                       [] OTHER -> {"exact"}) :
         stage' = [stage EXCEPT ![s] = next]
    /\ UNCHANGED <<mode, era, revision, held, sealed, seen, decision, allowed, live, lost>>

Seal(s) ==
    /\ mode = "held" /\ <<era, s>> \notin sealed
    /\ stage[s] = "exact" \/ (Fault = "count" /\ stage[s] = "wrong")
    /\ sealed' = sealed \cup {<<era, s>>}
    /\ UNCHANGED <<mode, era, revision, held, stage, seen, decision, allowed, live, lost>>

(* An old receipt remains a true claim about the old file. *)
Receipt(f) ==
    /\ f \in sealed \ seen
    /\ seen' = seen \cup {f}
    /\ UNCHANGED <<mode, era, revision, held, stage, sealed, decision, allowed, live, lost>>

Commit(a) ==
    /\ mode = "held"
    /\ (a = era \/ (Fault = "renew" /\ a < era))
    /\ (Pair(a) \subseteq seen \/ (Fault = "one" /\ <<a, "L">> \in seen))
    /\ mode' = "retired" /\ decision' = a
    /\ UNCHANGED <<era, revision, held, stage, sealed, seen, allowed, live, lost>>

Read(f) ==
    /\ f \in sealed \ (allowed \cup live)
    /\ \/ mode = "retired" /\ (decision = f[1] \/ Fault = "parent")
       \/ Fault = "early" /\ mode = "held" /\ f[1] = era
    /\ allowed' = allowed \cup {f}
    /\ UNCHANGED <<mode, era, revision, held, stage, sealed, seen, decision, live, lost>>

Open(f) ==
    /\ f \in allowed
    /\ live' = live \cup {f} /\ allowed' = allowed \ {f}
    /\ UNCHANGED <<mode, era, revision, held, stage, sealed, seen, decision, lost>>

Forget ==
    /\ seen # {} \/ allowed # {}
    /\ seen' = {} /\ allowed' = {} /\ lost' = (lost \/ allowed # {})
    /\ UNCHANGED <<mode, era, revision, held, stage, sealed, decision, live>>

(* Deliberately wrong control. There is no time-based recovery in Spec. *)
Timeout ==
    /\ Fault = "timeout" /\ mode = "retired"
    /\ mode' = "serving"
    /\ UNCHANGED <<era, revision, held, stage, sealed, seen, decision, allowed, live, lost>>

Next ==
    \/ Edit \/ Stop \/ Cancel \/ Forget \/ Timeout
    \/ \E s \in Sides : Seed(s) \/ Copy(s) \/ Seal(s)
    \/ \E a \in Attempts : Commit(a)
    \/ \E f \in Files : Receipt(f) \/ Read(f) \/ Open(f)

TypeOK ==
    /\ mode \in Modes /\ era \in Attempts /\ decision \in 0..2
    /\ revision \in 0..1 /\ held \in 0..1 /\ stage \in [Sides -> Images]
    /\ sealed \subseteq Files /\ seen \subseteq sealed
    /\ allowed \subseteq sealed /\ live \subseteq sealed
    /\ allowed \cap live = {} /\ lost \in BOOLEAN
Stable == mode \in {"held", "retired"} => revision = held
Both == mode = "retired" => Pair(era) \subseteq sealed
Exact == mode = "retired" => \A s \in Sides : stage[s] = "exact"
Current == mode = "retired" => decision = era
Permanent == decision # 0 => mode = "retired"
Released == live # {} => mode = "retired" /\ live \subseteq Pair(decision)
OneWriter ==
    /\ (mode \in {"serving", "canceled"} => live = {})
    /\ \A s \in Sides : ~(<<1, s>> \in live /\ <<2, s>> \in live)

Spec == Init /\ [][Next]_vars
Fair == Spec /\ \A f \in Files : WF_vars(Read(f)) /\ SF_vars(Open(f))
Recovered == (mode = "retired") ~> (live = Pair(era))

(* Inverted reachability obligations to keep the successful checks honest. *)
NoRepair == ~(mode = "held" /\ stage["L"] = "wrong" /\ <<era, "R">> \in sealed)
NoEditBeforeRenewal == ~(mode = "serving" /\ era = 2 /\ Pair(1) \subseteq sealed /\ held # revision)
NoOldReceipts == ~(mode = "held" /\ era = 2 /\ Pair(1) \subseteq seen /\ held # 0)
NoPartialService == ~(mode = "retired" /\ live = {<<era, "R">>})
NoRecoveredPair == ~(lost /\ decision = 2 /\ Pair(1) \subseteq sealed /\ live = Pair(2))
=============================================================================
