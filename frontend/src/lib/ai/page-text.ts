const MAX_CHARS = 6000;

const TX_LINK = /\/tx\/([0-9a-f]{64})$/;
const ASSET_LINK = /\/asset\/([A-Za-z0-9]{1,12}-G[A-Z2-7]{55})$/;

// what is on the page depends on it, and it is only told by its color
function isOpenTab(node: HTMLElement): boolean {
  return (
    node.getAttribute("role") === "tab" &&
    node.getAttribute("aria-selected") === "true"
  );
}

/**
 * What a page shows, as plain text. The page shortens ids to fit, so they are
 * written out in full here: a question about them needs the whole id.
 */
export function readPageText(root: Element): string {
  const knownAssets = new Set<string>();

  function linkTarget(node: HTMLElement): string {
    const path = node.getAttribute("href")?.split("?")[0] ?? "";
    const hash = TX_LINK.exec(path)?.[1];
    if (hash !== undefined) {
      return ` (transaction ${hash}) `;
    }
    const asset = ASSET_LINK.exec(path)?.[1];
    if (asset === undefined || knownAssets.has(asset)) {
      return "";
    }
    knownAssets.add(asset);
    return ` (asset ${asset}) `;
  }

  function textOf(node: Node): string {
    if (node instanceof Text) {
      return node.data.replace(/\s+/g, " ");
    }
    if (
      !(node instanceof HTMLElement) ||
      node.getAttribute("aria-hidden") === "true" ||
      node.dataset.slot === "questions"
    ) {
      return "";
    }
    const { address, known = "" } = node.dataset;
    if (address !== undefined) {
      return ` ${known} ${address} `;
    }
    const { display } = getComputedStyle(node);
    if (display === "none") {
      return "";
    }
    // the space between flex and grid items is drawn, not written
    const gap = /flex|grid/.test(display) ? " " : "";
    const text =
      Array.from(node.childNodes, textOf).join(gap) +
      linkTarget(node) +
      (isOpenTab(node) ? " (open)" : "");
    if (display === "table-cell") {
      return `${text} | `;
    }
    return /^(inline|contents)/.test(display) ? text : `\n${text}\n`;
  }

  return textOf(root)
    .replace(/ +/g, " ")
    .replace(/ ?\n[\s|]*/g, "\n")
    .trim()
    .slice(0, MAX_CHARS);
}
