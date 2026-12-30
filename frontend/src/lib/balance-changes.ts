import { assetCodeOf } from "@/lib/activity";
import { decimalToStroops, formatAmount } from "@/lib/format";
import type { EffectRecord, OperationRecord } from "@/lib/horizon/client";

/** What one holder ended up with in one asset once the effects settle. */
export interface NetBalanceChange {
  holder: string;
  assetCode: string;
  /** absent for XLM, which no account issues */
  assetIssuer?: string;
  /** signed decimal string; never a number, so i64 precision survives */
  amount: string;
}

/**
 * Whose balance actually moved. On a contract effect Horizon reports the
 * account that triggered the call in `account` and the contract holding
 * the balance in `contract`, so reading `account` alone credits every
 * movement inside a contract call to the caller.
 */
function balanceHolderOf(effect: EffectRecord): string | undefined {
  return effect.contract ?? effect.account;
}

/** An amount of one asset that came to a holder, or left when negative. */
export interface Movement {
  holder: string;
  assetCode: string;
  assetIssuer?: string;
  stroops: bigint;
}

type AssetFields = Pick<
  OperationRecord,
  "asset_type" | "asset_code" | "asset_issuer"
>;

const NATIVE: AssetFields = { asset_type: "native" };

/** Reads "native" or "CODE:ISSUER", as some records write an asset. */
function assetFieldsOf(asset: string): AssetFields {
  const [asset_code, asset_issuer] = asset.split(":");
  return asset === "native" ? NATIVE : { asset_code, asset_issuer };
}

/** Nothing for a record that lacks a part, and for one that moved nothing. */
function movementOf(
  holder: string | undefined,
  sign: 1n | -1n,
  amount: string | undefined,
  asset: AssetFields,
): Movement | undefined {
  const assetCode = assetCodeOf(asset.asset_type, asset.asset_code);
  const stroops = decimalToStroops(amount ?? "");
  return holder === undefined || assetCode === undefined || !stroops
    ? undefined
    : {
        holder,
        assetCode,
        assetIssuer: asset.asset_issuer,
        stroops: sign * stroops,
      };
}

/** One total per holder and asset, without those that cancel out. */
export function settle(movements: Movement[]): Movement[] {
  const totals = new Map<string, Movement>();
  for (const { holder, assetCode, assetIssuer, stroops } of movements) {
    // two assets can share a code and differ only by issuer
    const key = [holder, assetCode, assetIssuer].join();
    const before = totals.get(key)?.stroops ?? 0n;
    totals.set(key, {
      holder,
      assetCode,
      assetIssuer,
      stroops: before + stroops,
    });
  }
  return [...totals.values()].filter(({ stroops }) => stroops !== 0n);
}

/** A movement, and the operation it came out of. */
export interface RecordedMovement extends Movement {
  operationId?: string;
}

/**
 * Everything that came to somebody or left them in a transaction, one by one
 * and in order. What a liquidity pool gained or lost has no effect of its own.
 */
export function movementsIn(effects: EffectRecord[]): RecordedMovement[] {
  const sideOf = (effect: EffectRecord) =>
    [operationIdOf(effect), effect.account].join();
  const sidesOf = (wanted: string) =>
    new Set(effects.filter(({ type }) => type === wanted).map(sideOf));
  const payers = sidesOf("account_debited");
  const receivers = sidesOf("account_credited");
  return effects.flatMap((effect) => {
    const { type, account } = effect;
    const found: Array<Movement | undefined> = [];
    if (type.endsWith("credited")) {
      found.push(
        movementOf(balanceHolderOf(effect), 1n, effect.amount, effect),
      );
    } else if (type.endsWith("debited")) {
      found.push(
        movementOf(balanceHolderOf(effect), -1n, effect.amount, effect),
      );
      // a contract opens an account by paying it, and the credit says that
    } else if (type === "account_created" && !receivers.has(sideOf(effect))) {
      found.push(movementOf(account, 1n, effect.starting_balance, NATIVE));
      // a payment that is converted on its way trades in the name of the
      // sender, and the debit already says all that it cost them
    } else if (type === "trade" && !payers.has(sideOf(effect))) {
      found.push(
        movementOf(account, 1n, effect.bought_amount, {
          asset_type: effect.bought_asset_type,
          asset_code: effect.bought_asset_code,
          asset_issuer: effect.bought_asset_issuer,
        }),
        movementOf(account, -1n, effect.sold_amount, {
          asset_type: effect.sold_asset_type,
          asset_code: effect.sold_asset_code,
          asset_issuer: effect.sold_asset_issuer,
        }),
      );
    } else if (type === "liquidity_pool_deposited") {
      for (const { asset, amount } of effect.reserves_deposited ?? []) {
        found.push(movementOf(account, -1n, amount, assetFieldsOf(asset)));
      }
    } else if (type === "liquidity_pool_withdrew") {
      for (const { asset, amount } of effect.reserves_received ?? []) {
        found.push(movementOf(account, 1n, amount, assetFieldsOf(asset)));
      }
    }
    const operationId = operationIdOf(effect);
    return found
      .filter((movement) => movement !== undefined)
      .map((movement) => ({ ...movement, operationId }));
  });
}

