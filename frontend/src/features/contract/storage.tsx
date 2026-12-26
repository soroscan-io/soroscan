import { Panel } from "@/components/panel";
import { ScValView } from "@/components/scval-view";
import type { ContractInstance } from "@/lib/contract";
import type { ScDisplay } from "@/lib/scval";

function StorageEntry({
  entry,
}: {
  entry: { key: ScDisplay; value: ScDisplay };
}) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 font-mono wrap-break-word">
        <ScValView value={entry.key} />
      </code>
      <span className="text-muted-foreground">=</span>
      <code className="min-w-0 font-mono wrap-break-word">
        <ScValView value={entry.value} />
      </code>
    </span>
  );
}

/** What a contract keeps right next to itself, which is not all it keeps. */
export function Storage({ instance }: { instance: ContractInstance }) {
  return (
    <Panel
      title="Storage"
      hint="What the contract keeps right next to itself. It can keep more under keys of its own choosing, which nobody can list without knowing them."
    >
      {instance.storage.length === 0 ? (
        <p className="text-muted-foreground">
          This contract keeps nothing right next to itself.
        </p>
      ) : (
        <ol className="divide-y divide-border/60">
          {instance.storage.map((entry, index) => (
            <li key={index} className="py-2.5">
              <StorageEntry entry={entry} />
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
