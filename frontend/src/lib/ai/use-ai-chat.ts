import { useCallback, useRef, useState } from "react";
import {
  AiError,
  askAi,
  type AiAnalysis,
  type AiHistoryTurn,
  type AiPage,
} from "@/lib/ai/client";
import type { NetworkId } from "@/lib/network";

export interface AiTurn {
  id: number;
  question: string;
  page: AiPage | null;
  network: NetworkId;
  status: "pending" | "done" | "error";
  analysis?: AiAnalysis;
  error?: string;
}

export interface AiChat {
  turns: AiTurn[];
  pending: boolean;
  ask: (question: string, page: AiPage | null, network: NetworkId) => void;
  retry: (turnId: number) => void;
  clear: () => void;
}

const HISTORY_LIMIT = 5;
const ANSWER_LIMIT = 600;

function historyFrom(turns: AiTurn[], beforeId?: number): AiHistoryTurn[] {
  return turns
    .filter(
      (turn) =>
        turn.status === "done" &&
        turn.analysis !== undefined &&
        (beforeId === undefined || turn.id < beforeId),
    )
    .slice(-HISTORY_LIMIT)
    .map((turn) => ({
      question: turn.question,
      answer: turn.analysis!.summary.slice(0, ANSWER_LIMIT),
      about: turn.analysis!.about,
      page: turn.page?.entity ?? undefined,
    }));
}

function messageFor(error: unknown): string {
  return error instanceof AiError
    ? error.message
    : "Something went wrong while analyzing.";
}

export function useAiChat(): AiChat {
  const [turns, setTurns] = useState<AiTurn[]>([]);
  const nextId = useRef(1);

  const run = useCallback(
    async (
      turnId: number,
      question: string,
      page: AiPage | null,
      network: NetworkId,
      history: AiHistoryTurn[],
    ) => {
      try {
        const analysis = await askAi(question, network, page, history);
        setTurns((current) =>
          current.map((turn) =>
            turn.id === turnId ? { ...turn, status: "done", analysis } : turn,
          ),
        );
      } catch (error) {
        setTurns((current) =>
          current.map((turn) =>
            turn.id === turnId
              ? { ...turn, status: "error", error: messageFor(error) }
              : turn,
          ),
        );
      }
    },
    [],
  );

  const ask = useCallback(
    (question: string, page: AiPage | null, network: NetworkId) => {
      const history = historyFrom(turns);
      const id = nextId.current++;
      setTurns((current) => [
        ...current,
        { id, question, page, network, status: "pending" },
      ]);
      void run(id, question, page, network, history);
    },
    [turns, run],
  );

  const retry = useCallback(
    (turnId: number) => {
      const turn = turns.find((item) => item.id === turnId);
      if (!turn) {
        return;
      }
      const history = historyFrom(turns, turnId);
      setTurns((current) =>
        current.map((item) =>
          item.id === turnId
            ? { ...item, status: "pending", error: undefined }
            : item,
        ),
      );
      void run(turn.id, turn.question, turn.page, turn.network, history);
    },
    [turns, run],
  );

  const clear = useCallback(() => setTurns([]), []);

  const pending = turns.some((turn) => turn.status === "pending");

  return { turns, pending, ask, retry, clear };
}
