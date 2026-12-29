# Compare evidence across Admetos apps

A workflow is a reviewed set of independent reads for **one caller in one workspace**. It describes the question, what to check, and what evidence would support an answer. It contains no record IDs or tool arguments. The host and user decide what data to open.

## Choose the question

| Workflow | Compare | Eligible at release | How to prepare permission |
| --- | --- | --- | --- |
| `evidence-review` | Candor evidence register and a Drive search | Member, admin, owner or agent | Exact read list. The Candor scope also covers actions. |
| `file-discussion` | Drive file details and its Collab discussion | Member, admin, owner or agent | Exact read list |
| `project-status` | Linear issues through Connections and Collab threads | Member, admin, owner or agent with an active link | Exact read list. Review the live provider input, disclosure and cost separately. |
| `agent-inbox` | Messaging preview and Collab notifications | Registered agent only | Exact read list for the agent. Keep unread status. |
| `payment-review` | One Cards payment alongside Billing wallet totals and workspace budgets | Admin or owner | Manual review of the three tool names. The Cards scope can spend. |
| `research-handoff` | An existing Research task and a proposed Drive destination | Member, admin, owner or agent | Manual review of the two tool names. The Research scope can spend. |

The table describes eligibility. Check the actual grants for the same connection every time. Team rules, the client profile, unavailable apps, account links, record ACLs, policy, money and time limits can all prevent completion. An agent cannot use the owner's privileges. A person cannot become a registered agent by selecting a workflow.

### Prepare a list offline

Open **Product tools → Prepare a read list** in the [offline console](../../integrations/mcp/README.md). Select the actual caller. Expand **Compare across apps** and choose the task. Verify each name, required scope and special condition.

