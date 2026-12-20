# Private execution trial

ENG01 and INSTALL01, December 20. Run only synthetic fixtures. This is a Linux rehearsal for an independent adopter. The worker is a resource limited subprocess, not a security sandbox. Before processing private documents require network isolation, restrictive filesystem access, dependency review and a separately authorized source reader. Never grant a model tool access in this trial.

## Reproduce

In this directory use Python 3.12 and the dependencies in requirements.txt from an approved local wheel store.

```sh
python -m venv .venv
.venv/bin/python -m pip install --no-index --find-links "$WHEELS" -r requirements.txt
.venv/bin/python -m unittest discover -v
.venv/bin/python rehearse.py
```

In platform with workspace dependencies installed, run the SDK trace checks.

```sh
pnpm exec vitest run packages/sdk/test/spans.test.ts packages/sdk/test/trace.test.ts packages/sdk/test/logs.test.ts packages/sdk/test/otlp-response.test.ts
```

## What the tests establish

1. OBS checks the SDK against an in memory collector. A partial acknowledgement must account for rejects. Unknown responses hold. Retry one explicit transient refusal within the original request deadline. Sampled traces are never payment or completion evidence.
2. A generated two page PDF and text fixtures exercise local extraction and Pydantic validation. A quote must exist on the specified page at the exact revision. A receipt proves literal support only. Do not transfer a content digest outside its permitted scope.
3. A disposable SQLite receiver checks a revision and current grant generation under a write lock. Its effect and unit charge commit together. A worker exits before saving its reply. Two replacement processes compete after revocation and renewal. An independent read checks every operation at 3, 199, 200, 201 and 400. All identities and costs are simulated.
4. Optional clients are injected. Contract doubles exercise JetStream references, Temporal start options, Valkey cache bypass, Unstructured page metadata and Pydantic AI TestModel output. Oxylabs is an offline public fixture only. No live services, model inference, vendor requests or real workflow workers are configured. Select one dispatch owner for each job. Use per installation authorization and recheck at the receiver.
5. Restore copies effects and charges into a disabled disposable receiver. Removing that workspace must leave the other usable. The direct baseline schedules 100, 300 and 1,000 arrivals over one second each, with a 90 to 10 tenant mix. Latency includes queueing from scheduled arrival through the local write. Verification follows the timed loop. These short runs cannot predict fleet capacity.

## Next acceptance

Run the same input against an independently implemented receiver and a separately administered, isolated provider. Check UI, API and MCP decisions, evidence deletion after withdrawal, interrupted installs and replacement of a provider. For a real Collector compare receiver counts under delay and failure before sizing a persistent queue. Compare optional runners only after a measured need. Preserve an unresolved business action until the original receiver settles it. Remove trial routes before reverting, reconcile any outstanding effects, then revoke trial access. The trial creates no persistent service or scheduler.
