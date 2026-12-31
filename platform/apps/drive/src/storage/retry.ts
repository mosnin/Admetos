/** Reserve work before leaving D1. Bind the claim time in milliseconds at
 * ?1. A lost reply, interrupted call and explicit failure all retry after
 * 5, 10, 20, 40, then 60 minutes. Saturate before a long outage can overflow. */
export const cleanupRetry = `retry_at=?1+min(300000*(1 << min(attempts,4)),3600000),
  attempts=min(31,attempts+1)`;
