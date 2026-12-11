// 02 단어 뽑기 · 다시 뽑기 · 방향성 — POST /words/draw
import type { FastifyInstance } from 'fastify';
import type { DrawRequest, DrawResponse, Word } from '../../../shared/api.js';
import type { Ctx } from '../context.js';
import { AppError, normalizeText, shuffle } from '../common.js';

export function wordRoutes(app: FastifyInstance, { config, db, auth, getCategory, embedCached }: Ctx) {
  app.post<{ Body: DrawRequest }>('/words/draw', {
    onRequest: auth,
    schema: {
      body: {
        type: 'object', required: ['categoryId', 'fixedWordIds'], additionalProperties: false,
        properties: {
          categoryId: { type: 'integer', minimum: 1 },
          fixedWordIds: { type: 'array', maxItems: 2, uniqueItems: true, items: { type: 'integer' } },
          excludeWordIds: { type: 'array', maxItems: 10, items: { type: 'integer' } },
          direction: { type: 'string', maxLength: 200 },
        },
      },
    },
  }, async (req): Promise<DrawResponse> => {
    const { categoryId, fixedWordIds } = req.body;
    const exclude = req.body.excludeWordIds ?? [];
    const direction = normalizeText(req.body.direction);
    if ([...direction].length > 50) throw new AppError(400, 'DIRECTION_TOO_LONG', '방향성은 50자 이내로 입력해 주세요');
    await getCategory(categoryId);

    const total = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM category_words WHERE category_id = $1', [categoryId]);
    if (total.rows[0].n < 3) throw new AppError(422, 'NOT_ENOUGH_WORDS', '이 카테고리에 단어가 부족합니다');
    if (fixedWordIds.length) {
      const ok = await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM category_words WHERE category_id = $1 AND word_id = ANY($2::int[])',
        [categoryId, fixedWordIds],
      );
      if (ok.rows[0].n !== fixedWordIds.length) throw new AppError(400, 'INVALID_FIXED', '고정한 단어가 이 카테고리에 없습니다');
    }
    const need = 3 - fixedWordIds.length;

    const randomDraw = async () => {
      const fresh = await db.query<Word>(
        `SELECT w.id, w.text FROM category_words cw JOIN words w ON w.id = cw.word_id
          WHERE cw.category_id = $1 AND NOT (w.id = ANY($2::int[])) AND NOT (w.id = ANY($3::int[]))
          ORDER BY random() LIMIT $4`,
        [categoryId, fixedWordIds, exclude, need],
      );
      if (fresh.rows.length >= need) return fresh.rows;
      const any = await db.query<Word>(
        `SELECT w.id, w.text FROM category_words cw JOIN words w ON w.id = cw.word_id
          WHERE cw.category_id = $1 AND NOT (w.id = ANY($2::int[])) ORDER BY random() LIMIT $3`,
        [categoryId, fixedWordIds, need],
      );
      return any.rows;
    };

    if (!direction) return { words: await randomDraw() };

    let dv: string;
    try {
      dv = await embedCached(direction);
    } catch (e) {
      app.log.warn(e, '방향성 임베딩 실패 — 방향성 없이 뽑음');
      return { words: await randomDraw(), notice: 'DIRECTION_UNAVAILABLE' };
    }
    const near = await db.query<Word>(
      `SELECT w.id, w.text FROM category_words cw JOIN words w ON w.id = cw.word_id
        WHERE cw.category_id = $1 AND NOT (w.id = ANY($2::int[])) AND w.vec IS NOT NULL
          AND ($4::float8 IS NULL OR (w.vec <=> $3::vector) <= $4::float8)
        ORDER BY w.vec <=> $3::vector LIMIT $5`,
      [categoryId, fixedWordIds, dv, config.matchMaxDistance, config.directionPool],
    );
    if (near.rows.length < need) return { words: await randomDraw(), notice: 'NARROW_DIRECTION' };
    const preferred = near.rows.filter((w) => !exclude.includes(w.id));
    const pool = preferred.length >= need ? preferred : near.rows;
    return { words: shuffle(pool).slice(0, need) };
  });
}
