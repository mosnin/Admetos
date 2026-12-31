----------------------------- MODULE SdkWake ----------------------------
(*
 Two independent producers on one actor. One emits an event, the other
 requests erasure. Each can commit once. One native alarm goes from armed
 to delivered, then through a bounded handler (one item). A stop can lose
 all volatile state, including an unfinished change to the timer. Storage,
 the installed alarm and the runtime's obligation to retry a delivered
 alarm survive. A claimed event remains in durable work until settled.

 Timer ranks are 0 (absent), 1 (near) and 2 (recovery or lease). A reading
 of the queues and its asynchronous timer adjustment are separate steps.
 A producer can commit and the host can fire between those steps. The
 timer turn excludes a different guard or adjustment until Install.
 Only the liveness configuration assumes fair scheduling and expiry.
*)
EXTENDS Naturals
CONSTANT Fault
Work == {"event", "erase"}
Ranks == 0..2
Skip == 3
Free == 4
Statuses == {"idle", "fired", "covered", "sending", "page", "closing"}

VARIABLES left, writing, returning, jobs, timer, decision, handler, leased, stopped, delayed
vars == <<left, writing, returning, jobs, timer, decision, handler, leased, stopped, delayed>>
Init ==
    /\ left = Work /\ writing = {} /\ returning = {} /\ jobs = {}
    /\ timer = 0 /\ decision = Free /\ handler = "idle"
    /\ leased = FALSE /\ stopped = FALSE /\ delayed = FALSE

Busy == handler \in {"covered", "sending", "page"}
Ready == jobs \ (IF leased THEN {"event"} ELSE {})
Guard == IF timer = 0 THEN 2 ELSE timer
(* A deadline that matches the prior read does not cause a write. A timer
   delivered before this decision installs is now the host's obligation. *)
Choose(active) ==
    LET visible == IF Fault = "ignore" THEN jobs \ {"erase"} ELSE jobs
        due == IF visible \cap Ready # {} THEN 1 ELSE IF visible # {} THEN 2 ELSE 0
        keep == active /\ Fault # "active"
        next == IF keep THEN IF due = 1 THEN 1 ELSE Guard ELSE due
    IN IF timer = next THEN Skip ELSE next

Enter(p) ==
    /\ p \in left
    /\ decision = Free \/ (Fault = "stale" /\ decision = 0)
    /\ left' = left \ {p} /\ writing' = writing \cup {p}
    /\ timer' = CASE Fault = "post" -> timer [] Fault = "delay" -> 2 [] OTHER -> Guard
    /\ delayed' = (delayed \/ (timer = 1 /\ timer' = 2))
    /\ UNCHANGED <<returning, jobs, decision, handler, leased, stopped>>

Commit(p) ==
    /\ p \in writing
    /\ writing' = writing \ {p} /\ returning' = returning \cup {p}
    /\ jobs' = jobs \cup {p}
    /\ UNCHANGED <<left, timer, decision, handler, leased, stopped, delayed>>

Leave(p) ==
    /\ p \in returning /\ decision = Free
    /\ returning' = returning \ {p}
    /\ decision' = Choose(writing # {} \/ returning' # {} \/ Busy)
    /\ UNCHANGED <<left, writing, jobs, timer, handler, leased, stopped, delayed>>

Install ==
    /\ decision # Free
    /\ timer' = IF decision = Skip THEN timer ELSE decision
    /\ handler' = IF handler = "closing" THEN "idle" ELSE handler
    /\ decision' = Free
    /\ UNCHANGED <<left, writing, returning, jobs, leased, stopped, delayed>>

Fire ==
    /\ timer # 0 /\ handler = "idle"
    /\ timer' = 0 /\ handler' = "fired"
    /\ UNCHANGED <<left, writing, returning, jobs, decision, leased, stopped, delayed>>

Protect ==
    /\ handler = "fired" /\ decision = Free
    /\ timer' = Guard /\ handler' = "covered"
    /\ UNCHANGED <<left, writing, returning, jobs, decision, leased, stopped, delayed>>

Page ==
    /\ handler = "covered"
    /\ CASE "erase" \in Ready ->
               /\ jobs' = jobs \ {"erase"} /\ handler' = "page" /\ UNCHANGED leased
         [] Ready = {"event"} ->
               /\ leased' = TRUE /\ handler' = "sending" /\ UNCHANGED jobs
         [] Ready = {} ->
               /\ handler' = "page" /\ UNCHANGED <<jobs, leased>>
    /\ UNCHANGED <<left, writing, returning, timer, decision, stopped, delayed>>

Acknowledge ==
    /\ handler = "sending"
    /\ leased' = FALSE /\ jobs' = jobs \ {"event"} /\ handler' = "page"
    /\ UNCHANGED <<left, writing, returning, timer, decision, stopped, delayed>>

Close ==
    /\ handler = "page" /\ decision = Free
    /\ decision' = Choose(writing # {} \/ returning # {})
    /\ handler' = "closing"
    /\ UNCHANGED <<left, writing, returning, jobs, timer, leased, stopped, delayed>>

Stop ==
    /\ ~stopped /\ stopped' = TRUE
    /\ writing' = {} /\ returning' = {} /\ decision' = Free
    /\ handler' = IF handler = "idle" \/ Fault = "abandon" THEN "idle" ELSE "fired"
    /\ UNCHANGED <<left, jobs, timer, leased, delayed>>

Expire ==
    /\ leased /\ handler # "sending" /\ leased' = FALSE
    /\ UNCHANGED <<left, writing, returning, jobs, timer, decision, handler, stopped, delayed>>

Producer == \E p \in Work : Enter(p) \/ Commit(p) \/ Leave(p)
Next == Producer \/ Install \/ Fire \/ Protect \/ Page \/ Acknowledge \/ Close \/ Stop \/ Expire
Spec == Init /\ [][Next]_vars
Fair == Spec /\ WF_vars(Next) /\ SF_vars(Producer) /\ WF_vars(Expire)

TypeOK ==
    /\ left \subseteq Work /\ writing \subseteq Work /\ returning \subseteq Work /\ jobs \subseteq Work
    /\ left \cap (writing \cup returning \cup jobs) = {} /\ writing \cap (returning \cup jobs) = {}
    /\ timer \in Ranks /\ decision \in (Ranks \cup {Free, Skip}) /\ handler \in Statuses
    /\ leased \in BOOLEAN /\ stopped \in BOOLEAN /\ delayed \in BOOLEAN
    /\ (leased => "event" \in jobs) /\ (handler = "closing" => decision # Free)
Covered == jobs = {} \/ timer # 0 \/ handler # "idle"
Earlier == ~delayed
Idle == left = {} /\ writing = {} /\ returning = {} /\ jobs = {} /\
        timer = 0 /\ decision = Free /\ handler = "idle"
Quiescent == <>[]Idle

NoOverlap == ~(writing # {} /\ handler = "sending")
NoMidRead == ~(jobs # {} /\ decision # Free /\ handler = "fired")
NoInterruption == ~(stopped /\ leased /\ handler = "fired")
NoEarlyReturn == ~(writing # {} /\ handler = "closing" /\ jobs = {})
NoLostResponse == ~(stopped /\ jobs = Work /\ timer # 0)
=============================================================================
