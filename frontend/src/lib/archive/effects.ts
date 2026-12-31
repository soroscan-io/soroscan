import { StrKey } from "@stellar/stellar-sdk/base";
import type {
  ClaimableBalanceId,
  LedgerEntryChange,
} from "@stellar/stellar-sdk/xdr";
import {
  operationsOf,
  UnreadableLedgerError,
  type AppliedOperation,
  type AppliedTransaction,
  type OperationOutcome,
} from "@/lib/archive/applied";
import { assetMoveOf, type AssetMove } from "@/lib/archive/asset-events";
import { entryChanges, reservesMoved } from "@/lib/archive/entry-changes";
import {
  amountMerged,
  amountReceived,
  amountSent,
  payoutsOf,
  tradesOfOffer,
  tradesOnRoute,
  type Trade,
} from "@/lib/archive/results";
import {
  accountText,
  amountText,
  assetFields,
  assetFieldsOf,
  baseAccount,
  type AssetFields,
} from "@/lib/archive/values";
import type { EffectRecord } from "@/lib/horizon/client";

type Effect = Omit<EffectRecord, "id">;
type Direction = "credited" | "debited";

const NATIVE: AssetFields = { asset_type: "native" };

function shift(
  direction: Direction,
  account: string,
  amount: bigint,
  asset: AssetFields,
): Effect {
  return {
    type: `account_${direction}`,
    account,
    amount: amountText(amount),
    ...asset,
  };
}

// an offer whose owner has nothing left to give is taken away for nothing
const isEmpty = ({ amountSold, amountBought }: Trade) =>
  amountSold === 0n && amountBought === 0n;

/** Both sides of a trade. What an offer bought is what its taker sold. */
function tradeEffects(taker: string, trades: Trade[]): Effect[] {
  return trades.flatMap((trade) =>
    trade.seller === undefined || isEmpty(trade)
      ? []
      : [
          {
            type: "trade",
            account: taker,
            bought_amount: amountText(trade.amountSold),
            ...assetFieldsOf("bought", trade.assetSold),
            sold_amount: amountText(trade.amountBought),
            ...assetFieldsOf("sold", trade.assetBought),
          },
          {
            type: "trade",
            account: trade.seller,
            bought_amount: amountText(trade.amountBought),
            ...assetFieldsOf("bought", trade.assetBought),
            sold_amount: amountText(trade.amountSold),
            ...assetFieldsOf("sold", trade.assetSold),
          },
        ],
  );
}

/** What somebody could claim until an operation took it. */
function claimableBefore(changes: LedgerEntryChange[], id: ClaimableBalanceId) {
  for (const { before, after } of entryChanges(changes)) {
    if (
      after === undefined &&
      before?.type === "claimableBalance" &&
      before.claimableBalance.balanceId.equals(id)
    ) {
      return before.claimableBalance;
    }
  }
  throw new UnreadableLedgerError("a claimed balance was not there");
}

function claimed(
  account: string,
  changes: LedgerEntryChange[],
  id: ClaimableBalanceId,
): Effect {
  const { amount, asset } = claimableBefore(changes, id);
  return shift("credited", account, amount, assetFields(asset));
}

function wasRemoved(changes: LedgerEntryChange[], account: string): boolean {
  return entryChanges(changes).some(
    ({ before, after }) =>
      after === undefined &&
      before?.type === "account" &&
      accountText(before.account.accountId) === account,
  );
}

/** A contract is no account, so the one that called it is named beside it. */
function holderFields(holder: string, direction: Direction, caller: string) {
  return StrKey.isValidEd25519PublicKey(holder)
    ? { type: `account_${direction}`, account: holder }
    : { type: `contract_${direction}`, account: caller, contract: holder };
}

function moveEffects(
  { from, to, amount, asset }: AssetMove,
  caller: string,
): Effect[] {
  const effects: Effect[] = [];
  if (from !== undefined) {
    effects.push({
      ...holderFields(from, "debited", caller),
      amount,
      ...asset,
    });
  }
  if (to !== undefined) {
    effects.push({ ...holderFields(to, "credited", caller), amount, ...asset });
  }
  return effects;
}

/** A contract opens an account by paying it. */
function accountsOpened(changes: LedgerEntryChange[]): Effect[] {
  return entryChanges(changes).flatMap(({ before, after }) =>
    before === undefined && after?.type === "account"
      ? [
          {
            type: "account_created",
            account: accountText(after.account.accountId),
            starting_balance: amountText(after.account.balance),
          },
        ]
      : [],
  );
}

/**
 * What an operation moved, in the order in which records tell it. Undefined
 * for the kinds of which only the trail tells how much it was.
 */
