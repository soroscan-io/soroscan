import { WarningNotice } from "@/components/address-label";
import { WebsiteNotice } from "@/components/website";
import { markOf, useLabels } from "@/lib/labels";
import { addressIn } from "@/lib/project-search";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { classifySearch } from "@/lib/search";

/** Why to stay away from what somebody looks for, whatever is found. */
export function Warnings({ text }: { text: string }) {
  const labels = useLabels();
  const address = addressIn(text);
  const website = reportedWebsiteIn(labels, text);
  return (
    <div
      role="status"
      className="flex basis-full flex-col gap-2 pb-2 empty:hidden"
    >
      {address === undefined ? null : (
        <WarningNotice
          mark={markOf(labels, address)}
          subject={classifySearch(text).type === "asset" ? "token" : "address"}
        />
      )}
      {website === undefined ? null : <WebsiteNotice website={website} />}
    </div>
  );
}
