import type { Payments } from "@/lib/flow/queries";
import type { PastTransaction } from "@/lib/indexer/client";
import { assetOf } from "@/lib/past";

/** The last thing known of an account that is not there any more. */
export interface LastSign {
  /** RFC 3339 */
  at: string;
  /** whether that closed it; otherwise it is open when that happened */
  isClosing: boolean;
}

/** These succeed only when there is an account at the address they name. */
const NEEDS_ACCOUNT = [
  "create_account",
  "account_merge",
  "payment",
  "path_payment",
  "allow_trust",
  "set_trust_line_flags",
  "clawback",
];

/** Whether there was an account at the address when this succeeded. */
function showsAccount(
  { kind, source, other, sent, received }: PastTransaction,
  address: string,
): boolean {
  if (source === address) {
    return true;
  }
  // a token can go back to its issuer long after that one was closed
  const arrived = assetOf((received ?? sent)?.token ?? "");
  return (
    other === address &&
    NEEDS_ACCOUNT.includes(kind) &&
    arrived?.issuer !== address
  );
}

const MOST_OPENED = 3; // for each a whole ledger has to be loaded

/**
 * Looks through the newest transactions of an address, from the newest on, for
 * the one that closed its account. That one tells about its main operation
 * only, so one with several is opened, for as long as nothing shows that the
 * account was still there.
 */
export async function findLastSign(
  address: string,
  transactions: PastTransaction[],
  closesIt: (transaction: PastTransaction) => Promise<boolean>,
): Promise<LastSign | null> {
  if (transactions.length === 0) {
    return null;
  }
  let opened = 0;
  for (const past of transactions.filter(({ succeeded }) => succeeded)) {
    if (past.kind === "account_merge" && past.source === address) {
      return { at: past.closedAt, isClosing: true };
    }
    if (past.operations > 1) {
      opened += 1;
      const isClosing =
        opened > MOST_OPENED
          ? undefined
          : await closesIt(past).catch(() => undefined);
      if (isClosing) {
        return { at: past.closedAt, isClosing };
      }
      if (isClosing === undefined) {
        break; // it can have been this one
      }
    }
    if (showsAccount(past, address)) {
      break;
    }
  }
  return { at: transactions[0].closedAt, isClosing: false };
}

/**
 * The end of an account that is not there any more, from its payments and from
 * the search. The last merge of the account closed it. Any other payment only
 * shows its address, since a token can go back to an issuer that is closed.
 */
export function lastSignOf(
  { merge, first }: Pick<Payments, "merge" | "first">,
  found?: LastSign | null,
): LastSign | undefined {
  if (merge !== undefined) {
    return { at: merge.at, isClosing: true };
  }
  const isNewer =
    first !== undefined &&
    !(found && Date.parse(found.at) >= Date.parse(first.at));
  return isNewer && !found?.isClosing
    ? { at: first.at, isClosing: false }
    : (found ?? undefined);
}
