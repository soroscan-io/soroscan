const SEQUENCE = 0x30;
const SHORT = 0x80; // from here on the length has bytes of its own

/** One value in the format that certificates are written in. */
interface Value {
  tag: number;
  /** all of it, which is what somebody signed */
  whole: Uint8Array;
  body: Uint8Array;
}

function readValue(bytes: Uint8Array): Value {
  let at = 2;
  let length = bytes[1];
  if (length >= SHORT) {
    const size = length - SHORT;
    length = bytes
      .subarray(at, at + size)
      .reduce((sum, byte) => sum * 256 + byte, 0);
    at += size;
  }
  const end = at + length;
  if (!(end <= bytes.length)) {
    throw new RangeError("a value that ends too early");
  }
  return {
    tag: bytes[0],
    whole: bytes.subarray(0, end),
    body: bytes.subarray(at, end),
  };
}

function valuesIn({ body }: Value): Value[] {
  const values: Value[] = [];
  for (let at = 0; at < body.length; at += values.at(-1)!.whole.length) {
    values.push(readValue(body.subarray(at)));
  }
  return values;
}

function sequence(bytes: Uint8Array): Value[] {
  const value = readValue(bytes);
  if (value.tag !== SEQUENCE) {
    throw new TypeError("not a sequence");
  }
  return valuesIn(value);
}

/** The two numbers of a signature with nothing around them, as browsers want it. */
export function plainSignature(
  signature: Uint8Array,
  size: number,
): Uint8Array<ArrayBuffer> {
  const plain = new Uint8Array(2 * size);
  sequence(signature).forEach(({ body }, index) => {
    const digits = body.slice(-size); // a zero in front only marks it positive
    plain.set(digits, (index + 1) * size - digits.length);
  });
  return plain;
}

export interface Certificate {
  /** the part that the issuer signed */
  signed: Uint8Array;
  signature: Uint8Array;
  publicKey: Uint8Array;
  /** what the issuer checked about the owner, by its number */
  claims: ReadonlyMap<number, string>;
}

const EXTENSIONS = 0xa3;
const PUBLIC_KEY = 6; // its place, in a certificate of today's version

// how the number of a claim begins: 1.3.6.1.4.1.57264.1
const CLAIM = [0x2b, 6, 1, 4, 1, 0x83, 0xbf, 0x30, 1];
// the claims before it are written in another way, and all came again later
const FIRST_CLAIM = 8;

function claimsIn(extensions: Value[]): Map<number, string> {
  const claims = new Map<number, string>();
  for (const extension of extensions) {
    const [{ body: name }, ...rest] = valuesIn(extension);
    const number = name[CLAIM.length];
    if (
      name.length === CLAIM.length + 1 &&
      CLAIM.every((byte, index) => name[index] === byte) &&
      number >= FIRST_CLAIM
    ) {
      const { body } = readValue(rest.at(-1)!.body);
      claims.set(number, new TextDecoder().decode(body));
    }
  }
  return claims;
}

/** Reads a certificate, and throws for anything that is none. */
export function readCertificate(bytes: Uint8Array): Certificate {
  const [content, , signature] = sequence(bytes);
  const fields = valuesIn(content);
  const extensions = fields.find(({ tag }) => tag === EXTENSIONS)!;
  return {
    signed: content.whole,
    signature: signature.body.subarray(1), // after the number of unused bits
    publicKey: fields[PUBLIC_KEY].whole,
    claims: claimsIn(valuesIn(readValue(extensions.body))),
  };
}
