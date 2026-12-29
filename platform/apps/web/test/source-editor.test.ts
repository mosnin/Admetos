import { EditorState } from "@codemirror/state";
import { indentMore, indentLess, history, undo, redo } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { canHighlight, changeFits, codeLayout, codeMatches, codeName, maxMatches, nextHit } from "../src/pages/files/source-tools";
import { changeLanguage, languageFor, languages } from "../src/pages/files/source-languages";
import { format } from "../src/pages/files/formats";

describe("local code editing", () => {
  it("loads all advertised modes and keeps their output in source view", async () => {
    expect(languages).toHaveLength(30);
    const seen = new Set();
    for (const language of languages) {
      const state = EditorState.create({ doc: "a = 1\nreturn a\n", extensions: [await language.load()] });
      expect(ensureSyntaxTree(state, state.doc.length, 500), language.title).not.toBeNull();
      for (const ext of language.extensions) {
        expect(seen.has(ext)).toBe(false);
        seen.add(ext);
        const name = "utility." + ext.toUpperCase();
        expect(languageFor(name)).toBe(language);
        expect(format({ name, kind: "other", mediaType: "text/plain" }).reader).toBe("code");
      }
    }
  });
  it("selects a language without destroying a custom suffix", () => {
    expect(codeName("measure ")).toBe("measure.js");
    expect(codeName("Dockerfile")).toBe("Dockerfile");
    expect(codeName(".env")).toBe(".env");
    expect(codeName("custom.build")).toBe("custom.build");
    const ts = languageFor("snippet.ts")!;
    expect(changeLanguage("types.MTS", ts)).toBe("types.MTS");
    expect(changeLanguage("配色.py", ts)).toBe("配色.ts");
    expect(changeLanguage("lib.test", ts)).toBe("lib.test.ts");
    expect(changeLanguage(".js", ts)).toBe(".js.ts");
    expect(changeLanguage("", ts)).toBe("Snippet.ts");
    expect(languageFor(".constructor")).toBeUndefined();
  });
  it("indents selected lines as a batch without replacing them", () => {
    let state = EditorState.create({ doc: "one\ntwo\nthree", selection: { anchor: 1, head: 8 }, extensions: [history()] });
    const run = (f: typeof indentMore) =>
      f({
        state,
        dispatch: (tr) => {
          state = tr.state;
        },
      });
    run(indentMore);
    expect(state.doc.toString()).toBe("  one\n  two\nthree");
    run(undo);
    expect(state.doc.toString()).toBe("one\ntwo\nthree");
    run(redo);
    expect(state.doc.toString()).toBe("  one\n  two\nthree");
    run(indentLess);
    expect(state.doc.toString()).toBe("one\ntwo\nthree");
  });
  it("preserves BOM, newline convention, blank lines and Unicode in a revision", () => {
    for (const eol of ["\r\n", "\r", "\n"]) {
      for (const mark of ["", "\uFEFF"]) {
        const original = mark + "value = '🔍'" + eol + eol;
        const layout = codeLayout(original);
        expect(layout.content).toBe("value = '🔍'\n\n");
        expect(layout.mixed).toBe(false);
        expect(layout.serialize(layout.content)).toBe(original);
        expect(layout.serialize(layout.content + "二\n")).toBe(original + "二" + eol);
      }
    }
    const mixed = codeLayout("start\r\nend\n");
    expect(mixed.mixed).toBe(true);
    expect(mixed.serialize(mixed.content)).toBe("start\r\nend\n");
    expect(mixed.serialize(mixed.content + "last")).toBe("start\r\nend\r\nlast");
  });
  it("limits parsing without refusing the underlying text", () => {
    expect(canHighlight("x".repeat(4000) + "\n" + "y".repeat(4000))).toBe(true);
    expect(canHighlight("\n" + "x".repeat(4001))).toBe(false);
    expect(canHighlight("x\n".repeat(256 * 1024))).toBe(false);
  });
  it("matches literal fragments, punctuation and supplementary characters", () => {
    const special = "[]\\b.^$*+?{}()|\\";
    expect(codeMatches("prefix " + special, special, true)).toEqual([{ from: 7, to: 7 + special.length }]);
    const hits = codeMatches("🔍key Key KEY", "key", false)!;
    expect(hits).toEqual([
      { from: 2, to: 5 },
      { from: 6, to: 9 },
      { from: 10, to: 13 },
    ]);
    expect(codeMatches("🔍key Key KEY", "key", true)).toEqual([hits[0]]);
    expect(nextHit(hits, hits[2]!, 1)).toEqual(hits[0]);
    expect(nextHit(hits, hits[0]!, -1)).toEqual(hits[2]);
    expect(nextHit(hits, hits[1]!, 1, true)).toEqual(hits[1]);
    expect(nextHit(hits, { from: 5, to: 5 }, -1)).toEqual(hits[0]);
    expect(nextHit(hits, { from: 5, to: 5 }, 1)).toEqual(hits[1]);
    expect(codeMatches("x".repeat(maxMatches), "x", true)?.length).toBe(maxMatches);
    expect(codeMatches("x".repeat(maxMatches + 1), "x", true)).toBeNull();
    expect(codeMatches("x", "", true)).toEqual([]);
  });
  it("bounds replacements by UTF-8 bytes including the original separators", () => {
    const raw = codeLayout("\ufeffx\r\nx");
    const hits = codeMatches(raw.content, "x", true)!;
    expect(changeFits(raw.content, hits, "🎉", raw.serialize, 13)).toBe(true);
    expect(changeFits(raw.content, hits, "🎉", raw.serialize, 12)).toBe(false);
    expect(changeFits(raw.content, hits, "x".repeat(2000), raw.serialize, 4000)).toBe(false);
  });
});
