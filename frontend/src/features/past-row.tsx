import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActionSummary, Part, Sum } from "@/components/action-summary";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { PartNotLoaded } from "@/components/explanation";
import { FunctionChip } from "@/components/op-tag";
import { Skeleton } from "@/components/ui/skeleton";
import { When } from "@/components/when";
import { ValueBar } from "@/features/entity-shell";
import {
  BESIDE_TAG,
  CallLine,
  EntryDetail,
  Fee,
  InOrOut,
  InOrOutCell,
  OpeningRow,
  TypeTag,
} from "@/features/history-table";
import { isContractInvocation, presentOperation } from "@/lib/activity";
import { placedTransactionQuery } from "@/lib/archive-queries";
import { formatMinute } from "@/lib/flow/text";
import { formatTokenDisplay, formatXlmDisplay } from "@/lib/format";
import type { TokenDetails } from "@/lib/holdings";
import type { PastAmount, PastTransaction } from "@/lib/indexer/client";
import { placeText } from "@/lib/ledger-place";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import {
  assetOf,
  isContractToken,
  pastMovements,
  presentPast,
} from "@/lib/past";
import { cn } from "@/lib/utils";

/** What is known of the tokens that contracts keep, by those contracts. */
type Tokens = Map<string, TokenDetails>;

/** Some of a token that a contract keeps, which only its address names safely. */
function ContractSum({
  side: { token, amount },
  tokens,
}: {
  side: PastAmount;
  tokens?: Tokens;
}) {
  const { asset, decimals } = tokens?.get(token) ?? {};
  const size =
    amount === undefined ? undefined : tokens === undefined ? (
      <Skeleton className="inline-block h-4 w-14 align-middle" />
    ) : decimals === undefined ? undefined : (
      formatTokenDisplay(amount, decimals)
    );
  return (
    <Sum size={size}>
      {asset === undefined ? (
        <Address value={token} />
      ) : (
        <AssetLink code={asset.code} issuer={asset.issuer} />
      )}
    </Sum>
  );
}

/** A side of a call, unless what was moved has a name that no token can have. */
function CallSide({
  word,
  side,
  tokens,
}: {
  word: string;
  side?: PastAmount;
  tokens?: Tokens;
}) {
  if (side === undefined) {
    return null;
  }
  const asset = assetOf(side.token);
  if (asset === undefined && !isContractToken(side.token)) {
    return null;
  }
  return (
    <Part word={<span className="text-muted-foreground">{word}</span>}>
      {asset === undefined ? (
        <ContractSum side={side} tokens={tokens} />
      ) : (
        <Sum size={side.amount && formatXlmDisplay(side.amount)}>
          <AssetLink code={asset.code} issuer={asset.issuer} />
        </Sum>
      )}
    </Part>
  );
}

/**
 * A call the way the other rows write it, as far as it is known: the function,
 * and what it took and gave instead of its arguments.
 */
function PastCall({
  past: { source, other, functionName = "", succeeded, sent, received },
  tokens,
}: {
  past: PastTransaction;
  tokens?: Tokens;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Address value={source} />{" "}
      <span className="text-muted-foreground">
        {succeeded ? "called" : "tried to call"}
      </span>{" "}
      {other === undefined ? null : <Address value={other} />}{" "}
      <FunctionChip name={functionName} />{" "}
      <CallSide word="with" side={sent} tokens={tokens} />{" "}
      <CallSide word="for" side={received} tokens={tokens} />
    </p>
  );
}

/**
 * A transaction of which only the gist is at hand. It reads like any other,
 * and opening it loads the rest from the archive, its hash included.
 */
export function PastRow({
  past,
  account,
  tokens,
  hasFee,
}: {
  past: PastTransaction;
  account: string;
  /** missing as long as they are on their way */
  tokens?: Tokens;
  /** whether the table has a column for the fee */
  hasFee: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const summary = useRef<HTMLElement>(null);
  const found = useQuery({
    ...placedTransactionQuery(ACTIVE_NETWORK, past),
    enabled: isOpen,
  });
  const entry = found.data;
  const record = entry?.operations[0];
  const op = presentPast(past);
  const movements = pastMovements(past, account);
  return (
    <OpeningRow
      tag={<TypeTag op={op} failed={!past.succeeded} />}
      inOrOut={
        movements === undefined && entry !== undefined ? (
          <InOrOut
            entry={entry}
            account={account}
            className={cn(BESIDE_TAG, isOpen && "stacked:hidden")}
          />
        ) : (
          <InOrOutCell
            movements={movements}
            className={cn(
              BESIDE_TAG,
              (isOpen || movements === undefined) && "stacked:hidden",
            )}
          >
            {!isOpen ? (
              <button
                type="button"
                aria-label={`open to see what moved on ${formatMinute(past.closedAt)}`}
                onClick={() => {
                  setIsOpen(true);
                  // this button is gone then, and that one closes the row
                  summary.current?.focus({ preventScroll: true });
                }}
                className="touchable text-muted-foreground transition-colors hover:text-foreground"
              >
                open to see
              </button>
            ) : found.isError ? (
              <span className="text-muted-foreground">not known</span>
            ) : (
              <ValueBar className="ms-auto w-28" />
            )}
          </InOrOutCell>
        )
      }
      fee={hasFee ? <Fee record={record} /> : undefined}
      age={<When at={past.closedAt} to={appPath(`/tx/${placeText(past)}`)} />}
      detail={
        entry !== undefined ? (
          <EntryDetail entry={entry} withFee={!hasFee} />
        ) : (
          <div className="py-2">
            {found.isError ? (
              <PartNotLoaded what="this transaction" query={found} />
            ) : (
              <ValueBar className="w-full max-w-[24rem]" />
            )}
          </div>
        )
      }
      isOpen={isOpen}
      onToggle={setIsOpen}
      summary={summary}
    >
      {record !== undefined && isContractInvocation(record) ? (
        <CallLine
          record={record}
          op={presentOperation(record)}
          className="line-clamp-2 group-open:line-clamp-none"
        />
      ) : past.kind === "contract_call" && past.functionName !== undefined ? (
        <PastCall past={past} tokens={tokens} />
      ) : (
        <ActionSummary op={op} opCount={past.operations} />
      )}
    </OpeningRow>
  );
}
