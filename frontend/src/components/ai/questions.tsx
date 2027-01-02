import { use, useEffect } from "react";
import { LogoMark } from "@/components/logo";
import { Assistant } from "@/lib/ai/assistant";

/** Questions about the open page that the chat answers with one click. */
export function Questions({ questions }: { questions: string[] }) {
  const { ask, offer } = use(Assistant);
  const key = questions.join("\n");
  useEffect(() => {
    offer(key === "" ? [] : key.split("\n"));
    return () => offer([]);
  }, [key, offer]);
  return (
    <div
      role="group"
      aria-label="Ask Soroscan AI about this page"
      data-slot="questions"
      className="flex gap-x-4 print:hidden"
    >
      {questions.length === 0 ? null : (
        <span className="flex h-[1lh] shrink-0 items-center gap-1.5 text-muted-foreground">
          <LogoMark size={16} className="text-foreground" />
          Ask AI
        </span>
      )}
      {/* on a phone each question takes a line, also while they are unknown */}
      <div className="flex min-h-[1lh] min-w-0 flex-wrap gap-x-5 gap-y-2 max-sm:min-h-[calc(2lh+0.5rem)] max-sm:flex-col">
        {questions.map((question) => (
          <button
            key={question}
            type="button"
            onClick={() => ask(question)}
            className="touchable self-start rounded-sm text-left text-link transition-colors hover:text-link-hover"
          >
            {question}
          </button>
        ))}
      </div>
    </div>
  );
}
