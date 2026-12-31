-------------------------- MODULE FilesPublication --------------------------
(***************************************************************************)
(* One Admetos Files ticket. Model each D1 transaction as one transition.  *)
(* R2 can finish a write without delivering its response. A later writer   *)
(* can take the part, or a second inspector can take the completion.       *)
(*                                                                         *)
(* The two payloads have equal length and distinct identities. In multipart *)
(* mode the other parts are fixed, and slot 1 denotes the contested part.  *)
(* In single-part mode each attempt gets its own underlying key.           *)
(* The upload is new and unique. No copy, quarantine retention or dedupe.   *)
(* Timeouts are nondeterministic. A transition need never run.             *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS ADOPT, ROTATE, ETAGS, CLAIM
Attempts == 1..2
Outcomes == {"publish", "hold", "refuse"}

VARIABLES
  multi,       \* is this an R2 multipart upload?
  phase,       \* "staged" is the provisional D1 record before reservation
  handle,      \* R2's multipart state
  releaseDue,  \* recovery won the staging row and can still abort the handle
  writer,      \* most recent part claim
  inFlight,    \* PUTs launched but not yet applied by storage
  object,      \* contents by key (single) or part number (multipart)
  receipt,     \* digest or ETag in the current acknowledged manifest
  epoch,       \* identity of the current completion claim
  inspecting,  \* callbacks which can still return
  decidedBy,   \* claim that actually wrote the verdict
  reserved, used, event  \* one unit of quota and the version outbox entry

vars == <<multi, phase, handle, releaseDue, writer, inFlight, object,
          receipt, epoch, inspecting, decidedBy, reserved, used, event>>
writes == <<writer, inFlight, object, receipt>>
checks == <<epoch, inspecting, decidedBy>>
ledger == <<reserved, used, event>>

Slot(i) == IF multi \/ ~ROTATE THEN 1 ELSE i

TypeOK ==
  /\ multi \in BOOLEAN
  /\ phase \in {"staged", "withdrawn", "open", "checking", "held", "aborted", "saved"}
  /\ handle \in {"none", "live", "released", "sealed"}
  /\ releaseDue \in BOOLEAN
  /\ writer \in 0..2 /\ inFlight \subseteq Attempts
  /\ object \in [Attempts -> 0..2] /\ receipt \in 0..2
  /\ epoch \in 0..2 /\ inspecting \subseteq Attempts /\ decidedBy \in 0..2
  /\ reserved \in 0..1 /\ used \in 0..1 /\ event \in 0..2

Init ==
  /\ multi \in BOOLEAN
  /\ phase = IF multi THEN "staged" ELSE "open"
  /\ handle = IF multi THEN "live" ELSE "none"
  /\ releaseDue = FALSE
  /\ writer = 0 /\ inFlight = {}
  /\ object = [k \in Attempts |-> 0] /\ receipt = 0
  /\ epoch = 0 /\ inspecting = {} /\ decidedBy = 0
  /\ reserved = IF multi THEN 0 ELSE 1
  /\ used = 0 /\ event = 0

(* The D1 reservation and a timed-out start contend for the same handle. *)
Reserve ==
  /\ phase = "staged" \/ (~ADOPT /\ phase = "withdrawn")
  /\ phase' = "open" /\ reserved' = 1
  /\ UNCHANGED <<multi, handle, releaseDue, writes, checks, used, event>>

Withdraw ==
  /\ phase = "staged" /\ phase' = "withdrawn" /\ releaseDue' = TRUE
  /\ UNCHANGED <<multi, handle, writes, checks, ledger>>

ReleaseHandle ==
  /\ releaseDue /\ releaseDue' = FALSE
  /\ handle' = IF handle = "live" THEN "released" ELSE handle
  /\ UNCHANGED <<multi, phase, writes, checks, ledger>>

(* Claiming a part invalidates its previous receipt before storage I/O. *)
StartPut ==
  /\ phase = "open" /\ writer < 2
  /\ writer' = writer + 1 /\ inFlight' = inFlight \cup {writer'}
  /\ receipt' = 0
  /\ UNCHANGED <<multi, phase, handle, releaseDue, object, checks, ledger>>

Land(i) ==
  /\ i \in inFlight /\ (~multi \/ handle = "live")
  /\ object' = [object EXCEPT ![Slot(i)] = i]
  /\ inFlight' = inFlight \ {i}
  /\ UNCHANGED <<multi, phase, handle, releaseDue, writer, receipt, checks, ledger>>

Confirm ==
  /\ phase = "open" /\ writer # 0 /\ writer \notin inFlight /\ receipt = 0
  /\ receipt' = writer
  /\ UNCHANGED <<multi, phase, handle, releaseDue, writer, inFlight, object, checks, ledger>>

(* A lease takeover leaves the old caller in flight. A hold needs another
   claim, representing a user retry or an eligible recovery job. *)
Inspect ==
  /\ phase \in {"open", "checking", "held"} /\ receipt # 0 /\ epoch < 2
  /\ epoch' = epoch + 1 /\ inspecting' = inspecting \cup {epoch'}
  /\ phase' = "checking" /\ decidedBy' = 0
  /\ UNCHANGED <<multi, handle, releaseDue, writes, ledger>>

(* Completion freezes a part set. A missing or changed ETag cannot seal.
   R2 can seal before the caller loses its reply and a new inspector starts. *)
Seal ==
  /\ phase = "checking" /\ handle = "live"
  /\ ~ETAGS \/ object[1] = receipt
  /\ handle' = "sealed"
  /\ UNCHANGED <<multi, phase, releaseDue, writes, checks, ledger>>

Cancel ==
  /\ phase \in {"open", "held"} \/
     (phase = "checking" /\ handle = "live" /\ object[1] # receipt)
  /\ phase' = "aborted" /\ reserved' = 0 /\ releaseDue' = multi
  /\ UNCHANGED <<multi, handle, writes, checks, used, event>>

Decide(i, result) ==
  /\ phase = "checking" /\ i \in inspecting /\ (~CLAIM \/ i = epoch)
  /\ ~multi \/ handle = "sealed"
  /\ decidedBy' = i /\ inspecting' = inspecting \ {i}
  /\ phase' = CASE result = "hold" -> "held"
                [] result = "publish" -> "saved"
                [] OTHER -> "aborted"
  /\ reserved' = IF result = "hold" THEN reserved ELSE 0
  /\ used' = IF result = "publish" THEN used + 1 ELSE used
  /\ event' = IF result = "publish" THEN receipt ELSE event
  /\ releaseDue' = (multi /\ result = "refuse")
  /\ UNCHANGED <<multi, handle, writes, epoch>>

Next ==
  \/ Reserve \/ Withdraw \/ ReleaseHandle \/ StartPut \/ Confirm
  \/ Inspect \/ Seal \/ Cancel
  \/ \E i \in Attempts : Land(i) \/ \E r \in Outcomes : Decide(i, r)

Spec == Init /\ [][Next]_vars

StagingWins == (multi /\ phase = "open") => (handle = "live" /\ ~releaseDue)
OwnerDecides == decidedBy = 0 \/ decidedBy = epoch
LedgerBalanced ==
  /\ reserved = IF phase \in {"open", "checking", "held"} THEN 1 ELSE 0
  /\ used = IF phase = "saved" THEN 1 ELSE 0
  /\ (event # 0) = (phase = "saved")
PublishedMatchesReceipt ==
  IF phase = "saved" THEN
    /\ writer # 0 /\ decidedBy # 0 /\ event = writer /\ event = receipt
    /\ (~multi \/ handle = "sealed")
    /\ object[Slot(writer)] = receipt
  ELSE TRUE

(* Witnesses used as intentionally false invariants by the runner. *)
NeverRecovered == ~(multi /\ phase = "saved" /\ epoch = 2 /\ 1 \in inspecting)
NeverRetried == ~(~multi /\ phase = "saved" /\ writer = 2 /\ 1 \in inFlight)
NeverReleased == ~(phase = "withdrawn" /\ handle = "released")
NeverResumed == ~(phase = "saved" /\ epoch = 2 /\ inspecting = {})
NeverRefused == ~(phase = "aborted" /\ decidedBy # 0)

=============================================================================
