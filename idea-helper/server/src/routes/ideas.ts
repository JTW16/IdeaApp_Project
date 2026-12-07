// 03 창조 · 04 다시 조합하기 · 05-1 만드는 법 — POST /ideas, POST /ideas/:id/recombine, POST /ideas/:id/recipe
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import type { IdeaRequest, IdeaResponse, Recipe, RecipeResponse } from '../../../shared/api.js';
import type { Ctx } from '../context.js';
import { AppError, comboKey, normalizeText, recipeKind } from '../common.js';
import { MINUTE } from '../limits.js';

export function ideaRoutes(app: FastifyInstance, { config, db, ai, stats, auth, limit, getCategory, loadIdea, publicIdea, aiIdea }: Ctx) {
  // ---------- 02 → 03 '창조': 같은 조합은 DB에서, 없을 때만 AI ----------
  app.post<{ Body: IdeaRequest }>('/ideas', {
    onRequest: auth,
    schema: {
      body: {
        type: 'object', required: ['categoryId', 'wordIds'], additionalProperties: false,
        properties: {
          categoryId: { type: 'integer', minimum: 1 },
          wordIds: { type: 'array', minItems: 3, maxItems: 3, uniqueItems: true, items: { type: 'integer' } },
          direction: { type: 'string', maxLength: 200 },
        },
      },
    },
  }, async (req, reply): Promise<IdeaResponse> => {
    const { categoryId, wordIds } = req.body;
    const direction = normalizeText(req.body.direction);
    if ([...direction].length > 50) throw new AppError(400, 'DIRECTION_TOO_LONG', '방향성은 50자 이내로 입력해 주세요');
    const cat = await getCategory(categoryId);
    const inCat = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM category_words WHERE category_id = $1 AND word_id = ANY($2::int[])',
      [categoryId, wordIds],
    );
    if (inCat.rows[0].n !== 3) throw new AppError(400, 'INVALID_WORDS', '단어 3개가 이 카테고리에 없습니다');

    const key = comboKey(categoryId, wordIds, direction);
    await db.query('UPDATE categories SET use_count = use_count + 1 WHERE id = $1', [categoryId]);
    const existing = await db.query<{ id: number; hidden: boolean }>('SELECT id, hidden FROM ideas WHERE combo_key = $1', [key]);
    if (existing.rows[0] && !existing.rows[0].hidden) {
      stats.cachedIdeas++;
      return { idea: publicIdea(await loadIdea(existing.rows[0].id)), fromCache: true };
    }

    // 03에서 '취소'하면 앱이 연결을 끊는다 → AI 호출도 멈춰서 한도를 아낀다
    const { title, content } = await aiIdea(req, reply, { categoryName: cat.name, wordIds, direction });

    if (existing.rows[0]?.hidden) {
      // 숨긴 결과는 버리고 새 결과로 바꾼다. 예전 내용의 만드는 법 · 공유 글도 함께 지운다.
      const id = existing.rows[0].id;
      await db.query('DELETE FROM recipes WHERE idea_id = $1', [id]);
      await db.query('DELETE FROM posts WHERE idea_id = $1', [id]);
      await db.query('UPDATE ideas SET title = $2, content = $3, hidden = false, report_count = 0, created_at = now() WHERE id = $1', [id, title, content]);
      return { idea: publicIdea(await loadIdea(id)), fromCache: false };
    }

    const ins = await db.query<{ id: number }>(
      `INSERT INTO ideas (category_id, word_ids, direction, combo_key, title, content)
       VALUES ($1, $2::int[], $3, $4, $5, $6) ON CONFLICT (combo_key) DO NOTHING RETURNING id`,
      [categoryId, wordIds, direction, key, title, content],
    );
    // 같은 조합이 동시에 들어와도 유일 키 덕분에 한 건만 저장된다
    const id = ins.rows[0]?.id ?? (await db.query<{ id: number }>('SELECT id FROM ideas WHERE combo_key = $1', [key])).rows[0].id;
    return { idea: publicIdea(await loadIdea(id)), fromCache: !ins.rows[0] };
  });

  // ---------- 04 '다시 조합하기': 같은 단어 3개 · 방향성으로 다른 아이디어 (누를 때마다 AI) ----------
  // 원래 조합 키 뒤에 '#임의값'을 붙여 새로 저장한다 → '창조'의 같은 조합 재사용(목표 4)은 원래 결과 그대로,
  // 확정 · 만드는 법 · 공유는 아이디어 번호로 동작한다. 이미 나온 결과(최근 10개)를 AI에 알려 겹치지 않게 한다.
  app.post<{ Params: { id: string } }>('/ideas/:id/recombine', { onRequest: auth }, async (req, reply): Promise<IdeaResponse> => {
    const ideaId = Number(req.params.id);
    if (!Number.isInteger(ideaId)) throw new AppError(400, 'BAD_REQUEST', '잘못된 아이디어 번호입니다');
    const src = (await db.query<{ category_id: number; word_ids: number[]; direction: string }>(
      'SELECT category_id, word_ids, direction FROM ideas WHERE id = $1', [ideaId],
    )).rows[0];
    if (!src) throw new AppError(404, 'IDEA_NOT_FOUND', '아이디어를 찾을 수 없습니다');
    const cat = await getCategory(src.category_id);
    const prev = await db.query<{ title: string; content: string }>(
      `SELECT title, content FROM ideas
        WHERE category_id = $1 AND direction = $2 AND word_ids @> $3::int[] AND word_ids <@ $3::int[] AND NOT hidden
        ORDER BY id DESC LIMIT 10`,
      [src.category_id, src.direction, src.word_ids],
    );
    const avoid = prev.rows.map((r) => `${r.title}: ${r.content.slice(0, 80)}`);
    const { title, content } = await aiIdea(req, reply, { categoryName: cat.name, wordIds: src.word_ids, direction: src.direction, avoid });
    const key = `${comboKey(src.category_id, src.word_ids, src.direction)}#${randomBytes(6).toString('hex')}`;
    const ins = await db.query<{ id: number }>(
      `INSERT INTO ideas (category_id, word_ids, direction, combo_key, title, content) VALUES ($1, $2::int[], $3, $4, $5, $6) RETURNING id`,
      [src.category_id, src.word_ids, src.direction, key, title, content],
    );
    return { idea: publicIdea(await loadIdea(ins.rows[0].id)), fromCache: false };
  });

  // ---------- 05 → 05-1 만드는 법 ----------
  app.post<{ Params: { id: string } }>('/ideas/:id/recipe', { onRequest: auth }, async (req): Promise<RecipeResponse> => {
    const ideaId = Number(req.params.id);
    if (!Number.isInteger(ideaId)) throw new AppError(400, 'BAD_REQUEST', '잘못된 아이디어 번호입니다');
    const idea = await loadIdea(ideaId);
    if (idea.hidden) throw new AppError(404, 'IDEA_NOT_FOUND', '아이디어를 찾을 수 없습니다');
    const toRecipe = (r: any): Recipe => ({
      ideaId: r.idea_id, kind: r.kind, feasible: r.feasible, summary: r.summary, ingredients: r.ingredients, steps: r.steps,
    });
    const saved = await db.query('SELECT * FROM recipes WHERE idea_id = $1', [ideaId]);
    if (saved.rows[0]) {
      stats.cachedRecipes++;
      return { recipe: toRecipe(saved.rows[0]), fromCache: true };
    }

    limit(`ai:${req.user.sub}`, config.limits.aiPerMinute, MINUTE);
    const kind = recipeKind(idea.categoryName);
    const out = await ai.generateRecipe({ categoryName: idea.categoryName, kind, title: idea.title, content: idea.content, words: idea.words.map((w) => w.text) });
    stats.aiRecipes++;
    const strs = (a: unknown) => (Array.isArray(a) ? a.map((x) => normalizeText(String(x))).filter(Boolean).slice(0, 10) : []);
    const feasible = Boolean(out?.feasible) && strs(out?.steps).length > 0;
    const summary = {
      time: normalizeText(out?.summary?.time) || '-', difficulty: normalizeText(out?.summary?.difficulty) || '-', amount: normalizeText(out?.summary?.amount) || '-',
    };
    await db.query(
      `INSERT INTO recipes (idea_id, kind, feasible, summary, ingredients, steps) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)
       ON CONFLICT (idea_id) DO NOTHING`,
      [ideaId, kind, feasible, JSON.stringify(summary), JSON.stringify(strs(out?.ingredients)), JSON.stringify(strs(out?.steps))],
    );
    const row = (await db.query('SELECT * FROM recipes WHERE idea_id = $1', [ideaId])).rows[0];
    return { recipe: toRecipe(row), fromCache: false };
  });
}
