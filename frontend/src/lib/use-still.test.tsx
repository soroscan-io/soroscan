import { useRef } from "react";
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { isInUse, useStill } from "./use-still";

function List({ value, isPressed }: { value: string; isPressed: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  const shown = useStill(value, place);
  return (
    <div ref={place}>
      <p>{shown}</p>
      <button type="button" aria-pressed={isPressed}>
        Payments
      </button>
    </div>
  );
}

test("a list holds still while something in it is picked, then catches up", () => {
  const { rerender } = render(<List value="first" isPressed={false} />);
  rerender(<List value="second" isPressed />);
  expect(screen.getByText("first")).toBeDefined();
  rerender(<List value="third" isPressed={false} />);
  expect(screen.getByText("third")).toBeDefined();
});

test("an opened row counts as in use, a place that is only there does not", () => {
  const { container } = render(
    <details>
      <summary>More</summary>
    </details>,
  );
  const details = container.querySelector("details")!;
  expect(isInUse(container)).toBe(false);
  expect(isInUse(null)).toBe(false);
  details.open = true;
  expect(isInUse(container)).toBe(true);
});
