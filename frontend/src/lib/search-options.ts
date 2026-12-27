import type { AssetRef } from "@/lib/horizon/client";
import { findNames, findProjects, type Labels } from "@/lib/labels";
import { classifySearch, isExact, type Destination } from "@/lib/search";
import type { Problem } from "@/lib/search-problem";

export interface SearchOptions {
  /** where the text can lead, the most likely place first */
  options: Destination[];
  /** why it leads nowhere */
  problem?: Problem;
}

/**
 * All that a typed text can mean. A word can be somebody's name as well as
 * the name of a token, and of a token there can be hundreds with one name, so
 * the well known one goes first. A project goes before its own addresses,
 * because its page leads to all of them.
 */
export function optionsFor(
  text: string,
  labels: Labels,
  wellKnown: AssetRef[],
): SearchOptions {
  const target = classifySearch(text);
  if (target.type !== "unknown" && isExact(target)) {
    return { options: [target] };
  }
  const named = [
    ...findProjects(labels, text).map(({ id }): Destination => ({
      type: "project",
      value: id,
    })),
    ...findNames(labels, text).map(({ address }): Destination => ({
      type: address.startsWith("C") ? "contract" : "account",
      value: address,
    })),
  ];
  if (target.type === "unknown") {
    return named.length > 0
      ? { options: named }
      : { options: [], problem: target.problem };
  }
  // capitals matter in the name of a token, and nearly all have only those
  const upper = target.value.toUpperCase();
  const isPlain = target.value === target.value.toLowerCase();
  const known = wellKnown.find(
    ({ code, issuer }) => code.toUpperCase() === upper && issuer !== undefined,
  );
  return {
    options: [
      ...(known === undefined
        ? []
        : [{ type: "asset", value: `${known.code}-${known.issuer}` } as const]),
      ...named,
      {
        type: "asset",
        value: isPlain ? (known?.code ?? upper) : target.value,
      },
    ],
  };
}
