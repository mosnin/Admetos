export function buildPackage(options: {
  workspace: string;
  base: string;
  issuer: string;
  profile: "standard" | "ticketed";
  client: string;
  product: string[];
}): Promise<{ blob: Blob; digest: string; filename: string }>;
export function inspectPackage(options: Omit<Parameters<typeof buildPackage>[0], "client">): Promise<Map<string, string | Uint8Array>>;
