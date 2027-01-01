import { createContext } from "react";
import type { OwnNames } from "@/lib/own-names";

/** What contracts that are not on the list call themselves. */
export const OwnNamesContext = createContext<OwnNames>(new Map());

/** The tokens that swap pools hold, as the best way to tell them apart. */
export const PairsContext = createContext<ReadonlyMap<string, string>>(
  new Map(),
);
