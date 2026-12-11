// 01 카테고리 목록, 01-1 나만의 카테고리 — GET /categories, POST /categories/preview, POST /categories
import type { FastifyInstance } from 'fastify';
import type {
  CategoriesResponse, Category, CategoryCreateResponse, CategoryNameRequest, CategoryPreviewResponse,
} from '../../../shared/api.js';
import type { Ctx } from '../context.js';
import { AppError } from '../common.js';
import { DAY, MINUTE } from '../limits.js';
import { nameKey } from '../seed.js';

export function categoryRoutes(app: FastifyInstance, { config, db, auth, limit, checkName, findDuplicate, matchWords }: Ctx) {
  // ---------- 01 카테고리 목록 ----------
  app.get('/categories', { onRequest: auth }, async (): Promise<CategoriesResponse> => {
    const toCat = (r: any): Category => ({ id: r.id, name: r.name, kind: r.kind, useCount: r.use_count });
    const d = await db.query("SELECT id, name, kind, use_count FROM categories WHERE kind = 'default' ORDER BY id");
    const u = await db.query("SELECT id, name, kind, use_count FROM categories WHERE kind = 'user' ORDER BY use_count DESC, id DESC LIMIT 12");
    return { defaults: d.rows.map(toCat), userMade: u.rows.map(toCat) };
  });

  // ---------- 01-1 나만의 카테고리 ----------
  const nameSchema = {
    body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 100 } } },
  };
  app.post<{ Body: CategoryNameRequest }>('/categories/preview', { onRequest: auth, schema: nameSchema }, async (req): Promise<CategoryPreviewResponse> => {
    const name = checkName(req.body.name);
    limit(`preview:${req.user.sub}`, config.limits.previewPerMinute, MINUTE);
    const duplicate = await findDuplicate(name);
    const { words } = await matchWords(name);
    return {
      name,
      duplicate,
      matchedCount: words.length,
      examples: words.slice(0, 9).map((w) => w.text),
      canCreate: !duplicate && words.length >= 10,
    };
  });

  app.post<{ Body: CategoryNameRequest }>('/categories', { onRequest: auth, schema: nameSchema }, async (req): Promise<CategoryCreateResponse> => {
    const name = checkName(req.body.name);
    const duplicate = await findDuplicate(name);
    if (duplicate) return { category: duplicate, existed: true, matchedCount: 0 };
    const { vec, words } = await matchWords(name);
    if (words.length < 10) throw new AppError(422, 'NOT_ENOUGH_WORDS', '연관 단어가 부족해요. 이름을 바꿔 입력해 주세요.');
    limit(`category:${req.user.sub}`, config.limits.categoriesPerDay, DAY);
    const ins = await db.query<{ id: number; name: string }>(
      `INSERT INTO categories (name, name_key, kind, name_vec, created_by) VALUES ($1, $2, 'user', $3::vector, $4)
       ON CONFLICT DO NOTHING RETURNING id, name`,
      [name, nameKey(name), vec, req.user.sub],
    );
    if (!ins.rows[0]) {
      const again = await findDuplicate(name);
      return { category: again!, existed: true, matchedCount: 0 };
    }
    const cat = ins.rows[0];
    await db.query(
      `INSERT INTO category_words (category_id, word_id, score)
       SELECT $1, w.id, w.score FROM unnest($2::int[], $3::float8[]) AS w(id, score) ON CONFLICT DO NOTHING`,
      [cat.id, words.map((w) => w.id), words.map((w) => 1 - Number(w.dist))],
    );
    return { category: cat, existed: false, matchedCount: words.length };
  });
}
