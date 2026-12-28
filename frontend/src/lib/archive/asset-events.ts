import { StrKey } from "@stellar/stellar-sdk/base";
import type { ContractEvent, ScVal } from "@stellar/stellar-sdk/xdr";
import { UnreadableLedgerError } from "@/lib/archive/applied";
import { amountText, type AssetFields } from "@/lib/archive/values";
import { assetContract } from "@/lib/asset-contract";
import { decodeScAddress } from "@/lib/scval";

/** An amount that the contract of an asset reports to have moved. */
export interface AssetMove {
  type: string;
  /** missing where the amount is new */
  from?: string;
  /** missing where the amount is gone */
  to?: string;
  amount: string;
  asset: AssetFields;
}

// how many holders each kind of event names. An older one can name the admin
// before the holder
const HOLDERS = new Map([
  ["transfer", [2]],
  ["mint", [1, 2]],
  ["burn", [1]],
  ["clawback", [1, 2]],
]);

/** Anybody can write such a name into an event, so it proves nothing yet. */
function namedAsset(name: string): AssetFields | undefined {
  if (name === "native") {
    return { asset_type: "native" };
  }
  const [code, issuer = "", ...rest] = name.split(":");
  if (
    rest.length > 0 ||
    !/^[A-Za-z0-9]{1,12}$/.test(code) ||
    !StrKey.isValidEd25519PublicKey(issuer)
  ) {
    return undefined;
  }
  return {
    asset_type: code.length > 4 ? "credit_alphanum12" : "credit_alphanum4",
    asset_code: code,
    asset_issuer: issuer,
  };
}

function holderIn(topic: ScVal): string {
  const holder = decodeScAddress(topic.toXdr("base64"));
  if (holder === undefined) {
    throw new UnreadableLedgerError("an asset moved for an unknown holder");
  }
  return holder;
}

function amountIn(data: ScVal): string {
  // next to the amount there can be the customer of the holder it is for
  const amount =
    data.type === "scvMap"
      ? data.map?.find(
          ({ key }) => key.type === "scvSymbol" && String(key.sym) === "amount",
        )?.val
      : data;
  if (amount?.type !== "scvI128") {
    throw new UnreadableLedgerError("an asset moved by an unknown amount");
  }
  return amountText((amount.i128.hi << 64n) | amount.i128.lo);
}

/** Undefined for an event that does not come from the contract of an asset. */
export function assetMoveOf(event: ContractEvent): AssetMove | undefined {
  const { topics, data } = event.body.v0;
  const [kind] = topics;
  const name = topics.at(-1);
  if (
    event.type.name !== "contract" ||
    event.contractId === null ||
    kind?.type !== "scvSymbol" ||
    name?.type !== "scvString"
  ) {
    return undefined;
  }
  const type = String(kind.sym);
  const counts = HOLDERS.get(type);
  const asset = namedAsset(String(name.str));
  if (
    counts === undefined ||
    asset === undefined ||
    assetContract("mainnet", asset.asset_code ?? "", asset.asset_issuer) !==
      StrKey.encodeContract(event.contractId.value)
  ) {
    return undefined;
  }
  const holders = topics.slice(1, -1).map(holderIn);
  if (!counts.includes(holders.length)) {
    throw new UnreadableLedgerError(`a ${type} of ${holders.length} holders`);
  }
  const last = holders.at(-1);
  return {
    type,
    from: type === "transfer" ? holders[0] : type === "mint" ? undefined : last,
    to: type === "transfer" || type === "mint" ? last : undefined,
    amount: amountIn(data),
    asset,
  };
}
