/* Shared controls. Every screen uses these, so sizes, states and focus behaviour stay the same. */
import React, { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";

type ButtonVariant = "primary" | "secondary" | "quiet";

const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded font-medium whitespace-nowrap disabled:opacity-45";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-action text-white enabled:hover:bg-action-strong",
  secondary: "border border-field bg-paper enabled:hover:bg-tint",
  quiet: "enabled:hover:bg-tint",
};

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

export function Button({ variant = "secondary", className = "", ...props }: ButtonProps) {
  return (
    <button
      type="button"
      className={`${BUTTON_BASE} h-9 px-3 ${BUTTON_VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible name, also shown as the tooltip. */
  label: string;
}

export function IconButton({ label, className = "", ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`${BUTTON_BASE} size-9 ${BUTTON_VARIANTS.quiet} ${className}`}
      {...props}
    />
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  options: ReadonlyArray<readonly [value: T, label: string]>;
  value: T;
  onChange: (value: T) => void;
}

export function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded border border-field">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={`h-[34px] border-l border-field px-2.5 whitespace-nowrap first:rounded-l-[3px] first:border-l-0 last:rounded-r-[3px] ${
            value === id ? "bg-ink text-white" : "bg-paper hover:bg-tint"
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

interface CheckboxProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
}

export function Checkbox({ checked, disabled, onChange, children }: CheckboxProps) {
  return (
    <label className={`flex min-h-8 items-center gap-2 ${disabled ? "opacity-45" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 shrink-0 accent-action"
      />
      <span>{children}</span>
    </label>
  );
}

interface DialogProps {
  title: string;
  /** Blocks Escape and the close button while work is in progress. */
  busy?: boolean;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** Native modal dialog: focus trapping, Escape and focus return come from the browser. */
export function Dialog({ title, busy = false, onClose, footer, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    return () => el.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="no-print m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg flex-col rounded-lg border border-field bg-paper p-0 text-ink backdrop:bg-ink/45 open:flex"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-rule py-2 pr-2 pl-4">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <IconButton label="Close" disabled={busy} onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 overflow-y-auto p-4">{children}</div>
      {footer && (
        <div className="flex shrink-0 justify-end gap-2 border-t border-rule px-4 py-3">{footer}</div>
      )}
    </dialog>
  );
}
