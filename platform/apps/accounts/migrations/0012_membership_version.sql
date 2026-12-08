-- membershipVersion: the version of one person's membership in one workspace (MembershipVersion in
-- @admetos/contracts). Every change to the membership moves it forward: added, role changed, removed,
-- erased (src/security.ts bumpMembershipVersion). The row is never deleted, also not with the member
-- row or the person, so a version is never reused and a product can refuse a change older than one
-- it applied: a late role change, or an ID token minted before a removal. Ids only.

create table "membershipVersion" ("organizationId" text not null, "userId" text not null, "version" integer not null check ("version" >= 1), primary key ("organizationId", "userId"));
