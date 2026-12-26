import type { FailedOperation, HostError, TxFailure } from "@/lib/tx-failure";

const TRANSACTION_REASONS: Record<string, string> = {
  tx_failed: "One of its operations was refused.",
  tx_too_early: "It ran before the earliest time the sender allowed.",
  tx_too_late: "It ran after the deadline the sender set.",
  tx_missing_operation: "It carried no operations.",
  tx_bad_seq:
    "Its sequence number did not match the account. Another transaction from the same account was probably applied first.",
  tx_bad_auth:
    "It was missing a valid signature, or it was signed for another network.",
  tx_insufficient_balance:
    "Paying the fee would have left the account below its minimum balance.",
  tx_no_account: "Its source account does not exist.",
  tx_insufficient_fee: "The fee it offered was too low.",
  tx_bad_auth_extra: "It carried a signature that nothing needed.",
  tx_internal_error: "The network ran into an internal error.",
  tx_not_supported: "The network does not support this kind of transaction.",
  tx_bad_sponsorship: "It opened a reserve sponsorship and never closed it.",
  tx_bad_min_seq_age_or_gap:
    "It ran too soon after the account's previous transaction for the waiting time the sender set.",
  tx_malformed: "It was not put together correctly.",
  tx_soroban_invalid:
    "The resources it declared for its contract call were not valid.",
  tx_frozen_key_accessed: "It touched an entry the network has frozen.",
};

// what a code means wherever it appears; an operation that gives the same
// code another meaning overrides it below
const OPERATION_REASONS: Record<string, string> = {
  op_bad_auth: "Too few of the account's signers signed for this operation.",
  op_no_account: "The account this operation acts for does not exist.",
  op_not_supported: "The network does not support this operation.",
  op_too_many_subentries:
    "The account already has the most entries an account may hold.",
  op_exceeded_work_limit:
    "The trade would have gone through more offers than one operation may use.",
  op_too_many_sponsoring:
    "The account already sponsors the most entries it may.",

  malformed: "The operation was filled in with invalid values.",
  underfunded:
    "The sender did not have enough of the asset. XLM kept as the minimum balance and amounts promised to open offers cannot be spent.",
  low_reserve:
    "The account did not have enough XLM. Every new entry on an account raises the minimum balance it must keep.",
  line_full:
    "The recipient's trustline has a limit, and this amount would have gone past it.",
  no_trust:
    "The recipient has no trustline for this asset, so it cannot receive it. It has to add the asset first.",
  not_authorized:
    "The asset's issuer has not authorized the recipient to hold it.",
  src_no_trust: "The sender has no trustline for the asset it tried to send.",
  src_not_authorized:
    "The asset's issuer has not authorized the sender to use it.",
  no_destination:
    "The destination account does not exist yet. It has to be created with some XLM first.",
  no_issuer: "The asset's issuer account no longer exists.",
  no_trust_line: "The account has no trustline for this asset.",
  does_not_exist: "The entry it names does not exist.",
  self_not_allowed: "An account cannot do this with an asset it issues itself.",
  cant_revoke:
    "The issuer's settings do not let it take back an authorization.",
  trustline_frozen: "The network has frozen the trustline this needs.",
  not_clawback_enabled:
    "This balance was not opened with clawback turned on, so the issuer cannot take it back.",

  too_few_offers: "There were not enough offers to trade between the assets.",
  offer_cross_self: "The trade would have used the sender's own offer.",
  under_destmin:
    "The market gave less than the minimum the sender would accept. Prices can move between preparing a trade and running it.",
  over_sendmax:
    "The market asked for more than the maximum the sender would pay. Prices can move between preparing a trade and running it.",

  sell_no_trust: "The account has no trustline for the asset it tried to sell.",
  buy_no_trust: "The account has no trustline for the asset it tried to buy.",
  sell_not_authorized:
    "The issuer has not authorized the account to sell this asset.",
  buy_not_authorized:
    "The issuer has not authorized the account to buy this asset.",
  sell_no_issuer: "The issuer of the asset being sold no longer exists.",
  buy_no_issuer: "The issuer of the asset being bought no longer exists.",
  cross_self:
    "The offer would have traded with another offer from the same account.",
  not_found:
    "The offer it tried to change no longer exists. It was probably filled or cancelled already.",

  resource_limit_exceeded:
    "It needed more resources than the transaction had set aside.",
  insufficient_refundable_fee:
    "The fee set aside for storage and events was too small for what it used.",
};

