import { useEffect, useState } from "react";
import {
  getSettingsStrict,
  readSearchEngines,
  saveSearchEngines,
  probeSearchEngine,
  setCompactionSettings,
  setPdfSettings,
  type SearchEngine,
  type SearchEngineEdit,
  type CompactionSettings,
  type PdfSettings,
} from "../../api";
import { useI18n } from "@delta/i18n/I18nContext";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Button } from "../ui/Button";
import { FieldInput } from "../ui/FieldInput";
import { Toggle } from "../Toggle";
import { LoadError } from "../ViewStates";
import { useDialogPref } from "../ApprovalModal";

const CARD = "ds-card";
const FIELD_LABEL = "text-[12.5px] font-medium text-ink";
const FIELD_HELP = "text-[12px] text-muted mt-1.5 leading-relaxed";
// -- Token savings (PDF attachments; owner ask, 2026-07-17) ---------------------
// Attachments replay with EVERY turn, so a big PDF quietly multiplies token spend.
// This card is the attachment dial: attach thresholds + the fallback for models
// without native PDF support. (Long-history spend is handled by auto-compaction —
// the CompactionCard below, OPE-27.)
export function TokenSavingsCard() {
  const { t } = useI18n();
  const [pdf, setPdf] = useState<PdfSettings | null>(null);
  // A failed read must not show the built-in limits as the saved ones (editing them would overwrite the real values).
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) =>
        setPdf({
          pdf_fallback: s.pdf_fallback || "text",
          pdf_max_pages: s.pdf_max_pages || 20,
          pdf_max_mb: s.pdf_max_mb || 10,
        }),
      )
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const save = async (patch: Partial<PdfSettings>) => {
    setPdf((p) => (p ? { ...p, ...patch } : p));
    await setPdfSettings(patch);
  };

  if (hasFailed && !pdf) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  if (!pdf) return null;
  return (
    <div className={CARD + " p-4 mb-4"} data-testid="token-savings-card">
      <div className={FIELD_LABEL}>{t("settings.pdf.title")}</div>
      <div className={FIELD_HELP}>{t("settings.pdf.help")}</div>

      <div className="mt-3 text-[13px] text-ink">{t("settings.pdf.fallbackLabel")}</div>
      <SegmentedControl
        className="mt-2"
        label={t("settings.pdf.fallbackAria")}
        testId="pdf-fallback"
        value={pdf.pdf_fallback}
        onChange={(value) => void save({ pdf_fallback: value })}
        options={[
          { value: "text", label: t("settings.pdf.extractText") },
          { value: "images", label: t("settings.pdf.sendImages") },
        ]}
      />
      <div className={FIELD_HELP}>{t("settings.pdf.help2")}</div>

      <div className="mt-3 flex items-center gap-5">
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.pdf.maxPages")}</span>
          <FieldInput
            type="number"
            min={1}
            max={100}
            value={pdf.pdf_max_pages}
            data-testid="pdf-max-pages"
            className="w-16"
            onChange={(e) => save({ pdf_max_pages: Math.max(1, Math.min(Number(e.target.value) || 20, 100)) })}
          />
        </label>
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.pdf.maxSize")}</span>
          <FieldInput
            type="number"
            min={1}
            max={10}
            value={pdf.pdf_max_mb}
            data-testid="pdf-max-mb"
            className="w-16"
            onChange={(e) => save({ pdf_max_mb: Math.max(1, Math.min(Number(e.target.value) || 10, 10)) })}
          />
          <span className="text-[12.5px] text-muted">MB</span>
        </label>
      </div>
      <div className={FIELD_HELP}>{t("settings.pdf.help3")}</div>
    </div>
  );
}

