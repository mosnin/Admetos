------------------------------- MODULE HeldCall -------------------------------
(***************************************************************************)
(* The approval waitpoint (ADR 0026) for one held call, end to end:       *)
(*                                                                         *)
(*  - Govern keeps the approval: pending, then approved, denied or        *)
(*    expired (contracts/approvals.ts).                                    *)
(*  - The gateway keeps the held call (apps/mcp/src/waitpoint.ts) and its *)
(*    followers poll it with admetos_approval (gateway.ts followApproval):*)
(*    read Govern's state, re-check policy, claim (held -> running, once, *)
(*    before expiresAt), exchange a token, send tools/call, finish.        *)
(*    Two followers may poll at once: the same principal retrying, or two *)
(*    gateway instances.                                                   *)
(*  - A follower may crash after claiming; another follower ends a call   *)
(*    left running past the call timeout as failed ("interrupted").        *)
(*  - The gateway reports each outcome to Govern, Govern publishes        *)
(*    call_approval.decided and .executed, and Operate settles its task   *)
(*    with mergeCallApproval (Operate src/lib/call-approval.ts),           *)
(*    buffering outcomes that arrive before .requested                     *)
(*    (admetosHeldCallOutcomes, convex/_admetosIntake.ts).                 *)
(*                                                                         *)
(* FINISH_CAS: TRUE ends a call only from the state its caller read        *)
(* ("held" for a refusal or lapse, "running" for a run's own finish) and   *)
(* reports only an outcome its own finish recorded: the code today. FALSE  *)
(* is the code before the fix: finish() moved a held OR running call and   *)
(* report() ran whatever finish() returned. HeldCall_without_cas.cfg       *)
(* (FALSE) is expected to fail EndedMeansNotRun; see README.md.            *)
(*                                                                         *)
(* TIMING: TRUE assumes the call timeout outlasts a live owner, so only a  *)
(* crashed owner's call is ended as interrupted.                           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Followers, FINISH_CAS, TIMING

None == "none"
Decisions == {"approved", "denied", "expired"}
Outcomes  == {"executed", "failed", "refused"}
Statuses  == Decisions \cup Outcomes
Rank(s) == IF s = "approved" THEN 1 ELSE IF s \in {"denied", "expired"} THEN 2 ELSE 3

(* mergeCallApproval: the higher rank wins; on a tie the status already recorded stays. *)
Merge(cur, next) == IF cur # None /\ Rank(cur) >= Rank(next) THEN cur ELSE next

PCs == {"idle", "approved", "rechecked", "claimed", "sending", "sent", "crashed"}

VARIABLES
  st,         \* the held call at the gateway: "held", "running", "ran", "failed", "ended"
  owner,      \* the follower that claimed it
  lapsed,     \* now >= expiresAt
  gov,        \* Govern's approval: "pending" or a decision
  pc,         \* each follower's place in followHeld
  execs,      \* times the app executed the call
  reports,    \* outcomes the gateway reported to Govern
  published,  \* what Govern published about the approval on the bus
  delivered,  \* what reached Operate
  task,       \* Operate's task exists
  buffered,   \* an outcome kept before the task exists (admetosHeldCallOutcomes)
  opStatus    \* the task's callApproval

vars == <<st, owner, lapsed, gov, pc, execs, reports, published, delivered, task, buffered, opStatus>>

TypeOK ==
  /\ st \in {"held", "running", "ran", "failed", "ended"}
  /\ owner \in Followers \cup {None}
  /\ lapsed \in BOOLEAN
  /\ gov \in {"pending"} \cup Decisions
  /\ pc \in [Followers -> PCs]
  /\ execs \in 0..3
  /\ reports \subseteq Outcomes
  /\ published \subseteq Statuses \cup {"requested"}
  /\ delivered \subseteq published
  /\ task \in BOOLEAN
  /\ buffered \in Statuses \cup {None}
  /\ opStatus \in Statuses \cup {None}

Init ==
  /\ st = "held"
  /\ owner = None
  /\ lapsed = FALSE
  /\ gov = "pending"
  /\ pc = [f \in Followers |-> "idle"]
  /\ execs = 0
  /\ reports = {}
  /\ published = {"requested"}
  /\ delivered = {}
  /\ task = FALSE
  /\ buffered = None
  /\ opStatus = None

Gw == <<st, owner, pc, execs, reports>>
Op == <<delivered, task, buffered, opStatus>>

(* ---- time and Govern ---- *)
Lapse == /\ ~lapsed /\ lapsed' = TRUE /\ UNCHANGED <<st, owner, gov, pc, execs, reports, published, Op>>

Decide(d) ==
  /\ gov = "pending"
  /\ d = "expired" => lapsed
  /\ gov' = d
  /\ published' = published \cup {d}
  /\ UNCHANGED <<st, owner, lapsed, pc, execs, reports, Op>>

(* Govern publishes call_approval.executed for each outcome the gateway reports. *)
Report(o) == /\ reports' = reports \cup {o} /\ published' = published \cup {o}

(* ---- the gateway's follower ---- *)

(* waitpoints.finish(handle, ended): today from held or running; with FINISH_CAS only from held. *)
EndCall(f, refusal) ==
  LET moves == IF FINISH_CAS THEN st = "held" ELSE st \in {"held", "running"} IN
  /\ st' = IF moves THEN "ended" ELSE st
  /\ IF refusal /\ (moves \/ ~FINISH_CAS) THEN Report("refused") ELSE UNCHANGED <<reports, published>>
  /\ pc' = [pc EXCEPT ![f] = "idle"]
  /\ UNCHANGED <<owner, execs>>

(* Read the held call, then Govern's state (the gateway's expiry check comes first). *)
Poll(f) ==
  /\ pc[f] = "idle"
  /\ st = "held"
  /\ \/ /\ lapsed /\ EndCall(f, FALSE)
     \/ /\ ~lapsed /\ gov \in {"denied", "expired"} /\ EndCall(f, FALSE)
     \/ /\ ~lapsed /\ gov = "approved" /\ pc' = [pc EXCEPT ![f] = "approved"] /\ UNCHANGED <<st, owner, execs, reports, published>>
  /\ UNCHANGED <<lapsed, gov, Op>>

(* The fresh policy decision: allowed (or covered by the votes), or refused. *)
Recheck(f) ==
  /\ pc[f] = "approved"
  /\ \/ /\ pc' = [pc EXCEPT ![f] = "rechecked"] /\ UNCHANGED <<st, owner, execs, reports, published>>
     \/ EndCall(f, TRUE)
  /\ UNCHANGED <<lapsed, gov, Op>>

(* claim: held -> running for exactly one caller, before expiresAt (one Durable Object step). *)
Claim(f) ==
  /\ pc[f] = "rechecked"
  /\ IF st = "held" /\ ~lapsed
       THEN /\ st' = "running" /\ owner' = f /\ pc' = [pc EXCEPT ![f] = "claimed"]
       ELSE /\ pc' = [pc EXCEPT ![f] = "idle"] /\ UNCHANGED <<st, owner>>
  /\ UNCHANGED <<lapsed, gov, execs, reports, published, Op>>

(* Token exchange and session open: nothing reached the tool on failure, so release (running -> held). *)
Exchange(f) ==
  /\ pc[f] = "claimed"
  /\ \/ /\ pc' = [pc EXCEPT ![f] = "sending"] /\ UNCHANGED <<st, owner>>
     \/ /\ st' = IF st = "running" THEN "held" ELSE st
        /\ owner' = IF st = "running" THEN None ELSE owner
        /\ pc' = [pc EXCEPT ![f] = "idle"]
  /\ UNCHANGED <<lapsed, gov, execs, reports, published, Op>>

(* tools/call reaches the app, which executes it. *)
Send(f) ==
  /\ pc[f] = "sending"
  /\ execs' = execs + 1
  /\ pc' = [pc EXCEPT ![f] = "sent"]
  /\ UNCHANGED <<st, owner, lapsed, gov, reports, published, Op>>

(* finish(ran | failed), then report what finish returned. *)
FinishRun(f) ==
  /\ pc[f] = "sent"
  /\ \E o \in {"ran", "failed"} :
       LET moves == IF FINISH_CAS THEN st = "running" ELSE st \in {"held", "running"}
           out   == IF o = "ran" THEN "executed" ELSE "failed" IN
       /\ st' = IF moves THEN o ELSE st
       /\ IF moves \/ ~FINISH_CAS THEN Report(out) ELSE UNCHANGED <<reports, published>>
  /\ pc' = [pc EXCEPT ![f] = "idle"]
  /\ UNCHANGED <<owner, lapsed, gov, execs, Op>>

Crash(f) ==
  /\ pc[f] \in {"claimed", "sending", "sent"}
  /\ pc' = [pc EXCEPT ![f] = "crashed"]
  /\ UNCHANGED <<st, owner, lapsed, gov, execs, reports, published, Op>>

(* A call running past the call timeout is ended as failed (interrupted) by the next follower. *)
Reap(f) ==
  /\ pc[f] = "idle"
  /\ st = "running"
  /\ TIMING => pc[owner] = "crashed"
  /\ st' = "failed"
  /\ Report("failed")
  /\ UNCHANGED <<owner, lapsed, gov, pc, execs, Op>>

(* ---- Operate ---- *)
Deliver(e) ==
  /\ e \in published \ delivered
  /\ delivered' = delivered \cup {e}
  /\ IF e = "requested"
       THEN /\ task' = TRUE
            /\ opStatus' = IF buffered = None THEN opStatus ELSE Merge(opStatus, buffered)
            /\ buffered' = None
       ELSE IF task
              THEN /\ opStatus' = Merge(opStatus, e) /\ UNCHANGED <<task, buffered>>
              ELSE /\ buffered' = Merge(buffered, e) /\ UNCHANGED <<task, opStatus>>
  /\ UNCHANGED <<st, owner, lapsed, gov, pc, execs, reports, published>>

Next ==
  \/ Lapse
  \/ \E d \in Decisions : Decide(d)
  \/ \E f \in Followers : Poll(f) \/ Recheck(f) \/ Claim(f) \/ Exchange(f) \/ Send(f) \/ FinishRun(f) \/ Crash(f) \/ Reap(f)
  \/ \E e \in published : Deliver(e)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* The app executes a held call at most once. *)
AtMostOnce == execs <= 1

(* It executes only a call Govern approved: never one denied, or expired before it was claimed. *)
RunsOnlyApproved == execs > 0 => gov = "approved"

(* A call recorded as ended (denied, expired, refused) never ran. *)
EndedMeansNotRun == st = "ended" => execs = 0

(* Govern hears one outcome for a held call. *)
OneOutcome == Cardinality(reports) <= 1

(* Operate converges: once everything Govern published has arrived, in any order and
   with outcomes before the request, the task holds the single highest-ranked status. *)
Top == {s \in published \ {"requested"} : \A t \in published \ {"requested"} : Rank(t) <= Rank(s)}
OperateConverges ==
  (delivered = published /\ published # {"requested"}) => (Cardinality(Top) = 1 /\ opStatus \in Top)

(* Nothing waits on Operate's side once a task exists: an outcome is never left in the buffer. *)
NoStrandedOutcome == task => buffered = None

Safety == AtMostOnce /\ RunsOnlyApproved /\ NoStrandedOutcome

(* Reachability: TLC must find each of these false (run.sh). *)
NeverRuns            == execs = 0
NeverSettledExecuted == opStatus # "executed"
OutcomeNeverFirst    == ~(task = FALSE /\ buffered \in Outcomes)
NeverReaped          == ~(st = "failed" /\ execs = 0)
Exact  == EndedMeansNotRun /\ OneOutcome /\ OperateConverges
=============================================================================
