# Medical Portal (AdMCQ)

Next.js 16 + Firebase App Hosting-ভিত্তিক প্রশ্নব্যাংক ও মডেল টেস্ট পোর্টাল (মেডিকেল, ভার্সিটি 'ক', ভার্সিটি 'খ' ও SSC)।

---

## Architecture: Zero-Turso-Read Question Bank

ছাত্রদের প্রশ্ন পড়ায় Turso read count **0** রাখতে এবং query latency ~1ms-এ নামিয়ে আনতে ৪টি স্ট্যাটিক প্রশ্নের টেবিল ওয়েব অ্যাপের সাথেই লোকাল SQLite ফাইল হিসেবে বান্ডেল করা আছে।

### কোন ডাটা কোথা থেকে আসে?

| ডাটার ধরন | স্টোরেজ | নোট |
| :--- | :--- | :--- |
| `questions` (med), `ka_questions`, `kha_questions`, `ssc_questions` | **Local SQLite** (`data/questions.db`) | ছাত্রদের QBank, Bookmarks, Mistakes ও Admin question picker এখান থেকে পড়ে (**0 Turso reads**, ~0–1ms) |
| `ai_questions` | **Turso** | বান্ডেলের বাইরে — আগের মতোই লাইভ Turso থেকে চলে |
| User data (`site_users`, `site_solved`, `site_mistakes`, `site_scores`, `site_reports`, `site_progress`, `live_exams`, ইত্যাদি) | **Turso** | ডাইনামিক ইউজার ডাটা সবসময় Turso-তে |
| Admin edits & AI Review (`hermes_mcq_fixes`, `hermes_mcq_explanations`) | **Turso (Master)** + **In-Memory Override** | Admin এডিট করলে Turso-তে সেভ হয় এবং সাথে সাথেই ছাত্রদের কাছে লাইভ আপডেট দেখায় |

---

## বান্ডেল সিস্টেম কীভাবে কাজ করে?

1. **Git-এ থাকে শুধু `data/questions.db.gz` (~9.5 MB)**
   - আনকম্প্রেসড `data/questions.db` (~77 MB) `.gitignore`-এ রাখা আছে যেন রিপো হালকা থাকে।
2. **Build / Dev-এ অটো-এক্সট্র্যাক্ট (`scripts/prepare-questions-db.mjs`)**
   - `npm run dev` বা `npm run build` (`prebuild`) চালালে ~80ms-এ `data/questions.db.gz` থেকে `data/questions.db` তৈরি হয়ে যায়।
   - `next.config.ts`-এ `outputFileTracingIncludes` সেট করা আছে, তাই Firebase App Hosting ডিপ্লয়মেন্টে DB ফাইল অটোমেটিক সার্ভারের সাথে বান্ডেল হয়।
3. **Runtime Reader (`lib/questionsDb.ts`)**
   - `app/qbank/actions.ts`, `app/qbank/page.tsx`, এবং `app/api/admin/questions/route.ts` সরাসরি `questionsDb.execute(...)` ব্যবহার করে।
   - টার্মিনালে `⚡ [LOCAL QDB]` লগ দেখালে বুঝতে পারবে লোকাল DB থেকেই পড়া হচ্ছে।
   - কোনো কারণে `data/questions.db` না পাওয়া গেলে `questionsDb` অটোমেটিক `turso`-তে fallback করে, অ্যাপ ক্র্যাশ করে না।

---

## প্রশ্ন এডিট ও আপডেট করার নিয়ম

### ১. Admin Panel থেকে ছোট-খাটো এডিট (Answer Fix / Report Resolve / AI Review / Explanation Approve)
- আগের মতোই Admin Panel থেকে এডিট করবে — কোনো বাড়তি কাজ নেই।
- `lib/questionAdmin.ts` এডিট করার সাথে সাথে:
  1. **Turso**-তে স্থায়ীভাবে সেভ করে (বট ও ব্যাকআপ `hermes_mcq_fixes` ঠিক থাকে)।
  2. `applyQuestionOverride(...)` কল করে সার্ভার মেমরিতে সাথে সাথেই আপডেট করে দেয়, তাই ছাত্ররা **instant** নতুন উত্তর/ব্যাখ্যা দেখতে পায়।
