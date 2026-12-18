import { useEffect, useRef, useState } from "react";
// Emits the asset URL only; the worker itself loads lazily with the pdfjs chunk.
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  getSessionMessages,
  getRunSources,
  revealArtifact,
  type ArtifactContent,
  type ArtifactInfo,
  type RunSource,
} from "../../api";
import { trustFromMessages, type ArtifactTrust } from "../../artifactTrust";
import { useEscapeDismiss } from "../../useEscapeDismiss";
import { useI18n } from "@delta/i18n/I18nContext";
import { Icon } from "../Icon";
import { IconButton } from "../ui/IconButton";
import { Button } from "../ui/Button";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Markdown } from "../Markdown";
import { PreviewFeedback } from "../ui/PreviewFeedback";
import { ArtifactPreviewActions, ArtifactPreviewFacts } from "../ArtifactPreviewActions";
import { ArtifactDeliveryReview } from "../ArtifactDeliveryReview";
import { TrustStrip } from "../TrustStrip";
import { formatBytes } from "./format";

export function ArtifactViewer({
  sessionId,
  artifact,
  content,
  error,
  loading,
  onReload,
  onBack,
  onOpenEntry,
}: {
  sessionId: string;
  artifact: ArtifactInfo;
  content: ArtifactContent | null;
  error: string | null;
  loading: boolean;
  onReload: () => Promise<void>;
  onBack: () => void;
  // Folder listings: open a child entry in the viewer (files and subfolders alike).
  onOpenEntry?: (path: string) => void;
}) {
  const [reloadKey, setReloadKey] = useState(0);
  const { t } = useI18n();
  // Escape steps back from an open artifact to the list. Not while typing in a field.
  useEscapeDismiss(true, onBack, { shouldIgnoreFields: true });
  // Trust facts the runtime recorded on the tool result that produced this file (if any).
  const [trust, setTrust] = useState<ArtifactTrust | null>(null);
  const [checksLookup, setChecksLookup] = useState<"loading" | "loaded" | "unavailable">("loading");
  // Sources the producing run read. A failed read shows no chip (it does not claim "none read").
  const [sources, setSources] = useState<RunSource[]>([]);
  useEffect(() => {
    let isCurrent = true;
    setTrust(null);
    setSources([]);
    setChecksLookup("loading");
    getSessionMessages(sessionId)
      .then((messages) => {
        if (!isCurrent) return;
        const found = trustFromMessages(messages, artifact.path);
        setTrust(found);
        setChecksLookup("loaded");
        if (found?.runId) {
          getRunSources(found.runId)
            .then((read) => {
              if (isCurrent) setSources(read);
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (isCurrent) {
          setTrust(null);
          setChecksLookup("unavailable");
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [sessionId, artifact.path, artifact.modified_at]);

  return (
    <div className="artifact-viewer">
      <div className="artifact-head">
        <IconButton icon="arrowLeft" className="artifact-icon-btn" onClick={onBack}
          label={t("artifacts.backToArtifacts")} title={t("common.back")} />
        <div className="artifact-heading">
          <div className="artifact-title"><span>{t("artifacts.title")}</span><span className="artifact-sep">/</span><span>{artifact.name}</span></div>
          <div className="artifact-path">{artifact.path}</div>
          <ArtifactPreviewFacts
            artifact={artifact}
            checksLookup={checksLookup}
            hasRecordedChecks={!!trust?.checks?.length}
            showMissingChecks={false}
          />
        </div>
        <ArtifactPreviewActions
          sessionId={sessionId}
          artifact={artifact}
          previewKind={content?.kind}
          loading={loading}
          onReload={onReload}
          onReloaded={() => setReloadKey((k) => k + 1)}
        />
      </div>
      {trust && <TrustStrip trust={trust} sources={sources} />}
      <ArtifactDeliveryReview
        preview={loading ? "loading" : error || content?.error || !content ? "unavailable" : "available"}
        checksLookup={checksLookup}
        trust={trust}
        sessionId={sessionId}
        path={artifact.path}
      />
      <div className="artifact-preview">
        {loading ? (
          <PreviewFeedback state="loading" message={t("common.loading")} />
        ) : error || content?.error ? (
          <PreviewFeedback state="error" message={error || content?.error || ""} onRetry={() => { void onReload(); }} />
        ) : !content ? (
          <PreviewFeedback state="error" message={t("artifacts.previewUnavailable", undefined, "Preview unavailable.")} onRetry={() => { void onReload(); }} />
        ) : content.kind === "html" ? (
          // Untrusted agent/user content: fully locked frame — no script, no same-origin.
          // An escaped artifact must never reach the main webview's origin, where the
          // sidecar token and the native bridge live (P0 security fix 2026-08-25).
          <iframe
            key={`${artifact.path}-${reloadKey}`}
            sandbox=""
            className="artifact-frame"
            srcDoc={content.content || ""}
            title={artifact.path}
          />
        ) : content.kind === "markdown" ? (
          <div className="artifact-md">
            <Markdown text={content.content || ""} />
          </div>
        ) : content.kind === "image" ? (
          <img className="artifact-image" src={content.data_url} alt={artifact.name} />
        ) : content.kind === "pdf" ? (
          <PdfViewer dataUrl={content.data_url || ""} />
        ) : content.kind === "csv" ? (
          <CsvTable text={content.content || ""} />
        ) : content.kind === "sheet" ? (
          <SheetViewer sheets={content.sheets || []} />
        ) : content.kind === "folder" ? (
          // A linked directory (e.g. a skill package): render the listing, click through.
          <div className="artifact-folderlist" data-testid="artifact-folder">
            {(content.entries || []).map((e) => (
              <button
                key={e.name}
                className="artifact-folder-row ds-rail-item"
                onClick={() => onOpenEntry?.(`${artifact.path.replace(/\/+$/, "")}/${e.name}`)}
              >
                <Icon name={e.dir ? "folder" : "file"} size={14} />
                <span className="artifact-folder-name">{e.name}</span>
                {!e.dir && <span className="artifact-folder-size">{formatBytes(e.size)}</span>}
              </button>
            ))}
            {!content.entries?.length && <div className="rail-muted">{t("artifacts.emptyFolder")}</div>}
          </div>
        ) : content.kind === "office" ? (
          <div className="artifact-open-prompt">
            <Icon name="panelOpen" size={28} />
            <p>{t("artifacts.officeNoPreview", { type: /\.pptx?$/i.test(artifact.name) ? "PowerPoint" : /\.xlsx?$/i.test(artifact.name) ? "Excel" : "Word" })}</p>
            <Button size="sm" onClick={() => revealArtifact(sessionId, artifact.path, "open")}>
              {t("artifacts.openInDefaultApp")}
            </Button>
          </div>
        ) : (
          <pre className="artifact-code">{content.content}</pre>
        )}
      </div>
    </div>
  );
}

const MAX_TABLE_ROWS = 500;

function GridTable({ rows, note }: { rows: unknown[][]; note?: string }) {
  const { t } = useI18n();
  const [head, ...body] = rows;
  return (
    <div className="artifact-tablewrap">
      <table className="artifact-table">
        {head && (
          <thead>
            <tr>{head.map((c, i) => <th key={i}>{String(c ?? "")}</th>)}</tr>
          </thead>
        )}
        <tbody>
          {body.slice(0, MAX_TABLE_ROWS).map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{String(c ?? "")}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {(note || body.length > MAX_TABLE_ROWS) && (
        <div className="rail-muted artifact-table-note">
          {note}
          {body.length > MAX_TABLE_ROWS ? t("artifacts.showingRows", { max: MAX_TABLE_ROWS, total: body.length }) : ""}
        </div>
      )}
    </div>
  );
}

// Minimal RFC-4180-ish CSV parsing: isQuoted fields, escaped quotes, CRLF. TSV via tab sniffing.
function parseCsv(text: string): string[][] {
  const delim = text.includes("\t") && !text.split("\n")[0]?.includes(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let isQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (isQuoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else isQuoted = false;
      } else cell += ch;
    } else if (ch === '"') isQuoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ""));
}

function CsvTable({ text }: { text: string }) {
  const { t } = useI18n();
  const rows = parseCsv(text);
  if (!rows.length) return <div className="rail-muted artifact-table-note">{t("artifacts.emptyFile")}</div>;
  return <GridTable rows={rows} />;
}

// xlsx/xls preview: the workbook is parsed server-side into a bounded JSON payload
// (see services/server/sheet_preview.py) — this component only renders it. Sheet tabs +
// a capped grid; real spreadsheet work belongs in Numbers/Excel via "Open in default app".
// WKWebView has no inline PDF plugin (<embed> shows a gray pane in the Tauri shell), so we
// rasterize pages with pdf.js onto stacked canvases (lazy-chunked like the sheet viewer).
// Pages are VIRTUALIZED (IntersectionObserver, ±2 around the viewport): placeholder slots
// reserve scroll space and only nearby pages rasterize, so a few-hundred-page document
// doesn't allocate hundreds of full-page bitmaps up front.
const PDF_RENDER_MARGIN = 2; // pages rendered beyond the visible one

function PdfViewer({ dataUrl }: { dataUrl: string }) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [isLoading, setLoading] = useState(true);
  const [retryKey, setRetryKey] = useState(0);
  const holder = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let observer: IntersectionObserver | null = null;
    let docRef: { destroy?: () => void } | null = null;
    setError("");
    setLoading(true);
    const base64 = dataUrl.split(",")[1] || "";
    import("pdfjs-dist")
      .then(async (pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        // pdfjs-dist v5+: only the loading task has destroy(); the doc no longer does.
        const loadingTask = pdfjs.getDocument({ data: bytes });
        const doc = await loadingTask.promise;
        const el = holder.current;
        if (cancelled || !el) {
          void loadingTask.destroy();
          return;
        }
        docRef = loadingTask;
        el.innerHTML = "";
        const width = el.clientWidth || 640;
        const dpr = window.devicePixelRatio || 1;

        // Page 1 defines the slot geometry (aspect ratio) for every page — good
        // enough scroll estimation without loading each page's real viewport.
        const firstBase = (await doc.getPage(1)).getViewport({ scale: 1 });
        const estHeight = Math.round((firstBase.height / firstBase.width) * width);
        const slots = new Map<number, HTMLElement>();
        const pending = new Set<number>();
        const rendering = new Set<number>();
        for (let i = 1; i <= doc.numPages; i++) {
          const slot = document.createElement("div");
          slot.className = "artifact-pdf-slot";
          slot.style.height = `${estHeight}px`;
          slot.dataset.page = String(i);
          el.appendChild(slot);
          slots.set(i, slot);
          pending.add(i);
        }
        setLoading(false);

        const renderPage = async (pageNum: number) => {
          if (!pending.has(pageNum) || rendering.has(pageNum)) return;
          rendering.add(pageNum);
          try {
            const page = await doc.getPage(pageNum);
            if (cancelled) return;
            const base = page.getViewport({ scale: 1 });
            const scale = (width / base.width) * dpr;
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            canvas.className = "artifact-pdf-page";
            // pdfjs-dist v5+: render takes the canvas itself, not a 2D context.
            await page.render({ canvas, viewport }).promise;
            const slot = slots.get(pageNum);
            if (cancelled || !slot) return;
            slot.replaceChildren(canvas);
            slot.style.height = `${Math.round(viewport.height / dpr)}px`;
            pending.delete(pageNum);
          } finally {
            rendering.delete(pageNum);
          }
        };

        observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const pageNum = Number((entry.target as HTMLElement).dataset.page);
              for (let p = pageNum - PDF_RENDER_MARGIN; p <= pageNum + PDF_RENDER_MARGIN; p++) {
                void renderPage(p);
              }
            }
          },
          { root: el.closest(".rail-scroll, .artifact-pdfjs") ?? null, rootMargin: "200px" },
        );
        for (const slot of slots.values()) observer.observe(slot);
      })
      .catch((e) => !cancelled && setError(String(e?.message || e)));
    return () => {
      cancelled = true;
      observer?.disconnect();
      docRef?.destroy?.();
    };
  }, [dataUrl, retryKey]);

  if (error) return <PreviewFeedback state="error" message={t("artifacts.pdfError", { error })} onRetry={() => setRetryKey((v) => v + 1)} />;
  return (
    <div className="artifact-pdfjs">
      {isLoading && <PreviewFeedback state="loading" message={t("artifacts.renderingPdf")} />}
      <div ref={holder} />
    </div>
  );
}

function SheetViewer({ sheets }: { sheets: NonNullable<ArtifactContent["sheets"]> }) {
  const { t } = useI18n();
  const [active, setActive] = useState(0);
  const sheet = sheets[active];
  if (!sheet) return <div className="rail-muted artifact-table-note">{t("artifacts.emptySheet")}</div>;
  return (
    <div className="sheet-viewer">
      {sheets.length > 1 && (
        <div className="sheet-tabs">
          <SegmentedControl
            label={t("artifacts.sheets", undefined, "Sheets")}
            className="ds-sheet-switch"
            value={String(active)}
            options={sheets.map((s, i) => ({ value: String(i), label: s.name }))}
            onChange={(value) => setActive(Number(value))}
          />
        </div>
      )}
      {sheet.rows.length ? (
        <GridTable
          rows={sheet.rows}
          note={sheet.truncated ? t("artifacts.showingRows", { max: MAX_TABLE_ROWS, total: sheet.total_rows - 1 }) : undefined}
        />
      ) : (
        <div className="rail-muted artifact-table-note">{t("artifacts.emptySheet")}</div>
      )}
    </div>
  );
}
