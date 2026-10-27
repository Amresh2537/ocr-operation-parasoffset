"use client";

import { Children, useEffect, useRef, useState } from "react";

export default function ErpJobCardSelect({ id, value, children, query, onQueryChange, onChange, onSearch, onOpen, searchEnabled, loading }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef(null);
  const timer = useRef(null);
  const list = useRef(null);
  const options = Children.toArray(children).map(option => ({
    value: option.props.value,
    label: Children.toArray(option.props.children).join(""),
    searchText: option.props["data-search-text"] || "",
    disabled: option.props.disabled,
  }));
  const selected = options.find(option => option.value === value);
  const normalize = text => String(text).normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
  const normalized = normalize(query);
  const number = /^(?:jc\s*)?(\d+)$/.exec(normalized)?.[1]?.replace(/^0+(?=\d)/, "");
  const terms = normalized.split(" ").filter(Boolean);
  const visible = options.filter(option => {
    if (!option.value || option.disabled) return false;
    const text = normalize(`${option.label} ${option.searchText}`);
    return number ? text.split(" ").some(term => /^\d+$/.test(term) && term.replace(/^0+(?=\d)/, "").includes(number))
      : terms.every(term => text.includes(term));
  });
  const highlighted = visible[active];

  useEffect(() => {
    return () => clearTimeout(timer.current);
  }, []);
  // Candidate buttons also clear the query when a card is selected.
  useEffect(() => {
    if (!query.trim()) clearTimeout(timer.current);
  }, [query]);
  useEffect(() => {
    if (open && active >= 0) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function search(text = query) {
    clearTimeout(timer.current);
    if (searchEnabled && text.trim()) onSearch(text);
  }

  function choose(option) {
    clearTimeout(timer.current);
    onQueryChange("");
    onChange({ target: { value: option.value } });
    setOpen(false);
    setActive(-1);
  }

  function close() {
    clearTimeout(timer.current);
    setOpen(false);
    setActive(-1);
  }

  return <div className="erp-card-combobox" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) close();
  }}>
    <div className="erp-card-combobox-control">
      <input id={id} ref={input} type="text" role="combobox" autoComplete="off" maxLength={1000}
        aria-autocomplete="list" aria-expanded={open} aria-controls={`${id}-options`}
        aria-activedescendant={open && highlighted ? `${id}-option-${active}` : undefined}
        placeholder="Type JC number, job name or party"
        value={open ? query : value ? selected?.label || "" : query}
        onFocus={() => { setOpen(true); onOpen?.(); }}
        onChange={event => {
          const text = event.target.value;
          onQueryChange(text); setOpen(true); setActive(-1);
          clearTimeout(timer.current);
          if (searchEnabled && text.trim()) timer.current = setTimeout(() => search(text), 400);
        }}
        onKeyDown={event => {
          if (event.nativeEvent?.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault(); setOpen(true);
            setActive(index => event.key === "ArrowDown" ? Math.min(index + 1, visible.length - 1) : Math.max(index - 1, 0));
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (open && highlighted) choose(highlighted);
            else { setOpen(true); search(); }
          } else if (event.key === "Escape") {
            event.preventDefault(); close();
          }
        }} />
      <button type="button" tabIndex={-1} aria-label="Show ERP Job Cards" aria-expanded={open}
        onMouseDown={event => event.preventDefault()} onClick={() => {
          if (open) close(); else { input.current?.focus(); setOpen(true); }
        }}>⌄</button>
    </div>
    <button type="button" className="btn secondary compact-btn" disabled={!searchEnabled || !query.trim()}
      onClick={() => { setOpen(true); setActive(-1); search(); }}>Search ERP by job number / name</button>
    {open ? <div className="erp-card-combobox-popup">
      <div id={`${id}-options`} ref={list} role="listbox" aria-label="ERP Job Cards" aria-busy={loading}>
        {visible.map((option, index) => <div key={option.value} id={`${id}-option-${index}`} role="option"
          aria-selected={option.value === value} className={index === active ? "active" : ""}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>{option.label}</div>)}
      </div>
      <div className="erp-card-combobox-hint" role="status">{loading ? "Searching ERP…" : !searchEnabled ? "ERP search requires an ERP connection." : query.trim() ? "Type to search ERP · ↑ ↓ and Enter to select" : "Select a card, or type to search ERP"}</div>
      {!loading && !visible.length ? <div className="erp-card-combobox-empty">{query.trim() ? "No matching cards. Press Enter to retry ERP search." : "No cards loaded. Type a JC number, job name or party."}</div> : null}
    </div> : null}
  </div>;
}
