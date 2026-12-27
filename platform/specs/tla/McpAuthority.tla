--------------------------- MODULE McpAuthority ----------------------------
EXTENDS Naturals

\* One named capability on one exact request. Subject covers the caller's
\* identity, approval of this client and every limit. Installed also includes
\* installation scopes and route approval. The pin and current registration
\* each decide eligibility for this capability. Other controls (policy,
\* receipt, request binding and product checks) can only narrow acceptance.
CONSTANTS SNAPSHOT, CHECK_PIN, CHECK_REGISTERED, CAP
Views == [subject: BOOLEAN, installed: BOOLEAN, pin: BOOLEAN, registered: BOOLEAN]
Allowed(v) == v.subject /\ v.installed /\ v.pin /\ v.registered

\* A retained compilation was built only on equal declarations. Either
\* Boolean value of cache represents both saved inputs and their meet.
\* Time until the first fixed deadline at issue is 0 (expired), 1 (soon)
\* or 3 ticks. The ordinary delegated permission lasts at most 2 ticks.
VARIABLES phase, current, initial, selected, cache, remaining, ttl, hit
vars == <<phase, current, initial, selected, cache, remaining, ttl, hit>>
Init ==
  /\ phase = "ready"
  /\ current \in Views
  /\ initial = current /\ selected = current
  /\ cache \in BOOLEAN /\ remaining \in {0, 1, 3}
  /\ ttl = 0 /\ hit = FALSE

ReadSubject ==
  /\ phase = "ready" /\ phase' = "reading"
  /\ initial' = current
  /\ UNCHANGED <<current, selected, cache, remaining, ttl, hit>>

\* A commit can narrow and widen different inputs at once. A no-op and
\* every possible new state have equal standing in the state space.
Commit ==
  /\ phase = "reading" /\ phase' = "changed"
  /\ current' \in Views
  /\ UNCHANGED <<initial, selected, cache, remaining, ttl, hit>>

ReadInstallation ==
  /\ phase = "changed" /\ phase' = "loaded"
  /\ selected' = IF SNAPSHOT THEN initial ELSE current
  /\ UNCHANGED <<initial, current, cache, remaining, ttl, hit>>

Issue ==
  /\ phase = "loaded" /\ phase' = "done"
  /\ LET reusable == (~CHECK_PIN \/ cache = selected.pin)
                      /\ (~CHECK_REGISTERED \/ cache = selected.registered)
         declarations == IF reusable THEN cache ELSE selected.pin /\ selected.registered
         ok == initial.subject /\ selected.installed /\ declarations /\ remaining > 0
     IN /\ hit' = reusable
        /\ ttl' = IF ~ok THEN 0 ELSE IF CAP /\ remaining < 2 THEN remaining ELSE 2
  /\ UNCHANGED <<initial, selected, current, cache, remaining>>

Next == ReadSubject \/ Commit \/ ReadInstallation \/ Issue
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ phase \in {"ready","reading","changed","loaded","done"}
  /\ initial \in Views /\ current \in Views /\ selected \in Views
  /\ cache \in BOOLEAN /\ hit \in BOOLEAN /\ remaining \in {0, 1, 3}
  /\ ttl \in 0..2

OneView == ttl > 0 => Allowed(initial) \/ Allowed(current)
BothDeclarations == ttl > 0 => selected.pin /\ selected.registered
Deadline == ttl <= remaining
Exact == phase = "done" => (ttl > 0) = (Allowed(initial) /\ remaining > 0)

\* Reachability controls. A later revocation cannot recall an issued grant.
NoWarmGrant == ~(phase = "done" /\ hit /\ ttl = 1)
NoColdGrant == ~(phase = "done" /\ ~hit /\ ttl = 2)
NoPendingRevocation == ~(ttl > 0 /\ ~Allowed(current))
NoExpiredRefusal == ~(phase = "done" /\ Allowed(initial) /\ remaining = 0 /\ ttl = 0)
=============================================================================
