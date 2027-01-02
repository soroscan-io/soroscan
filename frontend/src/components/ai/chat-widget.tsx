import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react";
import { useLocation } from "react-router";
import { AiAnalysisView } from "@/components/ai/analysis";
import { AiEntityName } from "@/components/ai/entity-name";
import {
  CloseGlyph,
  EyeGlyph,
  EyeOffGlyph,
  SendGlyph,
  UserGlyph,
} from "@/components/ai/icons";
import { AiRichText } from "@/components/ai/rich-text";
import { LogoMark } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { AiPage, AiRef } from "@/lib/ai/client";
import type { AskAi } from "@/lib/ai/assistant";
import { kindLabel, routeEntityFromPath } from "@/lib/ai/entity";
import { readPageText } from "@/lib/ai/page-text";
import { GENERAL_QUESTIONS } from "@/lib/ai/questions";
import { useAiChat } from "@/lib/ai/use-ai-chat";
import { ACTIVE_NETWORK, NETWORKS } from "@/lib/network";
import { explain, hasPhrase, hasSecret } from "@/lib/search-problem";
import { cn } from "@/lib/utils";

function keyOf(entity: AiRef | null | undefined): string {
  return entity ? `${entity.kind}:${entity.id}` : "";
}

export function AiChatWidget({
  ref,
  offered,
}: {
  /** asks about the open page, from outside of the chat */
  ref: Ref<AskAi>;
  /** the questions that the open page offers */
  offered: string[];
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [removed, setRemoved] = useState<"secret" | "phrase">();
  const [isChecking, setChecking] = useState(false);
  const [mutedRoute, setMutedRoute] = useState<string | null>(null);
  const chat = useAiChat();
  const isBusy = chat.pending || isChecking;
  const location = useLocation();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const routeCtx = routeEntityFromPath(location.pathname);
  const routeKey = keyOf(routeCtx);
  // the page's context is on by default; the eye mutes it for this one route,
  // and moving to another page starts fresh with it on
  const useRouteContext = routeKey !== "" && mutedRoute !== routeKey;
  // what the header bar and suggestions describe: the current page, or nothing
  // when its eye is off. never an earlier page, so the bar can't go stale
  const subject = useRouteContext ? routeCtx : null;
  const lastTurn = chat.turns.at(-1);
  // the conversation goes on across pages, so a new page offers its questions
  const hasMoved =
    lastTurn !== undefined &&
    subject !== null &&
    keyOf(lastTurn.page?.entity) !== routeKey;

  useImperativeHandle(ref, () => (question) => {
    setOpen(true);
    setMutedRoute(null);
    void send(question, true);
  });

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    } else if (wasOpen.current && document.activeElement === document.body) {
      openerRef.current?.focus(); // it was inside of what is gone now
    }
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    function handleEscape(event: KeyboardEvent) {
      // whatever lies above the chat closes first
      if (event.key === "Escape" && !event.defaultPrevented) {
        close();
      }
    }
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [open]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [chat.turns]);

  function close() {
    setOpen(false);
    setRemoved(undefined);
  }

  function readOpenPage(): AiPage {
    const main = document.querySelector("main");
    return {
      entity: routeCtx,
      tab: new URLSearchParams(location.search).get("tab") ?? undefined,
      text: main ? readPageText(main) : "",
    };
  }

  function write(text: string) {
    // off the screen at once, long before anybody could send it
    const isSecret = hasSecret(text);
    setDraft(isSecret ? "" : text);
    setRemoved(isSecret ? "secret" : undefined);
  }

  async function send(
    question: string,
    isAboutPage = routeCtx === null || useRouteContext,
  ) {
    const trimmed = question.trim();
    if (!trimmed || isBusy) {
      return;
    }
    const page = isAboutPage ? readOpenPage() : null;
    setChecking(true);
    const isPhrase = await hasPhrase(trimmed);
    setChecking(false);
    setDraft("");
    setRemoved(isPhrase ? "phrase" : undefined);
    if (!isPhrase) {
      chat.ask(trimmed, page, ACTIVE_NETWORK);
    }
  }

  function startOver() {
    chat.clear();
    setRemoved(undefined);
    inputRef.current?.focus();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  function handleComposerKey(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send(draft);
    }
  }

  if (!open) {
    return (
      <button
        ref={openerRef}
        type="button"
        aria-label="Ask Soroscan AI"
        onClick={() => setOpen(true)}
        className="ai-orb-btn fixed right-4 bottom-4 z-50 size-14 rounded-full transition-transform duration-200 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span className="ai-orb" aria-hidden="true">
          <span className="ai-orb-face">
            <LogoMark
              size={30}
              className="text-foreground"
              starClassName="ai-orb-star"
            />
          </span>
          <span className="ai-orb-ring" />
        </span>
      </button>
    );
  }

  const warning = removed && explain({ kind: removed });
  return (
    <div
      role="dialog"
      aria-label="Soroscan AI"
      className="fixed right-4 bottom-4 z-50 flex h-[32rem] max-h-[calc(100svh-2rem)] w-[calc(100vw-2rem)] max-w-sm flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4 motion-safe:duration-200"
    >
      <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <LogoMark size={18} className="text-foreground" />
        <span className="mr-auto text-sm font-semibold">Soroscan AI</span>
        {chat.turns.length > 0 ? (
          <button
            type="button"
            onClick={startOver}
            className="h-7 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            New chat
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Close"
          onClick={close}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <CloseGlyph className="size-4" />
        </button>
      </div>

      {routeCtx ? (
        <ContextBar
          subject={routeCtx}
          active={useRouteContext}
          onToggle={() => setMutedRoute(useRouteContext ? routeKey : null)}
        />
      ) : null}

      <div
        ref={scrollRef}
        className="flex-1 space-y-4 overflow-y-auto px-4 py-3"
      >
        {chat.turns.length === 0 ? (
          <EmptyState
            context={subject}
            questions={
              offered.length > 0 && (routeCtx === null || useRouteContext)
                ? offered
                : GENERAL_QUESTIONS
            }
            onPick={(question) => void send(question)}
          />
        ) : (
          chat.turns.map((turn) => (
            <div key={turn.id} className="space-y-3">
              <div className="flex justify-end gap-2">
                <AiRichText
                  text={turn.question}
                  className="max-w-[78%] rounded-2xl rounded-br-md bg-muted px-3.5 py-2 text-sm"
                />
                <UserAvatar />
              </div>
              <div className="flex gap-2">
                <SoroscanAvatar />
                <div className="min-w-0 flex-1 pt-1">
                  {turn.status === "pending" ? <PendingRow /> : null}
                  {turn.status === "error" ? (
                    <ErrorRow
                      message={turn.error}
                      onRetry={() => chat.retry(turn.id)}
                    />
                  ) : null}
                  {turn.status === "done" && turn.analysis ? (
                    <AiAnalysisView analysis={turn.analysis} />
                  ) : null}
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleSubmit} className="border-t border-border p-3">
        {hasMoved && offered.length > 0 ? (
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {offered.map((question) => (
              <button
                key={question}
                type="button"
                onClick={() => void send(question)}
                className="rounded-full border border-border px-2.5 py-1 text-xs transition-colors hover:border-primary/50 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {question}
              </button>
            ))}
          </div>
        ) : null}
        {warning ? (
          <p role="alert" className="pb-2.5 text-pretty">
            <span className="font-medium">{warning.title}.</span> {warning.text}
          </p>
        ) : null}
        <div className="flex items-end gap-2">
          <Textarea
            ref={inputRef}
            value={draft}
            readOnly={isChecking}
            onChange={(event) => write(event.target.value)}
            onKeyDown={handleComposerKey}
            rows={1}
            aria-label="Ask a question"
            placeholder={
              subject
                ? `Ask about this ${kindLabel(subject.kind).toLowerCase()}, or anything...`
                : "Ask about a transaction, account, contract, or Stellar..."
            }
            className="max-h-28 min-h-9 flex-1 resize-none rounded-xl focus-visible:ring-2 focus-visible:ring-ring/35"
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            className="size-9 shrink-0 rounded-full"
            disabled={draft.trim() === "" || isBusy}
          >
            <SendGlyph className="size-[18px]" />
          </Button>
        </div>
      </form>
    </div>
  );
}

function ContextBar({
  subject,
  active,
  onToggle,
}: {
  subject: AiRef;
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs">
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={active}
        title={
          active
            ? "Answering about this page. Click to ignore it."
            : "Ignoring this page. Click to use it as context."
        }
        aria-label={
          active ? "Using this page as context" : "Ignoring this page"
        }
        className="-ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-muted"
      >
        {active ? (
          <EyeGlyph className="size-4 dark:text-chart" />
        ) : (
          <EyeOffGlyph className="size-4 text-muted-foreground" />
        )}
      </button>
      <span className={cn(!active && "opacity-45")}>
        <AiEntityName entity={subject} />
      </span>
      <span className="ml-auto text-muted-foreground">
        {NETWORKS[ACTIVE_NETWORK].label}
      </span>
    </div>
  );
}

function EmptyState({
  context,
  questions,
  onPick,
}: {
  context: AiRef | null;
  questions: string[];
  onPick: (question: string) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {context
          ? `Ask about this ${kindLabel(context.kind).toLowerCase()}, or anything on Stellar. Try:`
          : "Ask me anything about Stellar or Soroban, or mention an id. Try:"}
      </p>
      <div className="flex flex-col gap-2">
        {questions.map((question) => (
          <button
            key={question}
            type="button"
            onClick={() => onPick(question)}
            className="rounded-md border border-border px-3 py-2 text-left text-sm transition-colors hover:border-primary/50 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {question}
          </button>
        ))}
      </div>
    </div>
  );
}

function SoroscanAvatar() {
  return (
    <span
      role="img"
      aria-label="Soroscan AI"
      className="flex size-7 shrink-0 items-center justify-center self-start rounded-full border border-border bg-muted"
    >
      <LogoMark size={16} className="text-foreground" />
    </span>
  );
}

function UserAvatar() {
  return (
    <span
      role="img"
      aria-label="You"
      className="flex size-7 shrink-0 items-center justify-center self-start rounded-full border border-border bg-muted text-muted-foreground"
    >
      <UserGlyph className="size-4" />
    </span>
  );
}

// most answers are there by then; the ones that take longer are looked up
// step by step
const LONG_WAIT_MS = 6000;

function PendingRow() {
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsLong(true), LONG_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="flex items-center gap-2.5 py-1.5" aria-live="polite">
      <span
        role="img"
        aria-label="Thinking"
        className="flex items-center gap-1.5"
      >
        <span className="ai-typing-dot" />
        <span className="ai-typing-dot" />
        <span className="ai-typing-dot" />
      </span>
      {isLong ? (
        <span className="text-sm text-muted-foreground">
          Still digging, hold on a moment
        </span>
      ) : null}
    </div>
  );
}

function ErrorRow({
  message,
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {message ?? "Something went wrong. Try again."}
      </p>
      <Button variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
