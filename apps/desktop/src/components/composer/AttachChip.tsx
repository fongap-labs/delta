import { useI18n } from "@delta/i18n/I18nContext";
import type { Attachment } from "../../types";
import { Icon } from "../Icon";

// A row in the "+" attach menu.
export function attachItem(icon: "image" | "file" | "fileCode", label: string, onClick: () => void) {
  return (
    <button
      className="w-full flex items-center gap-2.5 px-3 py-1.5 text-[13px] text-left hover:bg-bg"
      onClick={onClick}
    >
      <Icon name={icon} size={15} className="shrink-0 text-muted" /> {label}
    </button>
  );
}

export function AttachChip({ a, onRemove }: { a: Attachment; onRemove: () => void }) {
  const { t } = useI18n();
  return (
    <div className={"attach-chip" + (a.kind === "image" ? " img" : "")}>
      {a.kind === "image" ? (
        <img src={a.data_url} alt={a.name} />
      ) : (
        <>
          <Icon name="file" size={13} />
          <span className="attach-name">{a.name}</span>
        </>
      )}
      <button className="attach-x" onClick={onRemove} title={t("common.remove", undefined, "Remove")}>
        ✕
      </button>
    </div>
  );
}
