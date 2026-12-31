import {
  ScVal,
  type Asset,
  type ChangeTrustOp,
  type ContractIdPreimage,
  type HostFunction,
  type Price,
  type ScAddress,
} from "@stellar/stellar-sdk/xdr";
import {
  operationsOf,
  type AppliedOperation,
  type EndedTransaction,
  type OperationOutcome,
} from "@/lib/archive/applied";
import { assetMoveOf } from "@/lib/archive/asset-events";
import { reservesMoved } from "@/lib/archive/entry-changes";
import { amountReceived, amountSent } from "@/lib/archive/results";
import {
  accountText,
  amountText,
  assetFields,
  assetFieldsOf,
  assetText,
  baseAccount,
  codeText,
  priceText,
} from "@/lib/archive/values";
import type { OperationRecord } from "@/lib/horizon/client";
import { decodeScAddress } from "@/lib/scval";

type Details = Partial<OperationRecord>;

function offerDetails(
  offer: { selling: Asset; buying: Asset; price: Price; offerId?: bigint },
  amount: bigint,
): Details {
  return {
    offer_id: offer.offerId === undefined ? undefined : String(offer.offerId),
    amount: amountText(amount),
    price: priceText(offer.price),
    ...assetFieldsOf("selling", offer.selling),
    ...assetFieldsOf("buying", offer.buying),
  };
}

function trustDetails({ line, limit }: ChangeTrustOp, source: string): Details {
  const own = { trustor: source, limit: amountText(limit) };
  if (line.type === "assetTypePoolShare") {
    return { ...own, asset_type: "liquidity_pool_shares" };
  }
  const asset = assetFields(line);
  return { ...own, ...asset, trustee: asset.asset_issuer };
}

/** Of whatever kind it is: an account or a contract, for example. */
export function addressText(address: ScAddress): string | undefined {
  return decodeScAddress(ScVal.scvAddress(address).toXdr("base64"));
}

/** Whose address that of a new contract is made from; that of a token has none. */
export function deployerIn(preimage: ContractIdPreimage): string | undefined {
  return preimage.type === "contractIdPreimageFromAddress"
    ? addressText(preimage.fromAddress.address)
    : undefined;
}

function parametersOf(values: ScVal[]) {
  return values.map((value) => ({ value: value.toXdr("base64") }));
}

function callDetails(call: HostFunction): Details {
  switch (call.type) {
    case "hostFunctionTypeInvokeContract": {
      const { contractAddress, functionName, args } = call.invokeContract;
      return {
        function: "HostFunctionTypeHostFunctionTypeInvokeContract",
        parameters: parametersOf([
          ScVal.scvAddress(contractAddress),
          ScVal.scvSymbol(functionName),
          ...args,
        ]),
      };
    }
    case "hostFunctionTypeCreateContract":
      return {
        function: "HostFunctionTypeHostFunctionTypeCreateContract",
        address: deployerIn(call.createContract.contractIdPreimage),
      };
    case "hostFunctionTypeCreateContractV2":
      return {
        function: "HostFunctionTypeHostFunctionTypeCreateContractV2",
        address: deployerIn(call.createContractV2.contractIdPreimage),
        parameters: parametersOf(call.createContractV2.constructorArgs),
      };
    case "hostFunctionTypeUploadContractWasm":
      return { function: "HostFunctionTypeHostFunctionTypeUploadContractWasm" };
  }
}

function assetChanges(outcome: OperationOutcome | undefined) {
  return outcome?.trail?.events
    .map(assetMoveOf)
    .filter((move) => move !== undefined)
    .map(({ asset, ...move }) => ({ ...move, ...asset }));
}

/** Who began to pay the deposits that an operation takes back from them. */
function sponsorBefore(
  { source, outcome }: AppliedOperation,
  earlier: AppliedOperation[],
): string | undefined {
  // one that failed can end what never began
  return outcome === undefined
    ? undefined
    : earlier.findLast(
        ({ body }) =>
          body.type === "beginSponsoringFutureReserves" &&
          accountText(body.beginSponsoringFutureReservesOp.sponsoredId) ===
            source,
      )?.source;
}

