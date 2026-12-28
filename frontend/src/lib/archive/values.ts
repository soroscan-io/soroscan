import { StrKey } from "@stellar/stellar-sdk/base";
import type {
  AlphaNum12,
  AlphaNum4,
  Asset,
  MuxedAccount,
  Price,
  PublicKey,
} from "@stellar/stellar-sdk/xdr";

const DECIMALS = 7;
const ONE = 10n ** BigInt(DECIMALS);

/** An amount the way records write it, always with all of its decimals. */
export function amountText(stroops: bigint): string {
  const digits = String(stroops < 0n ? -stroops : stroops).padStart(
    DECIMALS + 1,
    "0",
  );
  const point = digits.length - DECIMALS;
  return `${stroops < 0n ? "-" : ""}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Undefined for what is no price, which only a failed offer can name. */
export function priceText({ n, d }: Price): string | undefined {
  if (n <= 0 || d <= 0) {
    return undefined;
  }
  const [above, below] = [BigInt(n) * ONE, BigInt(d)];
  return amountText((2n * above + below) / (2n * below)); // half is rounded up
}

export function accountText({ ed25519 }: PublicKey): string {
  return StrKey.encodeEd25519PublicKey(ed25519.value);
}

/** The account that exists, whatever number the sender added to it. */
export function baseAccount(account: MuxedAccount): string {
  const key =
    account.type === "keyTypeEd25519"
      ? account.ed25519
      : account.med25519.ed25519;
  return StrKey.encodeEd25519PublicKey(key.value);
}

const text = new TextDecoder(); // what is no text becomes U+FFFD

/** A code is filled up with zero bytes to the length of its kind. */
export function codeText({ value }: { value: Uint8Array }): string {
  return text.decode(value).replace(/\0+$/, "");
}

export interface AssetFields {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
}

function issued(asset_type: string, asset: AlphaNum4 | AlphaNum12) {
  return {
    asset_type,
    asset_code: codeText(asset.assetCode),
    asset_issuer: accountText(asset.issuer),
  };
}

export function assetFields(asset: Asset): AssetFields {
  switch (asset.type) {
    case "assetTypeNative":
      return { asset_type: "native" };
    case "assetTypeCreditAlphanum4":
      return issued("credit_alphanum4", asset.alphaNum4);
    case "assetTypeCreditAlphanum12":
      return issued("credit_alphanum12", asset.alphaNum12);
  }
}

/** The fields of an asset in a record that names more than one. */
export function assetFieldsOf<Side extends string>(side: Side, asset: Asset) {
  return Object.fromEntries(
    Object.entries(assetFields(asset)).map(([name, value]) => [
      `${side}_${name}`,
      value,
    ]),
  ) as {
    [Name in keyof AssetFields as `${Side}_${Name}`]: AssetFields[Name];
  };
}

/** Writes an asset as "native" or "CODE:ISSUER". */
export function assetText(asset: Asset): string {
  const { asset_code, asset_issuer } = assetFields(asset);
  return asset_code === undefined ? "native" : `${asset_code}:${asset_issuer}`;
}
