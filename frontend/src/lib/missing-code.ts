let failures = 0;

/** Counts how often a part of the code did not load. */
export function watchForMissingCode() {
  window.addEventListener("vite:preloadError", () => {
    failures += 1;
  });
}

/**
 * Asks again for what failed. Some browsers remember for as long as the page
 * is open that a part of the code did not load, and never ask for it again,
 * so then only a new page helps. It has to be there, or this one is lost too.
 */
export async function tryAgain(query: { refetch: () => unknown }) {
  const before = failures;
  await query.refetch();
  if (failures === before) {
    return;
  }
  const isUp = await fetch("/", { method: "HEAD", cache: "no-store" }).then(
    ({ ok }) => ok,
    () => false,
  );
  if (isUp) {
    window.location.reload();
  }
}
