import { use, type ReactNode } from "react";
import { Address } from "@/components/address";
import { AssetLink } from "@/components/asset-link";
import { FunctionChip } from "@/components/op-tag";
import type { PrimaryOp } from "@/lib/activity";
import { Brief } from "@/lib/brief";
import { count, formatGlance } from "@/lib/flow/text";
import {
  decimalToStroops,
  formatDecimalDisplay,
  MAX_AMOUNT,
} from "@/lib/format";
import { isWellKnown } from "@/lib/market";

/** Operations that need no more than a few words: what it did, what it tried. */
const PLAIN: Record<string, [past: string, base: string]> = {
  create_contract: ["created a new contract", "create a new contract"],
  upload_contract_code: ["uploaded contract code", "upload contract code"],
  extend_footprint_ttl: [
    "paid to keep contract data for longer",
    "keep contract data for longer",
  ],
  restore_footprint: [
    "brought back archived contract data",
    "bring back archived contract data",
  ],
  change_offers: ["changed its DEX offers", "change its DEX offers"],
  trade: ["traded on the DEX", "trade on the DEX"],
  claim_claimable_balance: [
    "claimed a payment that was waiting",
    "claim a payment that was waiting",
  ],
  liquidity_pool_deposit: [
    "added tokens to a liquidity pool",
    "add tokens to a liquidity pool",
  ],
  liquidity_pool_withdraw: [
    "took tokens out of a liquidity pool",
    "take tokens out of a liquidity pool",
  ],
  set_options: [
    "changed the settings of its account",
    "change the settings of its account",
  ],
  manage_data: [
    "changed a note on its account",
    "change a note on its account",
  ],
  bump_sequence: ["raised its sequence number", "raise its sequence number"],
  revoke_sponsorship: [
    "changed who pays for a deposit",
    "change who pays for a deposit",
  ],
  transaction: ["sent a transaction", "send a transaction"],
};

/**
 * A word and what it belongs to, so that no line ends on the word unless
 * the two do not fit on one.
 */
export function Part({
  word,
  children,
}: {
  word: ReactNode;
  children: ReactNode;
}) {
  return (
    // the literal space costs the flex layout nothing and keeps the
    // sentence reading as words when selected, copied, or matched
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      <span className="shrink-0">{word}</span> {children}
    </span>
  );
}

/** How much of something, where that is known, and what it is. */
export function Sum({
  size,
  children,
}: {
  size?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-1.5">
      {size === undefined ? null : <span className="shrink-0">{size}</span>}{" "}
      {children}
    </span>
  );
}

function isNothing(amount: string | undefined): boolean {
  return /^[0.]+$/.test(amount ?? "");
}

/**
 * One human sentence for what an operation did. Every piece is a direct flex
 * item so word gaps and vertical centering stay uniform across the sentence.
 */
