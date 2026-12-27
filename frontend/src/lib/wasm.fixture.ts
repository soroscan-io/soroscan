// Writes small files of WebAssembly, with the parts that tests read in them.
const FUNCTION = 0;

const textOf = (value: string) => [...new TextEncoder().encode(value)];

/** A length as the format writes it, seven bits at a time. */
function leb(length: number): number[] {
  return length < 0x80
    ? [length]
    : [(length % 0x80) | 0x80, ...leb(Math.floor(length / 0x80))];
}

function named(value: string): number[] {
  return [...leb(value.length), ...textOf(value)];
}

export function wasmWith(...sections: number[][]): Uint8Array {
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]);
}

function section(kind: number, body: number[]): number[] {
  return [kind, ...leb(body.length), ...body];
}

export function customSection(name: string, body: number[]): number[] {
  return section(0, [...named(name), ...body]);
}

/** The functions of the network that the code can call, as "module.name". */
export function imports(...names: string[]): number[] {
  return section(2, [
    ...leb(names.length),
    ...names.flatMap((name) => [
      ...name.split(".").flatMap(named),
      FUNCTION,
      0, // the number of its type
    ]),
  ]);
}

/** A text as the network's own format writes it, padded to four bytes. */
function xdrText(value: string): number[] {
  const bytes = textOf(value);
  const padding = (4 - (bytes.length % 4)) % 4;
  return [0, 0, 0, bytes.length, ...bytes, ...Array(padding).fill(0)];
}

/** What the author of a contract writes into its code about it. */
export function notes(pairs: Record<string, string>): number[] {
  return customSection(
    "contractmetav0",
    Object.entries(pairs).flatMap(([name, value]) => [
      ...[0, 0, 0, 0],
      ...xdrText(name),
      ...xdrText(value),
    ]),
  );
}
