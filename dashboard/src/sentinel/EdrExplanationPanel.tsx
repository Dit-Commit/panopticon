import { useId, type CSSProperties } from 'react';
import {
  DEFAULT_FUSION_CANARY_BITS, DEFAULT_FUSION_DETECTORS, DEFAULT_FUSION_HALF_LIFE_SECONDS,
  DEFAULT_LOCAL_MODEL_BITS, DEFAULT_TAINT_READ_FIRST_WINDOW_SECONDS, detectorNames, edrDetectionTitles, type EdrExplanationModel,
} from './edrExplanation';
import { Tooltip } from './Tooltip';
import './edrExplanation.css';

const bits = (value: number) => `${value} ${Math.abs(value) === 1 ? 'bit' : 'bits'}`;
const fusionLabel = 'Reported fusion evidence';

type DetectorRow = EdrExplanationModel['rows'][number];
type PlotRow = Pick<DetectorRow, 'bits' | 'segments'>;

function EvidenceBar({ label, row, position, values, threshold, context, signed }: {
  label: string;
  row: PlotRow;
  position: (value: number) => number;
  values?: number[];
  threshold?: number;
  context?: string;
  signed?: boolean;
}) {
  const exact = bits(row.bits);
  const thresholdLabel = threshold === undefined ? null : `Default fusion threshold · ${bits(threshold)}`;
  return <div className="s-edr-bar-row">
    <Tooltip content={<>
      <strong>{label} · {exact}</strong>
      {values && values.length > 1 && <div>Findings · {values.map(bits).join(' · ')}</div>}
      {context && <div>{context}</div>}
    </>}>
      <div className="s-edr-bar" tabIndex={0}>
        <div className="s-edr-bar-label"><span>{label}</span><span>{exact}{signed && ' net'}</span></div>
        <div className="s-edr-track" aria-hidden="true">
          {row.segments.map(({ from, to }, i) => (
            <i className="s-edr-segment" key={i} style={{ insetInlineStart: `${position(from)}%`, width: `${position(to) - position(from)}%` }} />
          ))}
          <i className="s-edr-zero" />
          {signed && <i className="s-edr-net" style={{ insetInlineStart: `${position(row.bits)}%` }} />}
          {thresholdLabel && <i className="s-edr-threshold" />}
        </div>
      </div>
    </Tooltip>
    {thresholdLabel && <p className="s-edr-threshold-label">{thresholdLabel}</p>}
  </div>;
}

function EvidencePlot({ model }: { model: EdrExplanationModel }) {
  const { rows, total, axis, threshold, capped, flow } = model;
  const localModel = model.eventType === 'local_model';
  const captionId = useId();
  const noteId = useId();
  const position = (value: number) => axis.max === axis.min ? 0 : (value - axis.min) / (axis.max - axis.min) * 100;
  const zero = position(0);
  const scale = { '--edr-zero': `${zero}%`, '--edr-threshold': `${position(threshold ?? 0)}%` } as CSSProperties;
  const mixedSigns = !!total && total.min < 0 && total.max > 0;
  const fusionRules = `The default ledger counts ${DEFAULT_FUSION_DETECTORS.map((detector) => detectorNames[detector].toLowerCase()).join(', ')}. Decoy-file access contributes ${bits(DEFAULT_FUSION_CANARY_BITS)} by default. Evidence halves every ${DEFAULT_FUSION_HALF_LIFE_SECONDS} s and expires after four half-lives.`;
  const taintRules = flow && `The default window for a read followed by a connection is ${DEFAULT_TAINT_READ_FIRST_WINDOW_SECONDS} s.`;

  return <section className="s-edr-plot" aria-labelledby={captionId} aria-describedby={localModel ? noteId : undefined} style={scale}>
    <h4 id={captionId}>{threshold === undefined ? 'Standalone evidence' : 'Fusion evidence by detector'}</h4>
    {rows.length > 0 ? <>
      <div className="s-edr-axis" aria-hidden="true">
        <span>{bits(axis.min)}</span>
        {zero > 10 && zero < 90 && <span className="s-edr-axis-zero">0</span>}
        {axis.max !== axis.min && <span>{bits(axis.max)}</span>}
        {axis.max === axis.min && <span>bits</span>}
      </div>
      {rows.map((row) => <EvidenceBar key={row.label} label={row.label} row={row} position={position}
        values={row.values} context={row.label === detectorNames.taint ? taintRules : undefined} />)}
      {total && <EvidenceBar label={fusionLabel} row={total} position={position} threshold={threshold} context={fusionRules} signed={mixedSigns} />}
      <div className="sr-only">
        <table>
          <caption>Reported bits by detector and finding</caption>
          <thead><tr><th scope="col">Detector</th><th scope="col">Findings (bits)</th><th scope="col">Total (bits)</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.values.join(', ')}</td><td>{row.bits}</td></tr>)}</tbody>
          {total && <tfoot><tr><th scope="row" colSpan={2}>{fusionLabel}</th><td>{total.bits}</td></tr></tfoot>}
        </table>
      </div>
    </> : <p className="s-edr-note">No evidence bits reported.</p>}
    {capped && <p className="s-edr-note">Up to 8 findings reported</p>}
    {localModel && <p id={noteId} className="s-edr-note">Default score · {bits(DEFAULT_LOCAL_MODEL_BITS)} · unverified placeholder</p>}
  </section>;
}

export function EdrExplanation({ model, detectionTitle }: { model: EdrExplanationModel; detectionTitle?: string }) {
  const titleId = useId();
  const { chain, flow, sentence } = model;
  const leafLabel = flow?.actorLabel === 'Reported reader' ? 'Reader' : 'Reported process';
  return <figure className="s-edr-explanation" aria-labelledby={titleId}>
    <figcaption>
      <h3 id={titleId}>Why was this flagged?</h3>
      {detectionTitle && <h4>{detectionTitle}</h4>}
      <p className="s-edr-sentence">{sentence}</p>
    </figcaption>
    {chain.length ? <ol className="s-edr-lineage" role="list" aria-label="Process lineage">
      {chain.map((process, i) => <li key={i}>
        {process ? <code>{process}</code> : <span className="s-edr-unknown">Unnamed process</span>}
        {i === chain.length - 1 && <small>{leafLabel}</small>}
      </li>)}
    </ol> : <p className="s-edr-note">Process lineage unavailable</p>}
    {flow && <ol className="s-edr-flow" role="list" aria-label={edrDetectionTitles.taint_flow}>
      <li><span>Sensitive source</span><strong>{flow.source}</strong></li>
      <li><span>{flow.actorLabel}</span><code>{flow.actor}</code></li>
      <li><span>AI endpoint</span><strong>{flow.endpoint}</strong></li>
    </ol>}
    <EvidencePlot model={model} />
  </figure>;
}
