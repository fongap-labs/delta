import { useCallback, useRef, useState } from "react";
import { getSettings, setLanguage } from "../../api";
import { modelAfterSettings } from "../../modelSync";
import { normalizeLocale } from "@delta/i18n/dictionaries";
import type { Locale } from "@delta/i18n/types";

/// The model catalogue, the default model, the context-bar preferences and the UI
/// language, all read from the same settings snapshot.
///
/// The default model is tracked in a ref so a model change in Settings reaches
/// the composer only when the user had not picked a different one.
export function useModelSettings() {
  const [locale, setLocaleState] = useState<Locale>(() => normalizeLocale(navigator.language));
  const [model, setModel] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  // {full model id → context window in tokens} from the curated matrix (verified only);
  // drives the composer usage chip's context-fill meter.
  const [modelContextWindows, setModelContextWindows] = useState<Record<string, number>>({});
  // The context-fill bar defaults off if an older backend lacks the setting.
  const [hasContextBar, setContextBar] = useState(false);
  // Whether the default model's provider is configured. Default true so the
  // composer does not flash "No model connected" before settings load.
  const [isModelReady, setModelReady] = useState(true);
  const defaultModelRef = useRef("");

  const loadSettings = () =>
    getSettings()
      .then((settings) => {
        setModels(settings.models || []);
        const nextDefault = settings.model || "";
        const previousDefault = defaultModelRef.current;
        defaultModelRef.current = nextDefault;
        setModel((current) => modelAfterSettings(current, previousDefault, nextDefault));
        setModelLabels(settings.model_labels || {});
        setModelContextWindows(settings.model_context_windows || {});
        setContextBar(settings.context_bar === true);
        setModelReady(settings.model_ready);
        // Single Locale source of truth: the backend language setting wins once loaded.
        if (settings.language) setLocaleState(normalizeLocale(settings.language));
      })
      .catch(() => {});

  // Persist a user-chosen language so it survives restarts and drives runtime prompts.
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    setLanguage(next).catch(() => {});
  }, []);

  return {
    locale,
    setLocale,
    model,
    setModel,
    models,
    modelLabels,
    modelContextWindows,
    hasContextBar,
    isModelReady,
    loadSettings,
  };
}
