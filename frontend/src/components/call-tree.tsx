import type { ReactNode } from "react";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { CallSignature } from "@/components/scval-view";
import { ACTIVE_NETWORK } from "@/lib/network";
import { isWellKnown } from "@/lib/market";
import { tokenMove, type TokenMove } from "@/lib/token-move";
import { Tree, TreeElbow, TreeGuide, TreeRow } from "@/components/tree-lines";
import type { TraceCall, TraceEvent } from "@/lib/tx-trace";
import { useFits } from "@/lib/use-fits";
import { cn } from "@/lib/utils";

interface TraceRow {
  key: string;
  depth: number;
  /** for each ancestor column, whether its branch continues below this row */
  guides: boolean[];
  lastSibling: boolean;
  kind: "call" | "event" | "move";
  /** who acted: the caller for a call, the emitter for an event */
  actor?: string;
  /** what a call ran against; an event acts on nothing */
  target?: string;
  signature: ReactNode;
}

/**
 * What a token event did to a balance, said in money rather than in raw
 * stroops, so the tree shows the value moving where it moved.
 */
function MoveLine({ move }: { move: TokenMove }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-mono">{move.amount}</span>{" "}
      <AssetLink
        code={move.code}
        issuer={move.issuer}
        showDomain={!isWellKnown(move)}
      />{" "}
      {move.from === undefined ? null : (
        <>
          <span className="text-muted-foreground">from</span>{" "}
          <Address value={move.from} />{" "}
        </>
      )}
      {move.to === undefined ? null : (
        <>
          <span className="text-muted-foreground">to</span>{" "}
          <Address value={move.to} />
        </>
      )}
    </span>
  );
}

/** An event as the same code expression a call uses, in the event accent. */
export function EventSignature({ event }: { event: TraceEvent }) {
  const [first, ...rest] = event.topics;
  const named = first?.kind === "text" && first.type === "sym";
  return (
    <CallSignature
      variant="event"
      name={named ? first.text : "raised"}
      args={named ? rest : event.topics}
      result={event.data}
    />
  );
}

// the tree is flattened into rows, and the nesting is redrawn with connector
// lines instead of by indenting whole blocks
function flattenCall(
  call: TraceCall,
  caller: string | undefined,
  guides: boolean[],
  lastSibling: boolean,
  depth: number,
  key: string,
): TraceRow[] {
  const rows: TraceRow[] = [
    {
      key,
      depth,
      guides,
      lastSibling,
      kind: "call",
      actor: caller,
      target: call.contract,
      signature: (
        <CallSignature
          name={call.fn}
          args={call.args}
          result={call.result}
          error={call.error}
        />
      ),
    },
  ];
  // a root occupies no column of its own, so it contributes no guide line
  const childGuides = depth === 0 ? [] : [...guides, !lastSibling];
  // a frame's events and its sub-calls happened in one order, so they are
  // put back into it before being drawn; keeping the two lists apart would
  // show a contract's events before work that ran before them
  const children = [
    ...call.events.map((event, index) => ({ event, index, seq: event.seq })),
    ...call.calls.map((sub, index) => ({ call: sub, index, seq: sub.seq })),
  ].sort((left, right) => left.seq - right.seq);

  children.forEach((child, position) => {
    const last = position === children.length - 1;
    if ("event" in child) {
      const move = tokenMove(ACTIVE_NETWORK, child.event);
      rows.push({
        key: `${key}-event-${child.index}`,
        depth: depth + 1,
        guides: childGuides,
        // a movement is the event's child, not its sibling, so it does not
        // make the event carry a line on to a sibling that is not there
        lastSibling: last,
        kind: "event",
        actor: child.event.contract ?? call.contract,
        signature: <EventSignature event={child.event} />,
      });
      if (move !== undefined) {
        rows.push({
          key: `${key}-move-${child.index}`,
          depth: depth + 2,
          guides: last ? childGuides : [...childGuides, true],
          lastSibling: true,
          kind: "move",
          signature: <MoveLine move={move} />,
        });
      }
      return;
    }
    // whatever a contract calls next, it is the one calling
    rows.push(
      ...flattenCall(
        child.call,
        call.contract,
        childGuides,
        last,
        depth + 1,
        `${key}.${child.index}`,
      ),
    );
  });
  return rows;
}

function flatten(calls: TraceCall[], invoker?: string): TraceRow[] {
  return calls.flatMap((call, index) =>
    flattenCall(
      call,
      invoker,
      [],
      index === calls.length - 1,
      0,
      String(index),
    ),
  );
}

function Connectors({ row }: { row: TraceRow }) {
  return (
    <>
      {row.guides.map((continues, level) =>
        continues ? <TreeGuide key={level} level={level} /> : null,
      )}
      {row.depth > 0 ? (
        <TreeElbow level={row.depth - 1} last={row.lastSibling} />
      ) : null}
    </>
  );
}

/**
 * Says that a tree came from the signed authorization data rather than from
 * the execution itself, which is what is left once the meta has aged out of
 * RPC retention.
 */
export function AuthTraceNote() {
  return (
    <p className="pb-3 text-muted-foreground">
      The public servers have no record of how this ran. This is what the sender
      signed for, so calls that needed no signature are missing, and so are the
      answers.
    </p>
  );
}

/**
 * A contract call and everything it set off, read as a sentence: who acted,
 * what they did, against which contract, and with what. The line flows as
 * text rather than as boxes, so a long argument list wraps inside itself
 * instead of pushing the function name onto a line of its own.
 */
export function CallTree({
  calls,
  invoker,
  continuation = false,
}: {
  calls: TraceCall[];
  /** the account that submitted the transaction, so the first call has a caller */
  invoker?: string;
  /**
   * the row above already showed the call this tree is of, so the tree
   * picks up from what that call did rather than repeating it
   */
  continuation?: boolean;
}) {
  const rows = flatten(calls, invoker).filter(
    (row) => !continuation || row.depth > 0,
  );
  // a continuation only has rows to draw when the call above it went on to
  // call something else or raise an event; a leaf call has neither, and the
  // caller decides what, if anything, stands in for the tree here
  if (rows.length === 0) {
    return null;
  }
  return <TraceRows rows={rows} />;
}

function TraceRows({ rows }: { rows: TraceRow[] }) {
  const [watch, fits] = useFits();
  return (
    // a deep tree scrolls in its own place, and never widens the table that
    // it may be part of
    <div
      ref={watch}
      className={cn("contain-inline-size", fits ? null : "overflow-x-auto")}
    >
      {/* the tint of a call reaches a little past the end of a full line */}
      <Tree label="Function calls" className="pe-1.5">
        {rows.map((row) => (
          <TreeRow
            key={row.key}
            depth={row.depth}
            // wide spaces rather than margins, which would indent a line
            // that starts with them
            className="[word-spacing:0.25rem]"
          >
            <Connectors row={row} />
            {row.actor ? <Address value={row.actor} /> : null}{" "}
            {row.kind === "move" ? null : (
              <span className="text-muted-foreground">
                {row.kind === "event" ? "event" : "call"}
              </span>
            )}{" "}
            {row.target ? <Address value={row.target} /> : null} {row.signature}
          </TreeRow>
        ))}
      </Tree>
    </div>
  );
}