/**
 * Collapses what moved in a transaction into one signed total per account
 * and asset. A contract call that pays out in many small steps
 * shows up as a wall of near-identical rows otherwise, and the reader is
 * left adding them up by hand. Totals that cancel out are dropped: an
 * asset that merely passed through changed nobody's balance.
 */
export function netBalanceChanges(effects: EffectRecord[]): NetBalanceChange[] {
  return settle(movementsIn(effects)).map(({ stroops, ...change }) => ({
    ...change,
    amount: formatAmount(stroops.toString()),
  }));
}

/** What moved for one account in a transaction, told by all of its effects. */
export function movementsFor(
  effects: EffectRecord[],
  account: string,
): Movement[] {
  return settle(
    movementsIn(effects).filter(({ holder }) => holder === account),
  );
}

/**
 * The same from the records of its operations, which a list has already.
 * Undefined where they leave it open: a merge and a claim name no amount, and
 * an offer may have been taken at once. Fees are left out.
 */
export function movementsOf(
  operations: OperationRecord[],
  account: string,
): Movement[] | undefined {
  const movements: Movement[] = [];
  const add = (...parts: Parameters<typeof movementOf>) => {
    const movement = movementOf(...parts);
    if (movement?.holder === account) {
      movements.push(movement);
    }
  };
  for (const op of operations) {
    if (op.transaction_successful === false) {
      continue;
    }
    switch (op.type) {
      case "payment":
        add(op.from, -1n, op.amount, op);
        add(op.to, 1n, op.amount, op);
        break;
      case "path_payment_strict_send":
      case "path_payment_strict_receive":
        add(op.from, -1n, op.source_amount, {
          asset_type: op.source_asset_type,
          asset_code: op.source_asset_code,
          asset_issuer: op.source_asset_issuer,
        });
        add(op.to, 1n, op.amount, op);
        break;
      case "create_account":
        add(op.funder, -1n, op.starting_balance, NATIVE);
        add(op.account, 1n, op.starting_balance, NATIVE);
        break;
      case "create_claimable_balance":
        add(op.source_account, -1n, op.amount, assetFieldsOf(op.asset ?? ""));
        break;
      case "clawback":
        add(op.from, -1n, op.amount, op);
        break;
      case "liquidity_pool_deposit":
        for (const { asset, amount } of op.reserves_deposited ?? []) {
          add(op.source_account, -1n, amount, assetFieldsOf(asset));
        }
        break;
      case "liquidity_pool_withdraw":
        for (const { asset, amount } of op.reserves_received ?? []) {
          add(op.source_account, 1n, amount, assetFieldsOf(asset));
        }
        break;
      case "invoke_host_function":
        for (const change of op.asset_balance_changes ?? []) {
          add(change.from, -1n, change.amount, change);
          add(change.to, 1n, change.amount, change);
        }
        break;
      case "account_merge":
      case "claim_claimable_balance":
        return undefined;
      case "manage_sell_offer":
      case "manage_buy_offer":
      case "create_passive_sell_offer":
        // an amount of nothing takes an offer back
        if (decimalToStroops(op.amount ?? "") !== 0n) {
          return undefined;
        }
        break;
    }
  }
  return settle(movements);
}

/**
 * The operation a balance change came out of, taken from the link
 * Horizon attaches to every effect. In a transaction that runs several
 * operations this is the only per-effect field that varies, and it is
 * what connects a movement back to the thing that caused it.
 */
function operationIdOf(effect: EffectRecord): string | undefined {
  const href = effect._links?.operation?.href;
  const id = href?.split("/").pop();
  return id !== undefined && /^\d+$/.test(id) ? id : undefined;
}
