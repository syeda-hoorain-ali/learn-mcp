// A dropdown in Stockroom's style, in place of the browser's own: the list opens
// under the field, can be searched when it is long, and works from the keyboard.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface Option {
  value: string;
  label: string;
  /** Shown softly at the end of the row. */
  detail?: string;
}

/** Lists longer than this get a search box. */
const SEARCH_FROM = 8;

const Icon = ({ path }: { path: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
  </svg>
);

export function Select(props: {
  label: string;
  placeholder: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
}) {
  const { label, placeholder, value, options, onChange } = props;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const searchable = options.length >= SEARCH_FROM;
  const wanted = words.trim().toLowerCase();
  const shown = options.filter((o) => `${o.label} ${o.detail ?? ""}`.toLowerCase().includes(wanted));
  const chosen = options.find((o) => o.value === value);

  function show() {
    setWords("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  function pick(option: Option | undefined) {
    if (!option) return;
    onChange(option.value);
    close();
  }

  useEffect(() => {
    if (!open) return;
    // On a touch screen, focusing the search box would throw up the keyboard
    // over the list, so the user taps the box if they want it.
    const touch = window.matchMedia("(pointer: coarse)").matches;
    (touch ? list.current : (search.current ?? list.current))?.focus({ preventScroll: true });
  }, [open]);

  // The screen's frame is only as tall as its content, so make room while the
  // list is open. Otherwise the frame would cut it off.
  useLayoutEffect(() => {
    if (!open || !popup.current) return;
    const bottom = popup.current.getBoundingClientRect().bottom + window.scrollY;
    document.body.style.minHeight = `${Math.ceil(bottom) + 12}px`;
    return () => void (document.body.style.minHeight = "");
  }, [open, shown.length]);

  // Keep the highlighted row visible by scrolling only the list.
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.children[active] as HTMLElement | undefined;
    if (!box || !row) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    const end = row.offsetTop + row.offsetHeight - box.clientHeight;
    if (end > box.scrollTop) box.scrollTop = end;
  }, [open, active]);

  function keys(event: KeyboardEvent) {
    const moves: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: shown.length - 1 };
    if (event.key in moves) {
      event.preventDefault();
      setActive(Math.max(0, Math.min(shown.length - 1, moves[event.key]!)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(shown[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  const activeId = shown[active] ? `${id}-${active}` : undefined;

  return (
    <div className="field">
      <span className="label" id={`${id}-label`}>{label}</span>
      <div
        className="select"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}
      >
        <button
          ref={trigger}
          type="button"
          className="trigger"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby={`${id}-label ${id}-value`}
          onClick={() => (open ? close() : show())}
          onKeyDown={(event) => {
            if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              show();
            }
          }}
        >
          <span id={`${id}-value`} className={chosen ? "value" : "value empty"}>
            {chosen ? chosen.label : placeholder}
            {chosen?.detail && <span className="detail"> {chosen.detail}</span>}
          </span>
          <Icon path="m7 15 5 5 5-5M7 9l5-5 5 5" />
        </button>
        {open && (
          // Pressing inside the list must not take focus away and close it.
          <div ref={popup} className="popup" onMouseDown={(e) => e.target !== search.current && e.preventDefault()}>
            {searchable && (
              <input
                ref={search}
                className="search"
                placeholder="Search…"
                role="combobox"
                aria-expanded="true"
                aria-controls={`${id}-list`}
                aria-activedescendant={activeId}
                aria-label={`Search ${label}`}
                value={words}
                onChange={(e) => {
                  setWords(e.target.value);
                  setActive(0);
                }}
                onKeyDown={keys}
              />
            )}
            <ul
              ref={list}
              id={`${id}-list`}
              role="listbox"
              tabIndex={-1}
              aria-labelledby={`${id}-label`}
              aria-activedescendant={activeId}
              onKeyDown={searchable ? undefined : keys}
            >
              {shown.map((option, index) => (
                <li
                  key={option.value}
                  id={`${id}-${index}`}
                  role="option"
                  aria-selected={option.value === value}
                  className={index === active ? "active" : ""}
                  onMouseMove={() => setActive(index)}
                  onClick={() => pick(option)}
                >
                  <span className="tick">{option.value === value && <Icon path="M20 6 9 17l-5-5" />}</span>
                  <span className="value">{option.label}</span>
                  {option.detail && <span className="detail">{option.detail}</span>}
                </li>
              ))}
            </ul>
            {shown.length === 0 && <p className="nothing">Nothing matches.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
