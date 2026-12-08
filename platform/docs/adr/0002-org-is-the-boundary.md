# 0002 The organization is the boundary

Status: accepted (2026-12-07)

- Every access token is scoped to exactly one org (`org` claim: id, slug, name, role). A user in three orgs holds three tokens, never one token for three.
- Every product filters every read and write by the token's org id. Data crossing orgs requires a consent grant id carried on the request or event (`consentid`).
- Roles are `owner | admin | member` at the platform layer. Products map them to their own permissions; they never widen them.
- The org model comes from Company Humans (organizations, members, product instances, entitlements); Accounts owns it, products read it from the token and from `org:read`.
