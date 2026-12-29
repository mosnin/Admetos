/** One admission wave. Also a bound on the exact set a holder can
 * require to be issued together. Changing it needs a storage review. */
export const MCP_READ_GROUP_LIMIT = 3;
export function isMcpReadGroupWidth(width: number): width is 2 | 3 {
  return width === 2 || width === MCP_READ_GROUP_LIMIT;
}
