import type { OperationRecord } from "@/lib/horizon/client";
import { sanitizeChainText } from "@/lib/format";
import { decodeScAddress, decodeScSymbol } from "@/lib/scval";

export type OpFamily = "transfer" | "contract" | "dex" | "config" | "other";

export interface PrimaryOp {
  type: string;
  label: string;
  family: OpFamily;
  /** its transaction failed, so this is what was attempted, not what happened */
  failed?: boolean;
  detail?: string;
  toHint?: string;
  from?: string;
  to?: string;
  amount?: string;
  /** the amount is the least the sender would accept */
  amountIsMinimum?: boolean;
  assetCode?: string;
  assetIssuer?: string;
  /** what went in, when an operation trades one asset for another */
  sourceAmount?: string;
  /** the source amount is the most the sender would pay */
  sourceAmountIsMaximum?: boolean;
  sourceAssetCode?: string;
  sourceAssetIssuer?: string;
  /** what an offer asks for, and at what rate */
  buyingAssetCode?: string;
  buyingAssetIssuer?: string;
  price?: string;
  /** the ceiling a trustline sets; "0" retires the line */
  limit?: string;
  /** how many hops a path payment took, when it took more than none */
  hops?: number;
}

const OP_PRESENTATIONS: Record<string, { label: string; family: OpFamily }> = {
  payment: { label: "Payment", family: "transfer" },
  path_payment_strict_send: { label: "Path payment", family: "transfer" },
  path_payment_strict_receive: { label: "Path payment", family: "transfer" },
  create_account: { label: "Create account", family: "transfer" },
  account_merge: { label: "Account merge", family: "transfer" },
  create_claimable_balance: { label: "Claimable balance", family: "transfer" },
  claim_claimable_balance: { label: "Claim balance", family: "transfer" },
  clawback: { label: "Clawback", family: "transfer" },
  clawback_claimable_balance: { label: "Clawback", family: "transfer" },
  invoke_host_function: { label: "Contract call", family: "contract" },
  create_contract: { label: "New contract", family: "contract" },
  upload_contract_code: { label: "Upload code", family: "contract" },
  extend_footprint_ttl: { label: "Extend TTL", family: "contract" },
  restore_footprint: { label: "Restore data", family: "contract" },
  manage_sell_offer: { label: "DEX offer", family: "dex" },
  manage_buy_offer: { label: "DEX offer", family: "dex" },
  create_passive_sell_offer: { label: "DEX offer", family: "dex" },
  // an offer of which only the outcome is known: a trade or none
  trade: { label: "DEX offer", family: "dex" },
  change_offers: { label: "DEX offer", family: "dex" },
  liquidity_pool_deposit: { label: "LP deposit", family: "dex" },
  liquidity_pool_withdraw: { label: "LP withdraw", family: "dex" },
  change_trust: { label: "Trustline", family: "config" },
  set_trust_line_flags: { label: "Trustline flags", family: "config" },
  allow_trust: { label: "Trustline flags", family: "config" },
  set_options: { label: "Set options", family: "config" },
  manage_data: { label: "Manage data", family: "config" },
  bump_sequence: { label: "Bump sequence", family: "config" },
  begin_sponsoring_future_reserves: { label: "Sponsorship", family: "config" },
  end_sponsoring_future_reserves: { label: "Sponsorship", family: "config" },
  revoke_sponsorship: { label: "Sponsorship", family: "config" },
  inflation: { label: "Inflation", family: "config" },
  // one that is written in a way that is not known here yet
  transaction: { label: "Transaction", family: "other" },
};

/** What a list calls an operation of this type, and how it looks there. */
export function presentType(
  type: string,
): Pick<PrimaryOp, "type" | "label" | "family"> {
  const preset = OP_PRESENTATIONS[type];
  return {
    type,
    label: preset?.label ?? sanitizeChainText(type).replace(/_/g, " "),
    family: preset?.family ?? "other",
  };
}

/**
 * One asset in and another out is a swap. The same asset on both sides is a
 * payment that merely took a route.
 */
