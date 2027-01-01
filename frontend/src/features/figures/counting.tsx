import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { When } from "@/components/when";
import { ContractName } from "@/features/figures/contract-name";
import { TokenName } from "@/features/figures/kept-amount";
import type { Tokens } from "@/features/figures/use-tokens";
import type { KnownValue } from "@/features/figures/use-value";
import { Brief } from "@/lib/brief";
import { hasUnknownPlace } from "@/lib/figures";
import type { Figures } from "@/lib/indexer/figures";
import { pricelessIn, unprovenIn, unreadIn } from "@/lib/value";

const MOST = 12; // nobody reads hundreds of them

function List({ children }: { children: ReactNode[] }) {
  const others = children.length - MOST;
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-foreground">
      <Brief value>{children.slice(0, MOST)}</Brief>
      {others > 0 ? (
        <span className="text-muted-foreground">and {others} more</span>
      ) : null}
    </span>
  );
}

function Contracts({ of }: { of: string[] }) {
  return (
    <List>
      {of.map((contract) => (
        <ContractName key={contract} value={contract} />
      ))}
    </List>
  );
}

/** How a value in dollars comes about, and what is not in it. */
export function Counting({
  value: { newest, isPatched, isShared, unread: lost },
  figures,
  tokens,
  children,
}: {
  value: KnownValue;
  figures: Figures[];
  tokens: Tokens;
  /** what else there is to say, as more of the same list */
  children?: ReactNode;
}) {
  if (newest === undefined) {
    return null;
  }
  const { unpriced } = newest;
  const priceless = pricelessIn(unpriced);
  const unproven = [...unprovenIn(newest)];
  const placing = new Set(
    figures.filter(hasUnknownPlace).map(({ contract }) => contract),
  );
  const placed = unproven.filter((contract) => placing.has(contract));
  const claimed = unproven.filter((contract) => !placing.has(contract));
  const unread = unreadIn(figures, newest, lost);
  const silent = new Set(
    unpriced.flatMap(({ asset, contract }) =>
      asset === undefined ? contract : [],
    ),
  );
  const has = (kind: Figures["kind"]) =>
    figures.some((one) => one.kind === kind);
  return (
    <details className="group">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground">
        <ChevronRight
          className="size-4 shrink-0 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        How this is counted
      </summary>
      <ul className="flex max-w-2xl flex-col gap-2.5 ps-5.5 pt-3 text-pretty text-muted-foreground">
        <li>
          Each amount is what the contract itself says that it keeps, times what
          its token cost on that day on the exchange built into Stellar. A
          dollar is one USDC here, the digital dollar of Circle. Selling all of
          it at once would bring less.
        </li>
        {children}
        {has("vault") ? (
          <li>
            A vault can place money elsewhere, and then hold little of it
            itself. All of it counts, as much as the vault says that it is.
          </li>
        ) : null}
        <li>
          The value also moves when prices move, while nobody puts anything in
          or takes it out.
        </li>
        {has("lending") ? (
          <li>What is lent out is not in it, because it lies elsewhere.</li>
        ) : null}
        {has("market") ? (
          <li>
            The bets of traders are not in it, because they are no deposits.
          </li>
        ) : null}
        {isShared ? (
          <li>
            Some of these contracts put what they keep into another one of them.
            It counts once, where it lies.
          </li>
        ) : null}
        {priceless.length === 0 ? null : (
          <li>
            Not in it, because there is no price to trust. Either too little of
            it was traded within a week, or nobody knows who issues it:
            <List>
              {priceless.map((token) => (
                <TokenName key={token} token={token} tokens={tokens} />
              ))}
            </List>
          </li>
        )}
        {placed.length === 0 ? null : (
          <li>
            Not in it, or not all of it, because only the place where a vault
            put it says that it is there:
            <Contracts of={placed} />
          </li>
        )}
        {claimed.length === 0 ? null : (
          <li>
            Not in it, or not all of it, because only the contract itself says
            that it is there, and nobody knows its code:
            <Contracts of={claimed} />
          </li>
        )}
        {unread.length === 0 ? null : (
          <li>
            Not in it on any day, because it was not read for more than 7 days:
            <Contracts of={unread} />
          </li>
        )}
        {silent.size === 0 ? null : (
          <li>
            Not in it, because the contract does not say which token it keeps:
            <Contracts of={[...silent]} />
          </li>
        )}
        {isPatched ? (
          <li>
            Not every contract is known on every day. Its last reading then
            stands in for up to 7 days. Before its first one, that one stands in
            as long as it is less than a twentieth of all, and other days are
            left out. So nothing grows only because it was not read before.
          </li>
        ) : null}
        <li>
          Last read <When at={newest.at} />.
        </li>
      </ul>
    </details>
  );
}
