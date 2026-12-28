import {
  DataCell,
  DataRow,
  DataTable,
  type Column,
} from "@/components/data-table";
import { OutsideLink } from "@/components/outside-link";
import { Panel } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import type { Award } from "@/lib/labels";
import { awardWord } from "@/lib/projects";

const COLUMNS: Column[] = [
  { label: "Award" },
  { label: "Round", numeric: true, tight: true },
];

/** What the Stellar Community Fund gave a project, and where the fund says so. */
export function Funding({ awards }: { awards: Award[] }) {
  return (
    <Panel
      title="Funding"
      hint="Awards that the project got from the Stellar Community Fund, which pays for work on Stellar. They do not say how good or how safe it is."
    >
      <DataTable columns={COLUMNS}>
        {awards.map((award) => (
          <DataRow key={`${award.program} ${award.round}`}>
            <DataCell>
              <OutsideLink href={award.source}>{awardWord(award)}</OutsideLink>
            </DataCell>
            <DataCell numeric tight>
              <UntrustedText value={award.round} maxLength={12} />
            </DataCell>
          </DataRow>
        ))}
      </DataTable>
    </Panel>
  );
}
