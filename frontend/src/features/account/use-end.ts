import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { IS_INDEXED } from "@/features/account/use-history-page";
import { paymentsQuery, type Payments } from "@/lib/flow/queries";
import { lastSignQuery } from "@/lib/history-queries";
import { lastSignOf, type LastSign } from "@/lib/last-sign";
import { ACTIVE_NETWORK } from "@/lib/network";

/** What became of an account that is not there. */
interface End {
  /** the last thing known of it; missing where there is no sign of any */
  last?: LastSign;
  isPending: boolean;
  /** what moved money to or from it, as far back as Horizon goes */
  payments: UseQueryResult<Payments>;
  /** what went through everything else */
  search: UseQueryResult<LastSign | null>;
}

/** Looks for traces of an account, once it is known to be missing. */
export function useEnd(address: string, isMissing: boolean): End {
  const payments = useQuery({
    ...paymentsQuery(ACTIVE_NETWORK, { address, order: "desc", pages: 1 }),
    enabled: isMissing,
  });
  const search = useQuery({
    ...lastSignQuery(ACTIVE_NETWORK, address),
    enabled: isMissing && IS_INDEXED,
  });
  const last = lastSignOf(payments.data ?? {}, search.data);
  return {
    last,
    isPending:
      isMissing &&
      !last?.isClosing &&
      (payments.isPending || (IS_INDEXED && search.isPending)),
    payments,
    search,
  };
}
