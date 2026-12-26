# Application SDK experiments · v1

Protocol recorded 2026-12-26 before the runs. Base tree `7b600ce`.
The unit of scale is an independently addressable record in a workspace.
The unit of correctness is an authorized operation at its owner. Both matter.

## Reject a candidate on any of these observations

1. Any change in a record's durable home, exact key or owner receipt across a split, merge, retry or principal change. A change in the load group is expected only within the affected prefix.
2. A repeated command mutates a second time, an operation key with changed intent replays success, or a superseded grant commits. Check two racing writes and a withdrawal followed by a grant of the same scope. Preserve the failing history of a control without the revision check.
3. Dispatch resumes on a deadline, ambiguous answer, missing permission, or policy receipt alone. Count sends at the receiver. Distinguish a refusal before send, a pending request, an uncertain outcome, and a confirmed record mutation.
4. One tenant takes all available slots despite an explicit smaller tenant cap, or finished requests leave live entries. Compare with a global cap alone. A saturated group may still reject a second tenant. Check this separately.
5. A grant, token, argument payload or tool result appears in the structured operational metrics emitted by the new code.

## Routing study

Stream deterministic IDs from a five-member team through 1,000, 1,000,000 and
1,000,000,000 synthetic users, each represented by a distinct URN in one large
organization. Also compare dispersed organizations and repeated writes to
one hot record. Check generated counts and stable assignments. Bucket widths
are fixed before observation. Use the actual compiled SDK in the loop and
report counts including empty buckets, the maximum, and any movement.
Run a short version in ordinary development. Keep the long run reproducible.

Compare one group, fixed high-bit grouping, a single split and its inverse,
whole-workspace placement and changing a modulo divisor. Compare a fixed
histogram with a partitioned reduction. The maximum bucket must be below
twice the mean for the large uniform populations with mean at least 1,000.
This deliberately generous regression bound catches broken grouping. It says
nothing about real skew. No spreading one ordered hot record across owners
to improve the result. Retain an overloaded example. Record elapsed time
and memory as observations of the test host only. No network or provider
throughput inference from hashing. Separate the number of potential users,
simultaneous requests, writes, storage, fan-out and the spread of demand.

## Controls and compatibility

- Verify independent implementations agree on routing vectors. Include a
  collision and prove isolation with exact reads, writes and receipts.
- Enumerate a bounded change model including rollback, concurrent proposals
  and lost acknowledgements. Include reachable controls that fail when the
  intended guard is removed.
- Exercise registration, installation, discovery, token exchange, agent use,
  input validation and an effect in process with the platform services. Test
  an unlisted or disallowed call independently from the happy path.
- Install all three tarballs together outside the workspace. Compile a
  consumer and run its commands offline after dependency installation.
- Record negative results, the tested revision, workload, commands, what is
  still unmeasured and the next reason to revise the design with the report.
