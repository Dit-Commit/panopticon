import type { Settings, SizeSpec, WidgetModule } from './types';

// Every file in ./modules default-exports one widget. Nothing else lists widgets.
const found = import.meta.glob<{ default: WidgetModule }>('./modules/*.tsx', { eager: true });

export const widgets: WidgetModule[] = Object.values(found).map((module) => module.default)
  .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
const byType = new Map(widgets.map((widget) => [widget.type, widget]));

export const getWidget = (type: string) => byType.get(type);
export const isWidgetType = (type: unknown): type is string => typeof type === 'string' && byType.has(type);

const fallbackSpec: SizeSpec = { min: { w: 3, h: 3 }, default: { w: 6, h: 5 }, max: { w: 12, h: 12 } };
export const specOf = (type: string) => byType.get(type)?.sizes ?? fallbackSpec;

/** Saved settings with unknown keys and values dropped and defaults filled in. */
export function settingsFor(type: string, saved: Settings | undefined): Settings {
  const module = byType.get(type);
  const result: Settings = {};
  for (const field of module?.settings ?? []) {
    const value = saved?.[field.key];
    result[field.key] = field.options.some((option) => option.value === value) ? value! : field.default;
  }
  return result;
}

/** Only values that differ from the defaults are stored and exported. */
export function changedSettings(type: string, settings: Settings): Settings {
  const module = byType.get(type);
  const result: Settings = {};
  for (const field of module?.settings ?? []) if (settings[field.key] !== undefined && settings[field.key] !== field.default) result[field.key] = settings[field.key];
  return result;
}
