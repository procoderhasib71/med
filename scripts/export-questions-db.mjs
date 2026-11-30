// Turso থেকে ৪টা প্রশ্নের টেবিল (ai_questions বাদে) লোকাল SQLite ফাইল (data/questions.db + data/questions.db.gz) এ এক্সপোর্ট করে।
// প্রশ্ন যোগ বা এডিট করার পরে চালাও: npm run export:questions
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
    const envPath = path.join(ROOT, '.env.local');
    const env = { ...process.env };
    if (fs.existsSync(envPath)) {
        for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
            const idx = trimmed.indexOf('=');
            const k = trimmed.slice(0, idx).trim();
            const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
            if (!env[k]) env[k] = v;
        }
    }
    return env;
}

const env = loadEnv();
if (!env.TURSO_DATABASE_URL || !env.TURSO_AUTH_TOKEN) {
    console.error('❌ TURSO_DATABASE_URL বা TURSO_AUTH_TOKEN পাওয়া যায়নি (.env.local চেক করো)');
    process.exit(1);
}

const remote = createClient({
    url: env.TURSO_DATABASE_URL,
    authToken: env.TURSO_AUTH_TOKEN,
});

const DATA_DIR = path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const TMP_DB = path.join(DATA_DIR, 'questions.db.tmp');
const FINAL_DB = path.join(DATA_DIR, 'questions.db');
const FINAL_GZ = path.join(DATA_DIR, 'questions.db.gz');

for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`, `${TMP_DB}-journal`]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
}

const local = createClient({ url: `file:${TMP_DB}` });

const TABLES = [
    { name: 'questions', platform: 'med' },
    { name: 'ka_questions', platform: 'ka' },
    { name: 'kha_questions', platform: 'kha' },
    { name: 'ssc_questions', platform: 'ssc' },
];

const COLS = [
    'id',
    'subject',
    'chapter',
    'topic',
    'question',
    'option_a',
    'option_b',
    'option_c',
    'option_d',
    'correct_option',
    'explanation',
    'source',
    'tag',
    'error',
    'platform',
];

const VISIBLE = "(error IS NULL OR NOT (error LIKE 'Error:%' OR error LIKE 'pre-explain error:%'))";
const BATCH_SIZE = 2000;
const INSERT_CHUNK = 200;

async function main() {
    const t0 = Date.now();
    await local.execute('PRAGMA synchronous = OFF;');
    await local.execute('PRAGMA journal_mode = MEMORY;');
    await local.execute('PRAGMA temp_store = MEMORY;');

    let grandTotal = 0;

    for (const { name, platform } of TABLES) {
        const tableStart = Date.now();
        await local.execute(`
            CREATE TABLE ${name} (
                id TEXT PRIMARY KEY,
                subject TEXT,
                chapter TEXT,
                topic TEXT,
                question TEXT,
                option_a TEXT,
                option_b TEXT,
                option_c TEXT,
                option_d TEXT,
                correct_option TEXT,
                explanation TEXT,
                source TEXT,
                tag TEXT,
                error TEXT,
                platform TEXT NOT NULL DEFAULT '${platform}'
            );
        `);

        let lastId = '';
        let count = 0;

        while (true) {
            const sql = lastId
                ? `SELECT ${COLS.join(', ')} FROM ${name} WHERE id > ? ORDER BY id ASC LIMIT ${BATCH_SIZE}`
                : `SELECT ${COLS.join(', ')} FROM ${name} ORDER BY id ASC LIMIT ${BATCH_SIZE}`;
            const res = await remote.execute({ sql, args: lastId ? [lastId] : [] });
            if (res.rows.length === 0) break;

            // Insert into local SQLite in chunks inside a transaction
            for (let i = 0; i < res.rows.length; i += INSERT_CHUNK) {
                const slice = res.rows.slice(i, i + INSERT_CHUNK);
                const placeholders = slice.map(() => `(${COLS.map(() => '?').join(',')})`).join(',');
                const args = [];
                for (const row of slice) {
                    for (const col of COLS) {
                        const val = row[col];
                        args.push(val === undefined ? null : val);
                    }
                }
                await local.execute({
                    sql: `INSERT OR REPLACE INTO ${name} (${COLS.join(', ')}) VALUES ${placeholders}`,
                    args,
                });
            }

            count += res.rows.length;
            lastId = String(res.rows[res.rows.length - 1].id);
            process.stdout.write(`\r⏳ ${name}: ${count} rows exported...`);
            if (res.rows.length < BATCH_SIZE) break;
        }

        // Fast query indexes for QBank & Admin filters
        await local.execute(`CREATE INDEX idx_${name}_filter ON ${name}(platform, subject, chapter, topic, id);`);
        await local.execute(`CREATE INDEX idx_${name}_source ON ${name}(platform, source, id);`);
        await local.execute(`CREATE INDEX idx_${name}_platform_id ON ${name}(platform, id);`);

        grandTotal += count;
        console.log(`\r✅ ${name}: ${count} rows (${((Date.now() - tableStart) / 1000).toFixed(1)}s)`);
    }

    // Export metadata table
    await local.execute(`CREATE TABLE _bundle_meta (key TEXT PRIMARY KEY, value TEXT);`);
    await local.execute({
        sql: `INSERT INTO _bundle_meta (key, value) VALUES ('exported_at', ?), ('total_questions', ?)`,
        args: [new Date().toISOString(), String(grandTotal)],
    });

    // Update app/constants/subjectCounts.json directly from local DB (0 extra Turso reads!)
    const countsOut = {};
    for (const { name, platform } of TABLES) {
        const r = await local.execute({
            sql: `SELECT subject, COUNT(*) AS n FROM ${name} WHERE platform = ? AND subject <> '' AND ${VISIBLE} GROUP BY subject ORDER BY n DESC`,
            args: [platform],
        });
        countsOut[platform] = Object.fromEntries(r.rows.map((x) => [String(x.subject), Number(x.n)]));
    }
    fs.writeFileSync(path.join(ROOT, 'app/constants/subjectCounts.json'), JSON.stringify(countsOut, null, 2) + '\n');
    console.log('✅ Updated app/constants/subjectCounts.json from local DB');

    // Compact & finalize single-file SQLite DB
    await local.execute('PRAGMA journal_mode = DELETE;');
    await local.execute('VACUUM;');
    await local.execute('ANALYZE;');
    local.close();
    remote.close();

    fs.renameSync(TMP_DB, FINAL_DB);

    const rawBytes = fs.statSync(FINAL_DB).size;
    console.log(`📦 data/questions.db: ${(rawBytes / (1024 * 1024)).toFixed(2)} MB`);

    console.log('🗜️  Compressing data/questions.db -> data/questions.db.gz ...');
    const gzBuf = zlib.gzipSync(fs.readFileSync(FINAL_DB), { level: 9 });
    fs.writeFileSync(FINAL_GZ, gzBuf);
    console.log(`📦 data/questions.db.gz: ${(gzBuf.length / (1024 * 1024)).toFixed(2)} MB`);

    console.log(`🎉 Done! Exported ${grandTotal} questions in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
    console.error('❌ Export failed:', err);
    process.exit(1);
});
