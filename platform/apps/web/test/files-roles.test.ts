import { it, expect } from "vitest";
import { FileLibraryRole, libraryCapabilities as expected } from "@admetos/contracts";
import { libraryRoles, libraryCapabilities } from "../src/pages/files/team-rights";
it("keeps the web role matrix in sync with the server's role definitions", () => {
  expect(libraryRoles).toEqual(FileLibraryRole.options);
  for (const role of libraryRoles) expect(libraryCapabilities(role)).toEqual(expected(role));
});
