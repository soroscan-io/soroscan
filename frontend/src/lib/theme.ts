export type Theme = "light" | "dark";

const PREFERS_DARK = "(prefers-color-scheme: dark)";

/** The theme the document is rendered in right now. */
export function activeTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function deviceTheme(): Theme {
  return matchMedia(PREFERS_DARK).matches ? "dark" : "light";
}

/** Colors the page, and the browser's own bar around it to match. */
function paint(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  const bar = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (bar !== null) {
    bar.content = bar.dataset[theme] ?? "";
  }
}

/**
 * Applies an explicit choice. One that differs from the device is
 * remembered, and the pre-paint script in index.html reads it on the next
 * visit; going back to what the device uses means following it again.
 */
export function applyTheme(theme: Theme) {
  paint(theme);
  try {
    if (theme === deviceTheme()) {
      localStorage.removeItem("theme");
    } else {
      localStorage.setItem("theme", theme);
    }
  } catch {
    // storage can be blocked; the choice still applies to this page
  }
}

function hasChoice(): boolean {
  try {
    return localStorage.getItem("theme") !== null;
  } catch {
    return false;
  }
}

/**
 * Goes along when the device turns dark or light, as many do at night,
 * unless the reader chose a theme. Returns how to stop.
 */
export function followDevice(onChange: (theme: Theme) => void): () => void {
  const device = matchMedia(PREFERS_DARK);
  function update() {
    if (!hasChoice()) {
      paint(deviceTheme());
      onChange(deviceTheme());
    }
  }
  device.addEventListener("change", update);
  return () => device.removeEventListener("change", update);
}
