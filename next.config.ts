import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    // Firebase App Hosting / standalone build-এ লোকাল questions.db বান্ডেল নিশ্চিত করা
    outputFileTracingIncludes: {
        '/**': ['./data/questions.db', './data/questions.db.gz'],
    },
};

export default nextConfig;
