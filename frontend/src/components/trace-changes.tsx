import { Link } from "react-router";
import { Address } from "@/components/address";
import { ScValView } from "@/components/scval-view";
import { StepGroup } from "@/components/step-group";
import { truncateMiddle } from "@/lib/format";
import { appPath } from "@/lib/network";
import type { TraceStateChange, TraceTtl } from "@/lib/tx-trace";

const STATE_CHANGE_STYLES: Record<TraceStateChange["kind"], string> = {
  created: "text-emerald-800 dark:text-emerald-400",
  updated: "text-muted-foreground",
  restored: "text-sky-800 dark:text-sky-400",
  removed: "text-destructive",
};

// the lines flow as text, with the wide spaces of the call tree
const SENTENCE = "[word-spacing:0.25rem]";
const LITERAL = "font-mono [word-spacing:normal]";

/** A storage write as a sentence, like everything else a call did. */
function StateChange({ change }: { change: TraceStateChange }) {
  return (
    <span className={SENTENCE}>
      {change.contract ? <Address value={change.contract} /> : null}{" "}
      <span className={STATE_CHANGE_STYLES[change.kind]}>{change.kind}</span>{" "}
      {change.durability ? (
        <span className="text-muted-foreground">{change.durability}</span>
      ) : null}{" "}
      <span className="text-muted-foreground">data</span>{" "}
      {change.key ? (
        <code className={LITERAL}>
          <ScValView value={change.key} />
        </code>
      ) : null}{" "}
      {change.value === undefined ? null : (
        <>
          <span className="text-muted-foreground">=</span>{" "}
          <code className={LITERAL}>
            <ScValView value={change.value} />
          </code>
        </>
      )}
    </span>
  );
}

/**
 * What a transaction wrote to storage. The meta has it as one flat list for
 * the whole transaction, not tagged with which call made it the way calls
 * and events are, so this shows all of it rather than picking a call to
 * blame.
 */
export function StateChanges({
  label,
  changes,
}: {
  label?: string;
  changes: TraceStateChange[];
}) {
  return (
    <StepGroup label={label}>
      {changes.map((change, index) => (
        <StateChange key={index} change={change} />
      ))}
    </StepGroup>
  );
}

function Lifetime({ ttl }: { ttl: TraceTtl }) {
  return (
    <span className={SENTENCE}>
      {ttl.contract ? <Address value={ttl.contract} /> : null}{" "}
      <span className="text-muted-foreground">
        {ttl.entry ?? "ledger"} entry
      </span>{" "}
      <span className="font-mono text-muted-foreground">
        {truncateMiddle(ttl.keyHash, 8)}
      </span>{" "}
      <span className="text-muted-foreground">kept until ledger</span>{" "}
      <Link
        to={appPath(`/ledger/${ttl.liveUntilLedger}`)}
        className="font-mono text-link transition-colors hover:text-link-hover"
      >
        {ttl.liveUntilLedger.toLocaleString("en-US")}
      </Link>
    </span>
  );
}

/** How long a transaction asked the ledger to keep what is stored. */
export function StorageLifetimes({
  label,
  extensions,
}: {
  label?: string;
  extensions: TraceTtl[];
}) {
  return (
    <StepGroup label={label}>
      {extensions.map((ttl, index) => (
        <Lifetime key={index} ttl={ttl} />
      ))}
    </StepGroup>
  );
}
