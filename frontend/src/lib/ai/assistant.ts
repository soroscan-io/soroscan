import { createContext } from "react";

export type AskAi = (question: string) => void;

/** How a page reaches the chat that lies above it. */
export const Assistant = createContext<{
  /** opens the chat and asks it about the open page */
  ask: AskAi;
  /** the chat offers the same questions as the page */
  offer: (questions: string[]) => void;
}>({ ask: () => {}, offer: () => {} });
