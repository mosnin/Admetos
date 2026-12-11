-- Who asked for a held call (src/approval-notices.ts, ADR 0026, 0044): Govern's call_approval.requested
-- names the requester, its later call_approval.escalated may not, and the requester must never be asked
-- to approve their own call. One row per (workspace, call approval) from the request until the call is
-- decided or executed (an approval that is never decided expires, which is a decision). requesterId is
-- an Admetos person or agent id; an erased person's rows are deleted with them. Times are epoch milliseconds.

create table "approvalRequester" ("organizationId" text not null references "organization" ("id") on delete cascade, "approval" text not null, "requesterId" text not null, "createdAt" integer not null, primary key ("organizationId", "approval"));
