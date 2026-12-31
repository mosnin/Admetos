import { useEffect } from "react";
import { useWebHaptics } from "web-haptics/react";
import { installFeedback } from "./events";

export function Feedback() {
  const { trigger, cancel } = useWebHaptics({ debug:false });
  useEffect(() => installFeedback({ trigger, cancel }), [trigger, cancel]);
  return null;
}
