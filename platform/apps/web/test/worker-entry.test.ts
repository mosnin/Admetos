import { expect, it } from "vitest";
import * as deployed from "../worker/entry";
import web, { SessionVault } from "../worker/index";

// A constant in this export map prevents workerd from starting the entire
// shell, even if the local fixture Worker imports and runs web.fetch.
it("deploys the signed-in shell and its session vault as the only Worker exports", () => {
  expect(Object.keys(deployed).sort()).toEqual(["SessionVault", "default"]);
  expect(deployed.default).toBe(web);
  expect(deployed.SessionVault).toBe(SessionVault);
});
