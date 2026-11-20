import { label, riskLevel } from '../lib/format';
import { Tooltip } from '../sentinel/Tooltip';

const FILL = { low: 'bg-sev-low', medium: 'bg-sev-medium', high: 'bg-sev-high', critical: 'bg-sev-critical' } as const;
const TRACK = { low: 'bg-sev-low/20', medium: 'bg-sev-medium/20', high: 'bg-sev-high/20', critical: 'bg-sev-critical/20' } as const;

/** Risk score 0–100 as a meter. The number and the level word carry the meaning; color is a cue. */
export function RiskMeter({ score, wide = false }: { score: number; wide?: boolean }) {
  const level = riskLevel(score);
  return (
    <Tooltip content={`Risk score ${score} of 100 (${level})`}>
      <span className="inline-flex items-center gap-2">
        <span className="w-7 text-right font-semibold text-ink tabular-nums">{score}</span>
        <span aria-hidden className={`h-2 overflow-hidden rounded-full ${TRACK[level]} ${wide ? 'w-40' : 'w-20'}`}>
          <span className={`block h-2 rounded-full ${FILL[level]}`} style={{ width: `${Math.max(3, score)}%` }} />
        </span>
        <span className="text-xs text-ink-2">{label(level)}</span>
      </span>
    </Tooltip>
  );
}
