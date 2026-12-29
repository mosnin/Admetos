// This module is also consumed directly by the offline scale rehearsal.
// Project reads sort the bounded, unexpired candidates. ORDER BY +rowid
// preserves integer cursor order without preferring an organization-wide
// reverse scan to avoid sorting an empty or sparse result. History pages
// use the native rowid order and stop after the first 101 records.
export function runnerQuery(kind: 'direct' | 'agent' | 'user', exact: boolean) {
  const subject =
    kind === 'direct' ? 'subject IS NULL' : kind === 'agent' ? "substr(subject,1,6)='agent:'" : 'subject=?'
  const cursor = exact ? 'id=?' : 'rowid<?'
  return `SELECT rowid seq,id,org,project,name,permissions,issuer,subject,member,membership_version,expires FROM project_grants
    WHERE org=? AND project=? AND revoked IS NULL AND expires>? AND instr(permissions,'"read"')>0
    AND ${subject} AND ${cursor} ORDER BY +rowid DESC LIMIT 51`
}
export function grantsQuery(receivers: boolean) {
  const fields = `SELECT rowid seq,id,project,name,permissions,created,issuer,subject,expires,revoked FROM project_grants WHERE org=? AND rowid<?`
  return receivers
    ? fields +
        ` AND project=? AND revoked IS NULL AND expires>? AND instr(permissions,'"deliver"')>0 ORDER BY +rowid DESC LIMIT 101`
    : fields + ' ORDER BY rowid DESC LIMIT 101'
}
export const grantCounts = `SELECT
    count(*) FILTER (WHERE subject IS NULL AND instr(permissions,'"work"')>0) AS direct,
    count(*) FILTER (WHERE subject=? AND membership_version=? AND member=? AND issuer=? AND instr(permissions,'"work"')>0) AS user,
    count(*) FILTER (WHERE subject LIKE 'agent:%' AND instr(permissions,'"work"')>0) AS agent,
    count(*) FILTER (WHERE permissions = '["witness"]') AS witness
    FROM project_grants WHERE org=? AND project=? AND revoked IS NULL AND expires>?`

export const organizationCount =
  'SELECT COUNT(*) AS n FROM project_grants WHERE org=? AND revoked IS NULL AND expires>?'
