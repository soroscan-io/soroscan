import { use } from "react";
import { Address } from "@/components/address";
import { Identicon } from "@/components/identicon";
import { UntrustedText } from "@/components/untrusted-text";
import { OwnNamesContext, PairsContext } from "@/features/figures/own-names";
import { Brief } from "@/lib/brief";
import { useMark } from "@/lib/labels";
import { cn } from "@/lib/utils";

/**
 * A contract by its name on the list. One that is not there goes by its
 * address: a swap pool with the tokens it holds, and others with what they
 * call themselves, told as their own words.
 */
export function ContractName({
  value,
  isOneLine = false,
}: {
  value: string;
  /** cuts off what has no room instead of going on below */
  isOneLine?: boolean;
}) {
  const own = use(OwnNamesContext).get(value);
  const pair = use(PairsContext).get(value);
  const { known } = useMark(value);
  if (known !== undefined || (own === undefined && pair === undefined)) {
    return (
      <Brief value>
        <Address value={value} byName />
      </Brief>
    );
  }
  const words = "max-w-full min-w-0 truncate";
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-baseline gap-x-2",
        isOneLine ? "align-top" : "flex-wrap",
      )}
    >
      {pair === undefined ? null : (
        <span className="inline-flex max-w-full min-w-0 items-baseline gap-x-1.5">
          <Identicon address={value} className="self-center" />
          <span className={words}>
            <UntrustedText value={pair} maxLength={40} />
            <span className={cn(isOneLine && "@max-md:hidden")}> pool</span>
          </span>
        </span>
      )}
      <span className="shrink-0">
        <Brief value>
          <Address value={value} byName isBare={pair !== undefined} />
        </Brief>
      </span>
      {pair !== undefined || own === undefined ? null : (
        <span className={cn(words, "text-muted-foreground")}>
          calls itself{" "}
          <UntrustedText
            value={own}
            maxLength={60}
            className="text-foreground"
          />
        </span>
      )}
    </span>
  );
}
