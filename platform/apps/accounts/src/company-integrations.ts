import { z } from "zod";

// Only the authenticated owner/admin can link a personal account in this workspace.
// Provider replies may include credentials. Return explicit fields only.
const id = z.string().regex(/^[\w-]{1,128}$/);
const toolkit = z.object({ slug: id });
const config = z.object({
  id,
  toolkit,
  status: z.string().optional(),
  name: z.string().optional(),
});
const account = z.object({
  id,
  toolkit,
  user_id: z.string(),
  status: z.string(),
});
const trigger = z.object({
  slug: id,
  name: z.string().optional(),
  toolkit: toolkit.optional(),
  config: z
    .object({
      properties: z.record(z.string(), z.unknown()).optional(),
      required: z.array(z.string()).optional(),
    })
    .optional(),
});
const operation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list") }),
  z.object({ op: z.literal("link"), config: id }),
  z.object({ op: z.literal("triggers"), account: id }),
  z.object({
    op: z.literal("enable"),
    account: id,
    slug: id,
    values: z.record(
      id,
      z.union([z.string().max(1000), z.number(), z.boolean()]),
    ),
  }),
  z.object({ op: z.literal("disable"), account: id, instance: id }),
]);
export class InvalidIntegration extends Error {}
export async function integrations(
  key: string,
  scope: { org: string; person: string; callback: string },
  body: unknown,
  send: typeof fetch = fetch,
) {
  const op = operation.safeParse(body);
  if (!op.success) throw new InvalidIntegration();
  const input = op.data;
  const user =
    "admetos:" +
    encodeURIComponent(scope.org) +
    ":" +
    encodeURIComponent(scope.person);
  async function api(path: string, method = "GET", data?: unknown) {
    const response = await send("https://backend.composio.dev/api/v3/" + path, {
      method,
      redirect: "error",
      headers: { "x-api-key": key, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(7000),
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    if (!response.ok) throw Error("Integration provider unavailable");
    return response.status === 204 ? {} : await response.json();
  }
  async function pages<T>(path: string, schema: z.ZodType<T>) {
    const items: T[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 8; i++) {
      const page = z
        .object({
          items: z.array(z.unknown()),
          next_cursor: z.string().nullish(),
        })
        .parse(
          await api(
            path +
              (path.includes("?") ? "&" : "?") +
              "limit=100" +
              (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
          ),
        );
      for (const item of page.items) {
        const parsed = schema.safeParse(item);
        if (parsed.success) items.push(parsed.data);
      }
      if (!page.next_cursor) return items;
      cursor = page.next_cursor;
    }
    throw Error("Incomplete integration inventory");
  }
  const own = "user_ids=" + encodeURIComponent(user);
  const accounts = async () =>
    (await pages("connected_accounts?" + own, account)).filter(
      (a) => a.user_id === user && a.status === "ACTIVE",
    );
  if (input.op === "list" || input.op === "link") {
    const configs = (await pages("auth_configs", config)).filter(
      (c) => !c.status || c.status === "ENABLED" || c.status === "ACTIVE",
    );
    if (input.op === "list")
      return {
        catalog: configs.map((c) => ({
          id: c.id,
          slug: c.toolkit.slug,
          name: c.name || c.toolkit.slug,
        })),
        accounts: (await accounts()).map((a) => ({
          id: a.id,
          slug: a.toolkit.slug,
        })),
      };
    if (!configs.some((c) => c.id === input.config))
      throw new InvalidIntegration();
    const result = z
      .object({ redirect_url: z.string() })
      .parse(
        await api("connected_accounts/link", "POST", {
          user_id: user,
          auth_config_id: input.config,
          callback_url: scope.callback,
        }),
      );
    const url = new URL(result.redirect_url);
    if (
      url.protocol !== "https:" ||
      !url.hostname.endsWith(".composio.dev") ||
      url.username ||
      url.password
    )
      throw Error("Unexpected provider");
    return { url: url.toString() };
  }
  const a = (await accounts()).find((a) => a.id === input.account);
  if (!a) throw new InvalidIntegration();
  const active = async () =>
    (
      await pages(
        "trigger_instances/active?" + own + "&connected_account_ids=" + a.id,
        z.object({ id, trigger_name: id, connected_account_id: id }),
      )
    ).filter((t) => t.connected_account_id === a.id);
  if (input.op === "disable") {
    if (!(await active()).some((t) => t.id === input.instance))
      throw new InvalidIntegration();
    await api("trigger_instances/manage/" + input.instance, "PATCH", {
      status: "disable",
    });
    return { ok: true };
  }
  const types = (
    await pages("triggers_types?toolkit_slugs=" + a.toolkit.slug, trigger)
  ).filter((t) => !t.toolkit || t.toolkit.slug === a.toolkit.slug);
  const choices = types.map((t) => ({
    slug: t.slug,
    name: t.name || t.slug,
    fields: Object.entries(t.config?.properties ?? {}).map(([name, raw]) => {
      const kind = z
        .object({ type: z.string().optional(), title: z.string().optional() })
        .safeParse(raw);
      return {
        name,
        label: kind.data?.title || name,
        type: kind.data?.type || "string",
        required: t.config?.required?.includes(name) ?? false,
      };
    }),
  }));
  if (input.op === "triggers")
    return {
      choices,
      active: (await active()).map((t) => ({ id: t.id, slug: t.trigger_name })),
    };
  const type = choices.find((t) => t.slug === input.slug);
  if (
    !type ||
    type.fields.some(
      (f) =>
        f.required &&
        !(Object.hasOwn(input.values, f.name) && input.values[f.name] !== ""),
    ) ||
    Object.keys(input.values).some(
      (k) => !type.fields.some((f) => f.name === k),
    )
  )
    throw new InvalidIntegration();
  await api("trigger_instances/" + type.slug + "/upsert", "POST", {
    connected_account_id: a.id,
    trigger_config: input.values,
  });
  return { ok: true };
}
