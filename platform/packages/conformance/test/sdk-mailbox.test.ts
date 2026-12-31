import { expect, it } from "vitest";
import type { InboxMessage } from "@admetos/contracts";
import { memoryStore } from "@admetos/sdk/storage";
import { receiveOne, type Mailbox } from "../templates/notes/src/mailbox.js";

const id = (n: number) => "msg_" + String(n).padStart(26, "0");

function setup() {
  const item: InboxMessage = {
    id: id(94), person: "usr_test0001", channel: "imessage", senderProof: "platform",
    receivedAt: 1234, text: "Private body",
  };
  const store = memoryStore();
  const grant = { installationId: "test", revision: 1 };
  const calls: string[] = [];
  const marks: string[] = [];
  const cells: number[] = [];
  const host: Mailbox = {
    source: {
      async inbox(options) {
        expect(options?.limit).toBe(1);
        return [item];
      },
      async acknowledge(ids) {
        expect(ids).toHaveLength(1);
        marks.push(...ids);
        return 1;
      },
    },
    destination: { kind: "app", id: "notes", orgId: "org_test0001" },
    grant, ownerFor(point) {
      cells.push(point.home);
      return store;
    },
    current(_tx, to, person) {
      expect(Object.isFrozen(to)).toBe(true);
      expect(person).toBe(item.person);
      return grant;
    },
    apply(tx, message) {
      expect(Object.isFrozen(message)).toBe(true);
      calls.push(message.id);
      tx.put("app/count", String(1 + Number(tx.get("app/count") ?? 0)));
    },
  };
  return { item, host, store, grant, calls, marks, cells };
}

it("separates two exact message ids in one home, workspaces, recipient kinds and recipient ids", async () => {
  const { item, host, calls, cells, marks, store } = setup();
  expect(await receiveOne(host)).toEqual({ local: "applied", ack: "changed" });
  item.id = id(360);
  expect(await receiveOne(host)).toEqual({ local: "applied", ack: "changed" });
  expect(cells).toEqual([8_150_285,8_150_285]);
  expect(await receiveOne(host)).toEqual({ local: "duplicate", ack: "changed" });
  host.destination.id = "jobs";
  expect((await receiveOne(host)).local).toBe("applied");
  host.destination.orgId = "org_test0002";
  expect((await receiveOne(host)).local).toBe("applied");
  host.destination = { kind: "agent", id: "agt_test0001", orgId: "org_test0001" };
  expect((await receiveOne(host)).local).toBe("applied");
  expect(calls).toEqual([id(94), ...Array(4).fill(id(360))]);
  expect(marks).toEqual([id(94), ...Array(5).fill(id(360))]);
  expect(store.stats().rows).toBe(6);
  const retained = JSON.stringify(store.snapshotForTests());
  expect(retained).not.toContain(item.text);
  expect(retained).not.toContain(item.person);
});

it("honors changed rights before both reduction and redelivery, preserving a marker across revisions", async () => {
  const { host, grant, calls, marks, store } = setup();
  const enabled = host.current;
  host.current = () => null;
  expect(await receiveOne(host)).toEqual({ local: "withdrawn", ack: "none" });
  expect(store.stats().rows).toBe(0);
  host.current = enabled;
  await receiveOne(host);
  host.current = () => ({ ...grant, revision: 2 });
  expect(await receiveOne(host)).toEqual({ local: "withdrawn", ack: "none" });
  host.grant = { ...grant, revision: 2 };
  expect(await receiveOne(host)).toEqual({ local: "duplicate", ack: "changed" });
  host.grant = { ...grant, installationId: "next" };
  host.current = () => host.grant;
  expect(await receiveOne(host)).toEqual({ local: "conflict", ack: "none" });
  expect(calls).toHaveLength(1);
  expect(marks).toHaveLength(2);
});

it("rejects a changed message or extra item without a new acknowledgement", async () => {
  const { item, host, calls, marks } = setup();
  await receiveOne(host);
  item.text += " edited";
  expect(await receiveOne(host)).toEqual({ local: "conflict", ack: "none" });
  host.source.inbox = async () => [item,item];
  await expect(receiveOne(host)).rejects.toThrow();
  host.source.inbox = async () => [{ ...item, id: "invalid" }];
  await expect(receiveOne(host)).rejects.toThrow();
  expect(calls).toHaveLength(1);
  expect(marks).toHaveLength(1);
});

it("rolls back application work and withholds acknowledgement after async or cancelled work", async () => {
  for (const kind of ["async","cancel","quota"]) {
    const { host, store, marks } = setup();
    const stop = new AbortController();
    const db = kind === "quota" ? memoryStore({ maxRows: 1 }) : store;
    host.ownerFor = () => db;
    host.apply = tx => {
      tx.put("app/inside", "1");
      if (kind === "async") return Promise.reject(new Error("unexpected work"));
      if (kind === "cancel") stop.abort();
    };
    await expect(receiveOne(host, stop.signal)).rejects.toThrow();
    expect(db.stats().rows).toBe(0);
    expect(marks).toEqual([]);
  }
});

it("recognizes a successful commit even if control was lost before the caller could mark the item", async () => {
  const { host, store, marks, calls } = setup();
  host.ownerFor = () => ({
    transaction(work) {
      store.transaction(work);
      throw new Error("Stopped after commit");
    },
  });
  await expect(receiveOne(host)).rejects.toThrow(/after commit/);
  expect(marks).toEqual([]);
  host.ownerFor = () => store;
  expect(await receiveOne(host)).toEqual({ local: "duplicate", ack: "changed" });
  expect(calls).toHaveLength(1);
  expect(marks).toHaveLength(1);
});
