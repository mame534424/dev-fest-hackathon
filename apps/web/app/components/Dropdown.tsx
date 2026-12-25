"use client";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { selectionFeedback } from "../../lib/telegram";
import { CheckIcon, ChevronDownIcon } from "./Icons";

// A pill that opens a floating list (replaces the native <select>). Tap, arrow keys, Home/End,
// Enter/Space and Escape work; a tap outside closes it. ARIA listbox pattern.

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
}

export interface DropdownProps<T extends string> {
  /** Read by screen readers, and shown small above the options. */
  label: string;
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  align?: "left" | "right";
  testId?: string;
}

export function Dropdown<T extends string>({ label, value, options, onChange, align = "left", testId }: DropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const selected = options[selectedIndex];

  useEffect(() => {
    if (!open) return;
    listRef.current?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const show = () => {
    setActive(selectedIndex);
    setOpen(true);
  };

  const choose = (index: number) => {
    const option = options[index];
    setOpen(false);
    buttonRef.current?.focus();
    if (option && option.value !== value) {
      selectionFeedback();
      onChange(option.value);
    }
  };

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      show();
    }
  };

  const onListKey = (e: KeyboardEvent) => {
    const last = options.length - 1;
    const keys: Record<string, () => void> = {
      ArrowDown: () => setActive((i) => Math.min(last, i + 1)),
      ArrowUp: () => setActive((i) => Math.max(0, i - 1)),
      Home: () => setActive(0),
      End: () => setActive(last),
      Enter: () => choose(active),
      " ": () => choose(active),
      Escape: () => {
        setOpen(false);
        buttonRef.current?.focus();
      },
      Tab: () => setOpen(false),
    };
    const action = keys[e.key];
    if (!action) return;
    if (e.key !== "Tab") e.preventDefault();
    action();
  };

  return (
    <div ref={rootRef} className="relative" data-no-swipe={open ? "" : undefined} data-testid={testId}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-label={`${label}: ${selected?.label ?? ""}`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onButtonKey}
        className={`flex h-11 items-center gap-1.5 rounded-full border bg-section pr-3 pl-4 text-[15px] shadow-pill transition-colors duration-200 ${
          open ? "border-accent" : "border-line"
        } ${value ? "text-fg" : "text-hint"}`}
      >
        <span className="truncate">{selected?.label}</span>
        <ChevronDownIcon size={18} className={`shrink-0 text-hint transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul
          ref={listRef}
          id={`${id}-list`}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-opt-${active}`}
          onKeyDown={onListKey}
          className={`animate-pop-in absolute top-[calc(100%+8px)] z-30 min-w-full overflow-hidden rounded-[20px] border border-line bg-section p-1.5 shadow-float outline-none ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          <li role="presentation" className="px-3 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-hint uppercase">
            {label}
          </li>
          {options.map((option, index) => {
            const isSelected = option.value === value;
            return (
              <li
                key={option.value || "any"}
                id={`${id}-opt-${index}`}
                role="option"
                aria-selected={isSelected}
                onPointerEnter={() => setActive(index)}
                onClick={() => choose(index)}
                className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-[14px] px-3 text-[15px] whitespace-nowrap transition-colors duration-150 ${
                  index === active ? "bg-surface" : ""
                } ${isSelected ? "font-medium text-accent" : "text-fg"}`}
              >
                {option.label}
                <CheckIcon size={18} className={isSelected ? "opacity-100" : "opacity-0"} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
