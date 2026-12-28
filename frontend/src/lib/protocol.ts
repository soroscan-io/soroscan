import { ACTIVE_NETWORK } from "@/lib/network";

const FIRST_LEDGER = {
  /** a ledger has room for so many operations, and nobody overpays for it */
  11: 24_280_904,
  /** what goes into the fee pool stays there */
  12: 26_523_464,
  /** there are contracts */
  20: 50_457_424,
};

/** Whether the public network closed a ledger before it changed its rules. */
export function isBeforeProtocol(
  version: keyof typeof FIRST_LEDGER,
  ledger: number,
): boolean {
  return ACTIVE_NETWORK === "mainnet" && ledger < FIRST_LEDGER[version];
}
