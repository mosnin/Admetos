import { describe, expect, it } from "vitest";
import { ZipWriter, Uint8ArrayWriter, TextReader } from "@zip.js/zip.js/index-native.js";
import { managedScanner } from "../src/scan.js";
import { officeText } from "../src/office-text.js";
import { writeFile, makePreviews, search } from "../src/drive.js";
import { person, ADA, BOB, world, text } from "./harness.js";
async function doc(parts: Record<string, string>) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [name, body] of Object.entries(parts)) await zip.add(name, new TextReader(body));
  return zip.close();
}
describe("content extraction", () => {
  it("finds long text and multiple Office parts but never exposes a private workbook", async () => {
    const { drive } = world();
    const file = await writeFile(drive, person(ADA), { name: "Long.txt", bytes: text("x ".repeat(22000) + "clementine") });
    expect((await search(drive, person(ADA), "clementine"))[0]?.id).toBe(file.id);
    const data = await doc({
      "xl/worksheets/sheet2.xml": "<sheet><c><v>47500</v></c><c><is><t>Amsterdam</t></is></c></sheet>",
      "xl/sharedStrings.xml": "<sst><si><t>Cologne</t></si></sst>",
      "customXml/ignore.xml": "<t>Secret</t>",
    });
    const sheet = await writeFile(drive, person(ADA), { space: { kind: "private", userId: ADA }, name: "Ledger.xlsx", bytes: data });
    expect(await makePreviews(drive)).toBe(1);
    for (const q of ["Amsterdam", "47500", "Cologne"]) {
      expect((await search(drive, person(ADA), q))[0]?.id).toBe(sheet.id);
      expect(await search(drive, person(BOB), q)).toEqual([]);
    }
    expect(await search(drive, person(ADA), "Secret")).toEqual([]);
  });
  it("never follows package relationships or accepts document type declarations", async () => {
    expect(
      await officeText(
        await doc({ "word/document.xml": "<w:p><w:r><w:t>Domestic</w:t></w:r></w:p>", "word/_rels/document.xml.rels": "<t>external</t>" }),
        256,
      ),
    ).toBe("Domestic");
    expect(
      await officeText(await doc({ "content.xml": '<!DOCTYPE doc [<!ENTITY test "avoid">]><doc><text:p>&test;</text:p></doc>' }), 256),
    ).toBeNull();
    expect(await officeText(await doc({ "ppt/slides/slide1.xml": "<p><a:t>Forecast</a:t></p>" }), 256)).toBe("Forecast");
  });
  it("rejects truncated or unavailable managed inspection responses", async () => {
    const input = { head: text("hello"), mediaType: "text/plain", text: "hello", bytes: 5, open: async () => new Response("hello").body! };
    const binding = (count: number) =>
      ({
        fetch: async (_url: unknown, init: RequestInit) => {
          expect(await new Response(init.body).text()).toBe("hello");
          return Response.json({ verdict: "clean", bytes: count });
        },
      }) as unknown as Pick<Fetcher, "fetch">;
    await expect(managedScanner(binding(4)).scan(input)).rejects.toThrow("incomplete");
    await expect(managedScanner(binding(5)).scan(input)).resolves.toBe("clean");
  });
});
