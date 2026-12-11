// API 경계 검사: 입력 검증 · 오류 코드 · 호출 제한 · 피드(페이지 · 인기순) · 숨긴 글 · 공유 페이지 이스케이프. (실제 Gemini는 부르지 않는다)
process.env.NODE_ENV = 'test';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { openDb, migrate, type Db } from '../src/db.js';
import { createMock } from '../src/ai.js';
import { ensureEmbeddings, seedWords } from '../src/seed.js';
import { buildApp } from '../src/app.js';

let db: Db;
const mock = createMock(config.embedDim);
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

async function makeApp(overrides: Omit<Partial<typeof config>, 'limits'> & { limits?: Partial<typeof config.limits> } = {}) {
  const { limits, ...rest } = overrides;
  const app = await buildApp({ config: { ...config, matchMaxDistance: null, ...rest, limits: { ...config.limits, ...limits } }, db, ai: mock });
  apps.push(app);
  const call = async (method: string, url: string, token?: string, body?: unknown) => {
    const res = await app.inject({
      method: method as any, url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(body !== undefined ? { payload: body as any } : {}),
    });
    const json = res.headers['content-type']?.toString().includes('json');
    return { status: res.statusCode, body: (json ? res.json() : res.body) as any };
  };
  const login = async (deviceId: string) => (await call('POST', '/auth/anonymous', undefined, { deviceId })).body;
  return { app, call, login };
}

/** 카테고리의 단어를 3개씩 나눈 묶음 (묶음마다 다른 조합이라 서로 캐시에 걸리지 않는다) */
async function wordSets(categoryName: string, count: number) {
  const r = await db.query<{ cid: number; ids: number[] }>(
    `SELECT c.id AS cid, array_agg(cw.word_id ORDER BY cw.word_id) AS ids
       FROM categories c JOIN category_words cw ON cw.category_id = c.id WHERE c.name = $1 GROUP BY c.id`,
    [categoryName],
  );
  const { cid, ids } = r.rows[0];
  return Array.from({ length: count }, (_, i) => ({ categoryId: cid, wordIds: ids.slice(i * 3, i * 3 + 3) }));
}

before(async () => {
  db = await openDb({ pgliteDir: 'memory://' });
  await migrate(db);
  await seedWords(db, () => {});
  await ensureEmbeddings(db, mock, () => {});
});
after(async () => {
  for (const a of apps) await a.close();
  await db.close();
});

// ---------- 인증 ----------
test('익명 로그인 입력 검증: 없는 · 짧은 · 이상한 문자 · 너무 긴 기기 ID는 400', async () => {
  const { call } = await makeApp();
  for (const body of [{}, { deviceId: 'short' }, { deviceId: 'has space 12345' }, { deviceId: 'a'.repeat(101) }, { deviceId: null }]) {
    assert.equal((await call('POST', '/auth/anonymous', undefined, body)).status, 400, JSON.stringify(body));
  }
});

test('요청에 모르는 항목이 섞여 있으면 거절하지 않고 떼어내 버린다 (Fastify 기본 동작)', async () => {
  const { call } = await makeApp();
  assert.equal((await call('POST', '/auth/anonymous', undefined, { deviceId: 'device-extra-01', admin: true })).status, 200);
});

test('로그인은 IP마다 시간당 횟수 제한이 있다 (429 RATE_LIMITED)', async () => {
  const { call } = await makeApp({ limits: { authPerHourPerIp: 2 } });
  assert.equal((await call('POST', '/auth/anonymous', undefined, { deviceId: 'device-limit-01' })).status, 200);
  assert.equal((await call('POST', '/auth/anonymous', undefined, { deviceId: 'device-limit-02' })).status, 200);
  const third = await call('POST', '/auth/anonymous', undefined, { deviceId: 'device-limit-03' });
  assert.equal(third.status, 429);
  assert.equal(third.body.error.code, 'RATE_LIMITED');
});

test('엉터리 · 위조 토큰은 401', async () => {
  const { call, login } = await makeApp();
  assert.equal((await call('GET', '/categories', 'not-a-token')).status, 401);
  const { token } = await login('device-forged-01');
  const [h, p] = token.split('.');
  assert.equal((await call('GET', '/categories', `${h}.${p}.AAAA`)).status, 401);
});

