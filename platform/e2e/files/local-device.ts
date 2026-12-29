// Imported only by the loopback fixture. Exercise the session controller
// without provisioning a provider key or sending anything over the network.
import { FilePush, type DeviceState, type PushCheck, type PushStorage } from "../../apps/web/worker/file-push";
import type { SessionRecord, Vault } from "../../apps/web/worker/vault";
import type { Env } from "../../apps/web/worker/index";
const simulated = new Map<string, { device?: DeviceState; ticket?: string; check?: PushCheck }>();
export function localDevice(env: Env, record: SessionRecord, vault: Vault) {
  const entry = simulated.get(record.sid) ?? {};
  simulated.set(record.sid, entry);
  const storage: PushStorage = {
    async get<T>(key: string) {
      return structuredClone(key === "files:device" ? entry.device : entry.check) as T | undefined;
    },
    async put(_, value) {
      if ("attempts" in value) entry.check = structuredClone(value);
      else entry.device = structuredClone(value);
    },
    async delete() {
      delete entry.device;
      delete entry.ticket;
    },
    async deleteAlarm() {},
    async setAlarm() {},
  };
  const keys = {
    FILES_PUSH_PRIVATE_KEY: "A".repeat(43),
    FILES_PUSH_PUBLIC_KEY: "B" + "A".repeat(86),
    FILES_PUSH_SUBJECT: "mailto:local@example.test",
  };
  const controller = new FilePush(
    storage,
    { ...env, ...keys },
    () => vault.session(),
    async () => record.org!.role as "owner" | "member",
    async (_s, _k, ticket, _valid, test) => {
      if (!test) entry.ticket = ticket;
      return 201;
    },
  );
  const methods = {
    fileDevice: (body: unknown) => controller.device(body),
    fileAlertTarget: (sub: string, ticket: string) => (sub === record.sub ? controller.target(ticket) : null),
  };
  return {
    vault: Object.assign(vault, methods),
    keys,
    check: async () => {
      await controller.alarm();
      return Response.json({ ticket: entry.ticket ?? null });
    },
  };
}
