import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Alert, StoredEvent } from '../api/schema';
import type { Incident } from './model';
import { wasStopped } from './model';
import { allowsMotion, animateExit, captureLayout, play, pulseOutcome, settleLayout } from './motion';

const rowSelector = ':scope > li > button';
const firstRows = ':scope > li:nth-child(-n+12) > button';

function visibleRows(list: HTMLUListElement | null) {
  if (!list) return [];
  if (list.scrollTop < 60) return list.querySelectorAll<HTMLButtonElement>(firstRows);
  // Start near the scroll offset even when the keyboard is moving through a long queue.
  const children = list.children;
  let lo = 0;
  let hi = children.length;
  const top = list.getBoundingClientRect().top;
  while (lo < hi) {
    const half = (lo + hi) >>> 1;
    if (children[half].getBoundingClientRect().bottom < top) lo = half + 1;
    else hi = half;
  }
  return Array.from(children).slice(lo, lo + 12).flatMap((row) => [...row.querySelectorAll<HTMLButtonElement>('button')]);
}

export function useInboxMotion(list: RefObject<HTMLUListElement | null>, rows: Incident[], view: string, data: (Alert | StoredEvent)[] | undefined) {
  const last = useRef<{ data: typeof data; view: string; seq: number }>(undefined);
  const edit = useRef<{ before: ReturnType<typeof captureLayout>; returning?: string }>(undefined);
  useLayoutEffect(() => {
    const parent = list.current;
    const change = edit.current;
    if (change && (!change.returning || rows.some((row) => row.key === change.returning))) {
      edit.current = undefined;
      settleLayout(change.before);
      const restored = [...(parent?.querySelectorAll<HTMLButtonElement>(rowSelector) ?? [])]
        .find((row) => row.dataset.rowKey === change.returning);
      if (restored) enter(restored, true);
    }
    const previous = last.current;
    if (!data || (previous?.data === data && previous.view === view)) return;
    let seq = 0;
    for (const record of data) seq = Math.max(seq, ('event' in record ? record.event : record).seq);
    last.current = { data, view, seq };
    if (!parent || !previous || previous.view !== view || seq <= previous.seq || !allowsMotion()) return;

    const cutoff = Date.now() - 120_000;
    const candidates = parent.querySelectorAll<HTMLButtonElement>(firstRows);
    for (const node of candidates) {
      const row = rows.find((item) => item.key === node.dataset.rowKey);
      const incoming = row?.entries.find(({ event }) => event.seq > previous.seq && Date.parse(event.received_at) >= cutoff);
      if (!row || !incoming) continue;
      enter(node, row.entries.length === 1);
      if (wasStopped(incoming.event)) pulseOutcome(node.querySelector('.s-outcome'));
    }
  }, [data, list, rows, view]);

  function enter(node: HTMLElement, slide: boolean) {
    const bounds = node.getBoundingClientRect();
    if (!bounds.height || bounds.bottom < 0 || bounds.top > innerHeight) return;
    if (slide) play(node, [{ opacity: .6, transform: 'translateY(-7px)' }, { opacity: 1, transform: 'none' }]);
    play(node.querySelector('.s-row-highlight'), [{ opacity: .7 }, { opacity: 0 }], 'slow');
  }

  function remove() {
    if (!allowsMotion()) return;
    edit.current = { before: captureLayout(visibleRows(list.current)) };
    animateExit(list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]'), 'row');
  }

  function restore(key: string) {
    if (allowsMotion()) edit.current = { before: captureLayout(visibleRows(list.current)), returning: key };
  }
  return { remove, restore };
}
