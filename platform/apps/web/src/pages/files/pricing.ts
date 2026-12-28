import type { DriveUsageView } from "../../client/types";
export const GiB = 1024 ** 3;
export const projectedMicros = (usage: DriveUsageView, bytes: number) =>
  (Math.max(0, bytes - (usage.freeBytes ?? usage.quota)) * (usage.microsPerGiBMonth ?? 0)) / GiB;
export const dailyMicros = (usage: DriveUsageView, bytes: number) => Math.floor(projectedMicros(usage, bytes) / 30);
export function dollars(micros: number) {
  const rounded = Math.round(micros);
  return rounded <= 0 ? "$0.00" : "$" + (rounded / 1e6).toFixed(6).replace(/(\.\d\d[0-9]*?)0+$/, "$1");
}
export function incrementalCost(usage: DriveUsageView, requested: number) {
  const peak = Math.max(usage.peakToday ?? 0, usage.bytes);
  const filled = usage.bytes + (usage.reservedBytes ?? 0);
  const baseline = Math.max(peak, filled);
  const amount = filled + requested;
  const increase = dailyMicros(usage, Math.max(amount, baseline)) - dailyMicros(usage, baseline);
  return { peak, amount, increase, today: dailyMicros(usage, Math.max(peak, amount)), monthly: projectedMicros(usage, amount) };
}
