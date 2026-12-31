export function buildPackage(options: {
  workspace: string;
  profile: "standard" | "ticketed";
  client: string;
  product: string[];
}): Promise<{ blob: Blob; digest: string; filename: string }>;
