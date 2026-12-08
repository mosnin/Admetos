---------------------------- MODULE MemberLifecycle ----------------------------
(***************************************************************************)
(* Accounts' lifecycle events about one person in one org, consumed by a   *)
(* product that mirrors the org (Operate: convex/admetosInbound.ts and     *)
(* users.ensureCurrent -> _admetos.ts syncAdmetosOrg), ADR 0020 and the    *)
(* ACCOUNTS_EVENT_TYPES contract.                                          *)
(*                                                                         *)
(* Two ways change reaches the product:                                    *)
(*  - events, delivered at least once and in any order: member.role_changed,*)
(*    member.removed, person.erased (which arrives after member.removed,   *)
(*    or ends access itself if member.removed has not arrived);            *)
(*  - sign-in: every ensureCurrent mirrors the role in the ID token's org  *)
(*    claim, and an ID token stays usable until it expires.                *)
(*                                                                         *)
(* GUARDED: TRUE stamps every event and token with the Accounts version it *)
(* reflects and applies one only if it is no older than what the product   *)
(* already applied (a per-membership watermark that outlives the row).     *)
(* FALSE is the code today: last applied wins. MemberLifecycle_today.cfg   *)
(* is expected to fail; see README.md.                                     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS MaxVer, GUARDED

Roles == {"member", "admin"}
None  == "none"
Kinds == {"role_changed", "removed", "erased"}
Event == [v : 1..MaxVer, kind : Kinds, role : Roles \cup {None}]
Token == [v : 0..MaxVer, role : Roles]

VARIABLES
  ver,        \* Accounts' version of this person's membership
  truth,      \* truth[v]: the role Accounts held at version v (None: not a member)
  erased,     \* the person deleted their account
  published,  \* lifecycle events Accounts published
  tokens,     \* ID tokens minted and not yet expired
  delivered,  \* events that reached the product (at least once; any order)
  opRole,     \* the product's mirrored membership
  opErased,   \* the product erased its copy (erasedAt)
  mark,       \* GUARDED: the newest version the product applied
  applied,    \* the newest version of anything the product applied (both modes)
  readded     \* the person was invited back at some point (the product learns only from a token)

vars == <<ver, truth, erased, published, tokens, delivered, opRole, opErased, mark, applied, readded>>

TypeOK ==
  /\ ver \in 0..MaxVer
  /\ truth \in [0..MaxVer -> Roles \cup {None}]
  /\ erased \in BOOLEAN
  /\ published \subseteq Event
  /\ tokens \subseteq Token
  /\ delivered \subseteq published
  /\ opRole \in Roles \cup {None}
  /\ opErased \in BOOLEAN
  /\ mark \in 0..MaxVer
  /\ applied \in 0..MaxVer
  /\ readded \in BOOLEAN

Init ==
  /\ ver = 0
  /\ truth = [v \in 0..MaxVer |-> IF v = 0 THEN "admin" ELSE None]
  /\ erased = FALSE
  /\ published = {}
  /\ tokens = {[v |-> 0, role |-> "admin"]}
  /\ delivered = {}
  /\ opRole = "admin"
  /\ opErased = FALSE
  /\ mark = 0
  /\ applied = 0
  /\ readded = FALSE

Max(a, b) == IF a >= b THEN a ELSE b

(* ---- Accounts ---- *)
Change(role, kind) ==
  /\ ver < MaxVer
  /\ ~erased
  /\ ver' = ver + 1
  /\ truth' = [truth EXCEPT ![ver + 1] = role]
  /\ published' = IF kind = "added" THEN published ELSE published \cup {[v |-> ver + 1, kind |-> kind, role |-> role]}
  /\ readded' = (readded \/ kind = "added")
  /\ UNCHANGED <<erased, tokens, delivered, opRole, opErased, mark, applied>>

SetRole(r) == truth[ver] \in Roles /\ truth[ver] # r /\ Change(r, "role_changed")
Remove     == truth[ver] \in Roles /\ Change(None, "removed")
(* Invited back: no event the product consumes; it learns from the person's next token. *)
ReAdd      == truth[ver] = None /\ Change("member", "added")

Erase ==
  /\ ver < MaxVer
  /\ ~erased
  /\ truth[ver] = None   \* person.erased follows member.removed (ADR 0020)
  /\ erased' = TRUE
  /\ ver' = ver + 1
  /\ truth' = [truth EXCEPT ![ver + 1] = None]
  /\ published' = published \cup {[v |-> ver + 1, kind |-> "erased", role |-> None]}
  /\ tokens' = {}
  /\ UNCHANGED <<delivered, opRole, opErased, mark, applied, readded>>

(* The person signs in and gets an ID token carrying the org claim as it stands. *)
Mint ==
  /\ ~erased
  /\ truth[ver] \in Roles
  /\ tokens' = tokens \cup {[v |-> ver, role |-> truth[ver]]}
  /\ UNCHANGED <<ver, truth, erased, published, delivered, opRole, opErased, mark, applied, readded>>

Expire(t) ==
  /\ t \in tokens
  /\ tokens' = tokens \ {t}
  /\ UNCHANGED <<ver, truth, erased, published, delivered, opRole, opErased, mark, applied, readded>>

(* ---- the product ---- *)
Fresh(v) == ~GUARDED \/ v >= mark

(* ensureCurrent with an unexpired token: refused once erased; else mirror the token's role. *)
SignIn(t) ==
  /\ t \in tokens
  /\ ~opErased
  /\ Fresh(t.v)
  /\ opRole' = t.role
  /\ mark' = IF GUARDED THEN Max(mark, t.v) ELSE mark
  /\ applied' = Max(applied, t.v)
  /\ UNCHANGED <<ver, truth, erased, published, tokens, delivered, opErased, readded>>

Deliver(e) ==
  /\ e \in published
  /\ delivered' = delivered \cup {e}
  /\ CASE e.kind = "erased" ->
            /\ opRole' = None /\ opErased' = TRUE
            /\ mark' = IF GUARDED THEN Max(mark, e.v) ELSE mark
            /\ applied' = Max(applied, e.v)
       [] e.kind = "removed" /\ Fresh(e.v) ->
            /\ opRole' = None
            /\ mark' = IF GUARDED THEN Max(mark, e.v) ELSE mark
            /\ applied' = Max(applied, e.v)
            /\ UNCHANGED opErased
       [] e.kind = "role_changed" /\ Fresh(e.v) ->
            \* Never adds anyone: only a membership the product holds changes role.
            /\ opRole' = IF opRole = None THEN None ELSE e.role
            /\ mark' = IF GUARDED THEN Max(mark, e.v) ELSE mark
            \* A role change for a membership the product does not hold changes nothing it shows.
            /\ applied' = IF opRole = None THEN applied ELSE Max(applied, e.v)
            /\ UNCHANGED opErased
       [] OTHER -> UNCHANGED <<opRole, opErased, mark, applied>>
  /\ UNCHANGED <<ver, truth, erased, published, tokens, readded>>

Next ==
  \/ \E r \in Roles : SetRole(r)
  \/ Remove \/ ReAdd \/ Erase \/ Mint
  \/ \E t \in tokens : Expire(t) \/ SignIn(t)
  \/ \E e \in published : Deliver(e)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* An erased person never holds a membership again. *)
ErasedStaysOut == opErased => opRole = None

(* Never behind what it already applied: the mirrored role is what Accounts held at some
   version no older than the newest event or token the product applied. A stale token or a
   late role change after a removal or demotion breaks this. *)
NoRegression == \E v \in applied..ver : opRole = truth[v]

(* Converges: once every event arrived and every token expired, the product holds the truth.
   (After an invitation back the product learns only from the person's next sign-in, by design.) *)
Converges ==
  (delivered = published /\ tokens = {} /\ ~readded) => (opRole = truth[ver] /\ (erased => opErased))

Safety == ErasedStaysOut

(* Reachability: TLC must find each of these false (run.sh). *)
NeverErased          == ~opErased
ErasureNeverFirst    == ~(opErased /\ \E e \in published : e.kind = "removed" /\ e \notin delivered)
NeverReaddedBySignIn == ~(readded /\ opRole # None /\ \E e \in delivered : e.kind = "removed")
Exact  == NoRegression /\ Converges
=============================================================================
