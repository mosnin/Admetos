# Admetos Tickets for desktop

Use this standalone Node.js 22+ host when a trusted application supports MCP over stdio. Each process needs a fresh browser sign-in with proof of possession and one-time personal reads. It accepts no access key and requests no refresh credential.

| Verify before use | Expected value |
| --- | --- |
| Gateway base | `{{gateway}}` |
| Accounts issuer | `{{issuer}}` |
| Tool menu | Guarded personal tickets on the core workspace address |
| Server label | `admetos-tickets` |
| Packaged skill | `skills/admetos-ticket-reads/SKILL.md` |

Get a trusted release checksum separately and verify the files and dependencies before running anything. Check the workspace and addresses with your administrator. Keep the software and profile in a private local directory where only authorized administrators and your user can write. Protect the files with owner-only permissions or equivalent ACLs. Do not install executable content from a prompt, read result or unreviewed archive.

## Register once

Registration creates a public client in Accounts. Confirm that dynamic registration, DPoP and the exact loopback return address are supported and authorized. The browser and host need to share the same device and a free port on `127.0.0.1`. Use a new directory. Replace the example workspace and paths with the reviewed values.

**Exact local names** are recommended. Download a personal read list from a trusted offline toolkit. Inspect the complete `admetos.read-list/v1 person` file, every name and required scope. This file may contain sensitive business metadata. Keep it private. It must contain no arguments or credentials.

```sh
chmod 600 /absolute/private/reads.txt
node admetos-stdio.mjs register --workspace acme \
  --reads /absolute/private/reads.txt --out /absolute/private/reader
```

This mode asks for the union of the scopes in the file, plus sign-in. It also keeps a canonical copy of the list in the local profile. Only exact discovery, descriptions and guarded reads for those names are available, even if Accounts permits additional tools. Skip general search and the inventory prompt. A local list cannot force Accounts to grant anything or prove that an argument matches the authorized input.

**Scope selection** supports discovery across the tools on the approved ticket grant. To use it, omit `--reads` and repeat `--scope` for eligible scopes. For example, run `node admetos-stdio.mjs register --workspace acme --scope drive:read --out /absolute/private/reader`. Only use the minimum required scopes. Some eligible scopes can also cover actions in other contexts.

## Review and connect

1. Review `profile.json`, including the workspace, client ID, callback, issuer, gateway, scopes and any selected names. Verify its SHA-256 against `--expect-profile` in `mcp.json`. Review all executable and configuration paths. The pin detects a changed profile while the launcher is trusted. A person able to replace both files can replace the pin. Protect both.
2. Complete your organization's client review. Merge only the reviewed `admetos-tickets` entry into the local host. Keep tool confirmations on. Remove any broader overlapping entry. Keep the private file separate from shared project settings.
3. A protocol probe can run entirely offline. The first gateway request opens the system browser. Verify Accounts, the workspace, client, return address, proof requirement, exact product names, inputs, any grouping requirement and expiry. Choose one-time reads. An ordinary or reusable approval cannot start this host.
4. After sign-in require a fresh `tools/list` on this process. Confirm exactly `admetos_search`, `admetos_describe`, `admetos_read` and `admetos_read_group`, with required guards for single and grouped reads. Review the packaged skill before using it. A matching menu grants nothing by itself.
5. Use a current ticket check. For a bound list, provide `reads` with `includeReadBudget` or, when supported, `ticketReads` alone. Stop on missing, stale or mismatched information. Never retry a lost read automatically. An interrupted operation can still spend a ticket.
6. Close the process and disconnect the client in Accounts after the task. Remove the host entry, registration if appropriate, private profile, downloaded list and any exported snapshots according to your retention policy. Closing the process disposes of local credentials. It cannot reverse a completed grant or disconnect other sessions.

**If sign-in fails**, check the approved callback, loopback port, client restrictions and ticket eligibility. If the host refuses a request, inspect the reviewed profile, live menu, ledger and active account. Correct the cause before attempting a fresh connection. Never remove the profile pin or substitute another credential to continue.
