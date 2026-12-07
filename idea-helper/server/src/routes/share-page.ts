// 공유 링크 웹 페이지 (앱 없이 읽기 전용) — GET /s/:code
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context.js';
import { escapeHtml, sentences } from '../common.js';

export function sharePageRoutes(app: FastifyInstance, { db, loadIdea }: Ctx) {
  app.get<{ Params: { code: string } }>('/s/:code', async (req, reply) => {
    const r = await db.query<{ idea_id: number }>('SELECT idea_id FROM posts WHERE share_code = $1', [req.params.code]);
    const page = (body: string, status = 200) =>
      reply.status(status).type('text/html; charset=utf-8').send(`<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>아이디어 보조 어플</title>
<style>body{margin:0;background:#f2f2f5;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#1f1f24;word-break:keep-all}
main{max-width:520px;margin:0 auto;padding:32px 20px}.card{background:#fff;border:1px solid #d6d6de;border-radius:16px;padding:24px}
h1{font-size:22px;margin:0 0 12px}p{line-height:1.6;margin:0 0 10px}.meta{color:#737380;font-size:13px;margin-bottom:8px}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:16px}.chip{background:#f2f2f5;border:1px solid #d6d6de;border-radius:999px;padding:4px 12px;font-size:13px}
h2{font-size:16px;margin:24px 0 8px}ol,ul{padding-left:20px;line-height:1.7;margin:0}footer{color:#737380;font-size:12px;text-align:center;margin-top:20px}</style>
</head><body><main>${body}<footer>아이디어 보조 어플에서 만든 아이디어 · 읽기 전용</footer></main></body></html>`);
    if (!r.rows[0]) return page('<div class="card"><h1>공유된 아이디어를 찾을 수 없어요</h1><p>링크가 잘못되었거나 내려간 글입니다.</p></div>', 404);
    const idea = await loadIdea(r.rows[0].idea_id);
    if (idea.hidden) return page('<div class="card"><h1>내려간 아이디어예요</h1></div>', 404);
    const rec = (await db.query('SELECT * FROM recipes WHERE idea_id = $1 AND feasible', [idea.id])).rows[0];
    const recipeHtml = rec
      ? `<h2>${rec.kind === 'food' ? '재료' : '준비물'}</h2><ul>${rec.ingredients.map((x: string) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>
         <h2>${rec.kind === 'food' ? '만드는 순서' : '실행 단계'}</h2><ol>${rec.steps.map((x: string) => `<li>${escapeHtml(x)}</li>`).join('')}</ol>`
      : '';
    return page(`<div class="card"><div class="meta">${escapeHtml(idea.categoryName)}</div><h1>${escapeHtml(idea.title)}</h1>
${sentences(idea.content).map((s) => `<p>${escapeHtml(s)}</p>`).join('')}<div class="chips">${idea.words.map((w) => `<span class="chip">${escapeHtml(w.text)}</span>`).join('')}</div>${recipeHtml}</div>`);
  });
}
