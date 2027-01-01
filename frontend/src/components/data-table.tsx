import type { ComponentProps, ReactNode, Ref } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useFits } from "@/lib/use-fits";
import { cn } from "@/lib/utils";

export interface Column {
  label: string;
  /** stands in for the label, for a title that can be pressed */
  title?: ReactNode;
  /** right-aligned, for amounts and other figures read from their end */
  numeric?: boolean;
  /** shrink to the content, so a short column leaves no gap beside it */
  tight?: boolean;
  /** gets a line of its own where the rows are stacked */
  below?: boolean;
  /** which way it puts the rows in order, if it does */
  sorted?: "ascending" | "descending";
  /** for a column with a width of its own, or one that is not always there */
  className?: string;
}

const STACKED =
  "stacked:block stacked:[&_td]:px-0 stacked:[&_tbody]:block stacked:[&_thead]:hidden stacked:[&_tr]:flex stacked:[&_tr]:flex-wrap stacked:[&_tr]:gap-x-3 stacked:[&_tr]:px-3 stacked:[&_tr]:pb-3 stacked:[&_tr]:border-b stacked:[&_tr]:border-border/50 stacked:[&_tr:last-child]:border-b-0 stacked:[&_tr>td]:w-auto stacked:[&_tr>td]:min-w-0 stacked:[&_tr>td]:border-b-0 stacked:[&_tr>td]:pb-0";

const BELOW = "stacked:order-last stacked:basis-full stacked:pt-3";

/** A word that says in a stacked row what the header says elsewhere. */
export function StackedWord({ children }: { children: ReactNode }) {
  return (
    // two fonts in one line sit a pixel apart on some systems, and a full line
    // height would make the row taller by it
    <span className="hidden font-sans leading-none text-muted-foreground stacked:inline">
      {children}
    </span>
  );
}

/**
 * The one tabular surface of the site: a header band with rounded top
 * corners, rows that separate with a rule, and a hover that bleeds past the
 * text column so the row reads as one target. Every table goes through here
 * so none of them can drift from the others.
 */
