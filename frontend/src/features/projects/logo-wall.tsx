import { memo, useEffect, useRef, useState } from "react";
import { ProjectPicture } from "@/components/project-picture";
import type { Project } from "@/lib/labels";
import { firstTurn, nextTurn, shuffled } from "@/lib/turns";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

const COLUMNS = 7;
const ROWS = 4;
const LOGO_SIZE = 44;
const PACE_MS = 1600;

/** One place, where the next logo rolls in and shines for a while. */
const Place = memo(function Place({
  project,
  before,
}: {
  project: Project;
  before?: Project;
}) {
  return (
    <span
      className="relative overflow-hidden rounded-[22%]"
      style={{ width: LOGO_SIZE, height: LOGO_SIZE }}
    >
      {before === undefined ? null : (
        <span key={before.id} className="logo-out absolute inset-0">
          <ProjectPicture project={before} size={LOGO_SIZE} />
        </span>
      )}
      <span
        key={project.id}
        className={cn("absolute inset-0 opacity-20", before && "logo-in")}
      >
        <ProjectPicture project={project} size={LOGO_SIZE} />
      </span>
    </span>
  );
});

/** Whether somebody can see it, and is not busy with the search field. */
function isWatched(wall: Element): boolean {
  return (
    !document.hidden &&
    wall.getBoundingClientRect().bottom > 0 &&
    !(document.activeElement instanceof HTMLInputElement)
  );
}

/**
 * The logos of the projects behind the title, in another order on every
 * visit. They take turns, so that sooner or later each of them shines.
 */
export function LogoWall({ projects }: { projects: Project[] }) {
  const wall = useRef<HTMLSpanElement>(null);
  const isStill = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [turns, setTurns] = useState(() =>
    firstTurn(
      shuffled(
        projects.filter(({ logo, isGone }) => logo !== undefined && !isGone),
      ),
      COLUMNS * ROWS,
    ),
  );
  // one after the other, so that no logo goes before it was seen
  const [places] = useState(() => shuffled([...turns.shown.keys()]));

  useEffect(() => {
    if (isStill) {
      return;
    }
    let turn = 0;
    const timer = window.setInterval(() => {
      const { children } = wall.current!;
      if (!isWatched(wall.current!)) {
        return;
      }
      const seen = places.filter(
        (place) => children[place].getClientRects().length > 0,
      );
      const place = seen[turn % seen.length];
      turn += 1;
      setTurns((now) => nextTurn(now, place));
    }, PACE_MS);
    return () => window.clearInterval(timer);
  }, [isStill, places]);

  const next = turns.waiting.at(0)?.logo;
  useEffect(() => {
    if (next !== undefined && !isStill) {
      // is there by the time it rolls in
      new Image().src = next;
    }
  }, [next, isStill]);

  return (
    <span
      ref={wall}
      // on a small screen it ends above the tabs, which run below it there
      className="grid w-max gap-2 max-lg:[&>:nth-child(n+15)]:hidden"
      style={{ gridTemplateColumns: `repeat(${COLUMNS}, auto)` }}
    >
      {turns.shown.map((project, place) => (
        <Place key={place} project={project} before={turns.before[place]} />
      ))}
    </span>
  );
}
