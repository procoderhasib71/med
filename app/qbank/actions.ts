'use server';

import { questionTable, tableOfId, QUESTION_TABLES } from '@/lib/questionTable';
import { questionsDb, mergeQuestionOverride } from '@/lib/questionsDb';
import { currentPlatform } from '@/lib/currentPlatform';
import { visibleSql } from '@/lib/questionVisibility';

export type Question = {
    id: string;
    subject: string;
    chapter: string;
    topic: string;
    question: string;
    option_a: string;
    option_b: string;
    option_c: string;
    option_d: string;
    correct_option: string;
    explanation: string;
    tag: string;
    source: string;
};

// ==========================================
// 🚀 SERVER-SIDE IN-MEMORY SHARED CACHE
// ==========================================
const serverQuestionCache = new Map<string, { data: Question[]; timestamp: number }>();
const serverSingleIdCache = new Map<string, Question>();

// Cache 24 hours por expire hobe (milliseconds)
const CACHE_TTL = 1000 * 60 * 60;   // ১ ঘণ্টা, যাতে বট থেকে ঠিক করা উত্তরও তাড়াতাড়ি দেখায়

// ভার্সিটি 'ক' এর প্রশ্নের শুরুতে বইয়ের ছাপা নম্বর আছে ("৯। ..."), কার্ডে নিজস্ব নম্বর থাকে বলে সেটা দেখানো হয় না
const cleanQuestion = (id: string, text: string) => (/^kha?_/.test(id) ? text.replace(/^\s*[0-9০-৯]{1,4}\s*[।.)]\s+/, '') : text);

export async function fetchFilteredQuestions(page: number, filters: any): Promise<Question[]> {
    // কোন কোর্স (সাইটের ঠিকানা বা ক্লাসরুমে বাছাই করা), শুধু সেই প্ল্যাটফর্মের প্রশ্ন
    const platform = await currentPlatform();
    const cacheKey = `${platform}_filter_${filters.subject || ''}_${filters.chapter || ''}_${filters.topic || ''}_${filters.source || ''}_${filters.varsity || ''}_${filters.year || ''}_p${page}`;

    const cachedEntry = serverQuestionCache.get(cacheKey);
    const now = Date.now();

    if (cachedEntry && (now - cachedEntry.timestamp < CACHE_TTL)) {
        return cachedEntry.data;
    }

    let sql = `SELECT * FROM ${questionTable(platform)} WHERE platform = ? AND ${visibleSql()}`;
    let args: string[] = [platform];

    if (filters.subject) {
        sql += ' AND subject = ?';
        args.push(filters.subject);
    }
    if (filters.chapter) {
        sql += ' AND chapter = ?';
        args.push(filters.chapter);
    }
    if (filters.topic) {
        sql += ' AND topic = ?';
        args.push(filters.topic);
    }
    if (filters.source) {
        sql += ' AND source = ?';
        args.push(filters.source);
    }

    if (filters.varsity) {
        sql += ' AND (tag LIKE ? OR source LIKE ?)';
        args.push(`%${filters.varsity}%`, `%${filters.varsity}%`);
    }

    if (filters.year) {
        sql += ' AND (tag LIKE ? OR source LIKE ?)';
        args.push(`%${filters.year}%`, `%${filters.year}%`);
    }

    const limit = 10;
    const offset = (page - 1) * limit;

    sql += ` ORDER BY id ASC LIMIT ${limit} OFFSET ${offset}`;

    try {
        const result = await questionsDb.execute({ sql, args });

        const questions: Question[] = result.rows.map((row) => mergeQuestionOverride({
            id: String(row.id || ''),
            subject: String(row.subject || ''),
            chapter: String(row.chapter || ''),
            topic: String(row.topic || ''),
            question: cleanQuestion(String(row.id || ''), String(row.question || '')),
            option_a: String(row.option_a || ''),
            option_b: String(row.option_b || ''),
            option_c: String(row.option_c || ''),
            option_d: String(row.option_d || ''),
            correct_option: String(row.correct_option || ''),
            explanation: String(row.explanation || ''),
            tag: String(row.tag || ''),
            source: String(row.source || ''),
        }));

        if (questions.length > 0) {
            serverQuestionCache.set(cacheKey, {
                data: questions,
                timestamp: now,
            });

            questions.forEach((q) => {
                serverSingleIdCache.set(q.id, q);
            });
        }

        return questions;
    } catch (e) {
        console.error("Fetch error:", e);
        return [];
    }
}

// ==========================================
// 🎯 SPECIFIC IDS WITH CACHE (Bookmarks / Mistakes)
// ==========================================
export async function fetchQuestionsByIds(ids: string[]): Promise<Question[]> {
    if (!ids || ids.length === 0) return [];

    const cleanIds = Array.from(new Set(ids.map(String)));
    const resultMap = new Map<string, Question>();
    const missingIds: string[] = [];

    // ১. সার্ভার মেমরি ক্যাশ থেকে চেক
    cleanIds.forEach((id) => {
        const cached = serverSingleIdCache.get(id);
        if (cached) {
            resultMap.set(id, cached);
        } else {
            missingIds.push(id);
        }
    });

    // ২. মিসিং আইডিগুলো চাঙ্ক আকারে Turso থেকে ফেচ করা (SQLite সীমা সুরক্ষা)
    if (missingIds.length > 0) {
        const CHUNK_SIZE = 50;
        // একই তালিকায় দুই টেবিলের id থাকতে পারে (বুকমার্ক, ভুলের তালিকা), তাই টেবিল ধরে আলাদা করে আনা
        const chunks: string[][] = [];
        for (const table of QUESTION_TABLES) {
            const mine = missingIds.filter((id) => tableOfId(String(id)) === table);
            for (let i = 0; i < mine.length; i += CHUNK_SIZE) chunks.push(mine.slice(i, i + CHUNK_SIZE));
        }
        for (const chunk of chunks) {
            const placeholders = chunk.map(() => '?').join(',');
            const sql = `SELECT * FROM ${tableOfId(String(chunk[0]))} WHERE id IN (${placeholders}) AND ${visibleSql()}`;

            try {
                const res = await questionsDb.execute({ sql, args: chunk });
                res.rows.forEach((row) => {
                    const q: Question = mergeQuestionOverride({
                        id: String(row.id || ''),
                        subject: String(row.subject || ''),
                        chapter: String(row.chapter || ''),
                        topic: String(row.topic || ''),
                        question: cleanQuestion(String(row.id || ''), String(row.question || '')),
                        option_a: String(row.option_a || ''),
                        option_b: String(row.option_b || ''),
                        option_c: String(row.option_c || ''),
                        option_d: String(row.option_d || ''),
                        correct_option: String(row.correct_option || ''),
                        explanation: String(row.explanation || ''),
                        tag: String(row.tag || ''),
                        source: String(row.source || ''),
                    });
                    serverSingleIdCache.set(q.id, q);
                    resultMap.set(q.id, q);
                });
            } catch (err) {
                console.error("Fetch questions by IDs chunk error:", err);
            }
        }
    }

    // ৩. মূল অ্যারের ক্রম ঠিক রেখে রিটার্ন করা
    return cleanIds.map(id => resultMap.get(id)).filter(Boolean) as Question[];
}

// ==========================================
// 🧹 MANUAL SERVER CACHE PURGE
// ==========================================
export async function clearServerCache() {
    serverQuestionCache.clear();
    serverSingleIdCache.clear();
    return { success: true, message: 'Server shared cache cleared successfully!' };
}