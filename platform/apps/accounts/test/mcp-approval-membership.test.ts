import { expect, it, vi } from "vitest";
import { mcpDigest } from "@admetos/contracts";
import { cheapPasswordHasher, org, setup } from "./helpers.js";

/** Capture and replay the actual issuer statement. In the extended run
 * vary eight independent directory states at every voter position, all
 * possible role thresholds and four commit conditions. */
const exhaustive = process.env.MCP_APPROVAL_MEMBERS === "1";
it("checks every selected member and consumes the approval in the same append", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { id, owner } = await org(env, "acme"), elsewhere = await org(env, "other");
  const audit = env.auth.security.audit, db = env.sqlite;
  const people = Array.from({ length: 5 }, (_, i) => "usr_approval" + i);
  for (const user of people) {
    db.prepare(`insert into user (id,name,email,emailVerified,createdAt,updatedAt) values (?,?,?,1,1,1)`)
      .run(user, user, user + "@example.org");
  }
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const records: { query: string; args: unknown[] }[] = [];
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const statement = prepare(query);
    if (query.includes('insert into "auditLog"')) vi.spyOn(statement, "all").mockImplementation((...args: unknown[]) => {
      records.push({ query, args: args.flat() });
      return [];
    });
    return statement;
  });
  const spent = "aud_apr_" + "b".repeat(64), suppressed = "aud_apr_" + "c".repeat(64);
  try {
    for (let p = 1; p <= 5; p++) for (let a = 0; a <= p; a++) {
      expect(await audit.recordApprovedChange({
        organizationId: id, userId: owner.id, actorId: owner.id, actorType: "user", action: "token.exchanged",
        target: "drive", outcome: "success", detail: { purpose: "call", tool: "create_folder" },
      }, { reference: await mcpDigest(["synthetic", p, a]), people: people.slice(0, p), expiresAt: exp, admins: a }, exp)).toBe(false);
    }
  } finally { spy.mockRestore(); }
  expect(records).toHaveLength(20);
  expect(new Set(records.map(r => r.query)).size).toBe(1);
  const sql = prepare(records[0]!.query);
  const select = prepare("select count(*) from auditLog where id=?").pluck();
  const member = prepare("insert into member (id,organizationId,userId,role,createdAt) values (?,?,?,?,1)");
  const unverify = prepare("update user set emailVerified=0 where id=?");
  db.exec(`insert into auditLog (id,at,actorType,actorId,action,outcome)
      values ('${spent}',0,'user','synthetic','token.exchanged','success');
    create temp trigger ignored before insert on auditLog when new.id='${suppressed}' begin select raise(ignore); end;`);
  const variants = records.map(({ args }) => {
    expect(String(args[0])).toMatch(/^aud_apr_[a-f0-9]{64}$/);
    expect(args.filter(x => x === exp)).toHaveLength(1);
    return [args, [spent, ...args.slice(1)], args.map(x => x === exp ? 1 : x), [suppressed, ...args.slice(1)]];
  });
  let commits = 0, cases = 0;
  const answers: number[] = [];
  const roles = ["member", "member,admin", "owner", "ad min", "admin", "", "", "admin"];
  function explore(depth: number, valid: boolean, admins: number) {
    for (let n = 0; n < roles.length; n++) {
      db.exec("savepoint choice");
      const voter = people[depth]!;
      if (n !== 5) member.run("m_" + voter, n === 6 ? elsewhere.id : id, voter, roles[n]);
      if (n === 4) unverify.run(voter);
      if (n === 7) member.run("copy_" + voter, id, voter, "owner");
      const exists = valid && n < 3, leading = admins === depth && (n === 1 || n === 2) ? admins + 1 : admins;
      const width = depth + 1;
      let mask = 0;
      for (let a = 0; a <= width; a++) {
        const inputs = variants[(width - 1) * (width + 2) / 2 + a]!;
        const expected = Number(exists && a <= leading);
        for (let mode = 3; mode >= 0; mode--) {
          const bound = inputs[mode]!, rows = sql.all(...bound);
          const ok = mode === 0 ? expected : 0;
          if (rows.length !== ok || Number(select.get(bound[0])) !== (mode === 1 ? 1 : ok)) {
            throw Error("Issuer membership gate disagrees at case " + cases);
          }
          cases++;
        }
        mask |= expected << a;
        commits += expected;
      }
      answers.push(mask);
      if (width < (exhaustive ? 5 : 3)) explore(width, exists, leading);
      db.exec("rollback to choice; release choice");
    }
  }
  explore(0, true, 0);
  expect(answers.length).toBe(exhaustive ? 37448 : 584);
  expect(select.get(spent)).toBe(1);
  expect(select.get(suppressed)).toBe(0);
  if (exhaustive) console.log("MCP_APPROVAL_MEMBERS " + JSON.stringify({ cases, commits, rosters: answers.length, digest: await mcpDigest(answers) }));
  env.sqlite.close();
}, 120_000);
