# Create a project

[Architecture](README.md) · [Use the kit](kit.md) · [Build an application](quickstart.md)

Start a private TypeScript project in a new directory. You need Node 22.24 or Node 24, npm and a trusted, extracted kit. You can choose your own app id and keep the generated project in a separate repository. The creator runs before either example is installed.

## Choose the first tool

| If your product needs… | Choose | What the test does |
|---|---|---|
| A status lookup on existing data | `--template read` | A person reads one job. An agent needs separate admission. [Connect the source](first-read.md). |
| A record that the app can change | `--template notes`, the default | A person and agent use the app. A repeated save leaves one receipt and one notification. [Adapt the contract](quickstart.md). |

Start in the kit root. Check the archive against a trusted distribution record before you run code from it. The local inventory detects damage. Anyone able to replace the entire archive could also replace its inventory. Use a fresh destination and stop on any error.

```sh
node verify.mjs
node create.mjs ../reports --template read --origin https://reports.example.org
cd ../reports
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

Look for `A person and an enrolled agent read job demo at version 2.` These are synthetic identities. Review `src/contract.ts` and `src/server.ts` before wiring a product. Keep the example issuer and grants in tests. No workspace, model, registry account or enrollment is needed for this run.

Keep `vendor/`, `package.json` and `package-lock.json` with your sources. The vendor directory contains the three Admetos packages, jose, Zod and TypeScript with licence information. Move this folder with your app to repeat `npm ci` from an empty cache. Exclude `node_modules/`, `dist/`, `.admetos/` and credentials. Before distributing any copy, review its licences and the organization's software policy.

## Review the files before creating them

Here the folder and the id differ. The id must have 2 to 40 lowercase letters, digits and hyphens. Begin with a letter and end with a letter or digit. Platform service ids are reserved. A missing id uses the directory name. An omitted origin uses `https://<id>.example.com`. For a real deployment use an HTTPS origin you control, with no credentials, path, query or fragment.

```sh
node create.mjs "../Team log" --id team-log --dry-run --json
```

Inspect the identity, template, names, sizes and digests. A dry run does not write, install dependencies, check an id's availability with Accounts or reserve the directory. To require your review, run the same command replacing `--dry-run` with `--expect` and the complete `sha256:…` value from the reviewed response. Treat a change as a new decision. Omitting `--json` gives readable output.

The plan binds the files. It does not bind an absolute path, reserve an app id, authenticate a publisher or grant execution. A second authorized directory can use the same plan if its files match. Your host must decide where the project belongs and which commands, if any, may run. Prefer a private parent with no competing modifications. Creation exclusively claims a new directory and each file. A disk failure can leave a partial project.

## For an agent host

Run Node with an argument array in a host-chosen working directory. Never interpolate a model response into a shell. Capture stdout, stderr and exit status separately. The [local JSON Schema](project.v1.schema.json) describes version 1. Use a separate policy for creating files, installing packages and executing project tests.

1. Supply `--json --dry-run`. Require exit 0, one JSON object with `projectVersion: 1` and `kind: "planned"`, the requested `appId`, `origin` and `template`, and your expected `sdkVersion` and `mode`. Review the actual release and template. A list of hashes cannot tell you what the code does.
2. Require nonrepeating relative paths in ascending order. Check any expected file or size limits. Save the requested parameters, trusted release reference, host destination and proposed `digest` together.
3. After approval, retain `--json`, replace `--dry-run` with `--expect` and the reviewed digest, then require exit 0 and `kind: "created"`. Compare every other field with the plan. When a process is interrupted or emits no valid response, inspect the filesystem before deciding what to do next.
4. Compare the files on disk with `files`. Hash raw bytes with SHA-256 and compare lowercase hex and byte length. The overall digest is `sha256:` followed by the lowercase SHA-256 hex of the UTF-8 JSON array shown below. Use compact JSON, no newline, and the listed order. All version 1 paths are ASCII. Each pair contains a path and its 64-character lowercase hex digest.

```text
["admetos.project.v1",[".gitignore","…"],["README.md","…"],…]
```

`next` contains suggested argument arrays. A trusted host can choose to run the approved install and `npm test` in the new directory. The creator never runs either command. Even with `--ignore-scripts` on install, a test runs project code. Keep real credentials out of this environment.

## When it stops

With `--json`, help and version requests return `kind: "info"`. A handled failure exits 1 with `kind: "error"`, a stable `code` and a short `message`. Branch on the code. Never assume success after a missing frame.

| Code | Recovery |
|---|---|
| `arguments`, `invalid_id`, `invalid_template`, `invalid_origin` | Fix the selection and review again. |
| `parent`, `exists` | Check the authorized parent and choose a fresh destination. Even an empty directory is left alone. |
| `unavailable` | Obtain the missing release files or choose a different supported mode. |
| `integrity` | Stop. Obtain a complete kit from a trusted source. |
| `changed` | Reconcile the old and new plan, then seek a new decision. |
| `incomplete` | Inspect the partial directory. Preserve unfamiliar files. Use a fresh destination after resolving the write failure. |

## Share packages instead

The installed `admetos-create` CLI also supports the review protocol. From the installed `field-notes/` sample you can use the same archives without copying them to each project.

```sh
npx --no-install admetos-create ../team-log --packs ../packs
cd ../team-log
npm install --offline --ignore-scripts --no-audit --no-fund
npm test
```

| Creator and options | `mode` | What you must retain |
|---|---|---|
| Kit `node create.mjs` or installed CLI with `--packs <kit-packs> --portable` | `portable` | The generated files, including six archives, licences and a lock. |
| Installed CLI with `--packs <kit-packs>` | `offline` | The relative kit path, including the three external dependencies. |
| Installed CLI with `--packs <three-admetos-archives>` | `local` | The relative Admetos tarballs and a source of registry dependencies. |
| Installed CLI without `--packs` | `registry` | An approved registry that has these matching packages. Public resolution is unproven. |

Only the portable plan covers the actual package archives and the generated lock. For every other mode, review the referenced dependencies and retain the resulting lock separately. Changing modes requires a new project or an explicit reviewed package and lock update. Never run a generator over product code.

See the [move and concurrency results](verification.md) and the [release history](versions.md). Continue with [the first read](first-read.md) or [an app with records](quickstart.md).