export function DataTable({
  columns,
  stacks = false,
  body,
  children,
}: {
  columns: Column[];
  /** for what moves the rows themselves */
  body?: Ref<HTMLTableSectionElement>;
  /**
   * in a narrow panel each row becomes a block, in which its cells stand
   * beside each other as far as they fit, figures at the right
   */
  stacks?: boolean;
  children: ReactNode;
}) {
  const last = columns.length - 1;
  const [watch, fits] = useFits();
  return (
    // the wrapper only scrolls while the table does not fit, because a
    // scroll container of its own would anchor the sticky header to itself
    // and the header would scroll away with the rows. It is positioned so
    // that hidden screen reader text inside a wide row is clipped with it
    <div
      ref={watch}
      className={cn("relative -mx-3", fits ? null : "overflow-x-auto")}
    >
      {/* the header row's rounded corners let a pointer through to whatever
          scrolled behind it, which then hovers and shows in the corner; this
          catches those points before they reach a row. Its height is the
          header's: one line plus the cell padding */}
      {fits ? (
        <div
          aria-hidden="true"
          className={cn(
            "sticky top-[var(--table-sticky-top,3.5rem)] z-[9] -mb-[calc(1lh+1rem)] h-[calc(1lh+1rem)] bg-background",
            stacks && "stacked:hidden",
          )}
        />
      ) : null}
      <table
        className={cn(
          "w-full border-separate border-spacing-0 text-left",
          // on a small phone the columns move closer together
          stacks ? STACKED : "@max-sm:[&_tr>*+*]:ps-1",
        )}
      >
        {/* the header stops under the site header, or under whatever the
            page parks above it, so the columns stay readable while the
            rows scroll past. While the wrapper scrolls sideways the header
            would stick to the wrapper and cover the first row. The row's
            rounded top corners leave the corners themselves uncovered, and
            rows scroll through them while the header is stuck, so the head
            carries the color behind the table */}
        <thead
          className={cn(
            "bg-background",
            fits && "sticky top-[var(--table-sticky-top,3.5rem)] z-10",
          )}
        >
          <tr className="bg-muted text-muted-foreground">
            {columns.map((column, index) => (
              <th
                key={column.label}
                scope="col"
                aria-sort={column.sorted}
                className={cn(
                  "px-3 py-2 font-normal",
                  index === 0 && "rounded-ss-md",
                  index === last && "rounded-se-md",
                  column.numeric && "text-right",
                  column.tight && "w-px whitespace-nowrap",
                  column.className,
                )}
              >
                {column.title ?? column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body}>{children}</tbody>
      </table>
    </div>
  );
}

export function DataRow({
  ref,
  children,
}: Pick<ComponentProps<"tr">, "ref" | "children">) {
  return (
    <tr
      ref={ref}
      // a ref is there to lead the keyboard to the row
      tabIndex={ref ? -1 : undefined}
      className="transition-colors hover:bg-muted/40 last:[&>td]:border-b-0 [&>td]:border-b [&>td]:border-border/50"
    >
      {children}
    </tr>
  );
}

export function DataCell({
  numeric,
  tight,
  below,
  className,
  onPointerEnter,
  children,
}: Pick<Column, "numeric" | "tight" | "below" | "className"> & {
  /** a cell that can be opened uses this to warm what opening it needs */
  onPointerEnter?: () => void;
  children: ReactNode;
}) {
  return (
    <td
      onPointerEnter={onPointerEnter}
      className={cn(
        "px-3 py-3",
        numeric && "text-right stacked:ms-auto",
        tight && "w-px whitespace-nowrap",
        className,
        below && BELOW,
      )}
    >
      {children}
    </td>
  );
}

/** Names what the rows below it have in common. */
export function GroupRow({
  columns,
  className,
  children,
}: {
  columns: number;
  /** for one that is not always there */
  className?: string;
  children: ReactNode;
}) {
  return (
    <tr className={className}>
      <th
        scope="rowgroup"
        colSpan={columns}
        className="max-w-0 px-3 pt-6 pb-2 text-left font-normal"
      >
        {children}
      </th>
    </tr>
  );
}

/** Stands in for a value the chain did not record for this row. */
export function NoValue() {
  return <span className="text-muted-foreground">-</span>;
}

const CELL_WIDTHS = ["w-28", "w-20", "w-36", "w-24", "w-32"];

/** Rows that are still to come, about as high as they will be. */
export function SkeletonRows({
  columns,
  rows,
  stacks,
}: {
  columns: Column[];
  rows: number;
  stacks?: boolean;
}) {
  return Array.from({ length: rows }, (_, row) => (
    <DataRow key={row}>
      {columns.map((column, index) => (
        <DataCell
          key={column.label}
          numeric={column.numeric}
          tight={column.tight}
          below={column.below}
          className={cn(
            // or the bars would keep the table wider than a phone
            !column.tight && "max-w-0",
            stacks && "stacked:max-w-none",
            column.className,
          )}
        >
          <Skeleton
            className={cn(
              "h-5 max-w-full",
              column.tight
                ? "w-14"
                : CELL_WIDTHS[(row + index) % CELL_WIDTHS.length],
              column.numeric && "ms-auto",
            )}
          />
        </DataCell>
      ))}
    </DataRow>
  ));
}

/**
 * The same table while its rows load: real headers, so the reader already
 * knows what is coming, over placeholder cells of the right height.
 */
export function TableSkeleton({
  columns,
  rows = 5,
  stacks,
}: {
  columns: Column[];
  rows?: number;
  stacks?: boolean;
}) {
  return (
    <DataTable columns={columns} stacks={stacks}>
      <SkeletonRows columns={columns} rows={rows} stacks={stacks} />
    </DataTable>
  );
}