export function ActionSummary({
  op,
  opCount = 1,
}: {
  op: PrimaryOp;
  /** how many operations the transaction carries, when there are more */
  opCount?: number;
}) {
  const isBrief = use(Brief);
  const amountText = (amount: string) => {
    const stroops = isBrief ? decimalToStroops(amount) : undefined;
    return stroops === undefined
      ? formatDecimalDisplay(amount)
      : formatGlance(stroops);
  };
  const amount =
    op.amount === undefined
      ? undefined
      : (op.amountIsMinimum ? "at least " : "") + amountText(op.amount);
  const sourceAmount =
    op.sourceAmount === undefined
      ? undefined
      : (op.sourceAmountIsMaximum ? "up to " : "") +
        amountText(op.sourceAmount);
  const verb = (past: string, base: string) =>
    op.failed ? `tried to ${base}` : past;
  const who = (address: string | undefined, unknown: string) =>
    address === undefined ? (
      <span>{unknown}</span>
    ) : (
      <Address value={address} />
    );
  const token = (code: string, issuer?: string, size?: string) => (
    <Sum size={size}>
      <AssetLink
        code={code}
        issuer={issuer}
        showDomain={!isBrief || !isWellKnown({ code, issuer })}
      />
    </Sum>
  );
  // what the operation names first, with and without how much of it
  const asset =
    op.assetCode === undefined
      ? undefined
      : token(op.assetCode, op.assetIssuer);
  const sum =
    op.assetCode === undefined || !amount
      ? undefined
      : token(op.assetCode, op.assetIssuer, amount);
  const spent =
    op.sourceAssetCode === undefined
      ? undefined
      : token(op.sourceAssetCode, op.sourceAssetIssuer, sourceAmount);
  const inFewWords = () => {
    const [past, base] = PLAIN[op.type] ?? [
      `performed ${op.label.toLowerCase()}`,
      `perform ${op.label.toLowerCase()}`,
    ];
    return <span>{verb(past, base)}</span>;
  };

  let action: ReactNode;
  switch (op.type) {
    case "payment":
      action =
        sum && op.to ? (
          <>
            <Part word={verb("sent", "send")}>{sum}</Part>{" "}
            <Part word="to">{who(op.to, "")}</Part>
          </>
        ) : (
          <span>{verb("sent", "send")} a payment</span>
        );
      break;
    // one asset in, another out. Landing on somebody else makes it a
    // payment that was converted on the way, and coming back as what it was
    // makes it a trip around the market
    case "path_payment_strict_send":
    case "path_payment_strict_receive": {
      const isConverted =
        op.sourceAssetCode !== op.assetCode ||
        op.sourceAssetIssuer !== op.assetIssuer;
      const isBack = op.to === op.from;
      const isRound =
        isBack && Boolean(op.hops ?? op.sourceAmount !== op.amount);
      const through =
        op.hops && !isBrief ? (
          <span>through {count(op.hops, "other token")}</span>
        ) : null;
      // of a failed one it can be open how much the other side would have been
      const bought = sum ?? (sourceAmount ? asset : undefined);
      const sent = sum ?? (sourceAmount ? spent : undefined);
      if (spent && bought && isConverted) {
        action = (
          <>
            <Part word={verb("swapped", "swap")}>{spent}</Part>{" "}
            <Part word="for">{bought}</Part> {through}
            {op.to === undefined || isBack ? null : (
              <Part word="to">{who(op.to, "")}</Part>
            )}
          </>
        );
      } else if (spent && bought && isRound) {
        action = isBrief ? (
          <>
            <Part word={verb("turned", "turn")}>{spent}</Part>{" "}
            <Part word="into">{bought}</Part>
          </>
        ) : (
          <>
            <Part word={verb("traded", "trade")}>{spent}</Part>{" "}
            <span>in a circle</span> {through}{" "}
            {sum ? (
              <Part word={op.failed ? "and get" : "and got"}>
                {sum} <span>back</span>
              </Part>
            ) : null}
          </>
        );
      } else {
        action =
          sent && op.to ? (
            <>
              <Part word={verb("sent", "send")}>{sent}</Part>{" "}
              <Part word="to">{who(op.to, "")}</Part>
            </>
          ) : (
            <span>{verb("sent", "send")} a payment</span>
          );
      }
      break;
    }
    case "trade":
      action =
        spent && sum ? (
          <>
            <Part word={verb("traded", "trade")}>{spent}</Part>{" "}
            <Part word="for">{sum}</Part>
          </>
        ) : (
          inFewWords()
        );
      break;
    case "liquidity_pool_deposit":
    case "liquidity_pool_withdraw": {
      const isDeposit = op.type === "liquidity_pool_deposit";
      action =
        spent && sum ? (
          <>
            <Part
              word={isDeposit ? verb("added", "add") : verb("took", "take")}
            >
              {spent}
            </Part>{" "}
            <Part word="and">{sum}</Part>{" "}
            <span>{isDeposit ? "to" : "out of"} a liquidity pool</span>
          </>
        ) : (
          inFewWords()
        );
      break;
    }
    // a trustline is the account agreeing to hold an asset, up to a
    // ceiling; a ceiling of zero retires the line instead
    case "change_trust": {
      // a pool share trustline names no asset of its own
      const held = asset ?? (op.toHint ? <span>a pool share</span> : undefined);
      if (held === undefined) {
        action = <span>{verb("changed", "change")} a trustline</span>;
      } else if (isNothing(op.limit)) {
        action = (
          <>
            <Part word={`${verb("removed", "remove")} the`}>{held}</Part>{" "}
            <span>trustline</span>{" "}
            {op.to && !isBrief ? (
              <Part word="issued by">{who(op.to, "")}</Part>
            ) : null}
          </>
        );
      } else {
        action = (
          <>
            <Part word={verb("trusted", "trust")}>{held}</Part>{" "}
            {op.limit === undefined ||
            op.limit === MAX_AMOUNT ||
            isBrief ? null : (
              <span>{`up to ${formatDecimalDisplay(op.limit)}`}</span>
            )}{" "}
            {op.to && !isBrief ? (
              <Part word="from">{who(op.to, "")}</Part>
            ) : null}
          </>
        );
      }
      break;
    }
    // an offer names both sides and the rate between them
    case "manage_sell_offer":
    case "create_passive_sell_offer":
    case "manage_buy_offer": {
      if (!sum || !op.buyingAssetCode) {
        action = <span>{verb("placed", "place")} a DEX offer</span>;
        break;
      }
      const isPurchase = op.type === "manage_buy_offer";
      const other = token(op.buyingAssetCode, op.buyingAssetIssuer);
      // an offer of nothing is how one is withdrawn
      action = isNothing(op.amount) ? (
        <>
          <Part word={`${verb("cancelled", "cancel")} its offer of`}>
            {isPurchase ? other : asset}
          </Part>{" "}
          <Part word="for">{isPurchase ? asset : other}</Part>
        </>
      ) : (
        <>
          <Part
            word={
              isPurchase
                ? verb("offered to buy", "buy")
                : verb("offered", "offer")
            }
          >
            {sum}
          </Part>{" "}
          <Part word={isPurchase ? "with" : "for"}>{other}</Part>{" "}
          {op.price === undefined || isBrief ? null : (
            <span>{`at ${formatDecimalDisplay(op.price)}`}</span>
          )}
        </>
      );
      break;
    }
    case "invoke_host_function":
      action = (
        <>
          <Part word={verb("called", "call")}>
            {op.detail ? (
              <FunctionChip name={op.detail} />
            ) : (
              <span>a function</span>
            )}
          </Part>{" "}
          <Part word="on">{who(op.to, "a contract")}</Part>
        </>
      );
      break;
    case "create_contract":
      action = op.to ? (
        <Part word={verb("created the contract", "create the contract")}>
          {who(op.to, "")}
        </Part>
      ) : (
        inFewWords()
      );
      break;
    case "create_account":
      action =
        op.to && amount ? (
          <>
            <Part word={`${verb("created", "create")} account`}>
              {who(op.to, "")}
            </Part>{" "}
            <Part word="with">{token("XLM", undefined, amount)}</Part>
          </>
        ) : (
          <span>{verb("created", "create")} an account</span>
        );
      break;
    case "account_merge":
      action = (
        <>
          <span>
            {op.failed
              ? "tried to close its account and give"
              : "closed its account and gave"}{" "}
            all its XLM
          </span>{" "}
          <Part word="to">{who(op.to, "somebody")}</Part>
        </>
      );
      break;
    case "create_claimable_balance":
      action = sum ? (
        <>
          <Part word={verb("set aside", "set aside")}>{sum}</Part>{" "}
          {op.to ? (
            <>
              <Part word="for">{who(op.to, "")}</Part> <span>to claim</span>
            </>
          ) : (
            <span>for somebody to claim</span>
          )}
        </>
      ) : (
        <span>{verb("set aside", "set aside")} a payment to claim</span>
      );
      break;
    case "claim_claimable_balance":
    case "clawback_claimable_balance": {
      const isClaim = op.type === "claim_claimable_balance";
      action = sum ? (
        <>
          <Part
            word={
              isClaim
                ? verb("claimed", "claim")
                : verb("took back", "take back")
            }
          >
            {sum}
          </Part>{" "}
          <span>that was waiting</span>
        </>
      ) : (
        inFewWords()
      );
      break;
    }
    // until 2019 new XLM went out once a week, when somebody asked for that
    case "inflation":
      action = sum ? (
        <Part
          word={verb(
            "started the weekly payout of",
            "start the weekly payout of",
          )}
        >
          {sum}
        </Part>
      ) : (
        inFewWords()
      );
      break;
    // told from the side of the holder, whose name begins the sentence
    case "clawback":
      action = (
        <>
          <Part word={op.failed ? "nearly lost" : "lost"}>
            {sum ?? <span>tokens</span>}
          </Part>{" "}
          <span>to its issuer, who took it back</span>
        </>
      );
      break;
    case "set_trust_line_flags":
    case "allow_trust":
      action = (
        <>
          <Part word={`${verb("changed", "change")} what`}>
            {who(op.to, "a holder")}
          </Part>{" "}
          <Part word="may do with">{asset ?? <span>its token</span>}</Part>
        </>
      );
      break;
    case "begin_sponsoring_future_reserves":
      action = (
        <Part word={`${verb("began to pay", "pay")} the deposits of`}>
          {who(op.to, "somebody")}
        </Part>
      );
      break;
    case "end_sponsoring_future_reserves":
      action = (
        <>
          <span>{verb("began", "begin")} to pay its own deposits again,</span>{" "}
          <Part word="instead of">{who(op.to, "somebody")}</Part>
        </>
      );
      break;
    default:
      action = inFewWords();
  }
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {op.from ? who(op.from, "") : null} {action}{" "}
      {opCount > 1 ? (
        <span className="text-muted-foreground">
          and {opCount - 1} more
          {isBrief ? "" : opCount === 2 ? " operation" : " operations"}
        </span>
      ) : null}
    </p>
  );
}