// -- Web search engines ---------------------------------------------------------------------
// Like a browser's search engine list: Google, Bing and DuckDuckGo work without a key; any of them
// (and Brave, Tavily) can take a key; the user can add engines of their own (an address with %s) and
// choose their order. Keys go to the credential store and are never read back: the card only knows
// that one exists.
interface Draft extends SearchEngine {
  /** Typed in this session; sent on save. */
  api_key?: string;
  cx?: string;
  clear_key?: boolean;
  /** Added in this session, not saved yet. */
  fresh?: boolean;
}

const toEdit = (d: Draft): SearchEngineEdit => ({
  ...(d.fresh ? {} : { id: d.id }),
  name: d.name,
  enabled: d.enabled,
  ...(d.builtin ? {} : { template: d.template, auth_header: d.auth_header }),
  ...(d.api_key ? { api_key: d.api_key } : {}),
  ...(d.cx ? { cx: d.cx } : {}),
  ...(d.clear_key ? { clear_key: true } : {}),
});

// Off by default: approvals stay in the conversation. On: the dialog (ApprovalModal) also takes
// every other approval, not only the outbound and connector ones.
export function ApprovalDialogCard() {
  const { t } = useI18n();
  const [isOn, setOn] = useDialogPref();
  return (
    <div className={CARD + " p-4 flex items-start justify-between gap-4"}>
      <div className="min-w-0">
        <div className={FIELD_LABEL}>{t("settings.approvalDialog.title")}</div>
        <p className="text-[12.5px] text-muted mt-1">{t("settings.approvalDialog.sub")}</p>
      </div>
      <Toggle checked={isOn} onChange={setOn} title={t("settings.approvalDialog.title")} />
    </div>
  );
}

