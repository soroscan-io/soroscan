import { adminOf, keyWord, type InstanceEntry } from "@/lib/contract";
import type { ScDisplay } from "@/lib/scval";

/** Who a contract keeps as the one in charge, and its own word for that. */
export interface InCharge {
  role: string;
  address: string;
}

// what authors call it in their code, the one with the most power first
const ROLES = [
  { role: "Admin", words: ["admin"] },
  { role: "Owner", words: ["owner", "interfaces_owner"] },
  { role: "Manager", words: ["manager"] },
];

function addressIn(value: ScDisplay): string | undefined {
  if (value.kind === "vec" && value.items.length === 1) {
    return addressIn(value.items[0]);
  }
  return value.kind === "address" ? value.address : undefined;
}

/**
 * The address that a contract keeps as its admin right next to itself. What
 * that address may do is up to the code, and it can keep one elsewhere too.
 */
export function inChargeOf(instance: InstanceEntry): InCharge | undefined {
  if (instance.executable.kind === "stellarAsset") {
    const address = adminOf(instance);
    return address === undefined ? undefined : { role: "Admin", address };
  }
  for (const { role, words } of ROLES) {
    const address = instance.storage
      .filter(({ key }) => words.includes(keyWord(key) ?? ""))
      .map(({ value }) => addressIn(value))
      .find((kept) => kept !== undefined);
    if (address !== undefined) {
      return { role, address };
    }
  }
  return undefined;
}