- **নোট:** সার্ভার রিস্টার্ট/রিডিপ্লয় হলে ইন-মেমরি ওভাররাইড রিসেট হয়ে যায়। তাই কয়েকদিন পরপর বা অনেকগুলো এডিট জমলে নিচের সিঙ্ক কমান্ডটি চালিয়ে পুশ করে দিও।

### ২. নতুন প্রশ্ন যোগ / বট (Hermes2) থেকে বাল্ক ফিক্স / পার্মানেন্ট সিঙ্ক
Turso-তে পরিবর্তন শেষ হলে এই ফোল্ডার থেকে চালাও:

```bash
npm run export:questions
```

এটি (~12 সেকেন্ডে) Turso থেকে ৪টি টেবিল এক্সপোর্ট করে:
- `data/questions.db` (লোকাল ব্যবহারের জন্য)
- `data/questions.db.gz` (Git + ডিপ্লয়ের জন্য)
- `app/constants/subjectCounts.json` (হোম পেজের বিষয়ভিত্তিক প্রশ্নসংখ্যা — ০ এক্সট্রা Turso read)

তারপর কমিট ও পুশ করলেই লাইভ সাইটে স্থায়ীভাবে আপডেট হয়ে যাবে:

```bash
git add data/questions.db.gz app/constants/subjectCounts.json
git commit -m "Sync questions bundle"
git push
```

---

## দরকারি কমান্ডসমূহ

| কমান্ড | কাজ |
| :--- | :--- |
| `npm run dev` | `questions.db` চেক/এক্সট্র্যাক্ট করে লোকাল ডেভ সার্ভার চালু করে |
| `npm run build` | `prebuild`-এ `questions.db` এক্সট্র্যাক্ট করে প্রোডাকশন বিল্ড বানায় |
| `npm run export:questions` | Turso থেকে সব প্রশ্ন (৪টি টেবিল) নতুন করে এক্সপোর্ট ও কম্প্রেস করে + `subjectCounts.json` আপডেট করে |
| `node scripts/prepare-questions-db.mjs` | ম্যানুয়ালি `data/questions.db.gz` থেকে `data/questions.db` এক্সট্র্যাক্ট করে |
| `node scripts/subject-counts.mjs` | সরাসরি Turso থেকে শুধু `subjectCounts.json` আপডেট করে |

---

## গুরুত্বপূর্ণ ফাইলসমূহ

- `lib/questionsDb.ts` — লোকাল SQLite ক্লায়েন্ট, fallback ও লাইভ Admin override লেয়ার
- `lib/turso.ts` — Turso ক্লায়েন্ট (ইউজার ডাটা, `ai_questions`, Admin রাইটস)
- `lib/questionAdmin.ts` — Admin এডিট, `hermes_mcq_fixes` ব্যাকআপ ও লাইভ override ট্রিগার
- `lib/questionTable.ts` — প্ল্যাটফর্ম অনুযায়ী টেবিল ম্যাপিং (`med`, `ka`, `kha`, `ssc`)
- `lib/questionVisibility.ts` — ভুল/অডিট-পেন্ডিং প্রশ্ন লুকানোর SQL নিয়ম
- `scripts/export-questions-db.mjs` — Turso → Local SQLite + `.gz` এক্সপোর্ট স্ক্রিপ্ট
- `scripts/prepare-questions-db.mjs` — `.gz` → `.db` অটো-এক্সট্র্যাক্ট স্ক্রিপ্ট
- `next.config.ts` — App Hosting বান্ডেলের জন্য `outputFileTracingIncludes` কনফিগ
- `apphosting.yaml` — Firebase App Hosting এনভায়রনমেন্ট সেটিংস
