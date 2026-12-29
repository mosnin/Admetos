import { it, expect } from "vitest";
import { currentActor } from "../src/current.js";
import { startUpload, completeUpload, putPart } from "../src/drive.js";
import { world, ADA, person, appP, text } from "./harness.js";

it("intersects live file authority with a signed role and fails closed on an Accounts outage", async () => {
  const { drive } = world();
  const user = person(ADA, "member");
  drive.filePrincipal = async () => ({ kind: "person", role: "owner", personal: false });
  expect(await currentActor(drive, user)).toMatchObject({ role: "member" });
  expect(await currentActor(drive, appP("papers"))).toBeNull();
  drive.filePrincipal = async () => ({ kind: "person", role: "member", personal: false });
  expect(await currentActor(drive, person(ADA, "owner"))).toMatchObject({ role: "member" });
  drive.filePrincipal = async () => {
    throw new Error("Offline");
  };
  await expect(currentActor(drive, user)).rejects.toMatchObject({ code: "unavailable" });
});

it("preserves reservations when Accounts is unreachable, then cancels on confirmed membership loss", async () => {
  const { drive, usageRow } = world();
  const user = person(ADA, "owner");
  const ticket = await startUpload(drive, user, { name: "cover.md", bytes: 3 });
  await putPart(drive, ticket.uploadId, ticket.token, 1, text("abc"));
  const finish = () => completeUpload(drive, ticket.uploadId, ticket.token);
  drive.filePrincipal = async () => {
    throw new Error("Offline");
  };
  await expect(finish()).rejects.toMatchObject({ code: "unavailable" });
  expect(usageRow()).toMatchObject({ reserved_bytes: 3, used_bytes: 0 });
  drive.filePrincipal = async () => null;
  await expect(finish()).rejects.toMatchObject({ code: "forbidden" });
  expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
});
