import { afterEach, expect, test, vi } from "vitest";
import { activeTheme, applyTheme, followDevice } from "./theme";

afterEach(() => {
  document.documentElement.classList.remove("dark");
  document.head.replaceChildren();
  localStorage.removeItem("theme");
  vi.unstubAllGlobals();
});

/** A device in one theme; the answer turns it to another. */
function deviceIn(theme: "light" | "dark") {
  const list = Object.assign(new EventTarget(), { matches: theme === "dark" });
  vi.stubGlobal("matchMedia", () => list);
  return (next: "light" | "dark") => {
    list.matches = next === "dark";
    list.dispatchEvent(new Event("change"));
  };
}

test("a theme other than the device's is remembered, its own is not", () => {
  deviceIn("light");
  applyTheme("dark");
  expect(activeTheme()).toBe("dark");
  expect(localStorage.getItem("theme")).toBe("dark");

  applyTheme("light");
  expect(activeTheme()).toBe("light");
  expect(localStorage.getItem("theme")).toBeNull();
});

test("the page turns dark with the device until the reader chooses", () => {
  const turn = deviceIn("light");
  const seen: string[] = [];
  const stop = followDevice((theme) => seen.push(theme));

  turn("dark");
  expect(activeTheme()).toBe("dark");
  expect(seen).toEqual(["dark"]);

  applyTheme("light");
  turn("light");
  turn("dark");
  expect(activeTheme()).toBe("light");
  expect(seen).toEqual(["dark"]);

  localStorage.removeItem("theme");
  stop();
  turn("dark");
  expect(activeTheme()).toBe("light");
});

test("the browser's own bar takes the color of the page", () => {
  deviceIn("light");
  document.head.innerHTML =
    '<meta name="theme-color" content="#fff" data-light="#fff" data-dark="#111">';
  const bar = document.querySelector("meta");

  applyTheme("dark");
  expect(bar?.content).toBe("#111");
  applyTheme("light");
  expect(bar?.content).toBe("#fff");
});
