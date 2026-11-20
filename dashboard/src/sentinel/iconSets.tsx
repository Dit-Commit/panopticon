import type { SVGProps } from 'react';
import type { IconName } from './icons';
import { House, Inbox, Crosshair, Users, Monitor, ShieldCheck, Search, Sun, Moon, CircleHelp, ArrowRight, ChevronRight, ChevronDown, Check, Ban, TriangleAlert, Circle, AlignCenter, X, ListFilter, Undo2, Activity, Layers, Clock, Maximize, ChartNoAxesColumnIncreasing, Ellipsis, Palette, Plus, GripVertical, MoveDiagonal, ChevronUp, Table2, SlidersHorizontal, Copy, Download, Upload, Info, Pencil, Trash2, LayoutGrid } from 'lucide-react';
import { House as FilledHouse } from '@phosphor-icons/react/House';
import { Tray as FilledTray } from '@phosphor-icons/react/Tray';
import { Crosshair as FilledCrosshair } from '@phosphor-icons/react/Crosshair';
import { Users as FilledUsers } from '@phosphor-icons/react/Users';
import { Monitor as FilledMonitor } from '@phosphor-icons/react/Monitor';
import { ShieldCheck as FilledShieldCheck } from '@phosphor-icons/react/ShieldCheck';
import { MagnifyingGlass as FilledMagnifyingGlass } from '@phosphor-icons/react/MagnifyingGlass';
import { Sun as FilledSun } from '@phosphor-icons/react/Sun';
import { Moon as FilledMoon } from '@phosphor-icons/react/Moon';
import { Question as FilledQuestion } from '@phosphor-icons/react/Question';
import { ArrowRight as FilledArrowRight } from '@phosphor-icons/react/ArrowRight';
import { CaretRight as FilledCaretRight } from '@phosphor-icons/react/CaretRight';
import { CaretDown as FilledCaretDown } from '@phosphor-icons/react/CaretDown';
import { Check as FilledCheck } from '@phosphor-icons/react/Check';
import { Prohibit as FilledProhibit } from '@phosphor-icons/react/Prohibit';
import { Warning as FilledWarning } from '@phosphor-icons/react/Warning';
import { Circle as FilledCircle } from '@phosphor-icons/react/Circle';
import { TextAlignCenter as FilledTextAlignCenter } from '@phosphor-icons/react/TextAlignCenter';
import { X as FilledX } from '@phosphor-icons/react/X';
import { FunnelSimple as FilledFunnelSimple } from '@phosphor-icons/react/FunnelSimple';
import { ArrowUUpLeft as FilledArrowUUpLeft } from '@phosphor-icons/react/ArrowUUpLeft';
import { Pulse as FilledPulse } from '@phosphor-icons/react/Pulse';
import { Stack as FilledStack } from '@phosphor-icons/react/Stack';
import { Clock as FilledClock } from '@phosphor-icons/react/Clock';
import { CornersOut as FilledCornersOut } from '@phosphor-icons/react/CornersOut';
import { ChartBar as FilledChartBar } from '@phosphor-icons/react/ChartBar';
import { DotsThree as FilledDotsThree } from '@phosphor-icons/react/DotsThree';
import { Palette as FilledPalette } from '@phosphor-icons/react/Palette';
import { Plus as FilledPlus } from '@phosphor-icons/react/Plus';
import { DotsSixVertical as FilledDotsSixVertical } from '@phosphor-icons/react/DotsSixVertical';
import { ArrowsOutSimple as FilledArrowsOutSimple } from '@phosphor-icons/react/ArrowsOutSimple';
import { CaretUp as FilledCaretUp } from '@phosphor-icons/react/CaretUp';
import { Table as FilledTable } from '@phosphor-icons/react/Table';
import { SlidersHorizontal as FilledSliders } from '@phosphor-icons/react/SlidersHorizontal';
import { Copy as FilledCopy } from '@phosphor-icons/react/Copy';
import { DownloadSimple as FilledDownload } from '@phosphor-icons/react/DownloadSimple';
import { UploadSimple as FilledUpload } from '@phosphor-icons/react/UploadSimple';
import { Info as FilledInfo } from '@phosphor-icons/react/Info';
import { PencilSimple as FilledPencil } from '@phosphor-icons/react/PencilSimple';
import { Trash as FilledTrash } from '@phosphor-icons/react/Trash';
import { SquaresFour as FilledSquares } from '@phosphor-icons/react/SquaresFour';

const outline = {
  today: House,
  inbox: Inbox,
  tools: Crosshair,
  people: Users,
  devices: Monitor,
  policies: ShieldCheck,
  search: Search,
  sun: Sun,
  moon: Moon,
  help: CircleHelp,
  arrow: ArrowRight,
  chevron: ChevronRight,
  down: ChevronDown,
  check: Check,
  stop: Ban,
  warning: TriangleAlert,
  dot: Circle,
  mask: AlignCenter,
  close: X,
  filter: ListFilter,
  undo: Undo2,
  activity: Activity,
  stack: Layers,
  clock: Clock,
  expand: Maximize,
  insights: ChartNoAxesColumnIncreasing,
  more: Ellipsis,
  design: Palette,
  add: Plus,
  drag: GripVertical,
  resize: MoveDiagonal,
  up: ChevronUp,
  table: Table2,
  sliders: SlidersHorizontal, copy: Copy, download: Download, upload: Upload, info: Info, edit: Pencil, trash: Trash2, grid: LayoutGrid,
};

const filled = {
  today: FilledHouse,
  inbox: FilledTray,
  tools: FilledCrosshair,
  people: FilledUsers,
  devices: FilledMonitor,
  policies: FilledShieldCheck,
  search: FilledMagnifyingGlass,
  sun: FilledSun,
  moon: FilledMoon,
  help: FilledQuestion,
  arrow: FilledArrowRight,
  chevron: FilledCaretRight,
  down: FilledCaretDown,
  check: FilledCheck,
  stop: FilledProhibit,
  warning: FilledWarning,
  dot: FilledCircle,
  mask: FilledTextAlignCenter,
  close: FilledX,
  filter: FilledFunnelSimple,
  undo: FilledArrowUUpLeft,
  activity: FilledPulse,
  stack: FilledStack,
  clock: FilledClock,
  expand: FilledCornersOut,
  insights: FilledChartBar,
  more: FilledDotsThree,
  design: FilledPalette,
  add: FilledPlus,
  drag: FilledDotsSixVertical,
  resize: FilledArrowsOutSimple,
  up: FilledCaretUp,
  table: FilledTable,
  sliders: FilledSliders, copy: FilledCopy, download: FilledDownload, upload: FilledUpload, info: FilledInfo, edit: FilledPencil, trash: FilledTrash, grid: FilledSquares,
};

export default function AlternateIcon({ name, design, ...props }: { name: Exclude<IconName, 'logo'>; design: 'lucide' | 'phosphor' } & SVGProps<SVGSVGElement>) {
  const shared = { width: 18, height: 18, 'aria-hidden': true, 'data-icon-design': design, ...props };
  if (design === 'phosphor') {
    const Glyph = filled[name];
    return <Glyph weight="fill" {...shared} />;
  }
  const Glyph = outline[name];
  return <Glyph strokeWidth={1.8} {...shared} />;
}
