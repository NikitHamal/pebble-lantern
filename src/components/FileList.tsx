import { useEffect, useRef } from "react";
import { Plus, X } from "lucide-react";
import { Button, IconButton } from "./ui";

export interface FileListItem {
  id: string;
  name: string;
  /** Only set when there is something to act on or wait for. */
  status?: string;
  failed?: boolean;
}

interface FileListProps {
  files: readonly FileListItem[];
  activeId: string | null;
  onOpen: () => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
}

/** A row above the workspace on small screens, a rail beside it on wide ones. */
export function FileList({ files, activeId, onOpen, onSelect, onRemove }: FileListProps) {
  const activeRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  return (
    <nav
      aria-label="Files"
      className="no-print area-files flex min-h-0 min-w-0 items-center gap-2 border-b border-rule p-1.5 xl:flex-col xl:items-stretch xl:border-r xl:border-b-0 xl:p-2"
    >
      <Button onClick={onOpen}>
        <Plus className="size-4" />
        Open files
      </Button>
      <ul className="flex min-h-0 min-w-0 flex-1 gap-1 overflow-auto xl:flex-col">
        {files.map((file) => {
          const active = file.id === activeId;
          return (
            <li
              key={file.id}
              ref={active ? activeRef : undefined}
              className={`flex shrink-0 items-center rounded ${active ? "bg-desk" : "hover:bg-tint"}`}
            >
              <button
                type="button"
                aria-current={active ? "true" : undefined}
                title={file.name}
                onClick={() => onSelect(file.id)}
                className="flex min-h-9 min-w-0 flex-1 items-baseline gap-2 rounded py-1.5 pl-2.5 text-left xl:block"
              >
                <span className={`block max-w-40 truncate xl:max-w-none ${active ? "font-semibold" : ""}`}>
                  {file.name}
                </span>
                {file.status && (
                  <span
                    className={`block text-sm whitespace-nowrap ${file.failed ? "text-danger" : "text-muted"}`}
                  >
                    {file.status}
                  </span>
                )}
              </button>
              <IconButton label={`Close ${file.name}`} onClick={() => onRemove(file.id)}>
                <X className="size-4" />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
