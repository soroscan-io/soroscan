import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { Address } from "@/components/address";
import {
  Explanation,
  NotLoaded,
  PartNotLoaded,
} from "@/components/explanation";
import { WebsiteNotice } from "@/components/website";
import { Day } from "@/components/when";
import { AddressShell } from "@/features/address-shell";
import { Calls } from "@/features/contract/calls";
import { ContractDetails } from "@/features/contract/details";
import { Functions, ListSkeleton } from "@/features/contract/functions";
import { ContractHistory } from "@/features/contract/history";
import { ContractStatsSkeleton } from "@/features/contract/stats";
import { Storage } from "@/features/contract/storage";
import { HISTORY_TAB } from "@/features/contract/use-history-filter";
import { ValueBar, type EntityTab } from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import { useContractState } from "@/features/state/use-state";
import { questionsAbout } from "@/lib/ai/questions";
import { Brief } from "@/lib/brief";
import { makerOf, pathTo } from "@/lib/contract-history";
import { indexerAvailable } from "@/lib/indexer/client";
import { markOf, projectOf, useLabels } from "@/lib/labels";
import { ACTIVE_NETWORK } from "@/lib/network";
import { contractText } from "@/lib/page-texts";
import {
  contractCodeQuery,
  contractInstanceQuery,
  contractLifeQuery,
} from "@/lib/queries";
import { reportedWebsiteIn } from "@/lib/reported-websites";
import { readId } from "@/lib/search";
import { useSeo } from "@/lib/seo";

/** For an address where the public servers have no contract now. */
function NoContract({ id }: { id: string }) {
  const hasIndex = indexerAvailable(ACTIVE_NETWORK);
  const life = useQuery({
    ...contractLifeQuery(ACTIVE_NETWORK, id, { what: "changed" }),
    enabled: hasIndex,
  });
  if (hasIndex && life.isPending) {
    return (
      <div className="flex max-w-2xl flex-col gap-2">
        <ValueBar className="w-72 max-w-full" />
        <ValueBar className="h-4 w-full" />
      </div>
    );
  }
  const made = life.data?.made;
  if (made !== undefined) {
    return (
      <Explanation title="The public servers do not have this contract now">
        <p>
          It was made on <Day at={made.closedAt} to={pathTo(made)} /> by{" "}
          <Brief value>
            <Address value={makerOf(made)} />
          </Brief>
          . What it holds and runs cannot be read at the moment.
        </p>
      </Explanation>
    );
  }
  return (
    <Missing
      found={{ type: "contract", value: id }}
      title="There is no contract at this address"
      next={
        life.isError ? (
          <PartNotLoaded what="whether there was one before" query={life} />
        ) : null
      }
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
  const instance = useQuery(contractInstanceQuery(ACTIVE_NETWORK, id));
  const live = instance.data?.instance;
  const wasmHash =
    live?.executable.kind === "wasm" ? live.executable.wasmHash : undefined;
  const code = useQuery({
    ...contractCodeQuery(ACTIVE_NETWORK, wasmHash ?? ""),
    enabled: wasmHash !== undefined,
  });
  const { title, description } = code.data?.notes ?? {};
  const state = useContractState(id, live, code.data?.interface);
  const isReported = labels?.reports.has(id) ?? false;
  const website = reportedWebsiteIn(labels, [title, description].join(" "));
  useSeo({
    ...contractText(id, markOf(labels, id), projectOf(labels, id)),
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
    ...(indexerAvailable(ACTIVE_NETWORK)
      ? [
          {
            value: HISTORY_TAB,
            label: "History",
            content: <ContractHistory contractId={id} data={instance.data} />,
          },
        ]
      : []),
    { value: "interface", label: "Functions", content: functions },
    { value: "storage", label: "Storage", content: storage },
  ];

  let tabs: EntityTab[] | undefined;
  if (instance.isPending) {
    tabs = tabsWith(
      // the end of the page would jump as soon as anything comes
      <div className="min-h-dvh">
        <ContractStatsSkeleton />
      </div>,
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
    <AddressShell
      address={id}
      sort="contract"
      notice={
        isReported || website === undefined ? null : (
          <WebsiteNotice website={website} whose="that its author names" />
        )
      }
      questions={
        instance.isSuccess && live === undefined
          ? undefined
          : questionsAbout({
              kind: "contract",
              isReported,
              isStopped: state?.stopped !== undefined,
            })
      }
      tabs={tabs}
    >
      {tabs !== undefined ? null : instance.isError ? (
        <NotLoaded what="this contract" query={instance} />
      ) : (
        <NoContract id={id} />
      )}
    </AddressShell>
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
