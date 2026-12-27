import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { Address } from "@/components/address";
import { AddressLabel, WarningNotice } from "@/components/address-label";
import { NotLoaded } from "@/components/explanation";
import { UntrustedText } from "@/components/untrusted-text";
import { WebsiteNotice } from "@/components/website";
import { Calls } from "@/features/contract/calls";
import { ContractDetails } from "@/features/contract/details";
import { Functions, ListSkeleton } from "@/features/contract/functions";
import { ContractStatsSkeleton } from "@/features/contract/stats";
import { Storage } from "@/features/contract/storage";
import { EntityShell, type EntityTab } from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import { truncateMiddle } from "@/lib/format";
import { identiconFace } from "@/lib/identicon";
import { markOf, useLabels, warningOf } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { contractCodeQuery, contractInstanceQuery } from "@/lib/queries";
import { reportedWebsiteIn } from "@/lib/reported-websites";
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
  const mark = markOf(labels, id);
  const { known } = mark;

  const instance = useQuery(contractInstanceQuery(ACTIVE_NETWORK, id));
  const live = instance.data?.instance;
  const wasmHash =
    live?.executable.kind === "wasm" ? live.executable.wasmHash : undefined;
  const code = useQuery({
    ...contractCodeQuery(ACTIVE_NETWORK, wasmHash ?? ""),
    enabled: wasmHash !== undefined,
  });
  const { title, description } = code.data?.notes ?? {};
  const website = reportedWebsiteIn(labels, [title, description].join(" "));
  useSeo({
    title: `Contract ${truncateMiddle(id, 6)} - Soroscan`,
    description:
      "A contract on Stellar: whether its code can change, who is behind it, what it holds, and how much it is used, on Soroscan.",
    noindex: instance.isSuccess && live === undefined,
  });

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
      <ContractDetails
        id={id}
        instance={live}
        data={instance.data}
        code={code}
        functions={functions}
      />,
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
      hasWarning={warningOf(mark) !== undefined}
      identifier={<Address value={id} full byKind />}
      summary={<AddressLabel address={id} />}
      notice={
        <>
          <WarningNotice mark={mark} subject="contract" />
          {mark.report === undefined && website !== undefined ? (
            <WebsiteNotice website={website} whose="that its author names" />
          ) : null}
        </>
      }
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
