import { Fragment } from "react";
import { ContractName } from "@/features/figures/contract-name";
import type { Figures } from "@/lib/indexer/figures";
import { useLabels } from "@/lib/labels";

/** Which contracts count for a project, and how others came to be among them. */
export function WhichContracts({ figures }: { figures: Figures[] }) {
  const { names } = useLabels();
  const makers = new Set(
    figures.flatMap(({ of, isOpen }) => (isOpen && of) || []),
  );
  const hasOwnName = figures.some(
    ({ contract, name }) => name !== undefined && !names.has(contract),
  );
  return (
    <>
      <li>
        Only contracts that Soroscan knows are counted. Those are the ones on
        its public list, and the ones that a contract on that list names. If the
        project has more, there is more money than this.
        {figures.some(({ of }) => of !== undefined)
          ? " Those that keep little are read once a day, the others every hour."
          : null}
      </li>
      {hasOwnName ? (
        <li>
          A contract that is not on the list goes by its address. What it calls
          itself is its own choice, and nobody has checked it.
        </li>
      ) : null}
      {makers.size === 0 ? null : (
        <li>
          Anybody can create a contract with{" "}
          {[...makers].map((maker, index) => (
            <Fragment key={maker}>
              {index === 0 ? null : " or "}
              <ContractName value={maker} />
            </Fragment>
          ))}
          , so some of these can be the work of others than the project.
        </li>
      )}
    </>
  );
}
