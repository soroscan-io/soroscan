import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { UpstreamError } from "@/lib/failover";
import { NotFoundError } from "@/lib/horizon/client";
import { renderInApp } from "@/test-app";
import { NotLoaded, PartNotLoaded } from "./explanation";

const nextTurn = () => new Promise((done) => setTimeout(done));

/** Does something, and waits until the page has heard of it. */
const until = (happened: () => void) =>
  act(async () => {
    happened();
    await nextTurn(); // by now the news is on its way
    await nextTurn();
  });

/** A page part whose answers the test gives one by one. */
function openPart() {
  let settle: { resolve: (text: string) => void; reject: (e: Error) => void };
  let asked = 0;
  function Part() {
    const query = useQuery({
      queryKey: ["part"],
      queryFn: () =>
        new Promise<string>((resolve, reject) => {
          asked += 1;
          settle = { resolve, reject };
        }),
    });
    const refresh = (
      <button onClick={() => void query.refetch()}>Refresh</button>
    );
    if (query.isPending) {
      return "Loading";
    }
    return query.isError ? (
      <>
        {query.error instanceof NotFoundError ? "It is gone. " : null}
        <PartNotLoaded what="the calls" query={query} />
      </>
    ) : (
      <p>
        {query.data} {refresh}
      </p>
    );
  }
  const { container } = renderInApp(<Part />);
  return {
    text: () => container.textContent,
    asked: () => asked,
    answer: (text: string) => until(() => settle.resolve(text)),
    fail: (error = new Error("no answer")) => until(() => settle.reject(error)),
    press: (name: string) =>
      until(() => {
        const button = screen.getByRole("button", { name });
        button.focus();
        fireEvent.click(button);
      }),
  };
}

test("a failure stays on screen while it is asked again", async () => {
  const part = openPart();
  expect(part.text()).toBe("Loading");
  await part.fail();
  expect(part.text()).toBe("Could not load the calls. Try again now");

  await part.press("Try again now");
  expect(part.text()).toBe("Could not load the calls. Trying again");
  // the keyboard is still where it was, and a second press asks nobody
  const button = screen.getByRole("button", { name: "Trying again" });
  expect(document.activeElement).toBe(button);
  await part.press("Trying again");
  expect(part.asked()).toBe(2);

  await part.fail();
  expect(part.text()).toBe("Could not load the calls. Try again now");
  await part.press("Try again now");
  await part.answer("7 calls");
  expect(part.text()).toBe("7 calls Refresh");
});

test("what is on screen stays when only its refresh failed", async () => {
  const part = openPart();
  await part.answer("7 calls");
  await part.press("Refresh");
  await part.fail();
  expect(part.text()).toBe("7 calls Refresh");

  // that it no longer exists is news, and not a failure
  await part.press("Refresh");
  await part.fail(new NotFoundError("/calls"));
  expect(part.text()).toContain("It is gone.");
});

test("a failure is put down to the servers that were asked", () => {
  const reasonOf = (error: Error, source?: "count" | "list") => {
    const query = { error, refetch: () => undefined };
    const { container, unmount } = renderInApp(
      <NotLoaded what="the calls" source={source} query={query} />,
    );
    const reason = container.querySelector("p")?.textContent;
    unmount();
    return reason;
  };
  const refused = new UpstreamError("too many requests", 429);

  expect(reasonOf(new Error("down"))).toMatch(/public servers, and none/);
  expect(reasonOf(refused)).toMatch(/public servers, and they refuse/);
  expect(reasonOf(new Error("down"), "count")).toMatch(/its server gave no/);
  expect(reasonOf(refused, "count")).toMatch(/its server refuses/);
  expect(reasonOf(refused, "count")).not.toContain("public");
  expect(reasonOf(new Error("down"), "list")).toMatch(/on GitHub, which gave/);
  expect(reasonOf(refused, "list")).toMatch(/on GitHub, which refuses/);
});
