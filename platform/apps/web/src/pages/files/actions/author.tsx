import type { DriveItem } from "../../../client/types";
import { authorOf } from "./people";
import { Avatar } from "../../../components/ui";
import { Person, Bot, Upload } from "../../../components/icons";
import { BrandLogo } from "../../../components/brand-logo";

export function Author({ d, compact = false }: { d: DriveItem; compact?: boolean }) {
  const label = authorOf(d);
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      {d.by.kind === "user" ? (
        d.by.name ? (
          <Avatar actor={{ type: "user", name: d.by.name }} size={20} />
        ) : (
          <span className="feed-bot rounded-full !size-5">
            <Person size={12} />
          </span>
        )
      ) : d.by.kind === "agent" ? (
        <span className="feed-bot rounded-full !size-5">
          <Bot size={12} />
        </span>
      ) : d.by.kind === "link" ? (
        <span className="feed-bot rounded-full !size-5">
          <Upload size={12} />
        </span>
      ) : (
        <BrandLogo brand={d.app} size={20} />
      )}
      <bdi title={label} className={`truncate ${d.by.name ? "" : "text-muted-foreground"}`}>
        {compact && d.by.self && d.by.kind === "user" ? "You" : label}
      </bdi>
    </span>
  );
}
