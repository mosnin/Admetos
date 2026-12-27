# Review an existing server

Start with the product you already run. Compare its manifest and the tools one caller can see with a proposed [SDK build](first-read.md). No application code, data or traffic has to move to get a report.

**Keep the inputs and report private.** The manifest may name tools a caller cannot discover. The review reads local files, makes no requests and needs no credentials. Never put a token, real arguments or a workspace response containing product data into this workflow.

## Try a complete build

In the [developer kit](kit.md), install Field Notes, then run the following in `field-notes/`. This example knows the listing comes directly from the complete build.

```sh
npm run build
scratch=$(mktemp -d)
node --input-type=module -e '
  import { notes } from "./dist/contract.js"
  console.log(JSON.stringify({ tools: notes.catalog }))
' > "$scratch/list.json"
npx --no-install admetos-conformance --review-catalog \
  dist/admetos-app.json "$scratch/list.json" .admetos/contract.v1.json --inventory
```

Expect `get`, `receipt` and `save`, all listed and declared. The review still asks for four manual checks. Omit the third file to inventory work before writing a candidate. Supply it to compare one application id across builds. Add `--json` for a versioned report. Exit 0 means a report was produced, including reports with open questions. Exit 2 means the inputs could not be compared. Neither outcome authorizes rollout.

## Choose the right coverage

Use the product's own manifest with an MCP endpoint and a JSON file of the form `{"tools":[…]}`. Save only the tool descriptors from the local product, before any gateway prefixes. Finish pagination for **one caller at one revision**. Give the command one list with unique names, no cursor or RPC wrapper and at most 500 tools. Each file must be valid UTF-8 JSON within 16 MiB and the review limits nesting to 64 levels. The candidate must use the SDK's private contract format.

| Source | Option | Meaning of a missing name |
|---|---|---|
| One caller, even one with broad access | Default | `unobserved`. This view supplies no descriptor for the name. |
| Complete product build before filtering | `--inventory` | `unlisted`. Reconcile the build with the manifest and candidate. |

In Messaging, the list for a person was empty. An agent with read access saw one tool. Adding send access exposed two. Combining views loses who could see what. Keep a separate report for each relevant role and permission set.

## Read a partial result

To see what happens when an older build omits a result schema, put this example in `src/adoption.ts` in Field Notes. Run `npm run build` and `node dist/adoption.js`.

```ts
import { captureAppContract, reviewCatalog } from "@admetos/conformance/review";
import { notes } from "./contract.js";

const entry = notes.catalog.find(t => t.name === "get")!;
const { outputSchema, ...older } = entry;
const report = await reviewCatalog({
  manifest: notes.manifest,
  listing: { tools: [older] },
}, captureAppContract(notes));

const unseen = report.tools.filter(t => t.observation === "unobserved");
const read = report.tools.find(t => t.tool === "get")!;
const result = read.candidate;
if (unseen.length !== 2 || !read.needs.includes("outputShape") ||
    !result?.present || result.output.upgrade !== "unresolved" ||
    result.output.rollback !== "unresolved") {
  throw new Error("Expected two unseen tools and an unknown reply shape");
}
console.log(unseen.map(t => t.tool), read.needs);
```

Expect `receipt` and `save` to be unseen and `get` to need `outputShape`. The report checks the object envelope. An input or output marked for review might be absent, open or outside the SDK's supported form. Inspect nested rules with the product owner. The SDK cannot derive a valid return type from a sample reply.

## Work through the report

1. Reconcile `declared`, `observation`, `needs` and `candidate.present` by local tool name. Look for missing policy, policy arguments, independent installation scopes, descriptions, extensions, error handling and annotation differences. A missing hint differs from explicit `false`. Hints grant no access.
2. Read `candidate.declarationChanges` for registration and policy changes. Check the actual installation and any pinned digest separately. Record the source revision alongside `sourceDigest`, which covers the normalized manifest, coverage and ordered list. Record the candidate revision alongside `contractDigest`.
3. Check each direction. On upgrade the new server reads old requests, and old callers read new successful results. Rollback reverses both. `contained` means the declared producer fits the reader. `outside` means some declared value could fail. `unresolved` requires more evidence. See the [supported schema rules](versions.md). A match says nothing about returned values or side effects.
4. Complete the four manual checks below. Test old and new callers against a local fixture before directing traffic. Keep a reviewed private contract as the next baseline for `--compare`.

| Manual field | What to demonstrate |
|---|---|
| `agents` | A person and a separately enrolled agent each see and can call only their allowed tools. Check revocation. |
| `acceptsIfMatch` | A stale conditional change fails at the owner. A supported condition survives forwarding. |
| `keyArgument` | Repeating the same authorized intent recovers its own result. Reusing a key for a different intent fails. |
| `handlers` | The product checks current access at use, returns the promised success or error shape, and commits any effect with its evidence. |

For a read-only tool record why mutation checks do not apply. For a write rehearse a [lost reply](operations.md). Compare [five existing products](verification.md) to see where descriptor information typically runs out.
