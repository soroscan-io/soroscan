import { expect, test } from "vitest";
import { contractNotes } from "./contract-notes";

const text = (value: string) => [...new TextEncoder().encode(value)];

/** A length as the wasm format writes it. */
function leb(length: number): number[] {
  return length < 0x80
    ? [length]
    : [(length % 0x80) | 0x80, ...leb(Math.floor(length / 0x80))];
}

/** A text as the network's own format writes it, padded to four bytes. */
function xdrText(value: string): number[] {
  const bytes = text(value);
  const padding = (4 - (bytes.length % 4)) % 4;
  return [0, 0, 0, bytes.length, ...bytes, ...Array(padding).fill(0)];
}

function customSection(name: string, body: number[]): number[] {
  const content = [...leb(name.length), ...text(name), ...body];
  return [0, ...leb(content.length), ...content];
}

function wasmWith(...sections: number[][]): Uint8Array {
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]);
}

function notes(pairs: Record<string, string>): number[] {
  return customSection(
    "contractmetav0",
    Object.entries(pairs).flatMap(([name, value]) => [
      ...[0, 0, 0, 0],
      ...xdrText(name),
      ...xdrText(value),
    ]),
  );
}

test("reads what the author wrote, wherever it stands in the code", () => {
  const wasm = wasmWith(
    [1, 4, 1, 0x60, 0, 0], // a section of another kind
    customSection("name", Array(300).fill(7)),
    notes({
      title: "Tractor",
      desc: "Harvests for its owner",
      binver: "2.0.0",
      rssdkver: "22.0.7#211569aa49c8d896877dfca1f2eb4fe9071121c8",
      source_repo: "github:somebody/tractor",
    }),
  );
  expect(contractNotes(wasm)).toEqual({
    title: "Tractor",
    description: "Harvests for its owner",
    version: "2.0.0",
    sdk: "22.0.7",
    repository: "somebody/tractor",
  });
});

test("only a repository on GitHub becomes a link", () => {
  const repositoryOf = (source_repo: string) =>
    contractNotes(wasmWith(notes({ source_repo }))).repository;
  expect(repositoryOf("https://example.com/a/b")).toBeUndefined();
  expect(repositoryOf("github:a/b?tab=readme")).toBeUndefined();
  expect(repositoryOf("github:a/b/c")).toBeUndefined();
  expect(repositoryOf("github:a-1/b.c_d")).toBe("a-1/b.c_d");
});

test("characters that turn a text around are replaced", () => {
  expect(contractNotes(wasmWith(notes({ title: "a\u202Eb" }))).title).toBe(
    "a\uFFFDb",
  );
});

test("code without notes, or with damaged ones, has none", () => {
  const none = {
    title: undefined,
    description: undefined,
    version: undefined,
    sdk: undefined,
    repository: undefined,
  };
  expect(contractNotes(wasmWith())).toEqual(none);
  expect(contractNotes(new Uint8Array())).toEqual(none);
  expect(
    contractNotes(wasmWith(customSection("contractmetav0", [0, 0, 0, 0, 9]))),
  ).toEqual({});
});

test("reads on where a tool added a part of its own at the end", () => {
  const wasm = wasmWith(
    notes({ title: "Pool", rssdkver: "22.0.7#abc" }),
    customSection("name", [7, 7]),
    notes({ source_repo: "github:somebody/pool" }),
  );
  expect(contractNotes(wasm)).toMatchObject({
    title: "Pool",
    sdk: "22.0.7",
    repository: "somebody/pool",
  });
});
