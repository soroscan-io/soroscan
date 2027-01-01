/** How long a shape takes to answer a touch, and to draw itself once. */
export const ANSWER_MS = 220;
export const DRAW_MS = 480;

/** The same way to slow down as --ease-smooth-out in the styles. */
export const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** Whether the reader asked their system for less movement. */
export function isStill(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export const between = (from: number, to: number, share: number): number =>
  from + (to - from) * share;

/**
 * Takes something from 0 to 1, frame by frame. What it returns stops it where
 * it is. Without movement it is at its end at once.
 */
export function play(ms: number, step: (share: number) => void): () => void {
  if (isStill()) {
    step(1);
    return () => {};
  }
  let frame = 0;
  let start: number | undefined;
  function next(now: number) {
    start ??= now;
    const left = Math.max(0, 1 - (now - start) / ms);
    step(1 - left ** 3);
    if (left > 0) {
      frame = requestAnimationFrame(next);
    }
  }
  step(0);
  frame = requestAnimationFrame(next);
  return () => cancelAnimationFrame(frame);
}
