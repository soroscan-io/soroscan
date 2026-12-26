import { ArrowRight } from "lucide-react";
import { Link } from "react-router";
import { Address } from "@/components/address";
import { ReportNotice } from "@/components/address-label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { UntrustedText } from "@/components/untrusted-text";
import { useFlowScene } from "@/features/account/flow/context";
import { LookAlikeWarning } from "@/features/account/flow/warning";
import type { Party } from "@/lib/flow/parties";
import { codeOf, count, formatMinute } from "@/lib/flow/text";
import type { Money, Transfer } from "@/lib/flow/transfers";
import { formatAmount } from "@/lib/format";
import { kindOf } from "@/lib/labels";
import { appPath } from "@/lib/network";

function Amount({ money }: { money: Money }) {
  return (
    <span className="tabular-nums">
      {formatAmount(String(money.stroops))}{" "}
      <UntrustedText value={codeOf(money.asset)} maxLength={12} />
    </span>
  );
}

function PaymentLine({ transfer }: { transfer: Transfer }) {
  const { sent, received } = transfer;
  return (
    <Link
      to={appPath(`/tx/${transfer.txHash}`)}
      className="flex flex-wrap items-baseline justify-between gap-x-4 rounded-md px-2 py-1.5 transition-colors hover:bg-muted"
    >
      <span className="flex flex-wrap items-center gap-x-1.5 font-medium">
        <Amount money={sent} />
        {sent.asset === received.asset ? null : (
          <>
            <ArrowRight
              className="size-3.5 text-muted-foreground"
              aria-label="became"
            />
            <Amount money={received} />
          </>
        )}
      </span>
      <span className="text-link">{formatMinute(transfer.at)}</span>
    </Link>
  );
}

/** Every payment behind a card, each with the way to its transaction. */
export function PaymentsPopover({
  party,
  isTrade,
}: {
  party: Party;
  isTrade: boolean;
}) {
  const { flow } = useFlowScene();
  const { address, asset, transfers } = party;
  const known = flow.labels.names.get(address);
  const report = flow.labels.reports.get(address);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="pointer-events-auto relative rounded-sm underline decoration-dotted underline-offset-3 outline-none after:absolute after:-inset-x-1 after:-inset-y-2 after:content-[''] hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {count(transfers.length, isTrade ? "time" : "payment")}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={16}
        // the first link in here would open its tooltip over the list
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className="w-[min(26rem,calc(100vw-2rem))] gap-0 p-0"
      >
        <div className="flex flex-col gap-1 border-b px-4 py-3">
          {known === undefined ? null : (
            <p className="font-medium">
              <UntrustedText value={known.name} maxLength={60} />{" "}
              <span className="font-normal text-muted-foreground">
                {kindOf(address, known)}
              </span>
            </p>
          )}
          <Address value={address} full />
          {isTrade || address.startsWith("C") ? null : (
            <Link
              to={appPath(`/account/${address}?tab=flow&asset=${asset}`)}
              className="self-start text-link transition-colors hover:text-link-hover"
            >
              Start from this account
            </Link>
          )}
        </div>
        {isTrade ? null : report === undefined ? (
          <LookAlikeWarning
            original={flow.lookAlikes.get(address)}
            className="border-b px-4 py-3"
          />
        ) : (
          <ReportNotice report={report} className="rounded-none border-b" />
        )}
        <ul className="max-h-72 overflow-y-auto p-2">
          {transfers.map((transfer, index) => (
            <li key={`${transfer.id}-${index}`}>
              <PaymentLine transfer={transfer} />
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
