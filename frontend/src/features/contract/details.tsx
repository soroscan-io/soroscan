import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Notice } from "@/components/notice";
import { Columns } from "@/components/panel";
import { AboutContract } from "@/features/contract/about";
import { Behind } from "@/features/contract/behind";
import { FirstPartSkeleton, Holdings } from "@/features/contract/holdings";
import { LatestCalls } from "@/features/contract/latest-calls";
import { ContractStats } from "@/features/contract/stats";
import { useBuildProof } from "@/features/contract/use-build-proof";
import { useLatestCalls } from "@/features/contract/use-latest-calls";
import { ContractFigures } from "@/features/figures/contract-figures";
import { useContractFigures } from "@/features/figures/use-contract-figures";
import { StoppedNotice } from "@/features/state/notice";
import { useContractState } from "@/features/state/use-state";
import { tokenOf, type ContractInstance } from "@/lib/contract";
import { inChargeOf } from "@/lib/contract-admin";
import { contractLife } from "@/lib/contract-life";
import { indexerAvailable } from "@/lib/indexer/client";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  holdingsQuery,
  type ContractCodeDetails,
  type ContractInstanceDetails,
} from "@/lib/queries";
import { cn } from "@/lib/utils";

/** Whether a contract can be trusted, what it holds, and what it is used for. */
export function ContractDetails({
  id,
  instance,
  data,
  code,
  functions,
}: {
  id: string;
  instance: ContractInstance;
  data: ContractInstanceDetails;
  code: UseQueryResult<ContractCodeDetails>;
  /** stands in for the calls on a network where nobody counts them */
  functions: ReactNode;
}) {
  const { executable } = instance;
  const { liveUntilLedgerSeq: liveUntil, latestLedger } = data;
  const notes = code.data?.notes ?? {};
  const holdings = useQuery(holdingsQuery(ACTIVE_NETWORK, id, instance));
  const figures = useContractFigures(id);
  const state = useContractState(id, instance, code.data?.interface);
  const calls = useLatestCalls(id).query;
  const proof = useBuildProof(executable, notes);
  const hasIndex = indexerAvailable(ACTIVE_NETWORK);

  const token = tokenOf(instance);
  const inCharge = inChargeOf(instance);
  const { repository, title, description } = notes;
  const isAnythingKnown = [
    token,
    inCharge,
    repository,
    title,
    description,
  ].some((part) => part !== undefined);
  const isArchived =
    liveUntil !== undefined && contractLife(liveUntil, latestLedger) === null;

  // a part waits until those above it are as tall as they will be, so that
  // nothing moves away from whoever reads it already
  const isCodeKnown = executable.kind === "stellarAsset" || !code.isPending;
  const { isHolding } = figures;
  const isUseKnown =
    !isHolding && !holdings.isPending && !(hasIndex && calls.isPending);
  const UNLESS_BELOW = "max-lg:hidden";

  return (
    <>
      <ContractStats contractId={id} executable={executable} code={code} />
      {isArchived ? (
        <Notice>
          Nobody paid to keep this contract ready, so it is archived. It is not
          gone: whoever uses it next pays to bring it back.
        </Notice>
      ) : null}
      {state?.stopped === undefined ? null : (
        <StoppedNotice contract={id} state={state} />
      )}
      <Columns
        lead={
          hasIndex || isAnythingKnown ? (
            <Behind
              contractId={id}
              data={data}
              executable={executable}
              token={token}
              inCharge={inCharge}
              notes={notes}
              proof={proof}
            />
          ) : null
        }
        aside={
          isCodeKnown ? (
            <div className={isUseKnown ? undefined : UNLESS_BELOW}>
              <AboutContract
                contractId={id}
                instance={instance}
                data={data}
                code={code}
                state={state}
              />
            </div>
          ) : null
        }
      >
        <div
          className={cn(
            "flex min-w-0 flex-col gap-10",
            !isCodeKnown && UNLESS_BELOW,
            // or the end of the page would jump with everything that comes
            (isHolding || holdings.isPending) && "min-h-[70dvh]",
          )}
        >
          {figures.isExpected && figures.query.isLoading ? (
            <FirstPartSkeleton />
          ) : (
            <ContractFigures contractId={id} known={figures} />
          )}
          {/* what is above it can still turn out to be of any length */}
          {isHolding &&
          (figures.query.isLoading ||
            figures.figures?.kind === "lending") ? null : (
            <Holdings contractId={id} query={holdings} isWaiting={isHolding} />
          )}
          {holdings.isPending || isHolding ? null : hasIndex ? (
            <LatestCalls contractId={id} />
          ) : (
            functions
          )}
        </div>
      </Columns>
    </>
  );
}
