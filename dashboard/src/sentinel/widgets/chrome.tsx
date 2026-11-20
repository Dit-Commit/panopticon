import { createContext, useContext } from 'react';
import { Icon } from '../icons';
import { Tooltip } from '../Tooltip';

/** What a widget's own header can ask of the frame around it. Absent in the gallery preview. */
export type WidgetChrome = { title: string; hasSettings: boolean; settingsOpen: boolean; openSettings: (anchor: HTMLElement) => void };
export const WidgetChromeContext = createContext<WidgetChrome | null>(null);

/** The gear in a widget header. Every widget header places it; it renders only when the widget has settings. */
export function WidgetSettingsButton() {
  const chrome = useContext(WidgetChromeContext);
  if (!chrome?.hasSettings) return null;
  return (
    <Tooltip content="Widget settings">
      <button
        type="button"
        className="s-icon-button s-widget-settings-button"
        aria-label={`${chrome.title} settings`}
        aria-haspopup="dialog"
        aria-expanded={chrome.settingsOpen}
        onClick={(event) => chrome.openSettings(event.currentTarget)}
      >
        <Icon name="sliders" />
      </button>
    </Tooltip>
  );
}
