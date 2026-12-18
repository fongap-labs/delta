import { useRef, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import { Icon } from "../Icon";

const REASONING_LEVELS = ["auto", "low", "high", "max"] as const;

export function ReasoningMenu({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const label = t(`nav.reasoning.${value}`, undefined, value);
  const close = () => {
    setOpen(false);
    window.requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <div className="dd" onKeyDown={(event) => {
      if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        close();
      }
    }}>
      <button
        ref={trigger}
        className="pill"
        type="button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={t("composer.reasoningAria", { level: label }, `Reasoning depth: ${label}`)}
        title={
          disabled
            ? t("composer.reasoningRunning", undefined, "Available after the current task finishes")
            : t("composer.reasoningNext", undefined, "Applies to the next message")
        }
        disabled={disabled}
        data-testid="reasoning-menu-trigger"
        onClick={() => setOpen((current) => !current)}
      >
        <span className="pill-label">{label}</span>
        <Icon name="chevronDown" size={13} className="caret" />
      </button>
      {isOpen && !disabled && (
        <>
          <div className="dd-backdrop" onClick={close} />
          <div className="dd-menu right" role="menu">
            {REASONING_LEVELS.map((level) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={value === level}
                className={"dd-item w-full text-left" + (value === level ? " sel" : "")}
                key={level}
                onClick={() => {
                  onChange(level);
                  close();
                }}
              >
                <span className="dd-label">
                  {t(`nav.reasoning.${level}`, undefined, level)}
                  {value === level && <span className="chk">✓</span>}
                </span>
                <span className="dd-desc">
                  {t(`composer.reasoning.${level}Desc`, undefined, level === "auto" ? "Use the model default" : "Adjust the speed and depth tradeoff")}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