// ---------- 02 단어 뽑기 ----------
test('단어 뽑기: 없는 카테고리 404, 다른 카테고리 단어를 고정하면 400, 항목 검증', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-draw-0001');
  const [food] = await wordSets('음식 개발', 1);
  const [prog] = await wordSets('프로그램 개발', 1);

  const none = await call('POST', '/words/draw', token, { categoryId: 999999, fixedWordIds: [] });
  assert.equal(none.status, 404);
  assert.equal(none.body.error.code, 'CATEGORY_NOT_FOUND');

  const wrong = await call('POST', '/words/draw', token, { categoryId: food.categoryId, fixedWordIds: [prog.wordIds[0]] });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, 'INVALID_FIXED');

  const bad: unknown[] = [
    { fixedWordIds: [] },
    { categoryId: 0, fixedWordIds: [] },
    { categoryId: food.categoryId, fixedWordIds: [1, 1] },
    { categoryId: food.categoryId, fixedWordIds: [], excludeWordIds: Array.from({ length: 11 }, (_, i) => i + 1) },
    { categoryId: food.categoryId, fixedWordIds: [], direction: 'x'.repeat(201) },
  ];
  for (const body of bad) assert.equal((await call('POST', '/words/draw', token, body)).status, 400, JSON.stringify(body));
});

test('단어 뽑기: 고정 1개면 2개를, 2개면 1개를 뽑고 서로 겹치지 않는다', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-draw-0002');
  const [food] = await wordSets('음식 개발', 1);
  const [a, b] = food.wordIds;

  const one = (await call('POST', '/words/draw', token, { categoryId: food.categoryId, fixedWordIds: [a] })).body.words;
  assert.equal(one.length, 2);
  const two = (await call('POST', '/words/draw', token, { categoryId: food.categoryId, fixedWordIds: [a, b] })).body.words;
  assert.equal(two.length, 1);
  assert.ok(!two.some((w: any) => w.id === a || w.id === b));

  for (let i = 0; i < 10; i++) {
    const ids = (await call('POST', '/words/draw', token, { categoryId: food.categoryId, fixedWordIds: [] })).body.words.map((w: any) => w.id);
    assert.equal(new Set(ids).size, 3);
  }
});

// ---------- 03 · 04 · 05-1 ----------
test('창조 입력 검증: 단어 수 · 중복 · 없는 카테고리 · 긴 방향성', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-idea-0001');
  const [s] = await wordSets('음식 개발', 1);

  assert.equal((await call('POST', '/ideas', token, { categoryId: s.categoryId, wordIds: s.wordIds.slice(0, 2) })).status, 400);
  assert.equal((await call('POST', '/ideas', token, { categoryId: s.categoryId, wordIds: [s.wordIds[0], s.wordIds[0], s.wordIds[1]] })).status, 400);
  const none = await call('POST', '/ideas', token, { categoryId: 999999, wordIds: s.wordIds });
  assert.equal(none.status, 404);
  assert.equal(none.body.error.code, 'CATEGORY_NOT_FOUND');
  const long = await call('POST', '/ideas', token, { categoryId: s.categoryId, wordIds: s.wordIds, direction: '가'.repeat(51) });
  assert.equal(long.status, 400);
  assert.equal(long.body.error.code, 'DIRECTION_TOO_LONG');
});

test('창조할 때마다 카테고리 사용 횟수가 늘고, 같은 조합 재사용도 센다', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-count-001');
  const [s] = await wordSets('프로그램 개발', 1);
  const count = async () => (await db.query<{ n: number }>('SELECT use_count AS n FROM categories WHERE id = $1', [s.categoryId])).rows[0].n;

  const start = await count();
  await call('POST', '/ideas', token, { categoryId: s.categoryId, wordIds: s.wordIds });
  await call('POST', '/ideas', token, { categoryId: s.categoryId, wordIds: s.wordIds });
  assert.equal(await count(), start + 2);
});

test('같은 조합을 동시에 여러 번 요청해도 아이디어는 한 건만 저장된다', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-race-0001');
  const [s] = await wordSets('공모전 주제선정', 1);
  const rs = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/ideas', token, { categoryId: s.categoryId, wordIds: s.wordIds })));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(new Set(rs.map((r) => r.body.idea.id)).size, 1);
  const n = (await db.query("SELECT count(*)::int AS n FROM ideas WHERE combo_key LIKE $1", [`${s.categoryId}:%`])).rows[0].n;
  assert.ok(n >= 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM ideas WHERE id = $1', [rs[0].body.idea.id])).rows[0].n, 1);
});