export function presentRoute(op: PrimaryOp): PrimaryOp {
  const isSwap =
    op.assetCode !== undefined &&
    op.sourceAssetCode !== undefined &&
    (op.assetCode !== op.sourceAssetCode ||
      op.assetIssuer !== op.sourceAssetIssuer);
  return isSwap ? { ...op, label: "Swap", family: "dex" } : op;
}

function amountOf(value: string | undefined): string | undefined {
  return value !== undefined && /^\d+(\.\d+)?$/.test(value) ? value : undefined;
}

export function assetCodeOf(
  assetType: string | undefined,
  assetCode: string | undefined,
): string | undefined {
  if (assetType === "native") {
    return "XLM";
  }
  const code = sanitizeChainText(assetCode ?? "");
  return code === "" || code.length > 12 ? undefined : code; // protocol caps codes at 12
}

const INVOKE_CONTRACT_FN = "HostFunctionTypeHostFunctionTypeInvokeContract";

/** What the operation that runs contracts can do besides calling one. */
const CONTRACT_SETUPS: Record<string, string> = {
  HostFunctionTypeHostFunctionTypeCreateContract: "create_contract",
  HostFunctionTypeHostFunctionTypeCreateContractV2: "create_contract",
  HostFunctionTypeHostFunctionTypeUploadContractWasm: "upload_contract_code",
};

/** True when the operation calls a contract function (not wasm upload or deploy). */
export function isContractInvocation(op: OperationRecord): boolean {
  return (
    op.type === "invoke_host_function" && op.function === INVOKE_CONTRACT_FN
  );
}

// horizon's own address field is empty in practice, so the invoked
// contract and function come from the first two invocation parameters
function presentInvoke(op: OperationRecord, base: PrimaryOp): PrimaryOp {
  const setup = CONTRACT_SETUPS[op.function ?? ""];
  if (setup !== undefined) {
    return {
      ...base,
      ...presentType(setup),
      from: op.source_account,
      to: op.address || undefined,
      toHint: "contract",
    };
  }
  const invoke = op.function === INVOKE_CONTRACT_FN;
  const target = invoke
    ? decodeScAddress(op.parameters?.[0]?.value ?? "")
    : undefined;
  const detail = invoke
    ? decodeScSymbol(op.parameters?.[1]?.value ?? "")
    : undefined;
  const moved = op.asset_balance_changes?.find(
    (change) => change.type === "transfer" || change.type === "mint",
  );
  const to = (op.address || undefined) ?? target;
  return {
    ...base,
    detail,
    from: op.source_account,
    to,
    toHint: to === undefined ? "contract" : undefined,
    amount: amountOf(moved?.amount),
    assetCode: moved
      ? assetCodeOf(moved.asset_type, moved.asset_code)
      : undefined,
    assetIssuer: moved?.asset_issuer,
  };
}

function claimableIssuerOf(asset: string | undefined): string | undefined {
  const issuer = asset?.split(":")[1];
  return issuer === undefined || issuer === "" ? undefined : issuer;
}

// claimable balance asset field is "native" or "CODE:ISSUER"
function claimableCodeOf(asset: string | undefined): string | undefined {
  if (asset === undefined) {
    return undefined;
  }
  if (asset === "native") {
    return "XLM";
  }
  const code = sanitizeChainText(asset.split(":")[0] ?? "");
  return code === "" || code.length > 12 ? undefined : code;
}

