// The top search bar in the admin header (⌘K / Ctrl+K): suggestions from
// across the app as you type — contacts, tasks, transactions, the pipeline,
// listings, MLS properties, emails, blog posts, neighbourhoods and condos
// (server/global-search.ts), plus the admin's own pages, matched here.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Briefcase,
  Building2,
  CheckSquare,
  FileSignature,
  FileText,
  Home,
  Loader2,
  Mail,
  MapPinned,
  Search,
  User,
  type LucideIcon,
} from "lucide-react";
import { Input } from "@/components/ui/input";

type HitType = "page" | "contact" | "task" | "deal" | "pipeline" | "listing" | "mls" | "email" | "post" | "neighbourhood" | "condo";

interface Hit {
  type: HitType;
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
  external?: boolean;
  icon?: LucideIcon;
}

interface Group {
  type: HitType;
  label: string;
  hits: Hit[];
}

export interface SearchablePage {
  label: string;
  href: string;
  icon: LucideIcon;
  /** The group it sits under in the sidebar, shown beside it. */
  section?: string;
}

const MIN_LENGTH = 2;

const ICONS: Record<Exclude<HitType, "page">, LucideIcon> = {
  contact: User,
  task: CheckSquare,
  deal: FileSignature,
  pipeline: Briefcase,
  listing: Home,
  mls: Home,
  email: Mail,
  post: FileText,
  neighbourhood: MapPinned,
  condo: Building2,
};

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The typed words, bolded wherever they appear in the text. */
function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return <>{text}</>;
  const re = new RegExp(`(${words.map(escapeRegExp).join("|")})`, "gi");
  const parts = text.split(re);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="bg-transparent text-foreground font-semibold">
            {p}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

