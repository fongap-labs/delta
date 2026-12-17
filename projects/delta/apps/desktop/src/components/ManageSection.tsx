import { useI18n } from "@delta/i18n/I18nContext";
import { AgentsSection } from "./AgentsSection";
import { ExperienceSection } from "./ExperienceSection";
import { ExtensionsSection } from "./ExtensionsSection";

export type ManageSurface = "extensions" | "agents" | "experience";

// One management surface for the authorities the user curates. The sub-pages
// keep their own state and contracts; this only decides which one is shown.
export function ManageSection({
  surface,
  onSurfaceChange,
}: {
  surface: ManageSurface;
  onSurfaceChange: (surface: ManageSurface) => void;
}) {
  const { t } = useI18n();
  const tabs: { key: ManageSurface; label: string }[] = [
    { key: "extensions", label: t("settings.extensions.title", undefined, "Extensions") },
    { key: "agents", label: t("settings.agents.title", undefined, "Agents") },
    { key: "experience", label: t("settings.experience.title", undefined, "Experience") },
  ];
  return (
    <section>
      <div
        role="tablist"
        aria-label={t("settings.manage.title", undefined, "Manage")}
        className="flex items-center gap-1 border-b border-line pb-2"
      >
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={surface === tab.key}
            data-testid={`manage-tab-${tab.key}`}
            className={
              "rounded-lg px-2.5 py-1 text-[12.5px] cursor-pointer " +
              (surface === tab.key
                ? "bg-surface-2 text-ink font-medium"
                : "text-muted hover:text-ink")
            }
            onClick={() => onSurfaceChange(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className="mt-4">
        {surface === "extensions" ? (
          <ExtensionsSection />
        ) : surface === "agents" ? (
          <AgentsSection />
        ) : (
          <ExperienceSection />
        )}
      </div>
    </section>
  );
}
