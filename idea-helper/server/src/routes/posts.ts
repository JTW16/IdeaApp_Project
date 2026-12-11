// 06 공유 · 07 공유 피드 — POST /shares, POST /posts, GET /posts, PUT /posts/:id/reaction
import type { FastifyInstance } from 'fastify';
import type {
  FeedResponse, Post, PostResponse, ReactionCounts, ReactionKind, ReactionRequest, ReactionResponse,
  ShareRequest, ShareResponse, Word,
} from '../../../shared/api.js';
import type { Ctx } from '../context.js';
import { AppError, shareCode } from '../common.js';
import { MINUTE } from '../limits.js';

export function postRoutes(app: FastifyInstance, { config, db, auth, limit, loadIdea, wordsByIds }: Ctx) {
  // ---------- 06 공유 ----------
  async function ensureShareable(ideaId: number) {
    const idea = await loadIdea(ideaId);
    if (idea.hidden) throw new AppError(404, 'IDEA_NOT_FOUND', '아이디어를 찾을 수 없습니다');
    return idea;
  }
  const shareSchema = {
    body: { type: 'object', required: ['ideaId'], additionalProperties: false, properties: { ideaId: { type: 'integer', minimum: 1 } } },
  };

  app.post<{ Body: ShareRequest }>('/shares', { onRequest: auth, schema: shareSchema }, async (req): Promise<ShareResponse> => {
    await ensureShareable(req.body.ideaId);
    limit(`post:${req.user.sub}`, config.limits.postsPerMinute * 2, MINUTE);
    const r = await db.query<{ share_code: string }>(
      `INSERT INTO posts (idea_id, user_id, scope, share_code) VALUES ($1, $2, 'link', $3)
       ON CONFLICT (idea_id, user_id, scope) DO UPDATE SET scope = EXCLUDED.scope RETURNING share_code`,
      [req.body.ideaId, req.user.sub, shareCode()],
    );
    const code = r.rows[0].share_code;
    return { shareCode: code, url: `${config.publicBaseUrl}/s/${code}` };
  });

  async function loadPosts(userId: string, where: string, params: unknown[], order: string, limitN: number, offset: number): Promise<Post[]> {
    const r = await db.query(
      `SELECT p.id, p.idea_id, p.created_at, u.nickname, (p.user_id = $1::uuid) AS mine,
              i.title, i.content, i.word_ids, c.name AS category_name,
              COALESCE(rc.likes, 0) AS likes, COALESCE(rc.mehs, 0) AS mehs, COALESCE(rc.dislikes, 0) AS dislikes,
              mr.kind AS my_reaction
         FROM posts p
         JOIN ideas i ON i.id = p.idea_id
         JOIN categories c ON c.id = i.category_id
         JOIN anon_users u ON u.id = p.user_id
         LEFT JOIN (
           SELECT post_id,
                  (count(*) FILTER (WHERE kind = 'like'))::int AS likes,
                  (count(*) FILTER (WHERE kind = 'meh'))::int AS mehs,
                  (count(*) FILTER (WHERE kind = 'dislike'))::int AS dislikes
             FROM reactions GROUP BY post_id
         ) rc ON rc.post_id = p.id
         LEFT JOIN reactions mr ON mr.post_id = p.id AND mr.user_id = $1::uuid
        WHERE ${where}
        ORDER BY ${order}
        LIMIT ${limitN} OFFSET ${offset}`,
      [userId, ...params],
    );
    const wm = await wordsByIds([...new Set(r.rows.flatMap((x: any) => x.word_ids as number[]))]);
    return r.rows.map((x: any) => ({
      id: x.id,
      ideaId: x.idea_id,
      nickname: x.nickname,
      categoryName: x.category_name,
      createdAt: new Date(x.created_at).toISOString(),
      title: x.title,
      content: x.content,
      words: (x.word_ids as number[]).map((w) => wm.get(w)).filter(Boolean) as Word[],
      counts: { like: x.likes, meh: x.mehs, dislike: x.dislikes },
      myReaction: x.my_reaction ?? null,
      mine: x.mine,
    }));
  }

  app.post<{ Body: ShareRequest }>('/posts', { onRequest: auth, schema: shareSchema }, async (req): Promise<PostResponse> => {
    await ensureShareable(req.body.ideaId);
    const existing = await db.query<{ id: number }>("SELECT id FROM posts WHERE idea_id = $1 AND user_id = $2 AND scope = 'feed'", [req.body.ideaId, req.user.sub]);
    let postId = existing.rows[0]?.id;
    const alreadyPosted = Boolean(postId);
    if (!postId) {
      limit(`post:${req.user.sub}`, config.limits.postsPerMinute, MINUTE);
      postId = (await db.query<{ id: number }>(
        "INSERT INTO posts (idea_id, user_id, scope, share_code) VALUES ($1, $2, 'feed', $3) RETURNING id",
        [req.body.ideaId, req.user.sub, shareCode()],
      )).rows[0].id;
    }
    const [post] = await loadPosts(req.user.sub, 'p.id = $2', [postId], 'p.id', 1, 0);
    return { post, alreadyPosted };
  });

  // ---------- 07 공유 피드 ----------
  app.get<{ Querystring: { sort?: string; cursor?: string } }>('/posts', {
    onRequest: auth,
    schema: {
      querystring: {
        type: 'object', additionalProperties: false,
        properties: { sort: { type: 'string', enum: ['latest', 'popular'] }, cursor: { type: 'string', pattern: '^[0-9]{1,6}$' } },
      },
    },
  }, async (req): Promise<FeedResponse> => {
    const PAGE = 20;
    const offset = Number(req.query.cursor ?? 0);
    const order = req.query.sort === 'popular'
      ? 'COALESCE(rc.likes, 0) DESC, p.created_at DESC, p.id DESC'
      : 'p.created_at DESC, p.id DESC';
    const posts = await loadPosts(req.user.sub, "p.scope = 'feed' AND NOT i.hidden", [], order, PAGE + 1, offset);
    return { posts: posts.slice(0, PAGE), nextCursor: posts.length > PAGE ? String(offset + PAGE) : null };
  });

  app.put<{ Params: { id: string }; Body: ReactionRequest }>('/posts/:id/reaction', {
    onRequest: auth,
    schema: {
      body: {
        type: 'object', required: ['kind'], additionalProperties: false,
        properties: { kind: { anyOf: [{ type: 'string', enum: ['like', 'meh', 'dislike'] }, { type: 'null' }] } },
      },
    },
  }, async (req): Promise<ReactionResponse> => {
    const postId = Number(req.params.id);
    const p = await db.query<{ user_id: string }>("SELECT user_id FROM posts WHERE id = $1 AND scope = 'feed'", [postId]);
    if (!p.rows[0]) throw new AppError(404, 'POST_NOT_FOUND', '글을 찾을 수 없습니다');
    if (p.rows[0].user_id === req.user.sub) throw new AppError(403, 'OWN_POST', '내 글에는 반응할 수 없어요');
    const kind = req.body.kind as ReactionKind | null;
    if (kind === null) await db.query('DELETE FROM reactions WHERE post_id = $1 AND user_id = $2', [postId, req.user.sub]);
    else {
      await db.query(
        `INSERT INTO reactions (post_id, user_id, kind) VALUES ($1, $2, $3)
         ON CONFLICT (post_id, user_id) DO UPDATE SET kind = EXCLUDED.kind, created_at = now()`,
        [postId, req.user.sub, kind],
      );
    }
    const c = await db.query<{ kind: ReactionKind; n: number }>('SELECT kind, count(*)::int AS n FROM reactions WHERE post_id = $1 GROUP BY kind', [postId]);
    const counts: ReactionCounts = { like: 0, meh: 0, dislike: 0 };
    for (const row of c.rows) counts[row.kind] = row.n;
    return { counts, myReaction: kind };
  });
}
