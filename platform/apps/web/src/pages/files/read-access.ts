import { ClientError } from "../../client/port";

// Such failures invalidate any earlier content held by a reader.
export const accessLost = (error: unknown) =>
  error instanceof ClientError && ["forbidden", "not_found", "unauthenticated", "blocked"].includes(error.code);
