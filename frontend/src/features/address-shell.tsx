import type { ReactNode } from "react";
import { Address } from "@/components/address";
import { MemoNotice, Owner, WarningNotice } from "@/components/address-label";
import { OutsideLink } from "@/components/outside-link";
import { UntrustedText } from "@/components/untrusted-text";
import { EntityShell, Facts, type EntityTab } from "@/features/entity-shell";
import { truncateMiddle } from "@/lib/format";
import { identiconFace } from "@/lib/identicon";
import { kindOf, listForm, markOf, useLabels, warningOf } from "@/lib/labels";

const SORTS = { account: "Account", contract: "Contract" };

/**
 * The frame of a page about one address: what it is, whose it is, and how
 * that is known.
 */
export function AddressShell({
  address,
  shown = address,
  sort,
  notice,
  questions,
  tabs,
  children,
}: {
  address: string;
  /** as it was given, which may name a part of the account */
  shown?: string;
  sort: keyof typeof SORTS;
  /** what else to warn about */
  notice?: ReactNode;
  questions?: string[];
  tabs?: EntityTab[];
  children?: ReactNode;
}) {
  const mark = markOf(useLabels(), address);
  const { known } = mark;
  const isUnsafe = warningOf(mark) !== undefined;
  const isReplaced = known?.tags?.includes("old") && !isUnsafe;
  return (
    <EntityShell
      title={
        known === undefined ? (
          SORTS[sort]
        ) : (
          <UntrustedText value={known.name} maxLength={60} />
        )
      }
      about={
        <Facts>
          {known === undefined ? null : (
            <span>
              {kindOf(address, known)} {sort}
              {isReplaced ? ", replaced by a newer one" : ""}
            </span>
          )}
          <Owner address={address} isTitle>
            <span>Name not known</span>
            <OutsideLink
              href={listForm("name", {
                subject: truncateMiddle(address, 6),
                address,
              })}
            >
              Suggest one
            </OutsideLink>
          </Owner>
        </Facts>
      }
      identifier={<Address value={shown} full byKind />}
      art={identiconFace(address) ?? undefined}
      hasWarning={isUnsafe}
      notice={
        <>
          <WarningNotice mark={mark} subject={sort} />
          {known?.tags?.includes("memo-required") ? <MemoNotice /> : null}
          {notice}
        </>
      }
      questions={questions}
      tabs={tabs}
    >
      {children}
    </EntityShell>
  );
}
