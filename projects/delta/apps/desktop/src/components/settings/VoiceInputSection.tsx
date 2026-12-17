import { useEffect, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import {
  cancelDictationDownload,
  deleteDictationModel,
  downloadDictationModel,
  getDictationStatus,
  isTauri,
  listenDictationDone,
  listenDictationProgress,
  markDictationPassed,
  startDictation,
  stopDictation,
  verifyDictationModel,
  type DictationDownloadProgress,
  type DictationStatus,
} from "../../tauri";
import { Icon } from "../Icon";
import { PanelHead } from "../IntegrationsView";
import { Button } from "../ui/Button";
import { CARD } from "./shared";

// -- Voice input: deliberate model provisioning + compatibility + microphone test (§37) --------
const voiceError = (error: unknown, t: (k: string, v?: Record<string, string | number>, f?: string) => string) =>
  error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : t("settings.voice.errorGeneric", undefined, "Voice Input could not complete that action.");

const formatBytes = (bytes: number) => {
  if (!bytes) return "0 MiB";
  return `${Math.round(bytes / 1024 / 1024)} MiB`;
};

export function VoiceInputSection() {
  const { t } = useI18n();
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [progress, setProgress] = useState<DictationDownloadProgress | null>(null);
  const [phase, setPhase] = useState<"idle" | "verifying" | "testing" | "transcribing">("idle");
  const [error, setError] = useState<string | null>(null);
  const [testTranscript, setTestTranscript] = useState("");
  const desktop = isTauri();

  const publish = (next: DictationStatus) => {
    setStatus(next);
    window.dispatchEvent(new CustomEvent("delta:voice-input-changed", { detail: next }));
  };

  useEffect(() => {
    if (!desktop) return;
    let isActive = true;
    let unlisten = () => {};
    let unlistenFinished = () => {};
    void listenDictationProgress((next) => {
      if (isActive) setProgress(next);
    }).then((stop) => {
      unlisten = stop;
    });
    // The download runs in the background, so it can finish while this page is closed; the event
    // only adds the reason on a failure, the status read below is what the page shows.
    void listenDictationDone((error) => {
      if (!isActive) return;
      if (error) setError(error);
      void getDictationStatus().then((latest) => {
        if (isActive && latest) publish(latest);
      });
    }).then((stop) => {
      unlistenFinished = stop;
    });
    void getDictationStatus().then(async (initial) => {
      if (!isActive || !initial) return;
      publish(initial);
      // One-time migration for models installed by the first STT cut, before verification markers.
      if (initial.model_installed && !initial.model_verified) {
        setPhase("verifying");
        try {
          const verified = await verifyDictationModel();
          if (isActive) publish(verified);
        } catch (verifyError) {
          if (isActive) setError(voiceError(verifyError, t));
        } finally {
          if (isActive) setPhase("idle");
        }
      }
    });
    return () => {
      isActive = false;
      unlisten();
      unlistenFinished();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop]);

  // While the download runs in the background, re-read its state so progress and the finish show
  // even if the events were missed (a page reopened mid-download starts from the status alone).
  const downloadingNow = !!status?.download_in_progress;
  useEffect(() => {
    if (!desktop || !downloadingNow) return;
    const timer = window.setInterval(() => {
      void getDictationStatus()
        .then((latest) => {
          if (latest) publish(latest);
        })
        .catch(() => undefined);
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop, downloadingNow]);

  // Starting the download returns at once; the transfer itself is reported by the progress and finish events.
  const download = async () => {
    setError(null);
    setProgress({ downloaded_bytes: 0, total_bytes: status?.model_bytes || 0 });
    try {
      publish(await downloadDictationModel());
    } catch (downloadError) {
      setError(voiceError(downloadError, t));
      const latest = await getDictationStatus();
      if (latest) publish(latest);
    }
  };

  const cancelDownload = async () => {
    await cancelDictationDownload().catch(() => undefined);
  };

  const repair = async () => {
    setError(null);
    try {
      publish(await deleteDictationModel());
      await download();
    } catch (repairError) {
      setError(voiceError(repairError, t));
    }
  };

  const remove = async () => {
    if (!window.confirm(t("settings.voice.deleteConfirm"))) return;
    setError(null);
    try {
      publish(await deleteDictationModel());
      setTestTranscript("");
      setProgress(null);
    } catch (deleteError) {
      setError(voiceError(deleteError, t));
    }
  };

  const toggleTest = async () => {
    if (!status?.supported || !status.model_verified) return;
    setError(null);
    try {
      if (status.recording) {
        setPhase("transcribing");
        const transcript = (await stopDictation()).trim();
        setTestTranscript(transcript);
        if (!transcript) throw new Error(t("settings.voice.noSpeech"));
        publish(await markDictationPassed());
      } else {
        setTestTranscript("");
        setPhase("testing");
        publish(await startDictation());
      }
    } catch (testError) {
      setError(voiceError(testError, t));
      const latest = await getDictationStatus();
      if (latest) publish(latest);
    } finally {
      setPhase("idle");
    }
  };

  const downloading = !!status?.download_in_progress;
  const progressTotal = progress?.total_bytes || status?.model_bytes || 1;
  const progressPercent = Math.min(100, Math.round(((progress?.downloaded_bytes || 0) / progressTotal) * 100));
  const ready = !!status?.supported && !!status?.model_verified && !!status?.test_passed;
  const checking = phase === "transcribing"; // mic test: stopping + transcribing

  return (
    <section>
      <PanelHead
        title={t("settings.voice.title")}
        sub={t("settings.voice.sub")}
      />

      {!desktop ? (
        <div className={CARD + " p-4 text-[13px] text-muted"}>{t("settings.voice.desktopOnly")}</div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-ok-line bg-ok-soft/70 px-4 py-3 text-[12.5px] text-ok">
            <span className="font-medium">{t("settings.voice.privateByDesign")}</span> {t("settings.voice.privateByDesignSub")}
          </div>

          <div className={CARD}>
            <div className="p-4 flex items-start gap-3">
              <Icon name="code" size={18} className="text-primary mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{t("settings.voice.thisDevice")}</div>
                <div className="text-[12px] text-muted mt-1">{status?.device_summary || t("settings.voice.checkingCompat")}</div>
                {status?.compatibility_reason && <div className="text-[12px] text-danger mt-1.5">{status.compatibility_reason}</div>}
              </div>
              {status && (
                <span className={"text-[11.5px] px-2 py-1 rounded-full " + (status.supported ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger")}>
                  {status.supported ? t("settings.voice.compatible") : t("settings.voice.unsupported")}
                </span>
              )}
            </div>
            <div className="border-t border-line bg-bg/50 px-4 py-3 grid grid-cols-2 gap-3 text-[12px] text-muted">
              <div><span className="block text-ink font-medium">{t("settings.voice.reqMac")}</span>{t("settings.voice.reqMacSpec")}</div>
              <div><span className="block text-ink font-medium">{t("settings.voice.reqWin")}</span>{t("settings.voice.reqWinSpec")}</div>
              <div><span className="block text-ink font-medium">{t("settings.voice.memory")}</span>{t("settings.voice.memoryReq")}</div>
              <div><span className="block text-ink font-medium">{t("settings.voice.processor")}</span>{t("settings.voice.cpuReq")}</div>
            </div>
          </div>

          <div className={CARD}>
            <div className="p-4 flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-selected text-primary grid place-items-center font-semibold">S</div>
              <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-medium">
                {t("settings.voice.modelName")}
              </div>
                <div className="text-[12px] text-muted mt-0.5">
                  {status?.model_verified ? t("settings.voice.installedAndVerified", { size: formatBytes(status.model_bytes) }) : t("settings.voice.localVoiceModel", { size: formatBytes(status?.model_bytes || 239_549_735) })}
                </div>
              </div>
              {status?.model_verified ? (
                <>
                  <span className="text-[11.5px] px-2 py-1 rounded-full bg-ok-soft text-ok">{t("settings.voice.verified")}</span>
                  <Button className="shrink-0" onClick={() => void repair()}>{t("common.retry")}</Button>
                  <Button variant="danger" size="sm" onClick={() => void remove()}>{t("common.delete")}</Button>
                </>
              ) : downloading ? (
                <Button className="shrink-0" onClick={() => void cancelDownload()}>{t("common.cancel")}</Button>
              ) : phase === "verifying" ? (
                <span className="text-[12px] text-muted">{t("settings.voice.verifying")}</span>
              ) : (
                <Button variant="primary" className="shrink-0" disabled={!status?.supported} onClick={() => void download()}>{t("settings.voice.downloadModel")}</Button>
              )}
            </div>
            {downloading && (
              <div className="border-t border-line px-4 py-3">
                <div className="h-1.5 rounded-full bg-line overflow-hidden"><div className="h-full bg-primary transition-all" style={{ width: `${progressPercent}%` }} /></div>
                <div className="mt-1.5 text-[11.5px] text-muted flex"><span>{formatBytes(progress?.downloaded_bytes || 0)} {t("settings.voice.of")} {formatBytes(progressTotal)}</span><span className="ml-auto">{progressPercent}%</span></div>
                <div className="mt-1 text-[11.5px] text-faint">{t("settings.voice.backgroundHint")}</div>
              </div>
            )}
          </div>

          <div className={CARD}>
            <div className="p-4 flex items-center gap-3">
              <Icon name="mic" size={18} className={ready ? "text-ok" : "text-muted"} />
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{t("settings.voice.micTest")}</div>
                <div className="text-[12px] text-muted mt-0.5">
                  {ready ? t("settings.voice.micReady") : t("settings.voice.micHint")}
                </div>
              </div>
              {ready && <span className="text-[11.5px] px-2 py-1 rounded-full bg-ok-soft text-ok inline-flex items-center gap-1"><Icon name="check" size={11} />{t("settings.voice.ready")}</span>}
              <Button className="shrink-0" disabled={!status?.supported || !status?.model_verified || checking} onClick={() => void toggleTest()}>
                {checking ? t("settings.voice.transcribing") : status?.recording ? t("settings.voice.stopAndCheck") : ready ? t("settings.voice.testAgain") : t("settings.voice.testMic")}
              </Button>
            </div>
            {status?.recording && <div className="border-t border-line px-4 py-3 text-[12px] text-primary" role="status">● {t("settings.voice.listening")}</div>}
            {testTranscript && <div className="border-t border-line bg-bg/50 px-4 py-3 text-[13px]">“{testTranscript}”</div>}
          </div>

          {error && <div role="alert" className="rounded-lg border border-danger-soft bg-danger-soft px-3 py-2.5 text-[12px] text-danger">{error}</div>}
        </div>
      )}
    </section>
  );
}
