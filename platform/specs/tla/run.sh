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

check HeldReport HeldReport.cfg pass
check HeldReport HeldReport_atomic.cfg violate:ConfirmedOrPending
check HeldReport HeldReport_old_ack.cfg violate:CurrentAck
check HeldReport HeldReport_redispatch.cfg violate:SingleEffect
check HeldReport HeldReport_double.cfg violate:OnePerThreshold
reach HeldReport HeldReport.cfg NoRecovery
reach HeldReport HeldReport.cfg NoLostReply
reach HeldReport HeldReport.cfg NoStaleAck
reach HeldReport HeldReport.cfg NoContention
reach HeldReport HeldReport.cfg NoOverlap
reach HeldReport HeldReport.cfg NoAmbiguity

check JournalApproval JournalApproval.cfg pass
check JournalApproval JournalApproval_route.cfg violate:OneRoute
check JournalApproval JournalApproval_orphan.cfg violate:NoOrphan
check JournalApproval JournalApproval_stale.cfg violate:AtMostOne
check JournalApproval JournalApproval_version.cfg violate:CurrentRecord
reach JournalApproval JournalApproval.cfg NoConditionalRepair
reach JournalApproval JournalApproval.cfg NoUncertainEffect
reach JournalApproval JournalApproval.cfg NoStaleRelease
reach JournalApproval JournalApproval.cfg NoDirect
reach JournalApproval JournalApproval.cfg NoApprovedRace

check MemberLifecycle MemberLifecycle.cfg pass
check MemberLifecycle MemberLifecycle_today_safety.cfg pass
check MemberLifecycle MemberLifecycle_today.cfg violate:NoRegression
check MemberLifecycle MemberLifecycle_today_order.cfg violate:Converges
reach MemberLifecycle MemberLifecycle.cfg NeverErased
reach MemberLifecycle MemberLifecycle.cfg ErasureNeverFirst
reach MemberLifecycle MemberLifecycle.cfg NeverReaddedBySignIn

check FilesPublication FilesPublication.cfg pass
check FilesPublication FilesPublication_without_adoption.cfg violate:StagingWins
check FilesPublication FilesPublication_reused_key.cfg violate:PublishedMatchesReceipt
check FilesPublication FilesPublication_without_etags.cfg violate:PublishedMatchesReceipt
check FilesPublication FilesPublication_without_claim.cfg violate:OwnerDecides
reach FilesPublication FilesPublication.cfg NeverRecovered
reach FilesPublication FilesPublication.cfg NeverRetried
reach FilesPublication FilesPublication.cfg NeverReleased
reach FilesPublication FilesPublication.cfg NeverResumed
reach FilesPublication FilesPublication.cfg NeverRefused

check FilesReclamation FilesReclamation.cfg pass
check FilesReclamation FilesReclamation_without_delay.cfg violate:Tracked
check FilesReclamation FilesReclamation_late_decision.cfg violate:Tracked
check FilesReclamation FilesReclamation_stale_ack.cfg violate:MatchingReceipt
check FilesReclamation FilesReclamation_outside_window.cfg violate:Tracked
reach FilesReclamation FilesReclamation.cfg NeverReclaimedLate
reach FilesReclamation FilesReclamation.cfg NeverSawStaleAck
check SdkCommit SdkCommit.cfg pass
check SdkCommit SdkCommit_grant.cfg violate:LatestGrant
check SdkCommit SdkCommit_version.cfg violate:OnePerVersion
check SdkCommit SdkCommit_key.cfg violate:OnePerKey
check SdkCommit SdkCommit_routing.cfg violate:OneOwner
check SdkCommit SdkCommit_atomicity.cfg violate:AtomicEvent
reach SdkCommit SdkCommit.cfg NoRace
reach SdkCommit SdkCommit.cfg NoOldWork
reach SdkCommit SdkCommit.cfg NoReversal
reach SdkCommit SdkCommit.cfg NoLostPair

check SdkWake SdkWake.cfg pass
check SdkWake SdkWake_fair.cfg pass
check SdkWake SdkWake_post.cfg violate:Covered
check SdkWake SdkWake_active.cfg violate:Covered
check SdkWake SdkWake_stale.cfg violate:Covered
check SdkWake SdkWake_ignore.cfg violate:Covered
check SdkWake SdkWake_delay.cfg violate:Earlier
check SdkWake SdkWake_abandon.cfg violate:Covered
reach SdkWake SdkWake.cfg NoOverlap
reach SdkWake SdkWake.cfg NoMidRead
reach SdkWake SdkWake.cfg NoInterruption
reach SdkWake SdkWake.cfg NoEarlyReturn
reach SdkWake SdkWake.cfg NoLostResponse

check SdkTransfer SdkTransfer.cfg pass
check SdkTransfer SdkTransfer_fair.cfg pass
check SdkTransfer SdkTransfer_cached.cfg violate:Stable
check SdkTransfer SdkTransfer_one.cfg violate:Both
check SdkTransfer SdkTransfer_count.cfg violate:Exact
check SdkTransfer SdkTransfer_renew.cfg violate:Current
check SdkTransfer SdkTransfer_parent.cfg violate:OneWriter
check SdkTransfer SdkTransfer_early.cfg violate:OneWriter
check SdkTransfer SdkTransfer_timeout.cfg violate:Permanent
reach SdkTransfer SdkTransfer.cfg NoRepair
reach SdkTransfer SdkTransfer.cfg NoEditBeforeRenewal
reach SdkTransfer SdkTransfer.cfg NoOldReceipts
reach SdkTransfer SdkTransfer.cfg NoPartialService
reach SdkTransfer SdkTransfer.cfg NoRecoveredPair

if [ "$failures" -gt 0 ]; then
  echo "$failures TLC check(s) did not come out as expected" >&2
  exit 1
fi
echo "all TLC checks came out as expected"
