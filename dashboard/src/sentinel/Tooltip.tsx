import {
  arrow,
  autoUpdate,
  flip,
  FloatingArrow,
  FloatingDelayGroup,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  useDelayGroup,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useMergeRefs,
  useRole,
  type Placement,
  type ReferenceType,
} from '@floating-ui/react';
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './icons';
import type { ChartTooltipModel } from './tooltipFormat';
import './tooltip.css';

const arrowHeight = 6;
const arrowWidth = 10;

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <FloatingDelayGroup delay={{ open: 80, close: 40 }}>{children}</FloatingDelayGroup>;
}

type TriggerProps = Record<string, unknown> & { ref?: React.Ref<Element> };

/**
 * Unified hover/focus tooltip built on @floating-ui/react.
 * Renders in a portal with arrow, flip/shift, 8 px offset, 80 ms hover delay
 * (instant between siblings via FloatingDelayGroup), keyboard focus & Esc dismiss.
 * Never contains interactive controls.
 */
export function Tooltip({
  content,
  placement = 'top',
  disabled = false,
  children,
}: {
  content: ReactNode;
  placement?: Placement;
  disabled?: boolean;
  children: ReactElement<TriggerProps>;
}) {
  const [open, setOpen] = useState(false);
  const arrowRef = useRef<SVGSVGElement | null>(null);
  const id = useId();
  const active = !disabled && content !== null && content !== undefined && content !== '';

  const { refs, floatingStyles, context, placement: resolved, isPositioned } = useFloating({
    open: active && open,
    strategy: 'fixed',
    onOpenChange: setOpen,
    placement,
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({ fallbackAxisSideDirection: 'start', padding: 8 }),
      shift({ padding: 8 }),
      arrow({ element: arrowRef, padding: 6 }),
    ],
  });

  const { delay } = useDelayGroup(context, { id });
  const hover = useHover(context, { move: false, delay });
  const focus = useFocus(context);
  const dismiss = useDismiss(context, { referencePress: true });
  const role = useRole(context, { role: 'tooltip' });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role]);

  const childRef = isValidElement(children) ? (children.props as TriggerProps).ref : undefined;
  const mergedRef = useMergeRefs([refs.setReference as React.Ref<Element>, childRef]);

  if (!active) return children;

  const side = resolved.split('-')[0];
  const trigger = cloneElement(children, getReferenceProps({
    ...(children.props as Record<string, unknown>),
    ref: mergedRef,
  }) as TriggerProps);

  return (
    <>
      {trigger}
      {open && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            style={{
              ...floatingStyles,
              visibility: isPositioned ? 'visible' : 'hidden',
              pointerEvents: 'none',
              zIndex: 90,
            }}
            {...getFloatingProps()}
          >
            <div className="s-tip s-tip-simple" data-side={side}>
              {content}
              <FloatingArrow
                ref={arrowRef}
                context={context}
                width={arrowWidth}
                height={arrowHeight}
                tipRadius={1}
                className="s-tip-arrow"
              />
            </div>
          </div>
        </FloatingPortal>
      )}
    </>
  );
}

