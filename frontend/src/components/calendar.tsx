import type { ComponentProps } from "react";
import { Root } from "react-day-picker";
import {
  Calendar as GeneratedCalendar,
  CalendarDayButton,
} from "@/components/ui/calendar";

// The generated calendar makes these anew each time it is drawn. Everything in
// it would be replaced then, which closes its menus and loses the focus.
const LASTING_PARTS = { Root, DayButton: CalendarDayButton };

export function Calendar(props: ComponentProps<typeof GeneratedCalendar>) {
  return <GeneratedCalendar components={LASTING_PARTS} {...props} />;
}
