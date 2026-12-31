#!/usr/bin/env bash
# Model-check every spec in this directory with TLC, offline once the jar is cached.
#
#   bash specs/tla/run.sh            # all checks
#   bash specs/tla/run.sh HeldCall   # one module's checks
#
# Needs Java 11 or later. The TLA+ tools jar is pinned by version and SHA-256;
# set TLA2TOOLS to a local copy to skip the download (CI caches it). Each check
# is one of:
#   pass       TLC must finish with no error;
#   violate X  TLC must report invariant X violated: a documented counterexample
#              (the code today, see README.md) or a reachability check proving
#              the model exercises a case at all.
# TLC's search is breadth-first and exhaustive over the bounded model, so a run
# is deterministic; -workers 1 keeps the reported trace the same on every run.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="1.7.4"
SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
URL="https://github.com/tlaplus/tlaplus/releases/download/v${VERSION}/tla2tools.jar"
ONLY="${1:-}"

JAR="${TLA2TOOLS:-${XDG_CACHE_HOME:-$HOME/.cache}/tla2tools/tla2tools-${VERSION}.jar}"
if [ ! -f "$JAR" ]; then
  mkdir -p "$(dirname "$JAR")"
  curl -fsSL -o "$JAR.part" "$URL"
  mv "$JAR.part" "$JAR"
