---------------------------- MODULE JournalApproval ---------------------------
(***************************************************************************)
(* One inverse with a declared ETag. A direct request and two requests that *)
(* needed approval may all have inspected the old journal. All votes and   *)
(* policy decisions can be favourable. Approval is not ownership. The       *)
(* journal links at most one approval. A refusal known to have had no      *)
(* effect can release a claim. A delayed copy of that release may race     *)
(* another claimant on the same wall clock tick.                           *)
(*                                                                         *)
(* The owner is the direct journal claim or the attached waitpoint claim.  *)
(* Completion of a waitpoint and later reconciliation of the journal share *)
(* a terminal abstraction because neither can start a further inverse.      *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS ROUTE, LINK, FENCE, CONDITIONAL
None == 3
Closed == 4
NoRelease == <<None, 0>>
Approvals == {1, 2}
Direct == 0
Readers == Approvals \cup {Direct}

VARIABLES journal, owner, epoch, readAt, version, applied, effects, late,
          attempts, stale, conflict, lost, overwritten
vars == <<journal, owner, epoch, readAt, version, applied, effects, late,
          attempts, stale, conflict, lost, overwritten>>

Init ==
  /\ journal = None /\ owner = None /\ epoch = 0
  /\ readAt = [r \in Readers |-> None] /\ version = 0
  /\ applied = FALSE /\ effects = 0 /\ late = NoRelease /\ attempts = {}
  /\ stale = FALSE /\ conflict = FALSE /\ lost = FALSE /\ overwritten = FALSE

\* The vote and approval may finish before either caller attaches a handle.
Attach(a) ==
  /\ journal = None /\ owner = None /\ a \notin attempts
  /\ journal' = a /\ attempts' = attempts \cup {a}
  /\ UNCHANGED <<owner, epoch, readAt, version, applied, effects, late,
                 stale, conflict, lost, overwritten>>

\* An approval that did not win can still be observed, but cannot run.
Other(a) ==
  /\ journal \in Approvals /\ a \notin attempts
  /\ attempts' = attempts \cup {a}
  /\ UNCHANGED <<journal, owner, epoch, readAt, version, applied, effects,
                 late, stale, conflict, lost, overwritten>>

Observe(r) ==
  /\ journal # Closed /\ readAt[r] # version
  /\ (r = Direct \/ r \in attempts) /\ owner # r
  /\ readAt' = [readAt EXCEPT ![r] = version]
  /\ UNCHANGED <<journal, owner, epoch, version, applied, effects, late,
                 attempts, stale, conflict, lost, overwritten>>

\* Another writer advances the version between read and conditional write.
Edit ==
  /\ journal # Closed /\ version = 0 /\ version' = 1
  /\ UNCHANGED <<journal, owner, epoch, readAt, applied, effects, late,
                 attempts, stale, conflict, lost, overwritten>>

Claim(r) ==
  /\ owner = None /\ journal # Closed /\ readAt[r] # None /\ epoch < 3
  /\ IF r = Direct THEN ~ROUTE \/ journal = None
                     ELSE ~LINK \/ journal = r
  /\ owner' = r /\ epoch' = epoch + 1
  /\ UNCHANGED <<journal, readAt, version, applied, effects, late, attempts,
                 stale, conflict, lost, overwritten>>

\* Release only after a proven refusal. Store a possible delayed duplicate.
Release ==
  /\ owner \in Readers /\ ~applied
  /\ late' = <<owner, epoch>> /\ owner' = None
  /\ conflict' = (conflict \/ readAt[owner] # version)
  /\ readAt' = [readAt EXCEPT ![owner] = None]
  /\ UNCHANGED <<journal, epoch, version, applied, effects, attempts,
                 stale, lost, overwritten>>

Delayed ==
  /\ owner \in Readers /\ late # NoRelease /\ late[1] = owner /\ late[2] # epoch
  /\ stale' = TRUE /\ late' = NoRelease
  /\ IF FENCE THEN UNCHANGED <<owner, applied, readAt>>
              ELSE /\ owner' = None /\ applied' = FALSE
                   /\ readAt' = [readAt EXCEPT ![owner] = None]
  /\ UNCHANGED <<journal, epoch, version, effects, attempts, conflict, lost, overwritten>>

Write ==
  /\ owner \in Readers /\ ~applied
  /\ (readAt[owner] = version \/ ~CONDITIONAL)
  /\ effects' = effects + 1 /\ applied' = TRUE
  /\ overwritten' = (overwritten \/ readAt[owner] # version)
  /\ UNCHANGED <<journal, owner, epoch, readAt, version, late, attempts,
                 stale, conflict, lost>>

Finish ==
  /\ owner \in Readers
  /\ lost' \in IF applied THEN BOOLEAN ELSE {TRUE}
  /\ journal' = Closed /\ owner' = None
  /\ UNCHANGED <<epoch, readAt, version, applied, effects, late, attempts,
                 stale, conflict, overwritten>>

Next ==
  \/ \E a \in Approvals : Attach(a) \/ Other(a)
  \/ \E r \in Readers : Observe(r) \/ Claim(r)
  \/ Edit \/ Release \/ Delayed \/ Write \/ Finish

Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ journal \in Approvals \cup {None, Closed} /\ owner \in Readers \cup {None}
  /\ readAt \in [Readers -> {None, 0, 1}] /\ epoch \in 0..3 /\ effects \in 0..3
  /\ version \in {0, 1} /\ attempts \subseteq Approvals
  /\ late \in (Readers \X (1..3)) \cup {NoRelease}
  /\ {applied, stale, conflict, lost, overwritten} \subseteq BOOLEAN
OneRoute == owner = Direct => journal = None
NoOrphan == owner \in Approvals => owner = journal
AtMostOne == effects <= 1
CurrentRecord == ~overwritten
NoConditionalRepair == ~(conflict /\ effects = 1 /\ journal = Closed /\ ~lost)
NoUncertainEffect == ~(lost /\ effects = 1)
NoStaleRelease == ~(stale /\ applied /\ owner \in Readers)
NoDirect == ~(owner = Direct /\ applied)
NoApprovedRace == ~(owner \in Approvals /\ attempts = Approvals /\ applied)
=============================================================================