test('AI 호출은 분당 횟수 제한이 있고, DB에서 꺼내는 요청은 세지 않는다', async () => {
  const { call, login } = await makeApp({ limits: { aiPerMinute: 2 } });
  const { token } = await login('device-aiquota-01');
  const [a, b, c] = await wordSets('음식 개발', 3);
  const make = (s: typeof a) => call('POST', '/ideas', token, s);

  assert.equal((await make(a)).status, 200);
  assert.equal((await make(b)).status, 200);
  assert.equal((await make(a)).status, 200, '이미 만든 조합은 AI를 안 쓰니 제한과 상관없다');
  const over = await make(c);
  assert.equal(over.status, 429);
  assert.equal(over.body.error.code, 'RATE_LIMITED');
});

test('다시 조합하기 / 만드는 법: 잘못된 번호 400, 없는 아이디어 404', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-badid-0001');
  for (const path of ['recombine', 'recipe']) {
    assert.equal((await call('POST', `/ideas/abc/${path}`, token)).status, 400, path);
    const none = await call('POST', `/ideas/999999/${path}`, token);
    assert.equal(none.status, 404, path);
    assert.equal(none.body.error.code, 'IDEA_NOT_FOUND', path);
  }
});

test('다시 조합하기: 새 아이디어는 같은 카테고리 · 단어를 쓰고, 원래 조합의 재사용은 그대로', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-recomb-001');
  const [s] = await wordSets('음식 개발', 1);
  const first = (await call('POST', '/ideas', token, s)).body.idea;
  const second = (await call('POST', `/ideas/${first.id}/recombine`, token)).body;

  assert.equal(second.fromCache, false);
  assert.notEqual(second.idea.id, first.id);
  assert.equal(second.idea.categoryId, first.categoryId);
  assert.deepEqual(second.idea.words.map((w: any) => w.id).sort(), first.words.map((w: any) => w.id).sort());

  const before = mock.calls.idea;
  const again = (await call('POST', '/ideas', token, s)).body;
  assert.equal(again.fromCache, true);
  assert.equal(again.idea.id, first.id);
  assert.equal(mock.calls.idea, before);
});

test('만드는 법 응답: 음식이 아닌 카테고리는 plan', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-recipe-001');
  const [s] = await wordSets('프로그램 개발', 1);
  const idea = (await call('POST', '/ideas', token, s)).body.idea;
  const r = (await call('POST', `/ideas/${idea.id}/recipe`, token)).body;
  assert.equal(r.recipe.kind, 'plan');
  assert.equal(r.recipe.feasible, true);
  assert.ok(r.recipe.steps.length > 0 && r.recipe.steps.length <= 10);
  assert.ok(r.recipe.summary.time);
});

// ---------- 01-1 나만의 카테고리 ----------
test('카테고리 이름 검사: 2~20자, 금칙어는 400, 기본 카테고리 이름은 중복으로 본다', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-catname-01');

  for (const name of ['가', '가'.repeat(21), '   ', '씨 발 요리']) {
    const r = await call('POST', '/categories/preview', token, { name });
    assert.equal(r.status, 400, name);
    assert.equal(r.body.error.code, 'INVALID_NAME', name);
  }
  const dup = (await call('POST', '/categories/preview', token, { name: '음식  개발' })).body;
  assert.equal(dup.duplicate.name, '음식 개발');
  assert.equal(dup.canCreate, false);
  assert.ok(dup.examples.length <= 9);
});

test('나만의 카테고리는 하루 생성 횟수 제한이 있다', async () => {
  const { call, login } = await makeApp({ limits: { categoriesPerDay: 1 } });
  const { token } = await login('device-catlimit-01');
  assert.equal((await call('POST', '/categories', token, { name: '여행 앱' })).status, 200);
  const second = await call('POST', '/categories', token, { name: '카페 창업' });
  assert.equal(second.status, 429);
  assert.equal(second.body.error.code, 'RATE_LIMITED');
});

