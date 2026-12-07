// 상태 확인: GET /health, GET /
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context.js';

export function healthRoutes(app: FastifyInstance, { db, ai, stats }: Ctx) {
  app.get('/health', async () => {
    const r = await db.query<{ done: number; total: number }>('SELECT count(vec)::int AS done, count(*)::int AS total FROM words');
    return { ok: true, db: db.kind, ai: ai.name, wordVectors: r.rows[0], stats };
  });
  app.get('/', async () => ({ name: '아이디어 보조 어플 API 서버', health: '/health', ai: ai.name === 'mock' ? '예시 모드 (GEMINI_API_KEY 없음)' : 'gemini' }));
}
