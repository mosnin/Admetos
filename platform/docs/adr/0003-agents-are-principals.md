# 0003 Agents are principals

Status: accepted (2026-12-07)

- An agent is a first-class principal with an id (`agt_…`), registered and verified by Govern (did:web identity, capability tokens, kill switch).
- When an agent acts, the token's `sub` is the accountable principal (the user or org that delegated) and `act.sub` is the agent (RFC 8693). Nested `act` records a delegation chain. Products log both.
- One key format for machines: `adm_<live|test>_<org|agent|app>_<random>`; only a SHA-256 hash is stored; keys are revocable and scoped like tokens.
- Products never mint their own agent identities. They may keep agent profiles, keyed by the platform agent id.
