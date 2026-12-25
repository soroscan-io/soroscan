import { StrKey } from "@stellar/stellar-sdk/base";

const GRID_SIZE = 7;
const DRAWN_COLUMNS = Math.ceil(GRID_SIZE / 2); // the right side mirrors the left
const SATURATION = 0.7;
const BRIGHTNESS = 0.8;

export interface IdenticonFace {
  color: string;
  rows: boolean[][];
}

// contracts and muxed accounts have no identicon standard yet, so their
// 32 payload bytes go through the account algorithm for an equally
// stable face per address
function payloadOf(address: string): Uint8Array | null {
  try {
    if (address.startsWith("G")) {
      return StrKey.decodeEd25519PublicKey(address);
    }
    if (address.startsWith("C")) {
      return StrKey.decodeContract(address);
    }
    if (address.startsWith("M")) {
      return StrKey.decodeMed25519PublicKey(address).slice(0, 32);
    }
    return null;
  } catch {
    return null;
  }
}

function colorOf(hueByte: number): string {
  const sector = (hueByte / 255) * 6;
  const channel = (offset: number) => {
    const position = (offset + sector) % 6;
    const drop = Math.max(0, Math.min(position, 4 - position, 1));
    return Math.round(255 * BRIGHTNESS * (1 - SATURATION * drop));
  };
  return `rgb(${channel(5)}, ${channel(3)}, ${channel(1)})`;
}

/**
 * SEP-33 face of an address, or null when the address is not valid.
 * SEP-33 skips the first key byte, takes the hue from the second and the
 * cells from the bits after it.
 */
export function identiconFace(address: string): IdenticonFace | null {
  const payload = payloadOf(address);
  if (payload === null) {
    return null;
  }
  const cellBytes = payload.slice(2);
  const rows = Array.from({ length: GRID_SIZE }, (_, row) =>
    Array.from({ length: GRID_SIZE }, (_, column) => {
      const mirrored = Math.min(column, GRID_SIZE - 1 - column);
      const bit = row * DRAWN_COLUMNS + mirrored;
      return ((cellBytes[bit >> 3] >> (7 - (bit % 8))) & 1) === 1;
    }),
  );
  return { color: colorOf(payload[1]), rows };
}
