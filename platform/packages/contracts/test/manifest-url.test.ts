import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import appSchema from "../../../schemas/admetos.app.schema.json";
import releaseSchema from "../../../schemas/app-contract.v1.schema.json";
import { AppManifest, manifestProblems } from "../src/index.js";

const app = {
  manifestVersion: 1,
  id: "notes",
  name: "Notes",
  description: "Team notes",
  homepage: "https://notes.example",
  publisher: { name: "Publisher", url: "https://publisher.example" },
  auth: { redirectUris: ["https://auth.example/return"], scopes: ["openid", "org:read"] },
  mcp: { url: "https://notes.example/mcp" },
};
const object = (url: string) => ({ kind: "note", is: "document", url });
const opener = (url: string) => ({ label: "Open", types: ["text/*"], url });
const ajv = new Ajv2020({ strict: false, validateFormats: true });
addFormats(ajv);
const schemas = [ajv.compile(appSchema), ajv.compile(releaseSchema.properties.manifest)];

function agree(input: unknown, accepted: boolean) {
  expect(AppManifest.safeParse(input).success).toBe(accepted);
  for (const validate of schemas) {
    const result = validate(input);
    expect(result, ajv.errorsText(validate.errors)).toBe(accepted);
  }
}

describe("manifest URLs in both published schemas and the runtime", () => {
  it("distinguishes a URI template from a finished URL", () => {
    for (const path of ["/items/{id}", "/show?record={id}", "/#item/{id}"]) {
      const input = {
        ...app, objects: [object("https://notes.example" + path)],
        opens: [opener("https://auth.example/open?file={urn}")],
      };
      agree(input, true);
      expect(manifestProblems(AppManifest.parse(input))).toEqual([]);
    }
  });

  it("allows one fixed variable after an HTTPS authority", () => {
    for (const url of [
      "https://notes.example/items", "https://notes.example/{id}/{id}", "https://notes.example/{urn}",
      "https://{id}.example/item", "https://notes.example/{id}/{other}", "http://notes.example/{id}",
      "https://user@notes.example/{id}", "https://notes.example/item {id}", "https://notes.example/\\{id}",
    ]) agree({ ...app, objects: [object(url)] }, false);
    for (const url of ["https://{urn}.example/open", "https://notes.example/{id}", "https://notes.example/{urn}/{urn}"]) {
      agree({ ...app, opens: [opener(url)] }, false);
    }
  });

  it("applies host ownership in the semantic check to files and objects alike", () => {
    const input = { ...app, opens: [opener("https://elsewhere.example/open?file={urn}")],
      objects: [object("https://elsewhere.example/notes/{id}")] };
    agree(input, true);
    expect(manifestProblems(AppManifest.parse(input))).toEqual([
      "objects.note: url host is not the homepage or a redirect host",
      "opens.0: url host is not the homepage or a redirect host",
    ]);
  });

  it("requires unambiguous web endpoints and literal portless native registrations", () => {
    for (const url of ["http://notes.example/", "https://user@notes.example/", "https://notes.example/cb#f",
      "https://notes.example/a\nb", "https://notes.example/" + "x".repeat(2048)]) {
      agree({ ...app, auth: { ...app.auth, redirectUris: [url] } }, false);
      agree({ ...app, mcp: { url } }, false);
    }
    for (const host of ["127.0.0.1", "[::1]", "localhost", "127.0.0.1:80", "[::1]:8080"]) {
      const auth = { ...app.auth, native: { redirectUris: [`http://${host}/return`] } };
      agree({ ...app, auth }, host === "127.0.0.1" || host === "[::1]");
    }
  });
});
