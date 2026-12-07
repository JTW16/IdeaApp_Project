// API 서버 조립: Fastify 설정 · 공통 오류 응답 · 화면별 API(routes/*) 등록.
// API 목록과 요청 · 응답 · 오류 형식은 idea-helper/README.md의 'API' 절에 정리되어 있다.
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { AiError } from './ai.js';
import { AppError } from './common.js';
import { createContext, type AppDeps } from './context.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { categoryRoutes } from './routes/categories.js';
import { wordRoutes } from './routes/words.js';
import { ideaRoutes } from './routes/ideas.js';
import { postRoutes } from './routes/posts.js';
import { sharePageRoutes } from './routes/share-page.js';
import { webRoutes } from './routes/web.js';

// 예전부터 app.ts에서 가져다 쓰던 이름 (테스트 등)
export { AppError, comboKey, hasBanned, normalizeText, recipeKind } from './common.js';
export type { AppDeps } from './context.js';

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, quiet } = deps;
  const base = config.basePath;
  const app = Fastify({
    logger: quiet || process.env.NODE_ENV === 'test' ? false : { level: 'info' },
    trustProxy: config.trustProxy ? (_addr: string, hop: number) => hop < config.trustProxy : false,
    rewriteUrl: (req) => {
      const url = req.url ?? '/';
      if (!base || !(url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`))) return url;
      const rest = url.slice(base.length);
      return rest.startsWith('/') ? rest : `/${rest}`;
    },
  });

  await app.register(cors, { origin: true, methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'] });
  await app.register(jwt, { secret: config.jwtSecret });

  // 모든 오류는 { error: { code, message } } 모양으로 돌려준다
  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof AiError) {
      app.log.warn(`${err.code}: ${err.message}`);
      if (err.code === 'AI_QUOTA') {
        return reply.status(429).send({ error: { code: err.code, message: 'AI 사용 한도를 다 썼어요. 잠시 후 다시 시도해 주세요.' } });
      }
      const status = err.code === 'AI_TIMEOUT' ? 504 : 502;
      return reply.status(status).send({ error: { code: err.code, message: 'AI가 답을 주지 못했습니다. 다시 시도해 주세요.' } });
    }
    if (err.validation) return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: err.message } });
    if (err.statusCode === 401 || err.code?.startsWith?.('FST_JWT')) {
      return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: '익명 토큰이 없거나 만료되었습니다' } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: 'SERVER_ERROR', message: '서버 오류가 발생했습니다' } });
  });

  const ctx = createContext(app, deps);
  healthRoutes(app, ctx);      // GET /health, GET /common/health, GET /
  authRoutes(app, ctx);        // 00 POST /auth/anonymous
  categoryRoutes(app, ctx);    // 01 · 01-1 /categories
  wordRoutes(app, ctx);        // 02 POST /words/draw
  ideaRoutes(app, ctx);        // 03 · 04 · 05-1 /ideas
  postRoutes(app, ctx);        // 06 · 07 /shares, /posts
  sharePageRoutes(app, ctx);   // 공유 링크 웹 페이지 GET /s/:code
  if (config.webDir) webRoutes(app, config.webDir); // (배포) 앱 화면

  return app;
}
