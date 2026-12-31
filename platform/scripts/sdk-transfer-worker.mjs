// Disposable test participant. One established IPC channel and one pre-created local file.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [, , base, role, path] = process.argv;
assert(process.send && process.connected && ["source","left","right"].includes(role));
assert(existsSync(path), "A missing file is never replaced");
const project = resolve(base);
const installed = createRequire(join(project, "package.json")).resolve("@admetos/sdk/writer-transfer");
assert(installed.startsWith(project+sep));
const api = await import(pathToFileURL(installed).href);
const db = new DatabaseSync(path);
db.exec("PRAGMA synchronous=FULL");
const pending = new Map();
let next = 0, fault, approved;

function transport(method, payload) {
  return new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    process.send({ route: method, id, payload });
  });
}

function connection(label) {
  let writing = false;
  function boundary(when) {
    if (writing && fault?.label === label && fault.when === when) process.kill(process.pid, "SIGKILL");
  }
  return {
    prepare: sql => db.prepare(sql),
    exec(sql) {
      if (sql === "BEGIN IMMEDIATE") writing = true;
      if (sql === "COMMIT") boundary("before");
      const result = db.exec(sql);
      if (sql === "COMMIT") { boundary("after"); writing = false; }
      if (sql === "ROLLBACK") writing = false;
      return result;
    },
  };
}

async function perform(method, body) {
  if (method === "configure") { approved = body; return true; }
  if (method === "arm") { fault = body; return true; }
  const file = connection(method);
  if (method === "integrity") return db.prepare("PRAGMA integrity_check").get().integrity_check;
  if (role !== "source" && method === "reserve") return api.reserveTransferTarget(file);
  const { plan, stop } = approved;
  if (role === "source") {
    const send = (slot, frame) => transport("frame", { slot, frame });
    switch (method) {
      case "inspect": return api.inspectTransfer(file, plan.parent);
      case "stop": return api.stopTransfer(file, plan);
      case "cancel": api.cancelTransfer(file, stop); return true;
      case "copy": return api.copyTransfer(file, stop ?? plan, body, send, { maxPages: 8 });
      case "commit": return api.commitTransfer(file, stop, send);
    }
  } else {
    if (method === "receive") {
      // The router has an independent channel for this file and no SQL port.
      return api.receiveTransfer(connection(body.kind), plan[role], stop ?? plan, body);
    }
    if (method === "activate") {
      return api.activateTransfer(file, plan[role], stop, binding => transport("decision", binding));
    }
  }
  throw Error("Unexpected participant operation");
}

process.on("message", async message => {
  if ("reply" in message) {
    const call = pending.get(message.reply);
    pending.delete(message.reply);
    if (message.error) call.reject(Error("Participant unavailable"));
    else call.resolve(message.result);
    return;
  }
  const { id, method, body } = message;
  try {
    const result = await perform(method, body);
    process.send({ id, result });
  } catch (cause) {
    process.send({ id, error: cause.constructor.name });
  }
});
process.on("disconnect", () => { db.close(); process.exitCode = 0; });
