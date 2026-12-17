import { useEffect, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import { getProductInfo, openExternal, type ProductInfo } from "../../tauri";
import { Icon } from "../Icon";
import { PanelHead } from "../IntegrationsView";
import { CARD } from "./shared";

const FONGAP_LABS_URL = "https://labs.fongap.com";

export function AboutSection() {
  const { t } = useI18n();
  const [info, setInfo] = useState<ProductInfo | null>(null);

  useEffect(() => {
    let isAlive = true;
    const fallback: ProductInfo = { edition: "base", label: "Delta", version: "" };
    getProductInfo()
      .then((value) => {
        if (isAlive) setInfo(value ?? fallback);
      })
      .catch(() => {
        if (isAlive) setInfo(fallback);
      });
    return () => {
      isAlive = false;
    };
  }, []);

  const label = info?.label || "Delta";
  const version = info?.version ? `v${info.version}` : "—";

  return (
    <section>
      <PanelHead title={t("settings.about.title")} sub={t("settings.about.sub")} />
      <div className={CARD + " mt-4 p-5"}>
        <div className="flex items-center gap-3">
          <Icon name="logo" size={28} />
          <div>
            <div className="text-[20px] font-semibold text-ink" data-testid="product-edition">
              {label}
            </div>
            <div className="text-[12.5px] text-muted">
              {t("settings.about.version", undefined, "Version")} {version}
            </div>
          </div>
        </div>
        <div className="mt-4 text-[12.5px] text-muted" data-testid="about-maker">
          <span>{t("settings.about.maker", undefined, "Developed by Fongap Labs")}</span>
          {" · "}
          <a
            href={FONGAP_LABS_URL}
            className="text-ink underline underline-offset-2"
            data-testid="about-website"
            onClick={(event) => {
              event.preventDefault();
              openExternal(FONGAP_LABS_URL);
            }}
          >
            {FONGAP_LABS_URL.replace(/^https:\/\//, "")}
          </a>
        </div>
        <p className="mt-3 text-[12.5px] text-muted">
          {t(
            "settings.about.editionHint",
            undefined,
            "Delta Pro appears when the Delta Suite extension is installed and active."
          )}
        </p>
      </div>
    </section>
  );
}
