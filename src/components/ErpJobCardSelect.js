"use client";

import { Children, useEffect, useRef, useState } from "react";

export default function ErpJobCardSelect({ id, value, children, query, onQueryChange, onChange, onSearch, searchEnabled, loading }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef(null);
  const timer = useRef(null);
  const list = useRef(null);
  const options = Children.toArray(children).map(option => ({
    value: option.props.value,
    label: Children.toArray(option.props.children).join(""),
    disabled: option.props.disabled,
  }));
  const selected = options.find(option => option.value === value);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = options.filter(option => option.value && !option.disabled && terms.every(term => option.label.toLocaleLowerCase().includes(term)));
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
    onChange({ target: { value: option.value } });
    onQueryChange("");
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
        onFocus={() => setOpen(true)}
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
