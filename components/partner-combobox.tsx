"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PartnerType } from "@/generated/prisma/enums";
import { partnerTypeLabels, type PartnerChoice, type PartnerOption } from "@/lib/partner-choice";

type NewPartner = { name: string; type: PartnerType };
type Item = { key: string; choice: PartnerChoice & object; label: string; hint: string; create?: boolean };

const MAX_ITEMS = 50;
const NEW_TYPES: PartnerType[] = ["NATURAL_PERSON", "LEGAL_ENTITY"];
const lower = (value: string) => value.trim().toLocaleLowerCase("de-DE");

/**
 * Text field that suggests matching partners while typing and offers to create
 * the typed name as a new person or company. New partners are only chosen here;
 * they are created when the surrounding form is saved.
 */
export function PartnerCombobox({ partners, pending = [], value, onChange, label, id, placeholder = "Partner suchen…" }: {
  partners: PartnerOption[];
  /** New partners already chosen elsewhere in the same form, offered again so they are not typed twice. */
  pending?: NewPartner[];
  value: PartnerChoice;
  onChange: (value: PartnerChoice) => void;
  /** Accessible name of the field. */
  label: string;
  id?: string;
  placeholder?: string;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // null while not editing: the field then shows the chosen partner.
  const [query, setQuery] = useState<string | null>(null);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(null);

  const chosen = value === null ? null
    : "id" in value ? partners.find((partner) => partner.id === value.id) ?? { name: "Unbekannter Partner", type: null }
    : value;
  const newType = value !== null && !("id" in value) ? value.type : null;
  const open = query !== null;

  const needle = typed && query ? lower(query) : "";
  const newOnes = pending.filter((item, index) => pending.findIndex((other) => lower(other.name) === lower(item.name) && other.type === item.type) === index);
  const items: Item[] = [
    ...partners
      .filter((partner) => !needle || lower(partner.name).includes(needle))
      .sort((a, b) => Number(!lower(a.name).startsWith(needle)) - Number(!lower(b.name).startsWith(needle)))
      .map((partner) => ({ key: partner.id, choice: { id: partner.id }, label: partner.name, hint: partnerTypeLabels[partner.type] })),
    ...newOnes
      .filter((item) => !partners.some((partner) => lower(partner.name) === lower(item.name) && partner.type === item.type))
      .filter((item) => !needle || lower(item.name).includes(needle))
      .map((item) => ({ key: `new:${item.type}:${lower(item.name)}`, choice: item, label: item.name, hint: `neu · ${partnerTypeLabels[item.type]}` })),
  ].slice(0, MAX_ITEMS);
  const exists = [...partners, ...newOnes].some((partner) => lower(partner.name) === needle);
  if (needle && !exists && query) {
    for (const type of NEW_TYPES) {
      items.push({ key: `create:${type}`, choice: { name: query.trim(), type }, label: `„${query.trim()}“ als ${partnerTypeLabels[type]} anlegen`, hint: "", create: true });
    }
  }
  const activeIndex = Math.min(active, items.length - 1);

  // The list is fixed-positioned so scrollable table containers do not clip it.
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const rect = inputRef.current?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom;
      setPosition(below < 280 && rect.top > below
        ? { left: rect.left, width: rect.width, bottom: window.innerHeight - rect.top + 4 }
        : { left: rect.left, width: rect.width, top: rect.bottom + 4 });
    }
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  useEffect(() => {
    if (open && activeIndex >= 0) document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, listId]);

  function close() {
    setQuery(null);
    setTyped(false);
    setActive(0);
  }
  function choose(item: Item) {
    onChange(item.choice);
    close();
  }
  function commit() {
    // Leaving the field: an emptied field clears the partner, an exact name match selects it.
    if (query === null) return;
    if (typed) {
      const name = lower(query);
      const match = partners.find((partner) => lower(partner.name) === name);
      if (!name) onChange(null);
      else if (match) onChange({ id: match.id });
    }
    close();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setQuery(chosen?.name ?? "");
      else if (items.length) setActive((activeIndex + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
    } else if (event.key === "Enter" && open) {
      // Never submit the surrounding form while the list is open.
      event.preventDefault();
      if (items[activeIndex]) choose(items[activeIndex]);
      else commit();
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      close();
    }
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-label={label}
        aria-expanded={open && items.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        autoComplete="off"
        maxLength={200}
        placeholder={placeholder}
        value={query ?? chosen?.name ?? ""}
        onFocus={(event) => { setQuery(chosen?.name ?? ""); event.currentTarget.select(); }}
        onChange={(event) => { setQuery(event.target.value); setTyped(true); setActive(0); }}
        onBlur={commit}
        onKeyDown={onKeyDown}
        className={`w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 ${newType && !open ? "pr-20" : "pr-8"}`}
      />
      {!open && newType && <span className="pointer-events-none absolute right-7 top-1/2 -translate-y-1/2 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800"
        title={`Wird beim Speichern als ${partnerTypeLabels[newType]} angelegt`}>neu</span>}
      {!open && value !== null && <button type="button" aria-label={`${label} entfernen`} title="Partner entfernen" onClick={() => onChange(null)}
        className="absolute right-1 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700">✕</button>}
      {open && position && items.length > 0 && <ul
        id={listId}
        role="listbox"
        aria-label={label}
        // Keeps focus in the input, so choosing an item does not trigger its blur first.
        onMouseDown={(event) => event.preventDefault()}
        style={{ position: "fixed", left: position.left, top: position.top, bottom: position.bottom, minWidth: Math.max(position.width, 240) }}
        className="z-50 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg"
      >
        {items.map((item, index) => <li
          key={item.key}
          id={`${listId}-${index}`}
          role="option"
          aria-selected={index === activeIndex}
          onMouseEnter={() => setActive(index)}
          onClick={() => choose(item)}
          className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-1.5 ${index === activeIndex ? "bg-emerald-50" : ""} ${item.create ? "text-emerald-800" : ""} ${item.create && index > 0 && !items[index - 1].create ? "border-t border-slate-100" : ""}`}
        >
          <span className="min-w-0 truncate">{item.create && <span aria-hidden="true">+ </span>}{item.label}</span>
          {item.hint && <span className="shrink-0 text-xs text-slate-500">{item.hint}</span>}
        </li>)}
      </ul>}
    </div>
  );
}
