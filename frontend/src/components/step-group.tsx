import type { ReactNode } from "react";
import { Tree, TreeElbow, TreeRow } from "@/components/tree-lines";

/**
 * A group of steps, connected the same way the call tree is: an elbow line
 * from one to the next. Each group starts its own chain rather than
 * continuing whatever came before it, so the label is what says "new
 * section", not the line -- a step is never implied to branch from
 * something above it that it has no real relationship to.
 */
export function StepGroup({
  label,
  children,
}: {
  /** left out where something else already names the group */
  label?: string;
  children: ReactNode[];
}) {
  if (children.length === 0) {
    return null;
  }
  return (
    <>
      {label === undefined ? null : (
        <p className="pb-2 pt-3 font-medium text-foreground/80">{label}</p>
      )}
      <Tree>
        {children.map((child, index) => (
          <TreeRow key={index}>
            <TreeElbow last={index === children.length - 1} />
            {child}
          </TreeRow>
        ))}
      </Tree>
    </>
  );
}
