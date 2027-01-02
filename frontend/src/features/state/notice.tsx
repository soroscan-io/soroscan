import { useQuery } from "@tanstack/react-query";
import { Notice } from "@/components/notice";
import { When } from "@/components/when";
import type { ContractState } from "@/lib/contract-state";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { sinceQuery } from "@/lib/state-queries";

/** Says on the page of a contract that it is stopped. */
export function StoppedNotice({
  contract,
  state,
}: {
  contract: string;
  state: ContractState;
}) {
  const { data: since } = useQuery(sinceQuery(ACTIVE_NETWORK, contract, state));
  return (
    <Notice>
      {state.stopped} right now.
      {since ? (
        <>
          {" "}
          Paused <When at={since.at} to={appPath(`/tx/${since.txHash}`)} />.
        </>
      ) : null}{" "}
      {state.goesOn}
    </Notice>
  );
}
