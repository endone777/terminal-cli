import { activeTabOf, useTabs } from "@/stores/tabs";

import { PaneTree } from "./PaneTree";

/** Renders the active tab's pane tree. Inactive tabs keep their terminals alive in the registry. */
export function Workspace() {
  const tab = useTabs(activeTabOf);
  if (!tab) return null;
  return (
    <div className="absolute inset-0 bg-term">
      <PaneTree key={tab.id} tabId={tab.id} node={tab.root} multi={tab.root.kind === "split"} />
    </div>
  );
}