const OPERATION_OVERRIDES: Record<string, string> = {
  "create_account:underfunded":
    "The sender did not have enough XLM to fund the new account and keep its own minimum balance.",
  "create_account:low_reserve":
    "The new account would have started with less XLM than the minimum an account must hold.",
  "create_account:already_exist": "The account already exists.",

  "manage_sell_offer:underfunded":
    "The account did not have enough of the asset it offered to sell.",
  "manage_buy_offer:underfunded":
    "The account did not have enough of the asset it offered to pay with.",
  "manage_sell_offer:line_full":
    "The account's trustline has a limit, and the asset it would have bought goes past it.",
  "manage_buy_offer:line_full":
    "The account's trustline has a limit, and the asset it would have bought goes past it.",

  "set_options:too_many_signers":
    "The account already has the most signers an account may have.",
  "set_options:bad_flags":
    "The flags it tried to set and clear do not go together.",
  "set_options:invalid_inflation": "The inflation destination does not exist.",
  "set_options:cant_change":
    "The account is locked, so this setting can no longer be changed.",
  "set_options:unknown_flag": "It named a flag the network does not know.",
  "set_options:threshold_out_of_range":
    "A signer weight or threshold was outside the range the network allows.",
  "set_options:bad_signer":
    "The signer it tried to add is not valid. An account cannot add its own main key.",
  "set_options:invalid_home_domain": "The home domain was not valid.",
  "set_options:auth_revocable_required":
    "Clawback can only be turned on together with revocable authorization.",

  "change_trust:invalid_limit":
    "The new limit was lower than what the account holds. A trustline can only be removed once its balance is zero.",
  "change_trust:trust_line_missing":
    "The account needs trustlines for both assets of the pool first.",
  "change_trust:cannot_delete":
    "The trustline is still used by a liquidity pool share.",
  "change_trust:not_auth_maintain_liabilities":
    "The issuer has taken back the account's authorization for one of the pool's assets.",

  "allow_trust:trust_not_required":
    "The issuer does not require authorization, so there was nothing to grant.",
  "allow_trust:low_reserve":
    "Taking back this authorization needs more XLM than the account can set aside.",
  "set_trust_line_flags:low_reserve":
    "Taking back this authorization needs more XLM than the account can set aside.",
  "set_trust_line_flags:invalid_state":
    "The flags would have left the trustline in a state that is not allowed.",

  "account_merge:malformed": "An account cannot be merged into itself.",
  "account_merge:no_account": "The account to merge into does not exist.",
  "account_merge:immutable_set":
    "The account is locked, so it cannot be merged.",
  "account_merge:has_sub_entries":
    "The account still has trustlines, offers or data. They have to be removed first.",
  "account_merge:seqnum_too_far":
    "The account's sequence number is too high for it to be merged yet.",
  "account_merge:dest_full": "The destination cannot hold that much XLM.",
  "account_merge:is_sponsor":
    "The account still sponsors reserves for others. That has to end first.",

  "inflation:not_time": "Inflation was not due.",
  "manage_data:not_supported_yet":
    "The network did not support data entries yet.",
  "manage_data:name_not_found":
    "The account has no data entry with the name it tried to remove.",
  "manage_data:invalid_name": "The name of the data entry was not valid.",
  "bump_sequence:bad_seq": "The sequence number it asked for is not valid.",

  "create_claimable_balance:no_trust":
    "The sender has no trustline for the asset it tried to set aside.",
  "create_claimable_balance:not_authorized":
    "The asset's issuer has not authorized the sender to use it.",
  "claim_claimable_balance:does_not_exist":
    "The claimable balance does not exist. It was probably claimed already.",
  "claim_claimable_balance:cannot_claim":
    "This account may not claim the balance, or not at this time.",
  "claim_claimable_balance:no_trust":
    "The account has no trustline for this asset, so it cannot claim it. It has to add the asset first.",
  "claim_claimable_balance:line_full":
    "The account's trustline has a limit, and this balance would have gone past it.",
  "claim_claimable_balance:not_authorized":
    "The asset's issuer has not authorized the account to hold it.",

  "begin_sponsoring_future_reserves:malformed":
    "An account cannot sponsor itself.",
  "begin_sponsoring_future_reserves:already_sponsored":
    "The account is already being sponsored.",
  "begin_sponsoring_future_reserves:recursive":
    "A sponsored account cannot sponsor others at the same time.",
  "end_sponsoring_future_reserves:not_sponsored":
    "There was no open sponsorship to end.",
  "revoke_sponsorship:not_sponsor":
    "The account is not the sponsor of this entry.",
  "revoke_sponsorship:low_reserve":
    "Whoever takes over the reserve does not have enough XLM for it.",
  "revoke_sponsorship:only_transferable":
    "This sponsorship can be handed to another account but not removed.",

  "clawback:no_trust": "The account has no trustline for this asset.",
  "clawback:underfunded":
    "The account does not hold the amount the issuer tried to take back.",
  "clawback_claimable_balance:does_not_exist":
    "The claimable balance does not exist. It was probably claimed already.",
  "clawback_claimable_balance:not_issuer":
    "Only the asset's issuer can take this balance back.",

  "liquidity_pool_deposit:no_trust":
    "The account is missing a trustline for one of the pool's assets.",
  "liquidity_pool_deposit:not_authorized":
    "The account is not authorized to hold one of the pool's assets.",
  "liquidity_pool_deposit:underfunded":
    "The account did not have enough of one of the pool's assets.",
  "liquidity_pool_deposit:line_full":
    "The account's limit for pool shares would have been passed.",
  "liquidity_pool_deposit:bad_price":
    "The pool's price was outside the range the sender would accept.",
  "liquidity_pool_deposit:pool_full": "The pool cannot take a larger deposit.",
  "liquidity_pool_withdraw:no_trust":
    "The account is missing a trustline for one of the pool's assets.",
  "liquidity_pool_withdraw:underfunded":
    "The account did not have that many pool shares.",
  "liquidity_pool_withdraw:line_full":
    "The account's trustline for one of the assets has a limit, and the withdrawal would have gone past it.",
  "liquidity_pool_withdraw:under_minimum":
    "The withdrawal would have returned less than the minimum the sender would accept.",

  "invoke_host_function:trapped": "The contract stopped with an error.",
  "invoke_host_function:entry_archived":
    "The contract needed data that has been archived. It has to be restored first.",
};