/** What a record says of an operation, besides who did it and when. */
function detailsOf(
  operation: AppliedOperation,
  earlier: AppliedOperation[],
): Details {
  const { source, body, outcome } = operation;
  switch (body.type) {
    case "createAccount": {
      const { destination, startingBalance } = body.createAccountOp;
      return {
        funder: source,
        account: accountText(destination),
        starting_balance: amountText(startingBalance),
      };
    }
    case "payment": {
      const { destination, asset, amount } = body.paymentOp;
      return {
        from: source,
        to: baseAccount(destination),
        amount: amountText(amount),
        ...assetFields(asset),
      };
    }
    case "pathPaymentStrictReceive": {
      const op = body.pathPaymentStrictReceiveOp;
      return {
        from: source,
        to: baseAccount(op.destination),
        amount: amountText(op.destAmount),
        ...assetFields(op.destAsset),
        source_amount: amountText(outcome ? amountSent(outcome.result) : 0n),
        source_max: amountText(op.sendMax),
        ...assetFieldsOf("source", op.sendAsset),
        path: op.path.map(assetFields),
      };
    }
    case "pathPaymentStrictSend": {
      const op = body.pathPaymentStrictSendOp;
      return {
        from: source,
        to: baseAccount(op.destination),
        amount: amountText(outcome ? amountReceived(outcome.result) : 0n),
        ...assetFields(op.destAsset),
        source_amount: amountText(op.sendAmount),
        destination_min: amountText(op.destMin),
        ...assetFieldsOf("source", op.sendAsset),
        path: op.path.map(assetFields),
      };
    }
    case "manageSellOffer":
      return offerDetails(
        body.manageSellOfferOp,
        body.manageSellOfferOp.amount,
      );
    case "manageBuyOffer":
      return offerDetails(
        body.manageBuyOfferOp,
        body.manageBuyOfferOp.buyAmount,
      );
    case "createPassiveSellOffer":
      return offerDetails(
        body.createPassiveSellOfferOp,
        body.createPassiveSellOfferOp.amount,
      );
    case "changeTrust":
      return trustDetails(body.changeTrustOp, source);
    case "allowTrust": {
      const { trustor, asset } = body.allowTrustOp;
      const isShort = asset.type === "assetTypeCreditAlphanum4";
      return {
        trustor: accountText(trustor),
        trustee: source,
        asset_type: isShort ? "credit_alphanum4" : "credit_alphanum12",
        asset_code: codeText(isShort ? asset.assetCode4 : asset.assetCode12),
        asset_issuer: source,
      };
    }
    case "setTrustLineFlags": {
      const { trustor, asset } = body.setTrustLineFlagsOp;
      return { trustor: accountText(trustor), ...assetFields(asset) };
    }
    case "accountMerge":
      return { account: source, into: baseAccount(body.destination) };
    case "createClaimableBalance": {
      const { asset, amount } = body.createClaimableBalanceOp;
      return { asset: assetText(asset), amount: amountText(amount) };
    }
    case "clawback": {
      const { from, asset, amount } = body.clawbackOp;
      return {
        from: baseAccount(from),
        amount: amountText(amount),
        ...assetFields(asset),
      };
    }
    case "beginSponsoringFutureReserves": {
      const { sponsoredId } = body.beginSponsoringFutureReservesOp;
      return { sponsored_id: accountText(sponsoredId) };
    }
    case "endSponsoringFutureReserves":
      return { begin_sponsor: sponsorBefore(operation, earlier) };
    case "liquidityPoolDeposit": {
      const { liquidityPoolId: id } = body.liquidityPoolDepositOp;
      return {
        reserves_deposited:
          outcome?.trail && reservesMoved(outcome.trail.changes, id, 1n),
      };
    }
    case "liquidityPoolWithdraw": {
      const { liquidityPoolId: id } = body.liquidityPoolWithdrawOp;
      return {
        reserves_received:
          outcome?.trail && reservesMoved(outcome.trail.changes, id, -1n),
      };
    }
    case "invokeHostFunction":
      return {
        ...callDetails(body.invokeHostFunctionOp.hostFunction),
        asset_balance_changes: assetChanges(outcome),
      };
    case "setOptions":
    case "inflation":
    case "manageData":
    case "bumpSequence":
    case "claimClaimableBalance":
    case "revokeSponsorship":
    case "clawbackClaimableBalance":
    case "extendFootprintTtl":
    case "restoreFootprint":
      return {}; // the site says no more about these
  }
}

/**
 * The operations of one transaction, as records. Without its meta they lack
 * what pools and contract calls moved.
 */
export function operationRecords(
  transaction: EndedTransaction,
): OperationRecord[] {
  const operations = operationsOf(transaction);
  return operations.map((operation, index) => {
    const id = String(operation.id);
    return {
      id,
      paging_token: id,
      transaction_hash: transaction.hash,
      transaction_successful: operation.outcome !== undefined,
      created_at: transaction.closedAt,
      // createAccount is written create_account
      type: operation.body.type.replace(
        /[A-Z]/g,
        (letter) => `_${letter.toLowerCase()}`,
      ),
      source_account: operation.source,
      ...detailsOf(operation, operations.slice(0, index)),
    };
  });
}
