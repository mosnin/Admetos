import { compareRangeBounds as compare, type RangeBoundary, type RecordAddress } from "@admetos/contracts/placement";

export {
  placementName as validName, rangeLimits as limits, copyRangeBoundary as copyBound, checkRecordAddress as checkRecord,
  compareRangeBounds as compare, type RangeBoundary,
} from "@admetos/contracts/placement";

export function position(boundaries: readonly RangeBoundary[], point: RecordAddress) {
  let lo = 0, hi = boundaries.length;
  while (lo < hi) {
    const mid = (hi + lo) >>> 1;
    if (compare(point, boundaries[mid]!) < 0) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
