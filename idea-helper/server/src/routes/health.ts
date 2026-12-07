// 상태 확인: GET /health, GET /
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context.js';

export function healthRoutes(app: FastifyInstance, { config, db, ai, stats }: Ctx) {
  // 수업 배포 서버가 확인하는 모양: status가 ok이고 database가 up이어야 배포 성공
  app.get('/common/health', async (_req, reply) => {
    try {
      const r = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM categories WHERE kind = 'default'");
      const ready = r.rows[0].n >= 3;
      return reply.status(ready ? 200 : 503).send({ status: ready ? 'ok' : 'degraded', database: 'up', aiMode: ai.name });
    } catch (e) {
      app.log.error(e);
      return reply.status(503).send({ status: 'degraded', database: 'down', aiMode: ai.name });
    }
  });
  app.get('/health', async () => {
    const r = await db.query<{ done: number; total: number }>('SELECT count(vec)::int AS done, count(*)::int AS total FROM words');
    return { ok: true, db: db.kind, ai: ai.name, wordVectors: r.rows[0], stats };
  });
  // 앱 화면을 함께 보여 줄 때(WEB_DIR)는 '/'가 화면이다
  if (!config.webDir) app.get('/', async () => ({ name: '아이디어 보조 어플 API 서버', health: '/health', ai: ai.name === 'mock' ? '예시 모드 (GEMINI_API_KEY 없음)' : 'gemini' }));
}