export function presentOperation(op: OperationRecord): PrimaryOp {
  const failed = op.transaction_successful === false;
  const base = { ...presentType(op.type), ...(failed ? { failed } : {}) };
  switch (op.type) {
    case "payment":
      return {
        ...base,
        from: op.from,
        to: op.to,
        amount: amountOf(op.amount),
        assetCode: assetCodeOf(op.asset_type, op.asset_code),
        assetIssuer: op.asset_issuer,
      };
    // a path payment is a swap when it lands back on the sender, and a
    // payment in one asset paid for with another when it does not
    case "path_payment_strict_send":
    case "path_payment_strict_receive": {
      // Horizon reports the side the market would have decided as zero when
      // the payment failed; the limit the sender set on it is the real figure
      const minimum = failed ? amountOf(op.destination_min) : undefined;
      const maximum = failed ? amountOf(op.source_max) : undefined;
      return presentRoute({
        ...base,
        from: op.from,
        to: op.to,
        amount: minimum ?? amountOf(op.amount),
        ...(minimum === undefined ? {} : { amountIsMinimum: true }),
        assetCode: assetCodeOf(op.asset_type, op.asset_code),
        assetIssuer: op.asset_issuer,
        sourceAmount: maximum ?? amountOf(op.source_amount),
        ...(maximum === undefined ? {} : { sourceAmountIsMaximum: true }),
        sourceAssetCode: assetCodeOf(
          op.source_asset_type,
          op.source_asset_code,
        ),
        sourceAssetIssuer: op.source_asset_issuer,
        hops: op.path?.length,
      });
    }
    case "create_account":
      return {
        ...base,
        from: op.funder,
        to: op.account,
        amount: amountOf(op.starting_balance),
        assetCode: "XLM",
      };
    case "account_merge":
      return { ...base, from: op.account ?? op.source_account, to: op.into };
    case "invoke_host_function":
      return presentInvoke(op, base);
    case "manage_sell_offer":
    case "create_passive_sell_offer":
      return {
        ...base,
        from: op.source_account,
        toHint: "order book",
        amount: amountOf(op.amount),
        assetCode: assetCodeOf(op.selling_asset_type, op.selling_asset_code),
        assetIssuer: op.selling_asset_issuer,
        buyingAssetCode: assetCodeOf(
          op.buying_asset_type,
          op.buying_asset_code,
        ),
        buyingAssetIssuer: op.buying_asset_issuer,
        price: amountOf(op.price),
      };
    case "manage_buy_offer":
      return {
        ...base,
        from: op.source_account,
        toHint: "order book",
        amount: amountOf(op.amount),
        assetCode: assetCodeOf(op.buying_asset_type, op.buying_asset_code),
        assetIssuer: op.buying_asset_issuer,
        buyingAssetCode: assetCodeOf(
          op.selling_asset_type,
          op.selling_asset_code,
        ),
        buyingAssetIssuer: op.selling_asset_issuer,
        price: amountOf(op.price),
      };
    case "liquidity_pool_deposit":
    case "liquidity_pool_withdraw":
      return { ...base, from: op.source_account, toHint: "liquidity pool" };
    case "create_claimable_balance":
      return {
        ...base,
        from: op.source_account,
        toHint: "claimable balance",
        amount: amountOf(op.amount),
        assetCode: claimableCodeOf(op.asset),
        assetIssuer: claimableIssuerOf(op.asset),
      };
    case "claim_claimable_balance":
      return { ...base, from: op.source_account, toHint: "claimable balance" };
    case "clawback":
      return {
        ...base,
        from: op.from,
        to: op.source_account,
        amount: amountOf(op.amount),
        assetCode: assetCodeOf(op.asset_type, op.asset_code),
        assetIssuer: op.asset_issuer,
      };
    case "set_trust_line_flags":
    case "allow_trust":
      return {
        ...base,
        from: op.source_account,
        to: op.trustor,
        assetCode: assetCodeOf(op.asset_type, op.asset_code),
        assetIssuer: op.asset_issuer,
      };
    case "begin_sponsoring_future_reserves":
      return { ...base, from: op.source_account, to: op.sponsored_id };
    case "end_sponsoring_future_reserves":
      return { ...base, from: op.source_account, to: op.begin_sponsor };
    case "change_trust": {
      const to = op.trustee ?? op.asset_issuer;
      return {
        ...base,
        from: op.trustor ?? op.source_account,
        to,
        toHint: to === undefined ? "liquidity pool" : undefined,
        assetCode: assetCodeOf(op.asset_type, op.asset_code),
        assetIssuer: op.asset_issuer,
        limit: amountOf(op.limit),
      };
    }
    case "extend_footprint_ttl":
    case "restore_footprint":
      return { ...base, from: op.source_account, toHint: "contract storage" };
    case "set_options":
    case "manage_data":
    case "bump_sequence":
      return { ...base, from: op.source_account, toHint: "own account" };
    default:
      return { ...base, from: op.source_account };
  }
}
