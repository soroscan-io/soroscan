import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { CirclePause } from "lucide-react";
import { InfoHint } from "@/components/info-hint";
import { States } from "@/features/state/states";
import type { ContractState } from "@/lib/contract-state";
import { formatAgo } from "@/lib/format";
import { ACTIVE_NETWORK } from "@/lib/network";
import { sinceQuery } from "@/lib/state-queries";
import { useNow } from "@/lib/use-now";

function Mark({ contract, state }: { contract: string; state: ContractState }) {
  const { data: since } = useQuery(sinceQuery(ACTIVE_NETWORK, contract, state));
  const now = useNow();
  const { stopped, goesOn } = state;
  return (
    <InfoHint
      icon={CirclePause}
      label={`Paused: ${stopped}`}
      className="text-amber-700 hover:text-amber-800 dark:text-amber-400 dark:hover:text-amber-300"
    >
      {stopped === "Paused" ? "This contract is paused" : stopped}
      {since ? `, paused ${formatAgo(since.at, now)}` : null}. {goesOn}
    </InfoHint>
  );
}

/** The sign beside the name of a contract that is stopped, if it is. */
export function PausedMark({ contract }: { contract: string }) {
  const state = use(States).get(contract);
  return state?.stopped === undefined ? null : (
    <Mark contract={contract} state={state} />
  );
}