export function WebSearchCard() {
  const { t } = useI18n();
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [hasFailed, setFailed] = useState(false);
  const [isDirty, setDirty] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, string>>({});
  const [isAdding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", template: "", header: "", key: "" });

  const load = () => {
    setFailed(false);
    readSearchEngines()
      .then((engines) => {
        setDrafts(engines);
        setDirty(false);
      })
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  if (hasFailed && !drafts) return <LoadError what={t("settings.search.title")} onRetry={load} />;
  if (!drafts) return null;

  const change = (id: string, patch: Partial<Draft>) => {
    setDrafts((list) => list && list.map((d) => (d.id === id ? { ...d, ...patch } : d)));
    setDirty(true);
  };
  const move = (index: number, by: -1 | 1) => {
    setDrafts((list) => {
      if (!list || index + by < 0 || index + by >= list.length) return list;
      const next = [...list];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
    setDirty(true);
  };
  // The default is the first engine that is on. Setting one as default turns it on and moves it to the top.
  const makeDefault = (id: string) => {
    setDrafts((list) => {
      if (!list) return list;
      const chosen = list.find((d) => d.id === id);
      if (!chosen) return list;
      return [{ ...chosen, enabled: true }, ...list.filter((d) => d.id !== id)];
    });
    setDirty(true);
  };
  const remove = (id: string) => {
    setDrafts((list) => list && list.filter((d) => d.id !== id));
    setOpen(null);
    setDirty(true);
  };
  const addEngine = () => {
    const id = `new-${Date.now()}`;
    setDrafts((list) => [
      ...(list ?? []),
      {
        id, name: form.name.trim(), builtin: false, enabled: true, needs_key: false, accepts_key: true,
        has_key: false, has_cx: false, template: form.template.trim(), auth_header: form.header.trim(),
        ...(form.key.trim() ? { api_key: form.key.trim() } : {}), fresh: true,
      },
    ]);
    setForm({ name: "", template: "", header: "", key: "" });
    setAdding(false);
    setDirty(true);
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    const result = await saveSearchEngines(drafts.map(toEdit)).catch(() => ({
      ok: false as const,
      error: t("settings.search.saveFailed"),
    }));
    setBusy(false);
    if (!result.ok || !result.engines) {
      setError(result.error || t("settings.search.saveFailed"));
      return;
    }
    setDrafts(result.engines);
    setDirty(false);
    setTests({});
  };
  const runTest = async (id: string) => {
    setTests((cur) => ({ ...cur, [id]: "…" }));
    const out: { ok: boolean; count?: number; first?: string; error?: string } = await probeSearchEngine(id).catch(
      () => ({ ok: false, error: "" }),
    );
    setTests((cur) => ({
      ...cur,
      [id]: out.ok
        ? t("settings.search.testOk", { n: out.count ?? 0, first: out.first ?? "" })
        : `${t("settings.search.testFailed")} ${out.error ?? ""}`.trim(),
    }));
  };
  const formOk = form.name.trim() !== "" && /^https?:\/\/.+/.test(form.template.trim()) && form.template.split("%s").length === 2;

  return (
    <div className={CARD + " p-4"} data-testid="web-search-card">
      <div className={FIELD_LABEL}>{t("settings.search.title")}</div>
      <div className={FIELD_HELP}>{t("settings.search.help")}</div>
      <ul className="mt-3 divide-y divide-line border border-line rounded-lg" data-testid="search-engines">
        {drafts.map((d, index) => {
          const isDefault = drafts.find((x) => x.enabled)?.id === d.id;
          const canBeDefault = !d.needs_key || d.has_key || !!d.api_key;
          const keyed = d.has_key && !d.clear_key;
          const status = d.needs_key && !keyed && !d.api_key ? t("settings.search.needsKey") : keyed || d.api_key ? t("settings.search.hasKey") : "";
          return (
            <li key={d.id} className="px-3 py-2" data-testid={`search-engine-${d.id}`}>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={d.enabled}
                  aria-label={d.name}
                  data-testid={`search-enabled-${d.id}`}
                  onChange={(e) => change(d.id, { enabled: e.target.checked })}
                />
                <span className="text-[13px] font-medium text-ink truncate">{d.name}</span>
                {isDefault && <span className="text-[11px] font-medium text-primary" data-testid={`search-default-${d.id}`}>{t("settings.search.default")}</span>}
                {!d.builtin && <span className="text-[11px] text-faint">{t("settings.search.custom")}</span>}
                {status && <span className="text-[11.5px] text-muted">{status}</span>}
                <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
                  {!isDefault && canBeDefault && !d.fresh && (
                    <Button variant="ghost" size="sm" onClick={() => makeDefault(d.id)} data-testid={`search-makedefault-${d.id}`}>
                      {t("settings.search.makeDefault")}
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" aria-label={`${t("settings.search.moveUp")}: ${d.name}`} disabled={index === 0} onClick={() => move(index, -1)} data-testid={`search-up-${d.id}`}>↑</Button>
                  <Button variant="ghost" size="sm" aria-label={`${t("settings.search.moveDown")}: ${d.name}`} disabled={index === drafts.length - 1} onClick={() => move(index, 1)} data-testid={`search-down-${d.id}`}>↓</Button>
                  <Button variant="ghost" size="sm" className="text-primary" aria-expanded={open === d.id}
                     aria-controls={open === d.id ? `search-editor-${d.id}` : undefined}
                     onClick={() => setOpen(open === d.id ? null : d.id)} data-testid={`search-edit-${d.id}`}>
                    {t("settings.search.edit")}
                  </Button>
                </span>
              </div>
              {open === d.id && (
                <div id={`search-editor-${d.id}`} className="mt-2 pl-6 space-y-2">
                  {!d.builtin && (
                    <>
                      <FieldInput className="flex-1 w-full" value={d.name} placeholder={t("settings.search.namePlaceholder")} onChange={(e) => change(d.id, { name: e.target.value })} />
                      <FieldInput className="flex-1 w-full" value={d.template} placeholder="https://example.com/search?q=%s" data-testid={`search-template-${d.id}`} onChange={(e) => change(d.id, { template: e.target.value })} />
                      <FieldInput className="flex-1 w-full" value={d.auth_header} placeholder={t("settings.search.headerPlaceholder")} onChange={(e) => change(d.id, { auth_header: e.target.value })} />
                    </>
                  )}
                  {d.accepts_key && (
                    <FieldInput
                      type="password" autoComplete="off" spellCheck={false} className="flex-1 w-full"
                      value={d.api_key ?? ""} data-testid={`search-key-${d.id}`}
                      placeholder={keyed ? t("settings.search.keySaved") : t("settings.search.keyPlaceholder")}
                      onChange={(e) => change(d.id, { api_key: e.target.value, clear_key: false })}
                    />
                  )}
                  {d.id === "google" && (
                    <FieldInput
                      className="flex-1 w-full" value={d.cx ?? ""} data-testid="search-cx-google"
                      placeholder={d.has_cx ? t("settings.search.keySaved") : t("settings.search.cxPlaceholder")}
                      onChange={(e) => change(d.id, { cx: e.target.value })}
                    />
                  )}
                  <div className="flex items-center gap-3 text-[12px]">
                    {keyed && <Button variant="danger" size="sm" onClick={() => change(d.id, { clear_key: true, api_key: "" })} data-testid={`search-clearkey-${d.id}`}>{t("settings.search.removeKey")}</Button>}
                    {!d.builtin && <Button variant="danger" size="sm" onClick={() => remove(d.id)} data-testid={`search-remove-${d.id}`}>{t("settings.search.removeEngine")}</Button>}
                    <Button variant="ghost" size="sm" className="text-primary" disabled={isDirty || d.fresh || (d.needs_key && !d.has_key)} title={isDirty ? t("settings.search.saveFirst") : undefined} onClick={() => runTest(d.id)} data-testid={`search-test-${d.id}`}>
                      {t("settings.search.test")}
                    </Button>
                    {tests[d.id] && <span className="text-muted" role="status" aria-live="polite" data-testid={`search-test-result-${d.id}`}>{tests[d.id]}</span>}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {isAdding ? (
        <div className="mt-3 space-y-2" data-testid="search-add-form">
          <FieldInput className="flex-1 w-full" value={form.name} placeholder={t("settings.search.namePlaceholder")} data-testid="search-add-name" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <FieldInput className="flex-1 w-full" value={form.template} placeholder="https://example.com/search?q=%s" data-testid="search-add-template" onChange={(e) => setForm({ ...form, template: e.target.value })} />
          <div className={FIELD_HELP}>{t("settings.search.addHelp")}</div>
          <FieldInput className="flex-1 w-full" value={form.header} placeholder={t("settings.search.headerPlaceholder")} onChange={(e) => setForm({ ...form, header: e.target.value })} />
          <FieldInput type="password" autoComplete="off" className="flex-1 w-full" value={form.key} placeholder={t("settings.search.keyOptional")} onChange={(e) => setForm({ ...form, key: e.target.value })} />
          <div className="flex gap-2">
            <Button variant="primary" className="shrink-0" disabled={!formOk} onClick={addEngine} data-testid="search-add-confirm">{t("settings.search.add")}</Button>
            <Button className="shrink-0" onClick={() => setAdding(false)}>{t("common.cancel", undefined, "Cancel")}</Button>
          </div>
        </div>
      ) : (
        <Button variant="ghost" size="sm" className="mt-3 text-primary" onClick={() => setAdding(true)} data-testid="search-add">
          + {t("settings.search.addEngine")}
        </Button>
      )}

      <div className="mt-3 flex items-center gap-3">
        <Button variant="primary" className="shrink-0" disabled={!isDirty || isBusy} onClick={save} data-testid="search-save">
          {t("common.save", undefined, "Save")}
        </Button>
        {error && (
          <span className="text-[12px] text-danger" role="alert" data-testid="search-error">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}

// -- Context compaction (OPE-27) ------------------------------------------------
// Long sessions are summarized automatically when they approach the model's context
// limit, so work continues instead of hitting a raw provider error. Two spec'd
// overrides (trigger % + token cap) and the summarizer-model pin — nothing more.
export function CompactionCard() {
  const { t } = useI18n();
  const [cfg, setCfg] = useState<CompactionSettings | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  // A failed read must not show the built-in thresholds as the saved ones.
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) => {
        setCfg({
          compaction_threshold_pct: s.compaction_threshold_pct ?? 0.8,
          compaction_cap_tokens: s.compaction_cap_tokens ?? 250_000,
          context_budget_tokens: s.context_budget_tokens ?? 0,
          compaction_model: s.compaction_model ?? "",
        });
        setModels(s.models || []);
        setLabels(s.model_labels || {});
      })
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const save = async (patch: Partial<CompactionSettings>) => {
    setCfg((p) => (p ? { ...p, ...patch } : p));
    await setCompactionSettings(patch);
  };

  if (hasFailed && !cfg) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  if (!cfg) return null;
  const modelLabel = (id: string) => labels[id]?.split(" · ")[0] || id;
  return (
    <div className={CARD + " p-4 mb-4"} data-testid="compaction-card">
      <div className={FIELD_LABEL}>{t("settings.compaction.title")}</div>
      <div className={FIELD_HELP}>{t("settings.compaction.help")}</div>

      <div className="mt-3 flex items-center gap-5 flex-wrap">
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.compaction.atLabel")}</span>
          <FieldInput
            type="number"
            min={10}
            max={95}
            value={Math.round(cfg.compaction_threshold_pct * 100)}
            data-testid="compaction-threshold"
            className="w-16"
            onChange={(e) =>
              save({
                compaction_threshold_pct:
                  Math.max(10, Math.min(Number(e.target.value) || 80, 95)) / 100,
              })
            }
          />
          <span className="text-[12.5px] text-muted">{t("settings.compaction.pctUnit")}</span>
        </label>
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.compaction.orAt")}</span>
          <FieldInput
            type="number"
            min={10_000}
            max={2_000_000}
            step={10_000}
            value={cfg.compaction_cap_tokens}
            data-testid="compaction-cap"
            className="w-28"
            onChange={(e) =>
              save({
                compaction_cap_tokens: Math.max(
                  10_000,
                  Math.min(Number(e.target.value) || 250_000, 2_000_000),
                ),
              })
            }
          />
          <span className="text-[12.5px] text-muted">{t("settings.compaction.tokenUnit")}</span>
        </label>
      </div>
      <div className={FIELD_HELP}>{t("settings.compaction.capHelp")}</div>

      <label className="mt-3 flex items-center gap-2.5">
        <span className="text-[13px] text-ink">{t("settings.compaction.budgetLabel")}</span>
        <FieldInput
          type="number"
          min={0}
          max={2_000_000}
          step={1024}
          value={cfg.context_budget_tokens}
          data-testid="context-budget"
          className="w-28"
          onChange={(e) => {
            const value = Math.floor(Number(e.target.value) || 0);
            save({ context_budget_tokens: value === 0 ? 0 : Math.max(8_192, Math.min(value, 2_000_000)) });
          }}
        />
        <span className="text-[12.5px] text-muted">{t("settings.compaction.budgetHelp")}</span>
      </label>

      <div className="mt-3 flex items-center gap-2.5">
        <span className="text-[13px] text-ink">{t("settings.compaction.modelLabel")}</span>
        <select
          value={cfg.compaction_model}
          data-testid="compaction-model"
          className="ds-field"
          onChange={(e) => save({ compaction_model: e.target.value })}
        >
          <option value="">{t("settings.compaction.sessionModel")}</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {modelLabel(m)}
            </option>
          ))}
        </select>
      </div>
      <div className={FIELD_HELP}>{t("settings.compaction.modelHelp")}</div>
    </div>
  );
}
