// Build/start-এর আগে data/questions.db না থাকলে data/questions.db.gz থেকে ডিকম্প্রেস করে নেয়।
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = path.join(ROOT, 'data', 'questions.db');
const GZ_PATH = path.join(ROOT, 'data', 'questions.db.gz');

if (!fs.existsSync(GZ_PATH)) {
    if (fs.existsSync(DB_PATH)) {
        console.log('ℹ️  data/questions.db already present.');
        process.exit(0);
    }
    console.log('⚠️  data/questions.db.gz not found — runtime will fall back to Turso.');
    process.exit(0);
}

const gzStat = fs.statSync(GZ_PATH);
const needsExtract = !fs.existsSync(DB_PATH) || fs.statSync(DB_PATH).mtimeMs < gzStat.mtimeMs;

if (needsExtract) {
    const t0 = Date.now();
    const out = zlib.gunzipSync(fs.readFileSync(GZ_PATH));
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, out);
    console.log(
        `✅ Extracted data/questions.db (${(out.length / (1024 * 1024)).toFixed(2)} MB) in ${Date.now() - t0}ms`
    );
} else {
    console.log('✅ data/questions.db is up to date.');
}
