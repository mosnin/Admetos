import * as z from "zod";
import { MAX_SLUG_LENGTH, SLUG_PATTERN_SOURCE } from "./placement.js";

/** Lowercase slug: a product, app or org handle. */
export const Slug = z
  .string()
  .min(2)
  .max(MAX_SLUG_LENGTH)
  .regex(new RegExp(SLUG_PATTERN_SOURCE), "lowercase letters, digits and hyphens");
export type Slug = z.infer<typeof Slug>;

/** Opaque, prefixed identifiers. The prefix says what kind of principal it is. */
export const UserId = z.string().regex(/^usr_[A-Za-z0-9]{8,64}$/);
export const OrgId = z.string().regex(/^org_[A-Za-z0-9]{8,64}$/);
/** An agent id as Govern issues it (`agt_<hex>` or `agt_live_<random>`). */
export const AgentId = z.string().regex(/^agt_[A-Za-z0-9_]{8,64}$/);
export const AppId = Slug;

export const ActorType = z.enum(["user", "agent", "system"]);
export type ActorType = z.infer<typeof ActorType>;

export const Actor = z.object({
  type: ActorType,
  id: z.string().min(1).max(128),
  name: z.string().max(200).optional(),
});
export type Actor = z.infer<typeof Actor>;