function TooltipBody({ model, pinned, onClose }: { model: ChartTooltipModel; pinned: boolean; onClose?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  function copy() {
    const text = model.actions?.copyText ?? model.title;
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
  }

  return (
    <>
      <div className="s-tip-head">
        <div>
          <strong className="s-tip-title">{model.title}</strong>
          {model.subtitle && <span className="s-tip-subtitle">{model.subtitle}</span>}
        </div>
        {pinned && onClose && (
          <button type="button" className="s-tip-close" aria-label="Close inspector" onClick={onClose}>
            <Icon name="close" />
          </button>
        )}
      </div>

      {model.rows.length > 0 && (
        <div className="s-tip-rows">
          {model.rows.map((row, index) => (
            <div key={`${row.label}-${index}`} className="s-tip-row" data-outcome={row.outcome}>
              <span className="s-tip-row-label">
                {row.marker !== 'none' && (
                  <i
                    className="s-tip-marker"
                    data-marker={row.marker}
                    style={row.color ? ({ '--tip-color': row.color } as CSSProperties) : undefined}
                    aria-hidden="true"
                  />
                )}
                {row.label && <span>{row.label}</span>}
              </span>
              <span className="s-tip-row-val">
                <b>{row.formattedValue ?? row.value}</b>
                {row.unit && <span>{row.unit}</span>}
                {row.share !== undefined && <small>({row.share}%)</small>}
              </span>
            </div>
          ))}
        </div>
      )}

      {model.total && (
        <div className="s-tip-total">
          <span>Total</span>
          <span>
            <b>{model.total.formattedValue}</b> {model.total.unit}
          </span>
        </div>
      )}

      {model.context && <p className="s-tip-context">{model.context}</p>}

      {!pinned && model.hint && <p className="s-tip-hint">{model.hint}</p>}

      {pinned && model.actions && (
        <div className="s-tip-actions">
          {model.actions.inboxHref && (
            <Link className="s-tip-action is-primary" to={model.actions.inboxHref} onClick={onClose}>
              {model.actions.inboxLabel ?? 'Open in Inbox'} <Icon name="arrow" />
            </Link>
          )}
          {model.actions.onFilter ? (
            <button
              type="button"
              className="s-tip-action"
              onClick={() => {
                model.actions?.onFilter?.();
                onClose?.();
              }}
            >
              <Icon name="filter" /> {model.actions.filterLabel ?? 'Filter to this'}
            </button>
          ) : model.actions.filterHref ? (
            <Link className="s-tip-action" to={model.actions.filterHref} onClick={onClose}>
              <Icon name="filter" /> {model.actions.filterLabel ?? 'Filter to this'}
            </Link>
          ) : null}
          {model.actions.links?.map(({ href, label }) => (
            <Link key={href} className="s-tip-action" to={href} onClick={onClose}>{label}</Link>
          ))}
          {model.actions.copyText && (
            <button type="button" className="s-tip-action" onClick={copy}>
              <Icon name={copied ? 'check' : 'copy'} /> {copied ? 'Copied' : 'Copy'}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Keeps the previous hover target alive for `ms` after it goes null, unless the inspector is pinned. */
export function useLingeringTarget<T>(target: T | null, suspended: boolean, ms = 90) {
  const [kept, setKept] = useState<T | null>(null);
  useEffect(() => {
    if (target && !suspended) { setKept(target); return; }
    const timer = window.setTimeout(() => setKept(null), suspended ? 0 : ms);
    return () => window.clearTimeout(timer);
  }, [target, suspended, ms]);
  return kept;
}

export type ChartTooltipTarget = {
  anchor: ReferenceType;
  model: ChartTooltipModel;
  placement?: Placement;
  returnFocusTo?: HTMLElement | SVGElement | null;
};

/**
 * Shared chart tooltip + click-to-pin inspector layer.
 * - Hover tooltip is one single floating element that glides across marks without flicker
 *   and never contains interactive controls.
 * - Click-to-pin opens a focus-managed popover with Open in Inbox, Filter to this, and Copy,
 *   closing on Esc or outside click.
 */
export function ChartFloatingTooltip({
  hover,
  pinned,
  onClosePinned,
}: {
  hover: ChartTooltipTarget | null;
  pinned: ChartTooltipTarget | null;
  onClosePinned: () => void;
}) {
  const hoverArrow = useRef<SVGSVGElement | null>(null);
  const pinArrow = useRef<SVGSVGElement | null>(null);
  // One tooltip element glides between marks. When the pointer leaves one mark and enters the next,
  // `hover` is briefly null: keep the last target for a moment so the element is not unmounted
  // (no flicker at mark edges). A pinned inspector hides it at once.
  const lingering = useLingeringTarget(hover, !!pinned);
  const shownHover = pinned ? null : (hover ?? lingering);
  const hoverVisible = !!shownHover;

  const hoverFloat = useFloating<ReferenceType>({
    open: hoverVisible,
    strategy: 'fixed',
    elements: { reference: (shownHover?.anchor ?? null) as Element | null },
    placement: shownHover?.placement ?? 'top',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({ fallbackAxisSideDirection: 'start', padding: 8 }),
      shift({ padding: 8 }),
      arrow({ element: hoverArrow, padding: 6 }),
    ],
  });

  useLayoutEffect(() => {
    if (hoverVisible && shownHover?.anchor) {
      hoverFloat.refs.setPositionReference(shownHover.anchor);
      hoverFloat.update();
    }
  }, [hoverVisible, shownHover?.anchor, hoverFloat.refs, hoverFloat.update]);

  // Transitions start only after the first position is applied, so the tooltip never flies in from the corner.
  const [glide, setGlide] = useState(false);
  useEffect(() => {
    if (!hoverVisible) setGlide(false);
    else if (hoverFloat.isPositioned) setGlide(true);
  }, [hoverVisible, hoverFloat.isPositioned]);

  const closePinned = (restoreFocus = false) => {
    const returnTo = pinned?.returnFocusTo;
    onClosePinned();
    if (restoreFocus && returnTo?.isConnected) {
      requestAnimationFrame(() => returnTo.focus({ preventScroll: true }));
    }
  };

  const pinFloat = useFloating<ReferenceType>({
    open: !!pinned,
    strategy: 'fixed',
    elements: { reference: (pinned?.anchor ?? null) as Element | null },
    onOpenChange: (next, _event, reason) => {
      if (!next) closePinned(reason === 'escape-key');
    },
    placement: pinned?.placement ?? 'top',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(10),
      flip({ fallbackAxisSideDirection: 'start', padding: 10 }),
      shift({ padding: 10 }),
      arrow({ element: pinArrow, padding: 8 }),
    ],
  });

  useLayoutEffect(() => {
    if (pinned?.anchor) {
      pinFloat.refs.setPositionReference(pinned.anchor);
      pinFloat.update();
    }
  }, [pinned?.anchor, pinFloat.refs, pinFloat.update]);

  const pinDismiss = useDismiss(pinFloat.context, {
    outsidePress: true,
    escapeKey: true,
  });
  const pinRole = useRole(pinFloat.context, { role: 'dialog' });
  const pinInteractions = useInteractions([pinDismiss, pinRole]);

  return (
    <FloatingPortal>
      {hoverVisible && shownHover && (
        <div
          ref={hoverFloat.refs.setFloating}
          className="s-tip-glide"
          data-glide={glide || undefined}
          style={{
            ...hoverFloat.floatingStyles,
            visibility: hoverFloat.isPositioned ? 'visible' : 'hidden',
            pointerEvents: 'none',
            zIndex: 90,
          }}
        >
          <div
            role="tooltip"
            className="s-tip s-tip-chart"
            data-zero={shownHover.model.zero || undefined}
            data-side={hoverFloat.placement.split('-')[0]}
          >
            <TooltipBody model={shownHover.model} pinned={false} />
            <FloatingArrow
              ref={hoverArrow}
              context={hoverFloat.context}
              width={arrowWidth}
              height={arrowHeight}
              tipRadius={1}
              className="s-tip-arrow"
            />
          </div>
        </div>
      )}

      {pinned && (
        <FloatingFocusManager context={pinFloat.context} modal={false} returnFocus={false}>
          <div
            ref={pinFloat.refs.setFloating}
            style={{
              ...pinFloat.floatingStyles,
              visibility: pinFloat.isPositioned ? 'visible' : 'hidden',
              zIndex: 95,
            }}
            aria-label={`${pinned.model.title} details`}
            {...pinInteractions.getFloatingProps()}
          >
            <div
              className="s-tip s-tip-popover"
              data-side={pinFloat.placement.split('-')[0]}
            >
              <TooltipBody model={pinned.model} pinned onClose={() => closePinned(true)} />
              <FloatingArrow
                ref={pinArrow}
                context={pinFloat.context}
                width={arrowWidth}
                height={arrowHeight}
                tipRadius={1}
                className="s-tip-arrow"
              />
            </div>
          </div>
        </FloatingFocusManager>
      )}
    </FloatingPortal>
  );
}
