import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { UntrustedText } from "./untrusted-text";

function shownAs(value: string, maxLength?: number) {
  const { container } = render(
    <UntrustedText value={value} maxLength={maxLength} />,
  );
  const { textContent, title } = container.querySelector("bdi")!;
  return { textContent, title };
}

test("text beyond its limit is cut, and all of it stays within reach", () => {
  expect(shownAs("abcdef", 6)).toEqual({ textContent: "abcdef", title: "" });
  expect(shownAs("abcdefg", 6)).toEqual({
    textContent: "abcdef...",
    title: "abcdefg",
  });
});

test("a character that turns the text around becomes a visible one", () => {
  expect(shownAs("US\u202EDC").textContent).toBe("US\uFFFDDC");
});
