import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { Address } from "@/components/address";
import { AddressLabel, ReportNotice } from "@/components/address-label";
import { AssetLink } from "@/components/asset-link";
import { NotLoaded } from "@/components/explanation";
import { Columns } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { AboutContract } from "@/features/contract/about";
import { Calls } from "@/features/contract/calls";
import { Functions, ListSkeleton } from "@/features/contract/functions";
import { LatestCalls } from "@/features/contract/latest-calls";
import {
  ContractStats,
  ContractStatsSkeleton,
} from "@/features/contract/stats";
import { Storage } from "@/features/contract/storage";
import { EntityShell, type EntityTab } from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import { tokenOf } from "@/lib/contract";
import { truncateMiddle } from "@/lib/format";
import { identiconFace } from "@/lib/identicon";
import { indexerAvailable } from "@/lib/indexer/client";
import { useLabels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { contractCodeQuery, contractInstanceQuery } from "@/lib/queries";
import { readId } from "@/lib/search";
import { useSeo } from "@/lib/seo";

function NoContract({ id }: { id: string }) {
  return (
    <Missing
      found={{ type: "contract", value: id }}
      title="There is no contract at this address"
    >
      <p>
        Nobody has deployed one there, as far as the public servers know.
        Compare the first and the last characters with where the address came
        from.
      </p>
    </Missing>
  );
}

function Contract({ id }: { id: string }) {
  const labels = useLabels();
  const known = labels.names.get(id);
  const report = labels.reports.get(id);

  const instance = useQuery(contractInstanceQuery(ACTIVE_NETWORK, id));
  const live = instance.data?.instance;
  const wasmHash =
    live?.executable.kind === "wasm" ? live.executable.wasmHash : undefined;
  const code = useQuery({
    ...contractCodeQuery(ACTIVE_NETWORK, wasmHash ?? ""),
    enabled: wasmHash !== undefined,
  });
  useSeo({
    title: `Contract ${truncateMiddle(id, 6)} - Soroscan`,
    description:
      "A Soroban smart contract on Soroscan: invocations, storage, and events, decoded.",
    noindex: instance.isSuccess && live === undefined,
  });

  const token = live && tokenOf(live);
  const { title, description } = code.data?.notes ?? {};

  const tabsWith = (
    details: ReactNode,
    functions: ReactNode,
    storage: ReactNode,
  ): EntityTab[] => [
    { value: "details", label: "Details", content: details },
    {
      value: "invocations",
      label: "Calls",
      content: (
        <Calls
          contractId={id}
          functionNames={
            code.data?.interface?.functions.map(({ name }) => name) ?? []
          }
        />
      ),
    },
    { value: "interface", label: "Functions", content: functions },
    { value: "storage", label: "Storage", content: storage },
  ];

  let tabs: EntityTab[] | undefined;
  if (instance.isPending) {
    tabs = tabsWith(
      <ContractStatsSkeleton />,
      <ListSkeleton title="Functions" />,
      <ListSkeleton title="Storage" />,
    );
  } else if (instance.isSuccess && live !== undefined) {
    const functions = <Functions executable={live.executable} code={code} />;
    tabs = tabsWith(
      <>
        <ContractStats contractId={id} data={instance.data} code={code.data} />
        <Columns
          aside={
            <AboutContract instance={live} data={instance.data} code={code} />
          }
        >
          {indexerAvailable(ACTIVE_NETWORK) ? (
            <LatestCalls contractId={id} />
          ) : (
            functions
          )}
        </Columns>
      </>,
      functions,
      <Storage instance={live} />,
    );
  }

  return (
    <EntityShell
      title={
        known === undefined ? (
          "Contract"
        ) : (
          <UntrustedText value={known.name} maxLength={60} />
        )
      }
      art={identiconFace(id) ?? undefined}
      isReported={report !== undefined}
      identifier={<Address value={id} full byKind />}
      summary={
        <>
          <AddressLabel address={id} />
          {token === undefined ? null : (
            <p className="flex flex-wrap items-center gap-x-1.5">
              Lets other contracts hold and move the token{" "}
              <AssetLink {...token} />
            </p>
          )}
          {title === undefined && description === undefined ? null : (
            <p className="max-w-prose text-pretty text-muted-foreground">
              Its author says:{" "}
              <UntrustedText
                value={[title, description]
                  .filter((part) => part !== undefined)
                  .join(". ")}
                maxLength={300}
              />
            </p>
          )}
        </>
      }
      notice={report === undefined ? null : <ReportNotice report={report} />}
      tabs={tabs}
    >
      {tabs !== undefined ? null : instance.isError ? (
        <NotLoaded what="this contract" query={instance} />
      ) : (
        <NoContract id={id} />
      )}
    </EntityShell>
  );
}

export function ContractPage() {
  const { contractId = "" } = useParams();
  return readId(contractId)?.type === "contract" ? (
    <Contract key={contractId} id={contractId} />
  ) : (
    <InvalidEntity expected="contract" value={contractId} />
  );
}
