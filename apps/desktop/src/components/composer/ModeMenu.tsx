import { useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import { Icon } from "../Icon";
import { Toggle } from "../Toggle";

// Plan + Custom hidden for this release (owner ask 2026-07-22): Plan's approval flow isn't
// polished enough to ship, and Custom (config.toml auto-allow rules) is a power-user mode
// with no in-app explanation. The server still honors both — a session already in one of
// those modes keeps working; the picker just doesn't offer them.
// Mode identifiers stay machine-stable (discuss/interactive/auto) — labels and descriptions
// are presentation, resolved per-locale at render time via access.mode.<value>[/Desc]; the
// English kept here is the fallback until Wave 2 ships the dictionaries (§17).
const PERMISSION_OPTIONS: { value: string; label: string; desc: string }[] = [
  { value: "discuss", label: "Discuss", desc: "Chat and explore — no edits or commands" },
  { value: "interactive", label: "Ask for approval", desc: "Ask before edits and commands" },
  { value: "auto", label: "Full access", desc: "Run everything without asking" },
];

// The composer's Mode menu (§22): a quiet "Mode ⌄" chip opening the five permission options with
// the current one marked, plus — when the session supports it — the "Send approvals to Inbox"
// toggle at the bottom (the old standalone InboxControl, folded in).
export function ModeMenu({
  mode,
  onModeChange,
  unattended,
  onUnattendedChange,
}: {
  mode: string;
  onModeChange: (mode: string) => void;
  unattended?: boolean;
  onUnattendedChange?: (on: boolean) => void;
}) {
  const { t } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const current = PERMISSION_OPTIONS.find((o) => o.value === mode);
  const modeLabel = (value: string, fallbackLabel: string) =>
    t(`access.mode.${value}`, undefined, fallbackLabel);
  const modeDesc = (value: string, fallbackDesc: string) =>
    t(`access.mode.${value}Desc`, undefined, fallbackDesc);
  return (
    <div className="relative">
      {/* Borderless, and it names the CHOSEN mode (owner ask 2026-07-11, competitor composer
          comparison): "Ask for approval ⌄" not a generic "Mode ⌄" pill. aria-label stays
          "Mode" so the accessible name is stable across mode changes. */}
      <button
        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] text-muted hover:text-ink hover:bg-bg shrink-0"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={t("composer.modeAria", undefined, "Mode")}
        title={
          t("composer.modeTitle", { mode: current ? modeLabel(current.value, current.label) : mode }, `Mode: ${current ? modeLabel(current.value, current.label) : mode}`) +
          (unattended ? t("composer.modeTitleApprovals", undefined, " · approvals go to the Inbox") : "")
        }
      >
        {current ? modeLabel(current.value, current.label) : mode}
        <Icon name="chevronDown" size={11} className="text-faint" />
      </button>
      {isOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            className="absolute z-40 bottom-full mb-1 left-0 w-[260px] rounded-xl border border-line bg-panel shadow-2xl p-1.5"
            role="menu"
            data-testid="mode-menu"
          >
            {PERMISSION_OPTIONS.map((o) => (
              <button
                key={o.value}
                className="w-full flex flex-col items-start px-2.5 py-1.5 rounded-lg text-left hover:bg-bg"
                onClick={() => {
                  onModeChange(o.value);
                  setOpen(false);
                }}
              >
                <span
                  className={
                    "text-[13px] " + (o.value === mode ? "font-medium text-primary" : "text-ink")
                  }
                >
                  {modeLabel(o.value, o.label)}
                  {o.value === mode && <span className="ml-1.5">✓</span>}
                </span>
                <span className="text-[11px] text-faint leading-snug">{modeDesc(o.value, o.desc)}</span>
              </button>
            ))}
            {onUnattendedChange && (
              <>
                <div className="my-1 border-t border-line" />
                <div className="px-2.5 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="flex-1 min-w-0 text-[13px] text-ink">{t("composer.sendApprovalsInbox", undefined, "Send approvals to Inbox")}</span>
                    <Toggle
                      checked={!!unattended}
                      onChange={onUnattendedChange}
                      title={t("composer.sendApprovalsInbox", undefined, "Send approvals to the Inbox")}
                    />
                  </div>
                  <span className="block text-[11px] text-faint leading-snug mt-0.5">
                    {t("composer.sendApprovalsInboxDesc", undefined, "Approvals & questions go to the Inbox; the agent keeps working.")}
                  </span>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
