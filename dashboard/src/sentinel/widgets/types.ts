import type { ReactNode } from 'react';
import type { IconName } from '../icons';

export const sizes = ['S', 'M', 'L', 'XL'] as const;
export type Size = typeof sizes[number];
export type Box = { w: number; h: number };
/** Grid units on a 12-column board. Other breakpoints derive from these (see `layout.ts`). */
export type SizeSpec = { min: Box; default: Box; max: Box };
export type Settings = Record<string, string>;

export type SettingField = {
  key: string;
  label: string;
  options: { value: string; label: string }[];
  default: string;
};

export const categories = ['Triage', 'Sensitive data', 'AI tools', 'People', 'EDR', 'Coverage'] as const;
export type Category = typeof categories[number];

/** What a widget's renderer knows about where it is drawn. */
export type WidgetContext = {
  /** Instance id on the board (`preview` in the gallery). */
  instance: string;
  /** Size bucket from the live grid footprint: S statistic, M compact plot, L/XL full chart. */
  size: Size;
  /** Debounced pixel size of the widget body, for renderers that draw to exact pixels. */
  width: number;
  height: number;
  settings: Settings;
  setSetting: (key: string, value: string) => void;
  preview: boolean;
};

/**
 * One widget module. The board, the gallery and the import validator only use this interface.
 * Adding a widget means adding one file in `widgets/modules/` that default-exports `defineWidget({...})`.
 */
export type WidgetModule<Data = unknown> = {
  type: string;
  title: string;
  description: string;
  category: Category;
  icon: IconName;
  /** Gallery and template ordering. */
  order: number;
  sizes: SizeSpec;
  /** Optional preset footprints for S/M/L/XL; missing ones derive from min/default/max. */
  presets?: Partial<Record<Size, Box>>;
  settings: SettingField[];
  /** Kept registered so saved boards still render it, but not offered in the gallery (R4). */
  hidden?: boolean;
  /** Several instances on one board (analytics with different settings). Summary cards are single. */
  multiple?: boolean;
  /** Gathers what the widget needs. Called as a hook, so it may use React Query hooks. */
  useData: (settings: Settings) => Data;
  render: (data: Data, context: WidgetContext) => ReactNode;
};

export function defineWidget<Data>(module: WidgetModule<Data>): WidgetModule<Data> {
  return module;
}