function effectsOf(
  { source, body }: AppliedOperation,
  { result, trail }: OperationOutcome,
): Effect[] | undefined {
  switch (body.type) {
    case "createAccount": {
      const { destination, startingBalance } = body.createAccountOp;
      return [
        {
          type: "account_created",
          account: accountText(destination),
          starting_balance: amountText(startingBalance),
        },
        shift("debited", source, startingBalance, NATIVE),
      ];
    }
    case "payment": {
      const { destination, amount, asset } = body.paymentOp;
      const fields = assetFields(asset);
      return [
        shift("credited", baseAccount(destination), amount, fields),
        shift("debited", source, amount, fields),
      ];
    }
    case "pathPaymentStrictReceive": {
      const op = body.pathPaymentStrictReceiveOp;
      const [to, bought] = [baseAccount(op.destination), op.destAmount];
      return [
        shift("credited", to, bought, assetFields(op.destAsset)),
        shift("debited", source, amountSent(result), assetFields(op.sendAsset)),
        ...tradeEffects(source, tradesOnRoute(result)),
      ];
    }
    case "pathPaymentStrictSend": {
      const op = body.pathPaymentStrictSendOp;
      const [to, bought] = [
        baseAccount(op.destination),
        amountReceived(result),
      ];
      return [
        shift("credited", to, bought, assetFields(op.destAsset)),
        shift("debited", source, op.sendAmount, assetFields(op.sendAsset)),
        ...tradeEffects(source, tradesOnRoute(result)),
      ];
    }
    case "manageSellOffer":
    case "manageBuyOffer":
    case "createPassiveSellOffer":
      return tradeEffects(source, tradesOfOffer(result));
    case "accountMerge": {
      const balance = amountMerged(result);
      const credit = shift(
        "credited",
        baseAccount(body.destination),
        balance,
        NATIVE,
      );
      // before protocol 8 an account could be merged again in the ledger that
      // had removed it, and what came to the other one then left nobody
      return trail && !wasRemoved(trail.changes, source)
        ? [credit]
        : [shift("debited", source, balance, NATIVE), credit];
    }
    case "inflation":
      return payoutsOf(result).map(({ destination, amount }) =>
        shift("credited", accountText(destination), amount, NATIVE),
      );
    case "createClaimableBalance": {
      const { amount, asset } = body.createClaimableBalanceOp;
      return [shift("debited", source, amount, assetFields(asset))];
    }
    case "claimClaimableBalance": {
      const { balanceId } = body.claimClaimableBalanceOp;
      return trail && [claimed(source, trail.changes, balanceId)];
    }
    case "clawback": {
      const { from, amount, asset } = body.clawbackOp;
      const fields = assetFields(asset);
      return [
        shift("credited", source, amount, fields),
        shift("debited", baseAccount(from), amount, fields),
      ];
    }
    case "clawbackClaimableBalance": {
      const { balanceId } = body.clawbackClaimableBalanceOp;
      return trail && [claimed(source, trail.changes, balanceId)];
    }
    case "liquidityPoolDeposit": {
      const { liquidityPoolId: id } = body.liquidityPoolDepositOp;
      return (
        trail && [
          {
            type: "liquidity_pool_deposited",
            account: source,
            reserves_deposited: reservesMoved(trail.changes, id, 1n),
          },
        ]
      );
    }
    case "liquidityPoolWithdraw": {
      const { liquidityPoolId: id } = body.liquidityPoolWithdrawOp;
      return (
        trail && [
          {
            type: "liquidity_pool_withdrew",
            account: source,
            reserves_received: reservesMoved(trail.changes, id, -1n),
          },
        ]
      );
    }
    case "invokeHostFunction":
      return trail?.events
        .map(assetMoveOf)
        .filter((move) => move !== undefined)
        .flatMap((move) => moveEffects(move, source))
        .concat(accountsOpened(trail.changes));
    case "setOptions":
    case "changeTrust":
    case "allowTrust":
    case "setTrustLineFlags":
    case "manageData":
    case "bumpSequence":
    case "beginSponsoringFutureReserves":
    case "endSponsoringFutureReserves":
    case "revokeSponsorship":
    case "extendFootprintTtl":
    case "restoreFootprint":
      return []; // no balance moves
  }
}

/** The same as records, and none for an operation that failed. */
export function operationEffects(
  operation: AppliedOperation,
): EffectRecord[] | undefined {
  const { id, outcome } = operation;
  if (outcome === undefined) {
    return [];
  }
  return effectsOf(operation, outcome)?.map((effect, index) => ({
    id: `${id}-${index + 1}`,
    ...effect,
    _links: { operation: { href: `/operations/${id}` } },
  }));
}

/** What a transaction moved. What it changed besides balances is left out. */
export function effectRecords(transaction: AppliedTransaction): EffectRecord[] {
  return operationsOf(transaction).flatMap(
    (operation) => operationEffects(operation) ?? [], // it has all trails
  );
}
