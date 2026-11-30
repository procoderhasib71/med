import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createClient, type Client, type InStatement, type ResultSet } from '@libsql/client';
import { turso } from '@/lib/turso';

export type QuestionOverride = Partial<{
    question: string;
    option_a: string;
    option_b: string;
    option_c: string;
    option_d: string;
    correct_option: string;
    explanation: string;
    error: string;
}>;

// Admin যখন কোনো প্রশ্ন এডিট করে (Turso-তে সেভ হয়), তখন পরের deploy ছাড়াই যেন ছাত্ররা সাথে সাথে আপডেটেড উত্তর/ব্যাখ্যা দেখে
const questionOverrides = new Map<string, QuestionOverride>();

export function applyQuestionOverride(questionId: string, patch: QuestionOverride) {
    const prev = questionOverrides.get(questionId) || {};
    questionOverrides.set(questionId, { ...prev, ...patch });
}

export function mergeQuestionOverride<T extends { id: string }>(q: T): T {
    const patch = questionOverrides.get(q.id);
    if (!patch) return q;
    return { ...q, ...patch };
}

let localClient: Client | null = null;
let initAttempted = false;

function resolveDbPath(): string | null {
    const directPath = path.join(process.cwd(), 'data', 'questions.db');
    if (fs.existsSync(directPath)) return directPath;

    const gzPath = path.join(process.cwd(), 'data', 'questions.db.gz');
    if (fs.existsSync(gzPath)) {
        const tmpPath = path.join(os.tmpdir(), 'admcq-questions.db');
        try {
            const gzMtime = fs.statSync(gzPath).mtimeMs;
            const needExtract = !fs.existsSync(tmpPath) || fs.statSync(tmpPath).mtimeMs < gzMtime;
            if (needExtract) {
                const buf = zlib.gunzipSync(fs.readFileSync(gzPath));
                fs.writeFileSync(tmpPath, buf);
            }
            return tmpPath;
        } catch (err) {
            console.error('⚠️ Failed to extract data/questions.db.gz:', err);
        }
    }
    return null;
}

function getLocalClient(): Client | null {
    if (initAttempted) return localClient;
    initAttempted = true;
    const dbPath = resolveDbPath();
    if (!dbPath) {
        console.warn('⚠️ data/questions.db not found — falling back to Turso for question reads.');
        return null;
    }
    localClient = createClient({ url: `file:${dbPath}` });
    return localClient;
}

export const questionsDb = {
    execute: async (stmt: InStatement): Promise<ResultSet> => {
        const client = getLocalClient();
        if (!client) {
            return turso.execute(stmt);
        }
        const startTime = Date.now();
        const result = await client.execute(stmt);
        const duration = Date.now() - startTime;
        const rowCount = result.rows ? result.rows.length : 0;
        const querySql = typeof stmt === 'string' ? stmt : stmt?.sql || '';
        console.log(
            `⚡ [LOCAL QDB] ${new Date().toLocaleTimeString()} | Rows: ${rowCount} | Time: ${duration}ms | Query: ${querySql.slice(0, 70)}...`
        );
        return result;
    },
};
