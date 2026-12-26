import { createContext, use } from "react";
import type { Item } from "@/features/account/flow/items";
import type { Branch } from "@/features/account/flow/use-branches";
import type { Flow } from "@/features/account/flow/use-flow";
import type { MapLayout } from "@/lib/flow/layout";

/** What every card needs, however deep in the trail it sits. */
export interface FlowScene {
  flow: Flow;
  itemsOf: (branch: Branch) => Item[];
  /** where the cards sit; undefined where they stack as a list instead */
  layout?: MapLayout;
}

export const FlowSceneContext = createContext<FlowScene | undefined>(undefined);

export function useFlowScene(): FlowScene {
  return use(FlowSceneContext)!;
}
