// Run before importing any schema. Strict CSP must forbid dynamic code,
// including the optional optimization probe in Zod.
import { config } from "zod";
config({ jitless: true });
