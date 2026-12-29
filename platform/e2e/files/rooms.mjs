// The actual Collab Worker asks Files for each join and post, including
// agent participants. No collaboration grants are stored by the test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileRoomId, fileAnchor } from "../../packages/collab/src/files.ts";
import { as, origin, upload } from "./local-client.mjs";
export const fetchRoom = async (person, path, body, status = 200) => {
  const r = await fetch(origin + "/api/collab/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: { origin, "content-type": "application/json", "x-fixture-person": person },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const response = await r.json();
  assert.equal(r.status, status, person + " " + path + " " + r.status + " " + JSON.stringify(response).slice(0, 175));
  return response;
};
export async function testRooms() {
  const name = "Review " + randomUUID().slice(0, 8) + ".md";
  const owner = as("owner");
  const doc = await upload(name, Buffer.from("# First"), { space: "private" });
  const threads = "rooms/" + fileRoomId(doc.id) + "/threads";
  const grant = async (to, role) => (await owner.post("/items/" + doc.id + "/shares", { to, role })).share.id;
  const z = await grant({ kind: "person", id: "usr_lena" }, "viewer");
  const ask = { body: "Check the first paragraph", anchor: fileAnchor(doc.versionId, { paragraph: 1 }) };
  await fetchRoom("member", threads, ask, 403);
  await owner.post("/shares/" + z + "/revoke");
  const y = await grant({ kind: "person", id: "usr_lena" }, "commenter");
  const x = await grant({ kind: "agent", id: "agt_writer01" }, "commenter");
  const comment = await fetchRoom("member", threads, ask, 201);
  const listed = async () => (await fetchRoom("member","rooms")).rooms.find(room => room.id === fileRoomId(doc.id));
  assert.equal((await listed())?.access, "comment");
  const reply = "threads/" + comment.id + "/comments";
  await fetchRoom("writer", reply, { body: "The opening is clear." }, 201);
  await fetchRoom("owner", reply, { body: "@[Lena](usr_lena) thanks." }, 201);
  assert((await fetchRoom("member", "inbox")).notifications.some((n) => n.threadId === comment.id));
  await upload(name, Buffer.from("# Edited"), { space: "private", replace: doc.id, baseVersionId: doc.versionId });
  const row = (await fetchRoom("owner", threads)).threads[0];
  assert.equal(row.anchor, ask.anchor);
  assert.equal(row.comments.length, 3);
  await owner.post("/shares/" + x + "/revoke");
  await owner.post("/shares/" + y + "/revoke");
  assert.equal(await listed(), undefined);
  assert(!(await fetchRoom("member", "inbox")).notifications.some((n) => n.threadId === comment.id));
  for (const actor of ["member", "writer"]) await fetchRoom(actor, reply, { body: "Should not publish" }, 404);
  assert.equal((await fetchRoom("owner", threads)).threads[0].comments.length, 3);
  console.log("Three-worker review, viewer, commenter, agent, mention, original revision and revocation passed");
}
if (process.argv[1]?.endsWith("/rooms.mjs")) await testRooms();
