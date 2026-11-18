// Validates API responses against contract/schemas (JSON Schema 2020-12).
// Used by tests/contract.test.ts (mock backend) and scripts/check-api.mjs (a live server).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const BASE = 'https://sentinel.example/schemas/';
const here = dirname(fileURLToPath(import.meta.url));
export const CONTRACT_DIR = join(here, '..', '..', 'contract');

/** Short names for the shapes the dashboard reads → schema file + pointer. */
export const SHAPES = {
  error: 'common.schema.json#/$defs/error',
  health: 'dashboard.schema.json#/$defs/health',
  overview: 'dashboard.schema.json#/$defs/overview',
  event_page: 'dashboard.schema.json#/$defs/event_page',
  stored_event: 'dashboard.schema.json#/$defs/stored_event',
  alert: 'dashboard.schema.json#/$defs/alert',
  alert_list: 'dashboard.schema.json#/$defs/alert_list',
  endpoint: 'dashboard.schema.json#/$defs/endpoint',
  employee: 'dashboard.schema.json#/$defs/employee',
  employee_detail: 'dashboard.schema.json#/$defs/employee_detail',
  department_list: 'dashboard.schema.json#/$defs/department_list',
  ai_tool: 'dashboard.schema.json#/$defs/ai_tool',
  mcp_server: 'dashboard.schema.json#/$defs/mcp_server',
  timeseries: 'dashboard.schema.json#/$defs/timeseries',
  breakdown: 'dashboard.schema.json#/$defs/breakdown',
  policy_record: 'policy.schema.json#/$defs/record',
  policy_effective: 'policy.schema.json#/$defs/effective',
  session: 'dashboard.schema.json#/$defs/session',
  employee_reveal: 'dashboard.schema.json#/$defs/employee_reveal',
  register_response: 'register-response.schema.json',
  heartbeat_response: 'heartbeat.schema.json#/$defs/response',
  events_batch_response: 'events-batch.schema.json#/$defs/response',
};

/**
 * Returns check(shape, data, { list }) → array of readable problems ([] = valid).
 * With list: true, data must be an array and every item is checked against the shape.
 */
export function makeChecker(contractDir = CONTRACT_DIR) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  const dir = join(contractDir, 'schemas');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.schema.json'))) {
    ajv.addSchema(JSON.parse(readFileSync(join(dir, f), 'utf8')), BASE + f);
  }
  const cache = new Map();
  const validator = (shape) => {
    if (!cache.has(shape)) {
      const ref = SHAPES[shape];
      if (!ref) throw new Error(`unknown shape ${shape}`);
      const fn = ajv.getSchema(BASE + ref);
      if (!fn) throw new Error(`schema not found: ${ref}`);
      cache.set(shape, fn);
    }
    return cache.get(shape);
  };

  return function check(shape, data, { list = false } = {}) {
    const items = list ? data : [data];
    if (list && !Array.isArray(data)) return [`expected an array of ${shape}, got ${typeof data}`];
    const problems = [];
    items.forEach((item, i) => {
      const fn = validator(shape);
      if (!fn(item)) {
        for (const e of fn.errors.slice(0, 5)) {
          problems.push(`${list ? `[${i}]` : ''}${e.instancePath || '(root)'} ${e.message}${
            e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''
          }${e.params?.unevaluatedProperty ? ` (${e.params.unevaluatedProperty})` : ''}`);
        }
      }
    });
    return problems;
  };
}
