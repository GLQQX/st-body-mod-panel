import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCompanionWorldbook, WORLDBOOK_NAME } from '../worldbook-builder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outPath = path.join(rootDir, 'worldbook', 'st-body-mod-worldbook.json');

const wb = buildCompanionWorldbook();
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(wb, null, 2), 'utf8');

console.log(`Generated ${WORLDBOOK_NAME}: ${Object.keys(wb.entries).length} entries -> ${outPath}`);
