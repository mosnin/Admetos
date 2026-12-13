// The owner's unsaved Slack channel choice (ADR 0069). A draft remembers the revision it was started on and is
// saved under that revision only, so a choice changed elsewhere meanwhile is refused as stale rather than
// overwritten. A refresh with no draft only updates the view; a draft is never merged with a newer choice.
import type { ClientErrorCode } from "../client/port";
import type { SlackChoice } from "../client/types";

export interface SlackDraft {
  channels: string[];
  /** The revision the draft was started on; the one a save sends. */
  revision: number;
}

/** Toggle a channel, starting the draft from what the owner was shown when there is none yet. */
export function toggleSlackDraft(draft: SlackDraft | null, shown: SlackChoice, ch: string): SlackDraft {
  const base = draft ?? { channels: shown.selected, revision: shown.revision };
  return { ...base, channels: base.channels.includes(ch) ? base.channels.filter((x) => x !== ch) : [...base.channels, ch] };
}

/** Whether the draft differs from the choice it was started on. */
export function slackDraftChanged(draft: SlackDraft | null, shown: SlackChoice): boolean {
  return draft !== null && (draft.channels.length !== shown.selected.length || draft.channels.some((ch) => !shown.selected.includes(ch)));
}

/** After a refused save: a stale one is discarded, so the owner starts again from the fresh choice. */
export function slackDraftAfterError(draft: SlackDraft, code: ClientErrorCode | undefined): SlackDraft | null {
  return code === "conflict" ? null : draft;
}
