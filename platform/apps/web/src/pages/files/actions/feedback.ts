import { ClientError } from "../../../client/port";
import { ERROR_COPY } from "../../../components/ui";

export const failed = (e: unknown, what: string) =>
  e instanceof ClientError && e.code !== "unavailable" ? ERROR_COPY[e.code] : `${what} did not work. Try again.`;
