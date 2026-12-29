# 0196 Let a workspace require short-lived agent read grants

29 December 2026. See [client rules](../../apps/accounts/src/mcp-clients.ts), [access checks](../../packages/contracts/src/mcp-access.ts), [administrator guide](../specs/mcp-permissions.md#choose-which-agent-runs-to-allow), [rollout](../runbooks/mcp.md#workspace-agent-rules) and [verification](../testing/mcp-evidence.md#agent-client-policy).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1017 | Give administrators four ordered choices for independent agents. | The admitted credential sets satisfy blocked ⊂ exact inputs ⊂ selected reads ⊂ general access. A service can phase in exact arguments without requiring all jobs to switch together. |
| D1018 | Preserve the existing agents switch on disk and add one optional read requirement. | Missing values retain the previous contract. Strict parsers reject unknown requirements and contradictory combinations. Upgrading readers comes first. |
| D1019 | Require an authenticated agent read grant for either restriction. | Limiting the menu of an ordinary token cannot establish which reads Govern authorized for a run. |
| D1020 | In exact mode also require a validated input commitment. | A list with mutable arguments does not establish record choice. The gateway and receiving product check the actual argument object. |
| D1021 | Apply the rule to the common grant check before projection and release. | A discovery cache or a live general token cannot override a new restriction. Previously released tickets can still complete. |
| D1022 | Withhold graph reads from every selected run. | A graph result may mix facts outside the selected tools. Ordinary agent graph eligibility still needs all higher-level permissions. |
| D1023 | Leave member OAuth, keys and first-party specialists independent. | They have different principals and enrollment checks. An administrator who wants a proof-only workspace must close each other path. |
| D1024 | Preserve the separate saved-selection requirement and higher-level controls. | A run only narrows authority. Existing pauses, expiry, input limits, installation and product policy can still deny an approved read. |
| D1025 | Show the union of possible individual reads on the administrator's connection page. | Accounts has no run token on that page. Label the view as prospective and keep that calculation outside the issuer. |
| D1026 | Compare client changes by inclusion in both directions. | Every transition between the four choices has a known direction. Simultaneous changes to other clients may give a mixed result. |
| D1027 | Count active workspace principals using the existing status index and stop at 257. | The screen gives a rollout estimate with a visible overflow state. It does not enumerate agent names or infer activity from registrations. |
| D1028 | Require a versioned control when entering, changing or leaving a read restriction. | Old binary forms cannot silently map a restricted mode to general access. They can still edit a workspace where no restriction is involved. |
| D1029 | Sign the rebuilt review for five minutes with the Accounts secret. | Bind the source bytes, destination rules, action, pin, displayed impact counts, revision, organization, actor, session and membership witness. Rotation invalidates unfinished reviews. |
| D1030 | Repeat authorization and the exclusive deadline check in the same statement that advances the revision. | A copied form, concurrent sign-out, administrator role change or replacement selection cannot complete an older review. |
| D1031 | Recheck active identity and public registration counts inside the write when the corresponding setting changes. | Two membership changes that leave the displayed counts unchanged preserve the review. An inventory of affected identities requires a separate operational check. |
| D1032 | Check the current public registration revision, workspace consent and resource again when adding an approval. | Disabling a registration during the write prevents approval. Removing a stale pin remains possible without the original registration. |
| D1033 | Add an agent read revision marker in migration 0035 and require the current receipt when the field changes. | Older writers lack the marker and cannot accidentally remove a restriction. Other edits must preserve its last value. |
| D1034 | Record the effective agent setting in the client audit and retain the ordinary policy receipt. | An ignored insert into either audit rolls back the client edit. Logs omit arguments, signatures, callbacks and user selections. |
| D1035 | Test the credential lattice independently from live save behavior. | Sixteen transitions and a finite permission matrix cover the order and grant filters. They cannot reproduce an unmodeled external product policy. |
| D1036 | Replay all three production SQL statements under combined changes. | Independent count and registration models predict which settings, approvals and removals succeed. Finite SQLite cases complement mobile and local D1 tests. |
