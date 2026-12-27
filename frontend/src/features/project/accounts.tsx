import { Address } from "@/components/address";
import {
  DataCell,
  DataRow,
  DataTable,
  type Column,
} from "@/components/data-table";
import { Panel } from "@/components/panel";
import { ShowRest } from "@/components/show-more";
import { UntrustedText } from "@/components/untrusted-text";
import { kindOf, type Labels } from "@/lib/labels";
import { useShortList } from "@/lib/use-short-list";

const TITLE = "Accounts";
const AT_FIRST = 10;

const COLUMNS: Column[] = [
  { label: "Account" },
  { label: "Kind", numeric: true, tight: true },
];

/** The accounts of a project that are known by name. */
export function Accounts({
  accounts,
  names,
}: {
  accounts: string[];
  names: Labels["names"];
}) {
  const list = useShortList(TITLE, {
    total: accounts.length,
    atFirst: AT_FIRST,
  });
  return (
    <Panel title={TITLE}>
      <DataTable columns={COLUMNS} stacks>
        {accounts.slice(0, list.shown).map((address, index) => (
          <DataRow key={address} ref={list.refOf(index)}>
            <DataCell className="w-full max-w-0 stacked:max-w-none stacked:basis-full">
              <Address value={address} />
            </DataCell>
            <DataCell
              numeric
              tight
              className="stacked:ms-0 stacked:pt-1 stacked:text-muted-foreground"
            >
              <UntrustedText
                value={kindOf(address, names.get(address)) ?? ""}
                maxLength={30}
              />
            </DataCell>
          </DataRow>
        ))}
      </DataTable>
      <ShowRest list={list} />
    </Panel>
  );
}
