export interface UiExtensionPanel {
  source: string;
  slot: string;
  title: string;
  content?: string;
}

// The composer's host-owned UI extension slot. Extensions contribute bounded,
// script-free content; this component decides where and how it is drawn.
export function ComposerUiExtensions({ panels }: { panels: UiExtensionPanel[] }) {
  if (!panels.length) return null;
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="composer-ui-extensions">
      {panels.map((panel, index) => (
        <div
          className="ds-card px-3 py-2"
          data-testid="composer-ui-extension"
          key={`${panel.source}-${index}`}
        >
          <div className="text-[12.5px] font-medium text-ink">{panel.title}</div>
          {panel.content && (
            <div className="mt-0.5 whitespace-pre-wrap text-[12px] text-muted">
              {panel.content}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
