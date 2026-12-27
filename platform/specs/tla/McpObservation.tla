------------------------- MODULE McpObservation -----------------------------
EXTENDS Naturals

\* One submitted intent and one observer. A read of a command marker does
\* not confer authority to execute. The two reads are NOT a snapshot.
\* Model a finished writer, a reply lost before either acknowledgement,
\* or a restore/retention event that removes either or both records.
CONSTANTS COMPARE, RETRY_EMPTY
Markers == {"absent", "submitted", "complete"}
Stages == {"start", "reserved", "received", "applied", "reply", "stopped"}
VARIABLES stage, gw, db, effects, initialEffect, local, remote, matched, report
vars == <<stage, gw, db, effects, initialEffect, local, remote, matched, report>>
observation == <<local, remote, matched, report>>
writer == <<stage, gw, db, effects, initialEffect>>

Init ==
  /\ stage = "start" /\ gw = "absent" /\ db = "absent"
  /\ effects = 0 /\ initialEffect = FALSE
  /\ local = "unset" /\ remote = "unset" /\ matched = FALSE /\ report = "none"

Reserve ==
  /\ stage = "start"
  /\ stage' = "reserved" /\ gw' = "submitted"
  /\ UNCHANGED <<db, effects, initialEffect, observation>>

Receive ==
  /\ stage = "reserved"
  /\ stage' = "received" /\ db' = "submitted"
  /\ UNCHANGED <<gw, effects, initialEffect, observation>>

Apply ==
  /\ stage = "received"
  /\ stage' = "applied" /\ effects' = effects + 1 /\ initialEffect' = TRUE
  /\ UNCHANGED <<gw, db, observation>>

\* The product completed the effect. Its marker update may fail.
Respond ==
  /\ stage = "applied"
  /\ stage' = "reply" /\ db' \in {"complete","submitted"}
  /\ UNCHANGED <<gw, effects, initialEffect, observation>>

Acknowledge ==
  /\ stage = "reply"
  /\ stage' = "stopped" /\ gw' = "complete"
  /\ UNCHANGED <<db, effects, initialEffect, observation>>

\* Interrupt the writer at any step, including after product completion.
Stop ==
  /\ stage # "stopped" /\ stage' = "stopped"
  /\ UNCHANGED <<gw, db, effects, initialEffect, observation>>

\* Loss of a marker after a stop. The operator has frozen new writes.
Forget ==
  /\ stage = "stopped"
  /\ (\/ /\ gw # "absent" /\ gw' = "absent" /\ db' = db
      \/ /\ db # "absent" /\ db' = "absent" /\ gw' = gw)
  /\ UNCHANGED <<stage, effects, initialEffect, observation>>

ReadGateway ==
  /\ local = "unset"
  /\ local' = gw
  /\ UNCHANGED <<writer, remote, matched, report>>

ReadProduct ==
  /\ local # "unset" /\ remote = "unset"
  /\ remote' \in {db, "unavailable"}
  \* A mismatching digest can arrive from a different revision. An
  \* invalid operation id is treated as unavailable at the wire boundary.
  /\ matched' \in (IF local # "absent" /\ remote' \in {"submitted","complete"}
                    THEN BOOLEAN ELSE {FALSE})
  /\ UNCHANGED <<writer, local, report>>

Compare ==
  /\ remote # "unset" /\ report = "none"
  /\ LET missing == local = "absent" \/ remote = "absent"
         claim == ~missing /\ remote = "complete" /\ (matched \/ ~COMPARE)
         replay == RETRY_EMPTY /\ local = "absent" /\ remote = "absent"
     IN /\ report' = IF claim THEN "product_acknowledged" ELSE "inconclusive"
        /\ effects' = IF replay THEN effects + 1 ELSE effects
  /\ UNCHANGED <<stage, gw, db, initialEffect, local, remote, matched>>

Next == Reserve \/ Receive \/ Apply \/ Respond \/ Acknowledge \/ Stop \/ Forget
        \/ ReadGateway \/ ReadProduct \/ Compare
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stage \in Stages /\ gw \in Markers /\ db \in Markers
  /\ local \in Markers \cup {"unset"}
  /\ remote \in Markers \cup {"unset","unavailable"}
  /\ matched \in BOOLEAN /\ initialEffect \in BOOLEAN /\ effects \in 0..2
  /\ report \in {"none","product_acknowledged","inconclusive"}

\* These invariants concern the uninterrupted domain effect in this
\* model. Neither a marker nor this model establishes provider delivery.
ReadOnly == effects = IF initialEffect THEN 1 ELSE 0
AtMostOnce == effects <= 1
EvidenceRequired ==
  report = "product_acknowledged" =>
    /\ matched /\ initialEffect /\ local # "absent" /\ remote = "complete"

\* Each reachability probe must fail, ensuring the interleaving exists.
NoLostReply ==
  ~(stage = "stopped" /\ gw = "submitted" /\ db = "complete" /\
    local = gw /\ remote = db /\ report = "product_acknowledged")
EmptyMeansNothingHappened ==
  (local = "absent" /\ remote = "absent" /\ report = "inconclusive" /\
   gw = "absent" /\ db = "absent" /\ stage = "stopped") => ~initialEffect
AtomicSnapshot ==
  ~(local = "absent" /\ remote = "complete" /\ gw = "complete" /\
    report = "inconclusive")
=============================================================================
