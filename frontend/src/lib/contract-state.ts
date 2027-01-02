import {
  keyWord,
  type ContractInterfaceInfo,
  type InstanceEntry,
} from "@/lib/contract";
import type { ScDisplay } from "@/lib/scval";

/** What a contract says about being stopped. */
export interface ContractState {
  /** what is stopped, in words; missing when nothing is */
  stopped?: string;
  /** what can still be done, as far as that is known */
  goesOn?: string;
  /** the number that a lending pool keeps, and who can set it */
  pool?: { status: string; runner?: string };
}

// the code of the lending pools of Blend, version 1 and 2: their numbers mean
// nothing in a contract that runs something else
const LENDING_CODE = new Set([
  "baf978f10efdbcd85747868bef8832845ea6809f7643b67a4ac0cd669327fc2c",
  "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e",
]);

const CAN_LEAVE = "You can still take your money out and pay back loans.";
const NO_BORROWING: ContractState = {
  stopped: "No new loans",
  goesOn: CAN_LEAVE,
};
const NOTHING_NEW: ContractState = {
  stopped: "No new loans or deposits",
  goesOn: CAN_LEAVE,
};

// in the order of their numbers, as told at
// https://docs.blend.capital/tech-docs/core-contracts/lending-pool/pool-management
const LENDING_STATES: ContractState[] = [
  {},
  {},
  NO_BORROWING,
  NO_BORROWING,
  NOTHING_NEW,
  NOTHING_NEW,
  { stopped: "Not open yet" },
];

// one switch for each thing to do. Others that sound alike are left out: an
// "emergency mode" lets the code be replaced at once and stops nothing
const SWITCHES = new Map([
  ["iskilledswap", "swaps"],
  ["iskilleddeposit", "deposits"],
  ["iskilledclaim", "rewards"],
  ["claimkilled", "rewards"],
  ["iskilledmint", "minting"],
  ["iskilledredeem", "redeeming"],
]);

const PAUSED: ContractState = { stopped: "Paused" };

const wordOf = (value: ScDisplay | undefined, type: string) =>
  value?.kind === "text" && value.type === type ? value.text : undefined;

function lendingState(stored: Map<string, ScDisplay>) {
  const config = stored.get("config");
  const status =
    config?.kind === "map"
      ? config.entries.find(({ key }) => keyWord(key) === "status")?.value
      : undefined;
  const number = wordOf(status, "u32");
  const state =
    number === undefined ? undefined : LENDING_STATES[Number(number)];
  if (number === undefined || state === undefined) {
    return undefined;
  }
  const admin = stored.get("admin");
  const runner = admin?.kind === "address" ? admin.address : undefined;
  return { ...state, pool: { status: number, runner } };
}

const either = new Intl.ListFormat("en-US", { type: "disjunction" });

/**
 * Whether a contract is stopped, by what it keeps next to itself. Undefined
 * when it does not say so in a way that is known for sure, which is not the
 * same as working.
 */
export function stateOf({
  executable,
  storage,
}: InstanceEntry): ContractState | undefined {
  if (executable.kind === "stellarAsset") {
    return undefined;
  }
  const stored = new Map(
    storage.flatMap(({ key, value }) => {
      const word = keyWord(key);
      return word === undefined ? [] : [[word, value] as const];
    }),
  );
  if (executable.kind === "wasm" && LENDING_CODE.has(executable.wasmHash)) {
    return lendingState(stored);
  }
  const whole = wordOf(stored.get("paused"), "bool");
  if (whole === "true") {
    return PAUSED;
  }
  const switches = [...SWITCHES].flatMap(([key, what]) => {
    const isOff = wordOf(stored.get(key), "bool");
    return isOff === undefined ? [] : [{ what, isOff: isOff === "true" }];
  });
  const off = switches.filter(({ isOff }) => isOff).map(({ what }) => what);
  if (off.length > 0) {
    return { stopped: `No ${either.format(new Set(off))}` };
  }
  return whole === undefined && switches.length === 0 ? undefined : {};
}

const QUESTIONS = ["paused", "is_paused"];

/** The question about it that the code of a contract can answer, if any. */
export const questionIn = (
  code: ContractInterfaceInfo | undefined,
): string | undefined =>
  code?.functions.find(
    ({ name, inputs, outputs }) =>
      QUESTIONS.includes(name) &&
      inputs.length === 0 &&
      outputs.join() === "bool",
  )?.name;

/** What the answer to that question means. */
export const stateFrom = (answer: boolean): ContractState =>
  answer ? PAUSED : {};