// a passive offer reports its outcome as a sell offer does
function resultOwner(type: string): string {
  return type === "create_passive_sell_offer" ? "manage_sell_offer" : type;
}

/** Why the network refused one operation, in one or two sentences. */
export function operationReason({ type, code }: FailedOperation): string {
  return (
    (type === undefined
      ? undefined
      : OPERATION_OVERRIDES[`${resultOwner(type)}:${code}`]) ??
    OPERATION_REASONS[code] ??
    "The network refused this operation."
  );
}

/** Why the network refused the transaction as a whole. */
export function transactionReason(failure: TxFailure): string {
  return (
    TRANSACTION_REASONS[failure.code] ?? "The network refused this transaction."
  );
}

/** The result's name as the Stellar protocol and its docs spell it. */
export function protocolCode(type: string | undefined, code: string): string {
  if (type === undefined) {
    return code.replace(/^(tx|op)_(.+)$/, (_, prefix: string, rest: string) =>
      prefix.concat(rest.toUpperCase()),
    );
  }
  return `${resultOwner(type)}_${code}`.toUpperCase();
}

// the errors shared by the contracts built into the network, of which the
// asset contracts are the ones people meet
const BUILT_IN_ERRORS: Record<string, { name: string; reason: string }> = {
  "2": {
    name: "OperationNotSupportedError",
    reason: "This token does not support that action.",
  },
  "3": {
    name: "AlreadyInitializedError",
    reason: "The token contract was already set up.",
  },
  "6": { name: "AccountMissingError", reason: "The account does not exist." },
  "8": { name: "NegativeAmountError", reason: "The amount was below zero." },
  "9": {
    name: "AllowanceError",
    reason:
      "The spender was not allowed to move that much, or its permission had run out.",
  },
  "10": {
    name: "BalanceError",
    reason:
      "The balance was too low for the amount, or the amount would have gone past a limit.",
  },
  "11": {
    name: "BalanceDeauthorizedError",
    reason: "The issuer has not authorized this balance.",
  },
  "12": { name: "OverflowError", reason: "The amount was too large." },
  "13": {
    name: "TrustlineMissingError",
    reason: "The account has no trustline for this asset.",
  },
  "14": {
    name: "InsufficientAccountReserve",
    reason: "There was not enough XLM to cover an account's minimum balance.",
  },
  "15": {
    name: "TooManyAccountSubentries",
    reason: "The account already has the most entries an account may hold.",
  },
};