// ---------- 06 공유 · 07 피드 ----------
test('공유 입력 검증과 없는 · 숨긴 아이디어 처리', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-sharebad-01');
  for (const url of ['/shares', '/posts']) {
    assert.equal((await call('POST', url, token, {})).status, 400, url);
    assert.equal((await call('POST', url, token, { ideaId: 0 })).status, 400, url);
    assert.equal((await call('POST', url, token, { ideaId: '999999' })).status, 404, `${url}: 문자열 숫자는 숫자로 바꿔 받는다`);
    assert.equal((await call('POST', url, token, { ideaId: 999999 })).status, 404, url);
  }
  const [s] = await wordSets('음식 개발', 1);
  const idea = (await call('POST', '/ideas', token, s)).body.idea;
  await db.query('UPDATE ideas SET hidden = true WHERE id = $1', [idea.id]);
  assert.equal((await call('POST', '/shares', token, { ideaId: idea.id })).status, 404);
  assert.equal((await call('POST', '/posts', token, { ideaId: idea.id })).status, 404);
  assert.equal((await call('POST', `/ideas/${idea.id}/recipe`, token)).status, 404);
});

test('링크 공유는 몇 번 눌러도 같은 링크', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-linksame-01');
  const [s] = await wordSets('음식 개발', 1);
  const idea = (await call('POST', '/ideas', token, s)).body.idea;
  const a = (await call('POST', '/shares', token, { ideaId: idea.id })).body;
  const b = (await call('POST', '/shares', token, { ideaId: idea.id })).body;
  assert.equal(a.shareCode, b.shareCode);
  assert.equal(a.url, `${config.publicBaseUrl}/s/${a.shareCode}`);
});

test('공유 웹 페이지: 제목 · 내용의 HTML은 이스케이프되고, 숨긴 글은 404', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-sharepage-1');
  const [s] = await wordSets('음식 개발', 1);
  const idea = (await call('POST', '/ideas', token, s)).body.idea;
  const { shareCode } = (await call('POST', '/shares', token, { ideaId: idea.id })).body;
  await db.query('UPDATE ideas SET title = $2, content = $3 WHERE id = $1', [idea.id, '<img src=x onerror=alert(1)>', '첫 문장. <b>둘째</b> 문장.']);

  const page = await call('GET', `/s/${shareCode}`);
  assert.equal(page.status, 200);
  assert.ok(!page.body.includes('<img src=x'));
  assert.ok(page.body.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!page.body.includes('<b>둘째</b>'));
  assert.equal((page.body.match(/<p>/g) ?? []).length, 2, '문장마다 문단');

  await db.query('UPDATE ideas SET hidden = true WHERE id = $1', [idea.id]);
  const gone = await call('GET', `/s/${shareCode}`);
  assert.equal(gone.status, 404);
  assert.ok(gone.body.includes('내려간'));
});

test('반응: 잘못된 값 400, 없는 글 404, 링크만 공유한 글은 반응 불가', async () => {
  const { call, login } = await makeApp();
  const me = await login('device-react-0001');
  const you = await login('device-react-0002');
  const [s] = await wordSets('음식 개발', 1);
  const idea = (await call('POST', '/ideas', me.token, s)).body.idea;
  await call('POST', '/shares', me.token, { ideaId: idea.id });
  const linkPost = (await db.query<{ id: number }>("SELECT id FROM posts WHERE idea_id = $1 AND scope = 'link'", [idea.id])).rows[0];

  assert.equal((await call('PUT', `/posts/${linkPost.id}/reaction`, you.token, { kind: 'like' })).status, 404);
  const none = await call('PUT', '/posts/999999/reaction', you.token, { kind: 'like' });
  assert.equal(none.status, 404);
  assert.equal(none.body.error.code, 'POST_NOT_FOUND');
  for (const body of [{}, { kind: 'love' }, { kind: 1 }]) assert.equal((await call('PUT', `/posts/${linkPost.id}/reaction`, you.token, body)).status, 400, JSON.stringify(body));

  const posted = (await call('POST', '/posts', me.token, { ideaId: idea.id })).body.post;
  const own = await call('PUT', `/posts/${posted.id}/reaction`, me.token, { kind: 'like' });
  assert.equal(own.status, 403);
  assert.equal(own.body.error.code, 'OWN_POST');
});

