// Copies contract/examples/*.json into src/mocks/data so the Docker build context stays dashboard/.
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, '..', 'contract', 'examples');
const dst = join(root, 'src', 'mocks', 'data');
mkdirSync(dst, { recursive: true });
const files = readdirSync(src).filter((f) => f.endsWith('.json'));
for (const f of files) cpSync(join(src, f), join(dst, f));
console.log(`Copied ${files.length} examples to src/mocks/data`);
