import { it, expect } from "vitest";
import { parseVtt, writeVtt, vttLanguage } from "../src/pages/files/captions";

it("reads timing and words without retaining WebVTT rendering commands", () => {
  const input =
    "\uFEFFWEBVTT - sample\r\nLanguage: en\r\n\r\nNOTE omit me\n\nSTYLE\n::cue {color: red}\n\nCue 1\n00:03.555 --> 00:05.400 line:90%\n<v Sam>Hi <i>there</i> &amp; 2 &lt; 3</v>\n\n01:02:03.000 --> 01:02:06.000\n&lt;b&gt;\nSecond row\n";
  const result = parseVtt(input);
  expect(result).toEqual([
    { start: 3555, end: 5400, text: "Hi there & 2 < 3" },
    { start: 3723000, end: 3726000, text: "<b>\nSecond row" },
  ]);
  expect(parseVtt(writeVtt(result))).toEqual(result);
  expect(vttLanguage.test("zh-Hant-TW")).toBe(true);
  expect(vttLanguage.test("../en")).toBe(false);
});
it("bounds imports, malformed ordering and empty tracks", () => {
  const cue = "00:01.000 --> 00:03.000\nhello";
  for (const body of [
    "",
    cue,
    "WEBVTT\n" + cue,
    "WEBVTT\n\nNOTE only",
    "WEBVTT\n\n" + cue.replace("03", "00"),
    "WEBVTT\n\n" + cue + "\n\n" + cue.replace("01", "00"),
    "WEBVTT\n\n" + cue + "\u0001",
    "WEBVTT\n\n" + cue + "a".repeat(2001),
    "WEBVTT\n\n" + (cue + "\n\n").repeat(4001),
  ])
    expect(() => parseVtt(body)).toThrow();
});
