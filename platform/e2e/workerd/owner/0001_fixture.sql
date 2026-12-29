-- Only synthetic owner fixtures. The test applies the SDK's ledger SQL.
create table identities (
  issuer text not null, app text not null, org text not null, subject text not null, client text not null,
  workspace text not null, actor text not null, grant_id text not null, rev text not null,
  active integer not null, role text not null, membership integer,
  primary key (issuer, app, org, subject, client), unique (workspace, grant_id)
);
create table documents (
  workspace text not null, operation text not null, ref text not null, label text not null,
  primary key (workspace, operation, ref)
);
create table access (
  workspace text not null, grant_id text not null, operation text not null, ref text not null,
  primary key (workspace, grant_id, operation, ref),
  foreign key (workspace, grant_id) references identities (workspace, grant_id),
  foreign key (workspace, operation, ref) references documents (workspace, operation, ref)
);
