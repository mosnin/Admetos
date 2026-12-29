export interface ReceiptScope {
  workspace: string;
  from: string;
  through: string;
  dates: string[];
}
export interface ReceiptReport {
  ok: boolean;
  reviewedDays: number;
  chargedDays: number;
  freeDays: number;
  refusedDays: number;
  matchedMicros: number;
  unconfirmedDebits: number;
  issues: { date: string; reason: string }[];
}
export function receiptScope(workspace: string, from: string, through: string, now?: number): ReceiptScope;
export function checkReceipts(
  scope: ReceiptScope,
  query: (service: "files" | "billing", sql: string, params: string[]) => Promise<unknown[]>,
): Promise<ReceiptReport>;
