import { useRef, useState } from "react";
import { useOutsidePress } from "../hooks/useOutsidePress.js";

/**
 * A compact reasoning-effort dropdown for the New Session form: the current
 * level as a button, and a menu of `options` to choose from.
 */
export function ReasoningEffortPicker({
  options,
  value,
  title,
  onChange,
}: {
  options: Array<{ value: string; label: string }>;
  value: string;
  /** Hover text of the button. */
  title: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsidePress([ref], () => setOpen(false), open);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-2 py-1 text-xs rounded-md transition-colors cursor-pointer text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
        title={title}
      >
        <span>{options.find((x) => x.value === value)?.label || "Default"}</span>
        <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 opacity-50">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 w-40 bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-10 py-1 overflow-hidden">
          {options.map((effort) => (
            <button
              key={effort.value || "default"}
              onClick={() => {
                onChange(effort.value);
                setOpen(false);
              }}
              className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer ${
                effort.value === value ? "text-cc-primary font-medium" : "text-cc-fg"
              }`}
            >
              {effort.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