fi
echo "$SHA256  $JAR" | sha256sum -c --quiet - || { echo "tla2tools.jar does not match the pinned SHA-256" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# TLC writes trace files next to the spec: run on a copy so the source tree stays clean.
mkdir -p "$WORK/src"
cp "$HERE"/*.tla "$HERE"/*.cfg "$WORK/src/"
failures=0

# check <module> <cfg file in this directory> <pass | violate:Invariant>
check() {
  local module="$1" cfg="$2" expect="$3"
  [ -n "$ONLY" ] && [ "$ONLY" != "$module" ] && return 0
  local out="$WORK/$module.$(basename "$cfg" .cfg).log"
  local started=$SECONDS
  set +e
  (cd "$WORK/src" && java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 1 -deadlock -cleanup \
    -metadir "$WORK/meta.$module.$(basename "$cfg" .cfg)" -config "$cfg" "$module.tla") >"$out" 2>&1
  set -e
  local took=$((SECONDS - started)) states
  states="$(grep -Eo '[0-9,]+ distinct states found' "$out" | tail -1 | cut -d' ' -f1 || true)"
  if [ "$expect" = "pass" ]; then
    if grep -q "Model checking completed. No error has been found." "$out"; then
      echo "ok    $module $(basename "$cfg")  ${states:-?} states, ${took}s"
      if [ "${MCP_EVIDENCE:-}" = 1 ] && [ "$module" = McpTickets ] && [ "$cfg" = McpTickets.cfg ]; then
        printf 'MCP_TICKET_MODEL {"states":%s}\n' "${states//,/}"
      fi
      if [ "${MCP_EVIDENCE:-}" = 1 ] && [ "$module" = McpWriter ] && [ "$cfg" = McpWriter.cfg ]; then
        printf 'MCP_WRITER_MODEL {"states":%s}\n' "${states//,/}"
      fi
      if [ "${MCP_EVIDENCE:-}" = 1 ] && [ "$module" = McpRecord ] && [ "$cfg" = McpRecord.cfg ]; then
        printf 'MCP_RECORD_MODEL {"states":%s}\n' "${states//,/}"
      fi
      return 0
    fi
  else
    local inv="${expect#violate:}"
    if grep -q "Invariant $inv is violated" "$out"; then
      echo "ok    $module $(basename "$cfg")  counterexample to $inv found, ${took}s"
      return 0
    fi
  fi
  echo "FAIL  $module $(basename "$cfg")  expected $expect" >&2
  tail -40 "$out" >&2
  failures=$((failures + 1))
}

# reach <module> <base cfg> <predicate>: TLC must find a state where the predicate is false.
reach() {
  local module="$1" base="$2" pred="$3"
  local cfg="$WORK/$module.$pred.cfg"
  sed -E '/^(INVARIANT|INVARIANTS)/d' "$WORK/src/$base" >"$cfg"
  echo "INVARIANT $pred" >>"$cfg"
  check "$module" "$cfg" "violate:$pred"
}

check EventDelivery EventDelivery.cfg pass
check EventDelivery EventDelivery_window.cfg pass
check EventDelivery EventDelivery_window_strict.cfg violate:OnlyRemovalWhileUninstalled
check EventDelivery EventDelivery_window_final.cfg violate:RemovalOnlyWhileUninstalled
reach EventDelivery EventDelivery.cfg NoRemovalLands
reach EventDelivery EventDelivery.cfg NoDuplicateLands
reach EventDelivery EventDelivery.cfg NoRemovalAfterReinstall

check HeldCall HeldCall.cfg pass
check HeldCall HeldCall_today.cfg pass
check HeldCall HeldCall_today_safety.cfg pass
check HeldCall HeldCall_without_cas.cfg violate:EndedMeansNotRun
reach HeldCall HeldCall.cfg NeverRuns
reach HeldCall HeldCall.cfg NeverSettledExecuted
reach HeldCall HeldCall.cfg OutcomeNeverFirst
reach HeldCall HeldCall.cfg NeverReaped

check McpOperation McpOperation.cfg pass
check McpOperation McpOperation_without_cas.cfg violate:SingleOwner
check McpOperation McpOperation_without_live.cfg violate:CurrentAtExchange
check McpOperation McpOperation_without_binding.cfg violate:BoundApproval
reach McpOperation McpOperation.cfg NeverCompletes
reach McpOperation McpOperation.cfg NeverQuarantines
reach McpOperation McpOperation.cfg NoInflightRace

check McpObservation McpObservation.cfg pass
check McpObservation McpObservation_no_match.cfg violate:EvidenceRequired
check McpObservation McpObservation_retry_empty.cfg violate:AtMostOnce
reach McpObservation McpObservation.cfg NoLostReply
reach McpObservation McpObservation.cfg EmptyMeansNothingHappened
reach McpObservation McpObservation.cfg AtomicSnapshot

check McpAuthority McpAuthority.cfg pass
check McpAuthority McpAuthority_split.cfg violate:OneView
check McpAuthority McpAuthority_no_pin.cfg violate:BothDeclarations
check McpAuthority McpAuthority_no_registration.cfg violate:BothDeclarations
check McpAuthority McpAuthority_no_cap.cfg violate:Deadline
reach McpAuthority McpAuthority.cfg NoWarmGrant
reach McpAuthority McpAuthority.cfg NoColdGrant
reach McpAuthority McpAuthority.cfg NoPendingRevocation
reach McpAuthority McpAuthority.cfg NoExpiredRefusal

check McpTickets McpTickets.cfg pass
check McpTickets McpTickets_no_authority.cfg violate:Authorized
check McpTickets McpTickets_no_bound.cfg violate:Bound
check McpTickets McpTickets_no_fresh.cfg violate:Capacity
check McpTickets McpTickets_no_whole.cfg violate:Whole
check McpTickets McpTickets_no_once.cfg violate:SingleUse
check McpTickets McpTickets_no_link.cfg violate:FinalLink
reach McpTickets McpTickets.cfg NoRace
reach McpTickets McpTickets.cfg NeverLost
reach McpTickets McpTickets.cfg NeverUnpaid
reach McpTickets McpTickets.cfg NeverPartial
reach McpTickets McpTickets.cfg NeverRevoked

check McpWriter McpWriter.cfg pass
check McpWriter McpWriter_no_primary.cfg violate:Unique
check McpWriter McpWriter_no_local.cfg violate:Unique
check McpWriter McpWriter_no_commit.cfg violate:Committed
check McpWriter McpWriter_no_ack.cfg violate:Acknowledged
check McpWriter McpWriter_no_position.cfg violate:Committed
check McpWriter McpWriter_no_fresh.cfg violate:Current
reach McpWriter McpWriter.cfg NeverSplit
reach McpWriter McpWriter.cfg NeverLost
reach McpWriter McpWriter.cfg NeverPartial
reach McpWriter McpWriter.cfg NeverRolledBack

check McpRecord McpRecord.cfg pass
check McpRecord McpRecord_no_once.cfg violate:Unique
check McpRecord McpRecord_no_receipt.cfg violate:Acknowledged
check McpRecord McpRecord_no_source.cfg violate:Authorized
check McpRecord McpRecord_no_revision.cfg violate:Current
reach McpRecord McpRecord.cfg NeverRaced
reach McpRecord McpRecord.cfg NeverLost
reach McpRecord McpRecord.cfg NeverRestored
reach McpRecord McpRecord.cfg NeverFresh
reach McpRecord McpRecord.cfg NeverClosed

check MemberLifecycle MemberLifecycle.cfg pass
check MemberLifecycle MemberLifecycle_today_safety.cfg pass
check MemberLifecycle MemberLifecycle_today.cfg violate:NoRegression
check MemberLifecycle MemberLifecycle_today_order.cfg violate:Converges
reach MemberLifecycle MemberLifecycle.cfg NeverErased
reach MemberLifecycle MemberLifecycle.cfg ErasureNeverFirst
reach MemberLifecycle MemberLifecycle.cfg NeverReaddedBySignIn

if [ "$failures" -gt 0 ]; then
  echo "$failures TLC check(s) did not come out as expected" >&2
  exit 1
fi
echo "all TLC checks came out as expected"
