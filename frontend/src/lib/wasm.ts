const HEADER = 8;
const CUSTOM = 0;
const IMPORT = 2;
const FUNCTION = 0;

/** Goes through the bytes of a WebAssembly file, or of a part of one. */
class Reader {
  private readonly bytes: Uint8Array;
  private at: number;

  constructor(bytes: Uint8Array, start = 0) {
    this.bytes = bytes;
    this.at = start;
  }

  get isAtEnd(): boolean {
    return this.at >= this.bytes.length;
  }

  take(length: number): Uint8Array {
    const end = this.at + length;
    if (end > this.bytes.length) {
      throw new RangeError("the file ends too early");
    }
    const part = this.bytes.subarray(this.at, end);
    this.at = end;
    return part;
  }

  // written seven bits at a time, the lowest ones first
  number(): number {
    let value = 0;
    for (let shift = 0; shift < 32; shift += 7) {
      const [byte] = this.take(1);
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) {
        return value;
      }
    }
    throw new RangeError("a number that does not end");
  }

  text(): string {
    return new TextDecoder().decode(this.take(this.number()));
  }

  rest(): Uint8Array {
    return this.take(this.bytes.length - this.at);
  }
}

/** The bodies of all sections of one kind, in the order of the file. */
function sectionsOf(wasm: Uint8Array, wanted: number): Reader[] {
  const file = new Reader(wasm, HEADER);
  const found: Reader[] = [];
  while (!file.isAtEnd) {
    const [kind] = file.take(1);
    const body = file.take(file.number());
    if (kind === wanted) {
      found.push(new Reader(body));
    }
  }
  return found;
}

/**
 * What the custom sections with one name hold, all of it in a row: a tool
 * that adds something to a finished file writes a section of its own.
 */
export function customSection(wasm: Uint8Array, name: string): Uint8Array {
  const parts = sectionsOf(wasm, CUSTOM)
    .filter((section) => section.text() === name)
    .map((section) => section.rest());
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

/** The functions of the network that a contract can call, as "module.name". */
export function importsOf(wasm: Uint8Array): string[] {
  return sectionsOf(wasm, IMPORT).flatMap((section) =>
    Array.from({ length: section.number() }, () => {
      const name = `${section.text()}.${section.text()}`;
      if (section.number() !== FUNCTION) {
        throw new TypeError("the network offers nothing but functions");
      }
      section.number(); // the types of what goes in and out
      return name;
    }),
  );
}