test('피드: 내 반응이 보이고, 인기순은 좋아요가 많은 글이 먼저, 숨긴 아이디어는 빠진다', async () => {
  const { call, login } = await makeApp({ limits: { postsPerMinute: 100, aiPerMinute: 100 } });
  const author = await login('device-feed-author');
  const fan1 = await login('device-feed-fan-01');
  const fan2 = await login('device-feed-fan-02');
  const [s1, s2, s3] = await wordSets('공모전 주제선정', 3);
  const post = async (s: typeof s1) => {
    const idea = (await call('POST', '/ideas', author.token, s)).body.idea;
    return { idea, post: (await call('POST', '/posts', author.token, { ideaId: idea.id })).body.post };
  };
  const a = await post(s1);
  const b = await post(s2);
  const c = await post(s3);

  await call('PUT', `/posts/${b.post.id}/reaction`, fan1.token, { kind: 'like' });
  await call('PUT', `/posts/${b.post.id}/reaction`, fan2.token, { kind: 'like' });
  await call('PUT', `/posts/${c.post.id}/reaction`, fan1.token, { kind: 'like' });

  const ours = [a.post.id, b.post.id, c.post.id];
  const popular = (await call('GET', '/posts?sort=popular', fan1.token)).body.posts.filter((p: any) => ours.includes(p.id));
  assert.deepEqual(popular.map((p: any) => p.id), [b.post.id, c.post.id, a.post.id]);
  assert.deepEqual(popular[0].counts, { like: 2, meh: 0, dislike: 0 });
  assert.equal(popular[0].myReaction, 'like');
  assert.equal(popular[2].myReaction, null);
  assert.equal(popular[0].mine, false);

  const latest = (await call('GET', '/posts?sort=latest', fan1.token)).body.posts.filter((p: any) => ours.includes(p.id));
  assert.deepEqual(latest.map((p: any) => p.id), [c.post.id, b.post.id, a.post.id]);

  await db.query('UPDATE ideas SET hidden = true WHERE id = $1', [b.idea.id]);
  const after = (await call('GET', '/posts?sort=popular', fan1.token)).body.posts;
  assert.ok(!after.some((p: any) => p.id === b.post.id));
});

test('피드 페이지: 20개씩 끊어 주고 cursor로 이어 받으며, 잘못된 cursor · sort는 400', async () => {
  const { call, login } = await makeApp({ limits: { postsPerMinute: 1000, aiPerMinute: 1000 } });
  const { token } = await login('device-feed-pages1');
  const sets = await wordSets('음식 개발', 25);
  for (const s of sets) {
    const idea = (await call('POST', '/ideas', token, s)).body.idea;
    await call('POST', '/posts', token, { ideaId: idea.id });
  }

  const p1 = (await call('GET', '/posts?sort=latest', token)).body;
  assert.equal(p1.posts.length, 20);
  assert.equal(p1.nextCursor, '20');
  const p2 = (await call('GET', `/posts?sort=latest&cursor=${p1.nextCursor}`, token)).body;
  assert.ok(p2.posts.length >= 5);
  assert.ok(!p2.posts.some((p: any) => p1.posts.some((q: any) => q.id === p.id)), '페이지끼리 겹치지 않는다');
  const last = (await call('GET', '/posts?sort=latest&cursor=500', token)).body;
  assert.deepEqual(last, { posts: [], nextCursor: null });

  for (const q of ['cursor=abc', 'cursor=-1', 'cursor=1234567', 'sort=hot'])assert.equal((await call('GET', `/posts?${q}`, token)).status, 400, q);
});

// ---------- 상태 확인 ----------
test('/health: 서버 · DB · 벡터 · 집계, 로그인 없이 볼 수 있다', async () => {
  const { call } = await makeApp();
  const h = await call('GET', '/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.ok, true);
  assert.equal(h.body.ai, 'mock');
  assert.equal(h.body.wordVectors.done, h.body.wordVectors.total);
  assert.deepEqual(Object.keys(h.body.stats).sort(), ['aiIdeas', 'aiRecipes', 'cachedIdeas', 'cachedRecipes']);
  assert.equal((await call('GET', '/')).status, 200);
});

test('없는 주소는 404', async () => {
  const { call, login } = await makeApp();
  const { token } = await login('device-notfound-01');
  assert.equal((await call('GET', '/nope', token)).status, 404);
});
