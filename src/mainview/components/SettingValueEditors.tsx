import { X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { featureApi } from "../features/registry";
import { t } from "../lib/i18n";

/**
 * Editors of the object and array settings in the Settings editor, like VS Code's lists:
 * glob patterns (files.exclude), key → value pairs (files.associations) and numbers (editor.rulers).
 */

type PatternValue = boolean | { when?: string } | null | undefined;

const asObject = <T,>(value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, T>) : {});

/** The list editor a schema entry asks for (its `control`). */
export function SettingValueEditor({
  control,
  value,
  defaults,
  min,
  max,
  onChange,
}: {
  control: "patterns" | "associations" | "numbers";
  value: unknown;
  defaults: unknown;
  min?: number;
  max?: number;
  onChange: (next: unknown) => void;
}) {
  if (control === "patterns")
    return <PatternListEditor value={asObject<PatternValue>(value)} defaults={asObject<PatternValue>(defaults)} onChange={onChange} />;
  if (control === "associations") return <AssociationsEditor value={asObject<string>(value)} onChange={onChange} />;
  return <NumberListEditor value={Array.isArray(value) ? value : []} min={min} max={max} onChange={onChange} />;
}

/** Opens settings.json (Preferences: Open User Settings (JSON)) for what the lists cannot edit. */
export function EditInSettingsJson({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="setting-list-link"
      onClick={() => {
        onOpen();
        featureApi("settings").executeCommand("workbench.action.openSettingsJson");
      }}
    >
      {t("Edit in settings.json")}
    </button>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="icon-btn setting-list-remove" title={t("Remove")} aria-label={t("Remove")} onClick={onClick}>
      <X size={14} />
    </button>
  );
}

const onEnter = (run: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  run();
};

/** Glob patterns set to true (or `{ when }`); removing a default pattern turns it to false, since defaults are merged in. */
export function PatternListEditor({
  value,
  defaults,
  onChange,
}: {
  value: Record<string, PatternValue>;
  defaults: Record<string, PatternValue>;
  onChange: (next: Record<string, PatternValue>) => void;
}) {
  const [draft, setDraft] = useState("");
  const rows = Object.entries(value).filter(([, enabled]) => !!enabled);
  const add = () => {
    const pattern = draft.trim();
    if (!pattern) return;
    onChange({ ...value, [pattern]: true });
    setDraft("");
  };
  const remove = (pattern: string) => {
    const next = { ...value };
    if (defaults[pattern]) next[pattern] = false;
    else delete next[pattern];
    onChange(next);
  };
  return (
    <div className="setting-list">
      {rows.map(([pattern, enabled]) => (
        <div key={pattern} className="setting-list-row">
          <code className="setting-list-key">{pattern}</code>
          {typeof enabled === "object" && enabled?.when && <span className="setting-list-value">{t("When: {0}", enabled.when)}</span>}
          <RemoveButton onClick={() => remove(pattern)} />
        </div>
      ))}
      <div className="setting-list-add">
        <input type="text" spellCheck={false} placeholder={t("Pattern")} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onEnter(add)} />
        <button type="button" className="setting-list-button" disabled={!draft.trim()} onClick={add}>
          {t("Add Pattern")}
        </button>
      </div>
    </div>
  );
}

/** Key → string value pairs, such as `*.ext` → language id. */
export function AssociationsEditor({ value, onChange }: { value: Record<string, string>; onChange: (next: Record<string, string>) => void }) {
  const [item, setItem] = useState("");
  const [itemValue, setItemValue] = useState("");
  const add = () => {
    const key = item.trim();
    const next = itemValue.trim();
    if (!key || !next) return;
    onChange({ ...value, [key]: next });
    setItem("");
    setItemValue("");
  };
  return (
    <div className="setting-list">
      {Object.entries(value).map(([key, entry]) => (
        <div key={key} className="setting-list-row">
          <code className="setting-list-key">{key}</code>
          <span className="setting-list-value">{String(entry)}</span>
          <RemoveButton
            onClick={() => {
              const next = { ...value };
              delete next[key];
              onChange(next);
            }}
          />
        </div>
      ))}
      <div className="setting-list-add">
        <input type="text" spellCheck={false} placeholder={t("Item")} value={item} onChange={(e) => setItem(e.target.value)} onKeyDown={onEnter(add)} />
        <input
          type="text"
          spellCheck={false}
          placeholder={t("Value")}
          value={itemValue}
          onChange={(e) => setItemValue(e.target.value)}
          onKeyDown={onEnter(add)}
        />
        <button type="button" className="setting-list-button" disabled={!item.trim() || !itemValue.trim()} onClick={add}>
          {t("Add Item")}
        </button>
      </div>
    </div>
  );
}

/** A list of numbers (columns); other items (`{ column, color }` from settings.json) are shown as JSON and kept. */
export function NumberListEditor({ value, min, max, onChange }: { value: unknown[]; min?: number; max?: number; onChange: (next: unknown[]) => void }) {
  const [draft, setDraft] = useState("");
  const parsed = Number(draft);
  const valid = draft.trim() !== "" && Number.isInteger(parsed) && parsed >= (min ?? -Infinity) && parsed <= (max ?? Infinity);
  const add = () => {
    if (valid && !value.includes(parsed)) onChange([...value, parsed]);
    setDraft("");
  };
  return (
    <div className="setting-list">
      {value.map((item, index) => (
        <div key={`${JSON.stringify(item)}-${index}`} className="setting-list-row">
          <code className="setting-list-key">{typeof item === "number" ? item : JSON.stringify(item)}</code>
          <RemoveButton onClick={() => onChange(value.filter((_, other) => other !== index))} />
        </div>
      ))}
      <div className="setting-list-add">
        <input type="number" min={min} max={max} placeholder={t("Column")} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onEnter(add)} />
        <button type="button" className="setting-list-button" disabled={!valid} onClick={add}>
          {t("Add Item")}
        </button>
      </div>
    </div>
  );
}
