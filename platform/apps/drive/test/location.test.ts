import { describe, it, expect } from "vitest";
import { locationFor, namespaceFor } from "../src/location.js";
import { usage } from "../src/drive.js";
import { world, person, ADA } from "./harness.js";

const eu = { FILES_STORAGE_JURISDICTION: "eu", FILES_LOCATION_VALID_THROUGH: "2026-12-08" };
describe("File storage scope", () => {
  it("doesn't infer a jurisdiction from a location hint or fall back from a malformed scope", () => {
    const visited: string[] = [];
    const room = {
      jurisdiction(area: string) {
        visited.push(area);
        return this;
      },
    };
    expect(locationFor({})).toBeUndefined();
    expect(namespaceFor({}, room)).toBe(room);
    expect(visited).toEqual([]);
    expect(() => namespaceFor({ ...eu, FILES_STORAGE_JURISDICTION: "weur" }, room)).toThrow();
    expect(locationFor({ ...eu, FILES_LOCATION_VALID_THROUGH: "2026-02-29" })).toBeNull();
    namespaceFor(eu, room);
    expect(visited).toEqual(["eu"]);
  });
  it("separates review expiry from configured storage and returns no account identifiers", async () => {
    const { drive, clock } = world();
    const p = person(ADA);
    expect((await usage(drive, p)).storageLocation).toBeUndefined();
    drive.storageLocation = locationFor(eu)!;
    expect((await usage(drive, p)).storageLocation).toEqual({ jurisdiction: "eu", validThrough: "2026-12-08", current: true });
    clock.t += 86400000;
    expect((await usage(drive, p)).storageLocation).toEqual({ jurisdiction: "eu", validThrough: "2026-12-08", current: false });
  });
});
