import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { SmApi } from "./api";

/** Gives prompt fields access to the API without threading it through every card. */
export const ApiContext = createContext<SmApi | null>(null);

interface Suggestion {
  text: string;
  insert: string;
  description?: string;
  tagType?: string | null;
  title?: string | null;
  subtitle?: string | null;
  model?: string | null;
}

type Query =
  | { kind: "tag"; text: string; start: number }
  | { kind: "networkType"; text: string; start: number }
  | { kind: "network"; network: string; text: string; start: number };

const TAG_SEPARATORS = ",\n()[]{}|";

/** Same rules as SM's editor: inside "<type:name" complete networks, otherwise the current tag. */
function queryAt(value: string, caret: number): Query | null {
  const before = value.slice(0, caret);
  const open = before.lastIndexOf("<");
  if (open >= 0 && before.lastIndexOf(">") < open) {
    const inner = before.slice(open + 1);
    const colon = inner.indexOf(":");
    if (colon < 0) return { kind: "networkType", text: inner, start: open + 1 };
    const network = inner.slice(0, colon).toLowerCase();
    const rest = inner.slice(colon + 1);
    if (rest.includes(":") || !["lora", "lyco", "embedding"].includes(network))
      return null;
    return {
      kind: "network",
      network,
      text: rest,
      start: open + 1 + colon + 1,
    };
  }
  let start = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    if (TAG_SEPARATORS.includes(before[i])) {
      start = i + 1;
      break;
    }
  }
  while (start < before.length && before[start] === " ") start++;
  const text = before.slice(start);
  // Weights like "word:1.2" or a bare number aren't tags
  if (!text.trim() || text.includes(":") || /^[\d.]+$/.test(text)) return null;
  return { kind: "tag", text, start };
}

type Props = Omit<
  React.TextareaHTMLAttributes<HTMLTextAreaElement>,
  "onChange" | "value"
> & {
  value: string;
  onChange: (value: string) => void;
};

/** Textarea with SM's prompt autocompletion (tags from the PC's CSV, LoRA and embeddings). */
export default function PromptInput({ value, onChange, ...rest }: Props) {
  const api = useContext(ApiContext);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<Query | null>(null);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [focused, setFocused] = useState(false);
  const seq = useRef(0);

  function refresh(el: HTMLTextAreaElement) {
    if (el.selectionStart !== el.selectionEnd) return setQuery(null);
    setQuery(queryAt(el.value, el.selectionStart));
  }

  useEffect(() => {
    if (!api || !query || !focused) {
      setItems([]);
      return;
    }
    const id = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          kind: query.kind,
          text: query.text,
          limit: "15",
        });
        if (query.kind === "network") params.set("network", query.network);
        const res = await api.request<{ items: Suggestion[] }>(
          "GET",
          `/api/inference/complete?${params}`,
        );
        if (id === seq.current) setItems(res.items ?? []);
      } catch {
        if (id === seq.current) setItems([]);
      }
    }, 120);
    return () => clearTimeout(t);
  }, [api, query?.kind, query?.text, query?.start, focused]); // eslint-disable-line react-hooks/exhaustive-deps

  function pick(s: Suggestion) {
    const el = ref.current;
    if (!el || !query) return;
    const caret = el.selectionStart;
    let after = value.slice(caret);
    let insert = s.insert;
    if (query.kind === "networkType") insert += ":";
    else if (query.kind === "network") {
      // Close the tag unless it already is: "<lora:name:1>"
      if (!/^[^<,\n]*>/.test(after))
        insert += query.network === "embedding" ? ">" : ":1>";
      if (!after.startsWith(",") && !after.startsWith(" ")) insert += ", ";
    } else {
      // Replace the rest of the current tag too, then add the separator SM users expect
      const end = after.search(/[,\n()[\]{}|]/);
      after = end < 0 ? "" : after.slice(end);
      if (!after.startsWith(",")) insert += ", ";
    }
    const next = value.slice(0, query.start) + insert + after;
    onChange(next);
    const pos = query.start + insert.length;
    setQuery(
      query.kind === "networkType"
        ? { kind: "network", network: s.insert, text: "", start: pos }
        : null,
    );
    setItems([]);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  }

  return (
    <div className="prompt-input">
      <textarea
        {...rest}
        ref={ref}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          refresh(e.target);
        }}
        onSelect={(e) => refresh(e.currentTarget)}
        onFocus={(e) => {
          setFocused(true);
          refresh(e.currentTarget);
        }}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
      />
      {focused && items.length > 0 && (
        <div
          className="suggest-strip"
          onMouseDown={(e) => e.preventDefault()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          {items.map((s) => (
            <button
              type="button"
              key={s.text}
              className={`suggest-chip tag-${(s.tagType ?? (query?.kind === "tag" ? "General" : "Network")).toLowerCase()}`}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
            >
              {s.model && api && (
                <img
                  src={api.url("/api/models/preview", { path: s.model })}
                  alt=""
                />
              )}
              <span className="suggest-text">{s.title ?? s.text}</span>
              {s.description && (
                <span className="suggest-meta">
                  {s.title ? s.text : s.description}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