- **Use as read list** creates a draft only if every step fits the selected caller, every read is portable and the caller has no existing draft. Clearing a draft is a separate choice. The list remains editable. Recheck the names after editing.
- **Check live availability** shows the exact `admetos_search` arguments and workflow review ID. Copy the arguments to an approved connection. The page itself makes no network requests.
- In Accounts, [preview a read list](mcp-permissions.md#prepare-a-read-list) against the installed declarations. For a person using a key, an alternative is [a fixed read key](mcp-permissions.md#create-a-fixed-read-key). That selection cannot expand. Review every effect sharing the scopes. Existing wider permissions on other connections remain independent.
- For a manual workflow, keep spending boxes clear until a person has reviewed the scope, selected the exact reads and confirmed that the client is suitable. The console never exports the remaining subset as the full task. If payment authority would be inappropriate on the connection, stop.

### Plan an answer

A user might ask, “Do we have current evidence for this review? Compare the active register with the agreed Drive search. Flag uncertain matches and keep the files private.”

1. A host with prompts can choose `admetos-crosscheck` to plan only. Load the approved [workflow skill](../../integrations/mcp/skills/admetos-workflows/SKILL.md) from one source. Check the workspace, caller, disclosure audience, data limits and purpose. Pick `evidence-review`.
2. Inspect the gateway schema. If supported, call `admetos_search` with the following exact argument object.

```json
{"reads":["candor_evidence_list","drive_search_files"]}
```

3. Check [every result](mcp-gateway.md#check-exact-product-reads). The issuer rechecks the directory, membership and permission limits on every request. Static metadata can be cached within the configured short TTL. The gateway rechecks [provider visibility](mcp-gateway.md#limit-a-product-listing-to-selected-reads) on exact checks. The product can still reuse provider input descriptions. Listing a name cannot prove the record exists or the call will succeed. On an older host, inspect each name individually with `admetos_describe`. If a step is missing or its meaning has changed, stop.
4. For an authorized request to read, agree on the register filter and an independent Drive query first. Prefer a [version 2 check](mcp-gateway.md#condition-a-read-on-an-earlier-check) with `includeReadGuards: true`. This is the default in the offline workflow builder. Use `admetos_read` for each step with those inputs and that name's private `ifReadMatches` beside `name`. Stop if any condition fails. Do not derive one app's query from another's results. Keep paging cursors within the original query and limit the pages. An exact match on names alone cannot establish file identity.
5. Tell the user which evidence is current, what may have expired, which matches are ambiguous and which data you could not check. Include source and observation time where authorized. Preserve the original disclosure tier. Exclude links and unnecessary personal or confidential details.

For a provider request, confirm the active recipient and account, live input, maximum disclosure and approved cost before sending any query. A read can leave the workspace or use credits. The comparison cannot itself request approval, write a result, relay a message or change a grant. These are separate decisions.

## Host verification

The complete generated kit includes `http/workflows.json` with `version: 1`, the exact workspace `server` and `workflows`. Each entry has format `admetos.read-workflow/v1`. Review and pin the server and the individual workflow ID digest in trusted configuration outside the candidate. Keep a private association between that approval and the workspace. An operator can withdraw one workflow by removing that pin.

Call [`checkWorkflow`](../../packages/sdk/README.md#check-a-reviewed-workflow) to validate the entry, compare names in order and verify the current visible projections. This only checks discovery. The method sends no plan text, review digest, IDs from records or arguments to the gateway.

| Overall state | What the host knows |
| --- | --- |
| `matches` | All expected policy and schema fields match for static inputs. Review the requested data and authority. |
| `review_input` | One or more schemas are supplied by a provider. Inspect each live input on the intended account, even if it looks unchanged. |
| `blocked` | At least one name is unavailable, its schema is too large or its visible policy or static schema differs. Stop the comparison and report incomplete evidence. |

For a comparison that must be rechecked at execution use [`prepareWorkflow` and `readPrepared`](../../packages/sdk/README.md#condition-a-read-on-a-previous-check). Only an unblocked preparation returns `prepared`. The host must still complete input, account, disclosure and cost review before requesting records.

The host rejects an unapproved entry, a different server or a malformed response without trying a fallback. A changed entry omits the unexpected schema. Check compatible clients and the release review before considering a new approval. An older server without exact checks cannot satisfy the SDK method. A host can still use the manual discovery steps above for inspection. Never drop a required comparison.

When the gateway lists `admetos_read_group`, a trusted host can use [`readGroup`](../../packages/sdk/README.md#guarded-read-groups) with a complete two- or three-read preparation. Only do so when the user has reviewed all inputs, each answer can stand alone, all inputs have the same provenance and the outputs fit the size limits. Each read still uses its own policy receipt and action exchange. A failed comparison or policy check stops all dispatch. An incomplete response after dispatch requires a separate accounting of what succeeded, failed or remains uncertain. Leave missing facts out of the comparison.

## Add or update a workflow

1. Complete [product onboarding](mcp-product-guide.md), including a signed discovery fixture, a reviewed listing, a product guide and service registration. The build uses the same local fixture as [discovery practice](../../integrations/mcp/practice/README.md). Confirm the product handler enforces current record access.
2. Edit [workflows.json](../../integrations/mcp/workflows.json). Use a distinct stable slug, title, question, comparison guidance, caution and two to six distinct canonical names across at least two apps. Each step has a name and one short `use` instruction. Supply no URLs, argument templates, conditions, identity, secrets or executable code. Keep prose within the [typed format](../../packages/contracts/src/mcp-workflow.ts). Have a second person review its meaning.
3. Reproduce the signed discovery release and tool inventory before generating comparisons. From `platform` run `pnpm mcp:workflows`. It derives per-step policy, exact product scope unions, caller intersections and input ownership. It also checks every role through the real gateway in local practice mode and regenerates the shared skill. The build requires a nonempty audience and a schema that fits exact discovery.
4. Inspect the source diff, [workflow record](../../integrations/mcp/workflows.lock.json), generated guide and Worker resources. Run the [workflow checks](../testing/mcp-evidence.md#read-workflow-verification). Review the wording and behavior with the product owners. Rebuild all client packages. Distribute approved digests through the release channel.
5. Treat operator approval, deployment and actual product access as independent. During withdrawal disable the affected host pins, remove obsolete client guides and revoke relevant access in Accounts. Rerun checks against the approved release before restoring access.

Each workflow revision includes its ordered prose and steps, the release and guide review IDs for every included app, and the projection digests. A product release ID covers the manifest, registered authority, complete fixture listing and approved operator entry. A sibling outside the comparison can ship independently. An edit to another tool of an included product still requires review. See the [decision record](../adr/0154-mcp-workflows.md).

## Schedule independent groups

A reviewed group has two or three reads. For a **fixed** set of groups, choose both a limit on concurrent requests and a limit on simultaneous product reads. The scheduling calculation uses group widths only. No business data or network access is needed.

```ts
import { scheduleMcpReadGroups } from "@admetos/sdk/mcp-client";

const schedule = scheduleMcpReadGroups([3, 3, 2, 2], {
  maxParallelGroups: 2,
  maxInFlightReads: 5,
});
```

In this example two waves take one triple and one pair each. Indexes refer to the original groups. Review the resulting order before approving anything. The default is serial. An impossible limit gives `undefined`. A malformed limit throws. Treat either as a stop. A new partition needs a new review.

[The proof](../adr/0176-mcp-waves.md#proof) covers the number of waves and the two peak counts for this partition. It assumes each independent read can safely start without prior results. Latency can still increase on a slow product or at quota saturation.

## Compare schedules

In the offline toolkit, open **Product tools → Compare grouped reads** after choosing two or more eligible reads. Keep apps separate unless combining them is appropriate for the task and permitted by the user. Choose the maximum number of requests per wave and, optionally, a smaller limit on total reads in flight. See how many waves the host would need and which requests could start together. The plan picker appears only when more than one efficient choice fits.

Each change of selection restores separate apps and a serial schedule. Comparing other concurrency limits preserves any explicit read cap. No preference is saved to the read list. This page does not obtain current schemas, authorize access, build a signed credential or run the plan.

Use [the SDK examples](../../packages/sdk/README.md#compare-schedules) to calculate exact options under additional upper bounds. The counts assume every eligible request can start. Product latency, rate limits, consent changes and incomplete responses can change the actual result. Fewer waves may require additional signed requests. Check [the decision record](../adr/0178-mcp-joint.md) for examples where the preferred choice depends on all four counts.

## Review and run

Use the [private SDK preview](../../packages/sdk/README.md#review-and-run-a-read-plan) when the host can show every argument and the user wants all reads completed for the same purpose. The server runs its existing guarded group protocol. Only the trusted host can manage the preview. Keep it away from model context, logs and shared caches.

1. Read the Accounts selection with `prepareReadList` on the intended connection. Stop if incomplete.
2. Independently decide which approved arguments to use. Call `reviewReadPlan` with that original report. The default keeps products separate and sends one group at a time. A product represented by one read requires an explicit decision to mix data or a separate request outside this flow.
3. Display the complete local plan including argument values, output and sensitive areas, scopes, shared provenance and grouping order. Explain how much work could already be in progress when a stop arrives. Obtain approval for this exact plan.
4. Call `runReadPlan` once with the original object and a bounded signal. Wait for the complete run report before using any output. Preserve each receipt, state and untrusted output label. A partial, refused, interrupted or ambiguous result needs review before any further action.
5. If a new plan is needed, account for calls that already ran or might still be in progress. Confirm any new work with the user. Never replace a refused group with individual reads automatically.

[The decision record](../adr/0177-mcp-run.md) covers local consumption, cancellation ordering and limits beyond the host process.
