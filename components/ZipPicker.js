'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

const isZip = (z) => /^\d{5}$/.test(z);

/**
 * Chip input for a list of ZIP codes. Typing filters the ZIPs already in the
 * system (`known`: [{ zip, label }]); pick one, or type any 5-digit ZIP and
 * press Enter. The chosen list is posted as a comma-separated hidden field.
 */
export default function ZipPicker({ name, defaultValue = [], known = [], placeholder = 'Type or pick a ZIP…' }) {
  const [zips, setZips] = useState(() => [...new Set(defaultValue)]);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const listId = useId();

  const query = text.trim();
  const options = useMemo(() => {
    const out = known.filter((k) => !zips.includes(k.zip) && k.zip.startsWith(query));
    // A new ZIP that isn't in the system yet can still be added.
    if (isZip(query) && !zips.includes(query) && !known.some((k) => k.zip === query)) {
      out.unshift({ zip: query, label: 'New ZIP' });
    }
    return out;
  }, [known, zips, query]);

  const add = (zip) => {
    if (!isZip(zip) || zips.includes(zip)) return;
    setZips((list) => [...list, zip]);
    setText('');
    setActive(0);
    inputRef.current?.focus();
  };
  const remove = (zip) => setZips((list) => list.filter((z) => z !== zip));

  function onKeyDown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (options.length) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    } else if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
      const pick = open && options[active] ? options[active].zip : query;
      if (!pick) return; // empty Tab/Enter behave normally
      if (e.key !== 'Tab' || isZip(pick)) e.preventDefault(); // never submit the dialog from here
      add(pick);
    } else if (e.key === 'Backspace' && !text && zips.length) {
      remove(zips[zips.length - 1]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  const showList = open && options.length > 0;
  const listRef = useRef(null);

  // Keep the active row visible, scrolling the dialog body too if the list hangs below it.
  useEffect(() => {
    if (showList) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [showList, active]);

  return (
    <div className="zip-picker">
      <input type="hidden" name={name} value={zips.join(',')} />
      <div className="zip-picker-box" onClick={() => inputRef.current?.focus()}>
        {zips.map((z) => (
          <span className="chip removable" key={z}>
            {z}
            <button type="button" aria-label={`Remove ${z}`} onClick={() => remove(z)}>
              ×
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          className="zip-picker-input"
          inputMode="numeric"
          maxLength={5}
          placeholder={zips.length ? '' : placeholder}
          value={text}
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            setText(e.target.value.replace(/\D/g, ''));
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </div>
      {showList && (
        <ul className="zip-picker-list" id={listId} role="listbox" ref={listRef}>
          {options.map((o, i) => (
            <li
              key={o.zip}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : undefined}
              onMouseMove={() => i !== active && setActive(i)}
              // mousedown so the pick lands before the input's blur closes the list
              onMouseDown={(e) => {
                e.preventDefault();
                add(o.zip);
              }}
            >
              <strong>{o.zip}</strong>
              <span className="muted small">{o.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Every ZIP the admin data already uses, each with where it comes from. */
export function knownZips(locations = [], instructors = []) {
  const map = new Map();
  const note = (zip, label) => {
    if (!zip) return;
    if (!map.has(zip)) map.set(zip, new Set());
    map.get(zip).add(label);
  };
  for (const l of locations) {
    const where = l.neighborhood || l.name;
    note(l.zip, `${where} studio`);
    for (const z of l.zip_tags ?? []) note(z, `Near ${where}`);
  }
  for (const i of instructors) {
    note(i.zip, `${i.name}'s home`);
    for (const z of i.zip_tags ?? []) note(z, `${i.name} teaches here`);
  }
  return [...map]
    .map(([zip, labels]) => ({ zip, label: [...labels].slice(0, 2).join(' · ') + (labels.size > 2 ? ` +${labels.size - 2}` : '') }))
    .sort((a, b) => a.zip.localeCompare(b.zip));
}
