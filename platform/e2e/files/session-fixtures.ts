// Private, local-only RPC for an empty D1 database in the Files browser
// test. No route, public listener, production binding or persistent state.
import { WorkerEntrypoint } from "cloudflare:workers";
import { D1Dialect } from "kysely-d1";
import { createAuth } from "../../apps/accounts/src/auth";
import { registerAppFromManifest } from "../../apps/accounts/src/clients";
import { install, uninstall } from "../../apps/accounts/src/installations";
import { appToken } from "@admetos/sdk/auth";
import { filesClient, FilesError } from "@admetos/sdk/files";
import { DRIVE_AUDIENCE } from "@admetos/contracts";
import editor from "./test-editor.json";
import product from "../../apps/candor/admetos-app.json";
import web from "../../apps/web/admetos-app.json";

interface TestEnv {
  DB: D1Database;
  ACCOUNTS: Fetcher;
  DRIVE: Fetcher;
  TEST_ONLY: string;
  ISSUER: string;
  BETTER_AUTH_SECRET: string;
}
export default class Fixtures extends WorkerEntrypoint<TestEnv> {
  #auth() {
    if (this.env.TEST_ONLY !== "local-files-browser") throw Error("Local fixture only");
    return localAuth(this.env);
  }
  async createPeople(withEditor = false, review = false) {
    if (this.env.TEST_ONLY !== "local-files-browser" || (await this.env.DB.prepare('SELECT id FROM "user" LIMIT 1').first()))
      throw Error("Expected an empty local test database");
    const { auth, env } = this.#auth();
    const person = async (name: string) => {
      const email = name.toLowerCase() + "@example.test";
      const password = crypto.randomUUID();
      const { headers, response } = await auth.api.signUpEmail({ body: { email, name, password }, returnHeaders: true });
      await this.env.DB.prepare('UPDATE "user" SET "emailVerified"=1 WHERE id=?').bind(response.user.id).run();
      return {
        password,
        user: { email, id: response.user.id, name },
        headers: new Headers({
          cookie: headers
            .getSetCookie()
            .map((v) => v.split(";")[0])
            .join("; "),
        }),
      };
    };
    const operator = await person("Operator");
    env.OPERATOR_USER_IDS = operator.user.id;
    // The interactive sample has its own registered callbacks. No real web
    // origin can ever receive these local sessions, even on logout.
    if (review !== (this.env.ISSUER === "https://accounts.admetos.test")) throw Error("Unexpected test issuer");
    const local = "https://app.admetos.test";
    const manifest = review
      ? {
          ...web,
          homepage: local,
          auth: {
            ...web.auth,
            redirectUris: [local + "/auth/callback"],
            postLogoutRedirectUris: [local],
            backchannelLogoutUri: local + "/auth/backchannel-logout",
          },
        }
      : web;
    const { clientId, clientSecret } = await registerAppFromManifest(auth, manifest, { headers: operator.headers });
    const app = await registerAppFromManifest(auth, product, { headers: operator.headers });
    const tool = withEditor ? await registerAppFromManifest(auth, editor, { headers: operator.headers }) : undefined;
    const owner = await person("Amelia"),
      member = await person("Casey");
    const studio = await auth.api.createOrganization({
      headers: owner.headers,
      body: { name: review ? "Field Studio · Local test" : "Field Studio", slug: "field-studio" },
    });
    const archive = await auth.api.createOrganization({ headers: owner.headers, body: { name: "Print Archive", slug: "print-archive" } });
    if (!studio || !archive || !clientSecret || !app.clientSecret) throw Error("Could not set up the local account");
    await auth.api.addMember({ body: { organizationId: studio.id, userId: member.user.id, role: "member" } });
    return {
      clientId,
      clientSecret,
      ...(tool?.clientSecret ? { editor: { id: tool.clientId, secret: tool.clientSecret } } : {}),
      credentials: { id: app.clientId, secret: app.clientSecret },
      pass: owner.password,
      archive: { id: archive.id, slug: archive.slug, name: archive.name },
      owner: owner.user,
      member: member.user,
      studio: { id: studio.id, slug: studio.slug, name: studio.name },
    };
  }
  async productAccess(orgId: string, by: string, credentials: { id: string; secret: string } | null, useEditor = false) {
    const { auth } = this.#auth(),
      db = (await auth.$context).adapter;
    const manifest = useEditor ? editor : product;
    const target = { orgId, by, appId: manifest.id };
    if (!credentials) return uninstall(db, target);
    await install(db, { ...target, declared: manifest.auth.scopes });
    const access = await appToken({
      issuer: this.env.ISSUER,
      resource: DRIVE_AUDIENCE,
      org: orgId,
      scopes: ["drive:app"],
      clientId: credentials.id,
      clientSecret: credentials.secret,
      fetch: (request, init) => this.env.ACCOUNTS.fetch(request, init),
    });
    return access.access_token;
  }
  async asProduct(access: string, input: { grant: string } | { id: string }) {
    const client = filesClient({ accessToken: async () => access, fetch: (request, init) => this.env.DRIVE.fetch(request, init) });
    try {
      const file = "grant" in input ? (await client.selection(input.grant)).file : input.id;
      const response = await client.read(file);
      return { status: response.status, body: await response.text() };
    } catch (e) {
      if (e instanceof FilesError) return { status: e.status };
      throw e;
    }
  }
}
function localAuth(bindings: TestEnv) {
  const env = { ISSUER: bindings.ISSUER, BETTER_AUTH_SECRET: bindings.BETTER_AUTH_SECRET, OPERATOR_USER_IDS: "" };
  const auth = createAuth(env, {
    dialect: new D1Dialect({ database: bindings.DB }),
    mailer: {
      async send() {
        throw Error("Fixture bootstrap must stay offline");
      },
    },
    breachedPasswordCheck: false,
  });
  return { auth, env };
}
