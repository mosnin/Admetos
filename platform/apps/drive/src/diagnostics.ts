import { createLogger } from "@admetos/sdk/trace";

// Cloud bindings and parsers can quote request URLs, object keys or file
// contents in their exceptions. Record fixed categories only. The logger
// adds a trace ID and each call site names the failed operation.
export function fileDiagnostic(error: unknown) {
  const errorName =
    error instanceof TypeError
      ? "TypeError"
      : error instanceof RangeError
        ? "RangeError"
        : error instanceof SyntaxError
          ? "SyntaxError"
          : error instanceof Error && error.name === "AbortError"
            ? "AbortError"
            : error instanceof Error && error.name === "TimeoutError"
              ? "TimeoutError"
              : "Error";
  const message = error instanceof Error ? error.message : "";
  const source = /^D1_ERROR|^D1_EXEC_ERROR|^SQLITE_/.test(message)
    ? "database"
    : /^R2_|^R2 (GET|PUT|DELETE|HEAD) /.test(message)
      ? "storage"
      : undefined;
  return { errorName, ...(source ? { source } : {}) };
}

export const log = createLogger("drive");
