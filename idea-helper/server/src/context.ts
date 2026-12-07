// 여러 API가 함께 쓰는 것: 인증 · 호출 제한 · /health 집계 · DB 조회 · AI 호출. routes/*가 ctx로 받아 쓴다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Idea, Word } from '../../shared/api.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { vecParam } from './db.js';
import { AiError, type AiProvider } from './ai.js';
import { MINUTE, RateLimiter } from './limits.js';
import { nameKey } from './seed.js';
import { AppError, hasBanned, normalizeText } from './common.js';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; nick: string };
    user: { sub: string; nick: string };
  }
}

export interface AppDeps {
  config: Config;
  db: Db;
  ai: AiProvider;
  /** 요청 로그를 끈다 (테스트 · 시연 준비 스크립트) */
  quiet?: boolean;
}

export type Ctx = ReturnType<typeof createContext>;

export function createContext(app: FastifyInstance, { config, db, ai }: AppDeps) {
  const limiter = new RateLimiter();
  const minSpread = config.matchMinSpread ?? (ai.name === 'gemini' ? 0.03 : null);
  /** 서버를 켠 뒤 AI로 만든 수 / DB에서 꺼낸 수 (기획서 목표 4 확인용, /health에 보임) */
  const stats = { aiIdeas: 0, cachedIdeas: 0, aiRecipes: 0, cachedRecipes: 0 };

  const auth = async (req: FastifyRequest) => {
    await req.jwtVerify();
    // DB를 초기화하면(시연 준비) 토큰은 살아 있어도 사용자가 없다 → 401을 주면 앱이 알아서 다시 발급받는다
    const u = await db.query('SELECT 1 FROM anon_users WHERE id = $1', [req.user.sub]);
    if (!u.rows[0]) throw new AppError(401, 'UNAUTHORIZED', '익명 토큰이 없거나 만료되었습니다');
  };
  const limit = (key: string, max: number, windowMs: number) => {
    if (!limiter.take(key, max, windowMs)) throw new AppError(429, 'RATE_LIMITED', '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
  };

  // ---------- 공통 조회 ----------
  async function embedCached(text: string): Promise<string> {
    const hit = await db.query<{ vec: string }>('SELECT vec::text AS vec FROM embed_cache WHERE text = $1', [text]);
    if (hit.rows[0]) return hit.rows[0].vec;
    const [v] = await ai.embed([text]);
    const p = vecParam(v);
    await db.query('INSERT INTO embed_cache (text, vec) VALUES ($1, $2::vector) ON CONFLICT (text) DO NOTHING', [text, p]);
    return p;
  }
  async function getCategory(id: number) {
    const r = await db.query<{ id: number; name: string; kind: 'default' | 'user' }>('SELECT id, name, kind FROM categories WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError(404, 'CATEGORY_NOT_FOUND', '카테고리를 찾을 수 없습니다');
    return r.rows[0];
  }
  async function wordsByIds(ids: number[]): Promise<Map<number, Word>> {
    if (!ids.length) return new Map();
    const r = await db.query<Word>('SELECT id, text FROM words WHERE id = ANY($1::int[])', [ids]);
    return new Map(r.rows.map((w) => [w.id, w]));
  }
  async function loadIdea(id: number): Promise<Idea & { hidden: boolean }> {
    const r = await db.query(
      `SELECT i.id, i.category_id, c.name AS category_name, i.title, i.content, i.word_ids, i.direction, i.created_at, i.hidden
         FROM ideas i JOIN categories c ON c.id = i.category_id WHERE i.id = $1`,
      [id],
    );
    const row = r.rows[0];
    if (!row) throw new AppError(404, 'IDEA_NOT_FOUND', '아이디어를 찾을 수 없습니다');
    const wm = await wordsByIds(row.word_ids);
    return {
      id: row.id,
      categoryId: row.category_id,
      categoryName: row.category_name,
      title: row.title,
      content: row.content,
      words: row.word_ids.map((w: number) => wm.get(w)).filter(Boolean) as Word[],
      direction: row.direction,
      createdAt: new Date(row.created_at).toISOString(),
      hidden: row.hidden,
    };
  }
  const publicIdea = ({ hidden, ...idea }: Idea & { hidden: boolean }): Idea => idea;

  /** AI로 아이디어 하나를 만든다: 호출 제한, 앱이 연결을 끊으면(03 '취소' 등) AI 호출도 중단, 빈 결과 · 금칙어는 저장하지 않게 거절 */
  async function aiIdea(
    req: FastifyRequest, reply: FastifyReply,
    input: { categoryName: string; wordIds: number[]; direction: string; avoid?: string[] },
  ) {
    limit(`ai:${req.user.sub}`, config.limits.aiPerMinute, MINUTE);
    const cancel = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableFinished) cancel.abort(); });
    const wm = await wordsByIds(input.wordIds);
    const out = await ai.generateIdea({ ...input, words: input.wordIds.map((id) => wm.get(id)!.text) }, cancel.signal);
    const title = normalizeText(out?.title).slice(0, 60);
    const content = String(out?.content ?? '').trim().slice(0, 1000);
    if (!title || !content) throw new AiError('AI_BAD_OUTPUT', 'AI 결과가 비어 있습니다');
    if (hasBanned(title + content)) throw new AiError('AI_BAD_OUTPUT', 'AI 결과에 금칙어가 들어 있습니다');
    stats.aiIdeas++;
    return { title, content };
  }

  async function matchWords(name: string) {
    const v = await embedCached(name);
    // 한 글자 단어(성 · 비 · 김 · 별 …)는 뜻이 여러 개라 어떤 문장과도 가깝게 잡혀서(허브 단어) 연관 단어에서 뺀다
    const r = await db.query<{ id: number; text: string; dist: number }>(
      `SELECT id, text, (vec <=> $1::vector) AS dist FROM words
        WHERE vec IS NOT NULL AND char_length(text) >= 2 AND ($2::float8 IS NULL OR (vec <=> $1::vector) <= $2::float8)
        ORDER BY vec <=> $1::vector LIMIT 40`,
      [v, config.matchMaxDistance],
    );
    // 뜻을 알 수 없는 이름은 모든 단어와 비슷하게 멀다 → 가장 가까운 5개와 40개 중 먼 10개의 평균 거리 차이가 작으면 연관 단어 없음.
    // (거리 제한 MATCH_MAX_DISTANCE로 40개가 안 되면 그 제한이 이미 걸러낸 것이므로 검사하지 않는다)
    const d = r.rows.map((w) => Number(w.dist));
    const avg = (x: number[]) => x.reduce((s, n) => s + n, 0) / x.length;
    if (minSpread !== null && d.length >= 40 && avg(d.slice(-10)) - avg(d.slice(0, 5)) < minSpread) return { vec: v, words: [] };
    return { vec: v, words: r.rows };
  }
  function checkName(raw: string) {
    const name = normalizeText(raw);
    if ([...name].length < 2 || [...name].length > 20) throw new AppError(400, 'INVALID_NAME', '카테고리 이름은 2~20자로 입력해 주세요');
    if (hasBanned(name)) throw new AppError(400, 'INVALID_NAME', '사용할 수 없는 단어가 들어 있어요');
    return name;
  }
  async function findDuplicate(name: string) {
    const r = await db.query<{ id: number; name: string }>('SELECT id, name FROM categories WHERE name_key = $1', [nameKey(name)]);
    return r.rows[0] ?? null;
  }

  return {
    config, db, ai, stats, auth, limit,
    embedCached, getCategory, wordsByIds, loadIdea, publicIdea, aiIdea, matchWords, checkName, findDuplicate,
  };
}
