import type { OutputTab } from "../lib/translationGate";
import { DOC_META, type DocType } from "../lib/docMeta";

export type WorkspaceView = "scan" | "fields" | "tables" | "certificate" | "text";

const DOC_TYPES = Object.keys(DOC_META) as DocType[];

/** Markdown and JSON are formats inside the Text view, not views of their own. */
export function viewForTab(tab: OutputTab): WorkspaceView {
  return tab === "markdown" || tab === "json" ? "text" : tab;
}

interface OutputTabsProps {
  view: WorkspaceView;
  showScan: boolean;
  tableCount: number;
  docType: DocType;
  onViewChange: (view: WorkspaceView) => void;
  onDocTypeChange: (docType: DocType) => void;
}

export function OutputTabs({
  view,
  showScan,
  tableCount,
  docType,
  onViewChange,
  onDocTypeChange,
}: OutputTabsProps) {
  const tabs: Array<[WorkspaceView, string]> = [
    ...(showScan ? ([["scan", "Scan"]] as Array<[WorkspaceView, string]>) : []),
    ["fields", "Fields"],
    ["tables", tableCount ? `Tables ${tableCount}` : "Tables"],
    ["certificate", "Document"],
    ["text", "Text"],
  ];

  // Phones have no room for a control that does nothing in the open view.
  const typeApplies = view === "fields" || view === "certificate";

  return (
    <div className="no-print area-tabs flex min-h-13 min-w-0 flex-wrap items-end justify-between gap-x-3 border-b border-rule px-2 lg:border-l">
      <div role="tablist" aria-label="Views" className="flex">
        {tabs.map(([id, label], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={view === id}
            aria-controls={id === "scan" ? "scan-pane" : "output-pane"}
            tabIndex={view === id ? 0 : -1}
            onClick={() => onViewChange(id)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const next = tabs[(index + step + tabs.length) % tabs.length][0];
              onViewChange(next);
              document.getElementById(`tab-${next}`)?.focus();
            }}
            className={`-mb-px h-12 border-b-2 px-2.5 font-medium whitespace-nowrap sm:px-3 ${
              view === id ? "border-ink" : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <select
        aria-label="Document type"
        value={docType}
        onChange={(e) => onDocTypeChange(e.target.value as DocType)}
        className={`control-input my-2 w-auto ${typeApplies ? "" : "max-lg:hidden"}`}
      >
        {DOC_TYPES.map((type) => (
          <option key={type} value={type}>
            {DOC_META[type].short}
          </option>
        ))}
      </select>
    </div>
  );
}
