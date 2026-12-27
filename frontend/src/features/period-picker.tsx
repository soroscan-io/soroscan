import { TAB_PILL } from "@/features/entity-tabs";
import { cn } from "@/lib/utils";

/** Chooses how much time a chart covers. */
export function PeriodPicker<Period extends string>({
  periods,
  picked,
  onPick,
}: {
  periods: { value: Period; label: string }[];
  picked: Period;
  onPick: (period: Period) => void;
}) {
  return (
    <div role="group" aria-label="Period" className="flex flex-wrap gap-1">
      {periods.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === picked}
          data-state={value === picked ? "active" : undefined}
          onClick={() => onPick(value)}
          className={cn(TAB_PILL, "font-medium transition-colors")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
