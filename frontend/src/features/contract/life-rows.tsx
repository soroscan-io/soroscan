import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { FilePenLine, FilePlusCorner } from "lucide-react";
import { Address } from "@/components/address";
import { PartNotLoaded } from "@/components/explanation";
import { Day, When } from "@/components/when";
import { HistoryLink } from "@/features/contract/history-link";
import { useContractLife } from "@/features/contract/use-contract-life";
import { Row, ValueBar } from "@/features/entity-shell";
import { Brief } from "@/lib/brief";
import type { ContractExecutable } from "@/lib/contract";
import {
  codeChanges,
  endOf,
  lastRenewal,
  makerOf,
  ownCodeOf,
  pathTo,
} from "@/lib/contract-history";
import { indexerAvailable, type LifeEvent } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import { contractLifeQuery, type ContractInstanceDetails } from "@/lib/queries";

interface LifeProps {
  contractId: string;
  data: ContractInstanceDetails;
}

/** Room for an answer and the line below it, also before they are there. */
function Answer({ children }: { children: ReactNode }) {
  return <div className="min-h-[2lh] @max-[19rem]:min-h-[3lh]">{children}</div>;
}

const WAITING = (
  <>
    <ValueBar className="h-4 w-36" />
    <ValueBar className="h-4 w-52 max-w-full" />
  </>
);

/** The line below an answer. Only a narrow panel breaks it in two. */
function Below({ children }: { children: ReactNode }) {
  return (
    <Brief value>
      {/* on the baseline, another font can make the line higher */}
      <div className="flex items-center gap-x-1.5 text-muted-foreground @max-[19rem]:flex-wrap">
        {children}
      </div>
    </Brief>
  );
}

/** What somebody did and when, for the line below an answer. */
function Deed({ words, event }: { words: string; event: LifeEvent }) {
  return (
    <Below>
      <span className="shrink-0">
        {words} <When at={event.closedAt} to={pathTo(event)} isShort /> by
      </span>
      <Address value={event.source} byName />
    </Below>
  );
}

function Maker({
  contractId,
  data,
  isOfToken,
}: LifeProps & { isOfToken: boolean }) {
  const { changes, now, made, failed, isLooking } = useContractLife(
    contractId,
    data,
  );
  if (made === undefined) {
    if (failed) {
      return (
        <PartNotLoaded
          what={
            now.ownCode === undefined
              ? "who made it"
              : "who made it and whether its code changed"
          }
          query={failed}
        />
      );
    }
    if (changes.data === undefined || isLooking) {
      return WAITING;
    }
    return (
      <>
        Not known yet
        <Below>made on or after {endOf(changes.data)}</Below>
      </>
    );
  }
  return (
    <>
      <div className="flex h-[1lh] items-center">
        <Address value={makerOf(made)} />
      </div>
      <Below>
        <span className="shrink-0">
          on <Day at={made.closedAt} to={pathTo(made)} />
          {made.called !== undefined
            ? " via"
            : isOfToken
              ? ", which anybody could do"
              : ""}
        </span>
        {made.called === undefined ? null : (
          <Address value={made.called} byName />
        )}
      </Below>
    </>
  );
}

const MADE_BY = {
  label: "Made by",
  hint: "Who made this contract, or had another contract make it. That alone gives no say over it: what its maker may do is up to the code.",
};

const SET_UP_BY = {
  label: "Set up by",
  hint: "The contract of a token has to be set up once before anybody can use it. Whoever does that gets no say over the token or its contract.",
};

/** Who made a contract, when, and through which other contract. */
export function MadeByRow({
  isOfToken,
  ...props
}: Parameters<typeof Maker>[0]) {
  return (
    <Row icon={FilePlusCorner} {...(isOfToken ? SET_UP_BY : MADE_BY)}>
      <Answer>
        <Maker isOfToken={isOfToken} {...props} />
      </Answer>
    </Row>
  );
}

