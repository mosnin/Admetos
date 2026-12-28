import { describe, expect, it } from "vitest";
import { SCRUBBED, secretForms } from "@admetos/contracts";
import { productReply } from "../src/privacy.js";

describe("the service response boundary", () => {
  const caller = "opaque-identity/synthetic+caller";
  const service = "opaque-grant/synthetic+service";
  const issued = "sk_fake_0000000000000000000000";

  it.each([false, true])("removes both known values and their encodings wherever they occur (issued %s)", allow => {
    const forms = [caller, service].flatMap(secretForms);
    const source = {
      values: forms.map(f => "received " + f),
      nested: [{ child: Object.fromEntries([["ordinary", true], ...forms.map(f => ["prefix" + f, "private"])]) }],
      issued,
    };
    const { value, count } = productReply(source, [caller, service], allow);
    const result = JSON.stringify(value);
    for (const f of forms) expect(result).not.toContain(f);
    expect(value.nested).toEqual([{ child: { ordinary: true } }]);
    expect(value.issued).toBe(allow ? issued : SCRUBBED);
    expect(count).toBeGreaterThanOrEqual(forms.length * 2);
    expect(source.issued).toBe(issued);
  });

  it("preserves ordinary JSON keys and never merges two fields after a redaction", () => {
    const source = JSON.parse('{"__proto__":{"own":true},"[redacted]":"safe"}');
    source[issued] = "remove";
    source[service] = "remove";
    source.token = service;
    const { value } = productReply(source, [service]);
    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(JSON.stringify(value)).toBe('{"__proto__":{"own":true},"[redacted]":"safe","token":"[redacted]"}');
  });

  it("removes long service credentials beyond the general scrubber budget", () => {
    const long = "test-only/" + "xyz".repeat(4110);
    const reply = { long, encoded: btoa(long), other: "still visible" };
    for (const allow of [false, true]) {
      expect(productReply(reply, [undefined, long], allow).value).toEqual({ long: SCRUBBED, encoded: SCRUBBED, other: "still visible" });
    }
  });

  it("does not rewrite a clean answer or match short test tokens inside ordinary words", () => {
    const value = { ok: true, answer: "context" };
    expect(productReply(value, ["t", undefined]).value).toBe(value);
    expect(productReply({ answer: "t" }, ["t"]).value.answer).toBe(SCRUBBED);
  });
});