export function builtInError(code: string) {
  return BUILT_IN_ERRORS[code];
}

// the host words some causes more exactly than its error code does
const HOST_MESSAGES: Array<{ starts: string; reason: string }> = [
  {
    starts: "nonce already exists",
    reason:
      "A signed approval was used a second time. Each one works only once.",
  },
  {
    starts: "signature has expired",
    reason: "A signed approval had expired by the time the transaction ran.",
  },
  {
    starts: "Unauthorized function call",
    reason: "An account had not approved what the contract asked it to.",
  },
  {
    starts: "trying to invoke non-existent contract function",
    reason: "The contract has no function with that name.",
  },
];

const HOST_REASONS: Record<string, string> = {
  "storage:exceeded_limit":
    "The contract needed data the transaction had not listed in advance. This usually means something on chain changed between preparing the transaction and running it.",
  "storage:missing_value": "The contract looked for data that does not exist.",
  "budget:exceeded_limit":
    "It needed more resources than the transaction had set aside.",
  "wasm_vm:invalid_action":
    "The contract's code stopped by itself, usually because one of its own checks did not pass.",
};

const HOST_TYPE_REASONS: Record<string, string> = {
  auth: "An approval the contract needed was missing or not valid.",
  storage: "The contract could not read or write its data.",
  budget: "It needed more resources than the network allows.",
  crypto: "A signature or hash the contract checked was not valid.",
};

/** Why the host ended a contract call, for an error it raised itself. */
export function hostReason(error: HostError): string {
  return (
    HOST_MESSAGES.find(({ starts }) => error.message.startsWith(starts))
      ?.reason ??
    HOST_REASONS[`${error.type}:${error.code}`] ??
    HOST_TYPE_REASONS[error.type] ??
    "The contract was given a value it could not work with, or its code has a fault."
  );
}

function pascalCase(name: string): string {
  return name.replace(/(?:^|_)([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
}

/** The error as Soroban tools print it, such as Error(Contract, #3). */
export function hostErrorCode({ type, code }: HostError): string {
  return `Error(${pascalCase(type)}, ${type === "contract" ? `#${code}` : pascalCase(code)})`;
}

/** A code identifier as words: "OutMinNotSatisfied" to "Out min not satisfied". */
export function wordsOf(name: string): string {
  const words = name
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
