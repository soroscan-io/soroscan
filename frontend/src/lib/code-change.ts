import { importsOf } from "@/lib/wasm";

// a contract has no other way to replace its code than to call one of these:
// the first takes the hash of the new code, the second names another contract
// that decides which code it is
const REPLACES_CODE = ["l.6", "l.j"];

/** Whether a contract with this code can replace it; missing if nobody can tell. */
export function canReplaceCode(wasm: Uint8Array): boolean | undefined {
  try {
    return importsOf(wasm).some((name) => REPLACES_CODE.includes(name));
  } catch {
    return undefined;
  }
}