export function GlobalSearch({ pages }: { pages: SearchablePage[] }) {
  const [location, setLocation] = useLocation();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const trimmed = query.trim();
  const debounced = useDebounced(trimmed, 180);
  const words = useMemo(() => trimmed.toLowerCase().split(/\s+/).filter(Boolean), [trimmed]);

  const { data, isFetching } = useQuery<{ q: string; groups: Group[] }>({
    queryKey: [`/api/admin/search?q=${encodeURIComponent(debounced)}`],
    enabled: debounced.length >= MIN_LENGTH,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  // The app's own pages, matched instantly without waiting on the server.
  const pageHits: Hit[] = useMemo(() => {
    if (trimmed.length < MIN_LENGTH) return [];
    return pages
      .filter((p) => {
        const hay = `${p.label} ${p.section ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 4)
      .map((p) => ({ type: "page", id: p.href, title: p.label, subtitle: p.section ?? null, href: p.href, icon: p.icon }));
  }, [pages, trimmed, words]);

  const groups: Group[] = useMemo(() => {
    const server = trimmed.length >= MIN_LENGTH ? data?.groups ?? [] : [];
    return [...(pageHits.length ? [{ type: "page" as const, label: "Go to", hits: pageHits }] : []), ...server];
  }, [data, pageHits, trimmed]);
  const flat = useMemo(() => groups.flatMap((g) => g.hits), [groups]);

  // Back to the top suggestion whenever the results change.
  useEffect(() => setActive(0), [groups]);

  // ⌘K / Ctrl+K from anywhere in the admin.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep the highlighted row in view while arrowing through a long list.
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (hit: Hit) => {
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
    if (hit.external) {
      window.open(hit.href, "_blank", "noopener");
      return;
    }
    // Pages read ?contact= and the like when they mount, so a result on the
    // page already open needs a real load to take effect.
    const path = hit.href.split("?")[0];
    if (path === location && hit.href.includes("?")) window.location.assign(hit.href);
    else setLocation(hit.href);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      if (flat.length) setActive((i) => (i + 1) % flat.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flat.length) setActive((i) => (i - 1 + flat.length) % flat.length);
    } else if (e.key === "Enter") {
      const hit = flat[active];
      if (hit) {
        e.preventDefault();
        go(hit);
      }
    } else if (e.key === "Escape") {
      if (query) setQuery("");
      else inputRef.current?.blur();
      setOpen(false);
    }
  };

  const waiting = trimmed.length >= MIN_LENGTH && (debounced !== trimmed || isFetching);
  const showPanel = open && trimmed.length >= MIN_LENGTH;
  let index = -1;
  const optionId = (i: number) => `global-search-option-${i}`;

  let body: ReactNode;
  if (flat.length === 0) {
    body = (
      <div className="px-4 py-6 text-center text-[13px] text-muted-foreground" data-testid="global-search-empty">
        {waiting ? "Searching…" : <>No results for “{trimmed}”</>}
      </div>
    );
  } else {
    body = groups.map((g) => (
      <div key={g.type} role="group" aria-label={g.label} className="py-1.5">
        <div className="px-4 pt-1.5 pb-1 font-display text-[10px] tracking-[0.18em] text-muted-foreground">
          {g.label.toUpperCase()}
        </div>
        {g.hits.map((hit) => {
          index += 1;
          const i = index;
          const Icon = hit.icon ?? ICONS[hit.type as Exclude<HitType, "page">] ?? Search;
          const selected = i === active;
          return (
            <a
              key={`${hit.type}:${hit.id}`}
              id={optionId(i)}
              href={hit.href}
              target={hit.external ? "_blank" : undefined}
              rel={hit.external ? "noopener" : undefined}
              role="option"
              aria-selected={selected}
              data-index={i}
              data-testid={`global-search-hit-${hit.type}`}
              // Keep focus in the input so the dropdown doesn't close mid-click.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => active !== i && setActive(i)}
              onClick={(e) => {
                // ⌘/Ctrl/Shift-click opens in a new tab as usual.
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                go(hit);
              }}
              className={`flex items-center gap-3 px-4 py-2 cursor-pointer ${selected ? "bg-secondary" : ""}`}
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-border bg-background text-muted-foreground">
                <Icon className="h-3.5 w-3.5" strokeWidth={1.6} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-foreground/90">
                  <Highlight text={hit.title} words={words} />
                </span>
                {hit.subtitle && (
                  <span className="block truncate text-[11.5px] text-muted-foreground">
                    <Highlight text={hit.subtitle} words={words} />
                  </span>
                )}
              </span>
              {hit.external ? (
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} aria-label="Opens the public page" />
              ) : selected ? (
                <kbd className="hidden md:inline-flex items-center px-1.5 h-5 text-[10px] text-muted-foreground bg-background border border-border rounded-sm">↵</kbd>
              ) : null}
            </a>
          );
        })}
      </div>
    ));
  }

  return (
    <div className="relative w-full">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.6} />
      <Input
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder="Search contacts, tasks, deals, listings, MLS…"
        className="pl-9 pr-12 h-9 bg-secondary border-transparent focus-visible:bg-background rounded-sm text-[13px]"
        data-testid="input-global-search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls="global-search-results"
        aria-autocomplete="list"
        aria-activedescendant={showPanel && flat[active] ? optionId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
      />
      {waiting ? (
        <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 animate-spin text-muted-foreground" />
      ) : (
        <kbd className="absolute right-3 top-1/2 -translate-y-1/2 hidden md:inline-flex items-center px-1.5 h-5 text-[10px] font-medium text-muted-foreground bg-background border border-border rounded-sm pointer-events-none">
          ⌘K
        </kbd>
      )}

      {showPanel && (
        <div
          className="absolute left-0 right-0 top-full mt-1.5 z-50 overflow-hidden rounded-sm border border-border bg-popover text-popover-foreground shadow-lg"
          data-testid="global-search-results"
        >
          <div ref={listRef} id="global-search-results" role="listbox" className="max-h-[min(70vh,560px)] overflow-y-auto">
            {body}
          </div>
          {flat.length > 0 && (
            <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
              <span>↑↓ to move</span>
              <span>↵ to open</span>
              <span>esc to close</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