function timesText(times: number): string {
  return ["Never", "Once", "Twice"][times] ?? `${times} times`;
}

function Changes({ contractId, data }: LifeProps) {
  const { changes, now, recent, made, failed, isLooking } = useContractLife(
    contractId,
    data,
  );
  if (made === undefined && failed) {
    // the row of its maker offers to try again, for both
    return <span className="text-muted-foreground">Not loaded</span>;
  }
  if (changes.data === undefined || isLooking) {
    return WAITING;
  }
  const known = codeChanges(changes.data, recent, now);
  if (known === undefined) {
    return (
      <>
        Not known yet
        <Below>it takes a few days until this is known</Below>
      </>
    );
  }
  const { times, counted, last } = known;
  const end = endOf(changes.data);
  const upTo =
    counted === "indexed" ? (
      <span className="text-muted-foreground"> up to {end}</span>
    ) : null;
  if (times === 0) {
    return counted === "all" ? (
      <>
        {timesText(0)}
        <Below>it still runs the code it was made with</Below>
      </>
    ) : (
      <>
        No change known{upTo}
        <Below>it runs the code it was made with</Below>
      </>
    );
  }
  return (
    <>
      <HistoryLink isCodeOnly>
        {counted === "some"
          ? `At least ${timesText(times).toLowerCase()}`
          : timesText(times)}
      </HistoryLink>
      {upTo}
      {last !== undefined ? (
        <Deed words={times > 1 ? "last" : ""} event={last} />
      ) : failed ? (
        <PartNotLoaded
          what={times > 1 ? "who did it last" : "who did it"}
          query={failed}
        />
      ) : (
        <Below>since {end}, not known yet by whom</Below>
      )}
    </>
  );
}

/** Whether a contract got other code since it was made, and from whom. */
export function CodeChangedRow({
  executable,
  ...props
}: LifeProps & { executable: ContractExecutable }) {
  if (executable.kind === "stellarAsset") {
    return null; // the network gives all of these the same code
  }
  const ownCode = ownCodeOf(executable);
  return (
    <Row
      icon={FilePenLine}
      label="Code changed"
      hint="Whether it got other code since it was made. New code can do something else with what the contract holds."
    >
      <Answer>
        {ownCode === undefined ? (
          <>
            Not known
            <Below>another contract keeps its code</Below>
          </>
        ) : (
          <Changes {...props} />
        )}
      </Answer>
    </Row>
  );
}

function Keeper({
  contractId,
  data,
  liveUntil,
}: LifeProps & { liveUntil: number }) {
  const { changes, recent, made, isLooking } = useContractLife(
    contractId,
    data,
  );
  const life = useQuery(contractLifeQuery(ACTIVE_NETWORK, contractId));
  // the archive only adds how a new contract began
  const isYoung = made === undefined && (changes.isPending || isLooking);
  if (life.isPending || isYoung) {
    return <ValueBar className="h-4 w-52 max-w-full" />;
  }
  if (life.isError) {
    return <PartNotLoaded what="who keeps it" query={life} />;
  }
  const events = [...(recent?.events ?? []), ...life.data.events];
  const last = lastRenewal(events, liveUntil);
  if (last === undefined) {
    return null;
  }
  if (last === "later") {
    return <Below>given more time since {endOf(life.data)}</Below>;
  }
  return last.what === "created" ? (
    <Below>not extended since it was made</Below>
  ) : (
    <Deed
      words={last.what === "restored" ? "brought back" : "extended"}
      event={last}
    />
  );
}

/** Who gave a contract the time that it has left. */
export function KeptBy(props: Parameters<typeof Keeper>[0]) {
  return indexerAvailable(ACTIVE_NETWORK) ? (
    <div className="min-h-[1lh] @max-[19rem]:min-h-[2lh]">
      <Keeper {...props} />
    </div>
  ) : null;
}
