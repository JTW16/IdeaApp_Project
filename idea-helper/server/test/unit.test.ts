// DB · AI 없이 도는 순수 함수 검사: 조합 키, 텍스트 정리, 금칙어, HTML 이스케이프, 호출 제한.
process.env.NODE_ENV = 'test';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, comboKey, escapeHtml, hasBanned, normalizeText, recipeKind, sentences, shareCode, shuffle } from '../src/common.js';
import { DAY, HOUR, MINUTE, RateLimiter } from '../src/limits.js';
import { nameKey } from '../src/seed.js';
import { vecParam } from '../src/db.js';

test('조합 키: 단어 순서와 상관없이 같고, 카테고리 · 단어 · 방향성이 다르면 달라진다 (목표 4의 바탕)', () => {
  assert.equal(comboKey(1, [3, 1, 2], ''), comboKey(1, [2, 3, 1], ''));
  assert.equal(comboKey(1, [3, 1, 2], ''), '1:1,2,3:');
  assert.notEqual(comboKey(1, [1, 2, 3], ''), comboKey(2, [1, 2, 3], ''));
  assert.notEqual(comboKey(1, [1, 2, 3], ''), comboKey(1, [1, 2, 4], ''));
  assert.notEqual(comboKey(1, [1, 2, 3], ''), comboKey(1, [1, 2, 3], '매콤한'));
  // 숫자 정렬이어야 한다 (문자열 정렬이면 10이 2보다 앞선다)
  assert.equal(comboKey(1, [10, 2, 1], ''), '1:1,2,10:');
});

test('조합 키는 받은 배열을 바꾸지 않는다', () => {
  const ids = [3, 1, 2];
  comboKey(1, ids, '');
  assert.deepEqual(ids, [3, 1, 2]);
});

test('normalizeText: 공백을 하나로 줄이고 양끝을 자른다, 값이 없으면 빈 문자열', () => {
  assert.equal(normalizeText('  매콤한   요리 \n 추천 '), '매콤한 요리 추천');
  assert.equal(normalizeText(undefined), '');
  assert.equal(normalizeText('   '), '');
});

test('nameKey: 공백을 없애고 소문자로 (캠핑 요리 = 캠핑요리 = CAMPING)', () => {
  assert.equal(nameKey('캠핑 요리'), nameKey('캠핑요리'));
  assert.equal(nameKey(' Camping  Cook '), 'campingcook');
});

test('금칙어: 공백을 끼워도, 대소문자를 바꿔도 찾고 평범한 말은 통과시킨다', () => {
  for (const s of ['씨 발', 'ㅅ ㅂ', 'FUCK', 'Sh it', '이 병신아']) assert.ok(hasBanned(s), s);
  for (const s of ['', '캠핑 요리', '여행 앱', '카페 창업', '공모전 주제선정']) assert.ok(!hasBanned(s), s);
});

test('만드는 법 종류: 음식 카테고리만 food', () => {
  assert.equal(recipeKind('음식 개발'), 'food');
  assert.equal(recipeKind('칵테일 만들기'), 'food');
  assert.equal(recipeKind('프로그램 개발'), 'plan');
  assert.equal(recipeKind(''), 'plan');
});

test('sentences: 문장 부호 뒤에서 나누고 빈 조각은 버린다', () => {
  assert.deepEqual(sentences('첫째입니다. 둘째예요!  셋째인가요? 끝'), ['첫째입니다.', '둘째예요!', '셋째인가요?', '끝']);
  assert.deepEqual(sentences(''), []);
  assert.deepEqual(sentences('3.5배 빠릅니다.'), ['3.5배 빠릅니다.']); // 공백 없는 점은 나누지 않는다
});

test('escapeHtml: 공유 웹 페이지에서 스크립트가 실행되지 않게 특수문자를 바꾼다', () => {
  assert.equal(escapeHtml(`<script>alert("x")</script>`), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml(`a & b's`), 'a &amp; b&#39;s');
  assert.equal(escapeHtml('평범한 글'), '평범한 글');
});

test('shuffle: 원소는 그대로, 원본은 안 바뀌고, 새 배열을 준다', () => {
  const src = [1, 2, 3, 4, 5, 6, 7, 8];
  const out = shuffle(src);
  assert.notEqual(out, src);
  assert.deepEqual([...out].sort((a, b) => a - b), src);
  assert.deepEqual(src, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(shuffle([]), []);
});

test('shareCode: 주소에 그대로 쓸 수 있고 겹치지 않는다', () => {
  const codes = new Set(Array.from({ length: 200 }, () => shareCode()));
  assert.equal(codes.size, 200);
  for (const c of codes) assert.match(c, /^[A-Za-z0-9_-]{11}$/);
});

test('AppError: 상태 코드 · 오류 코드 · 메시지를 담는다', () => {
  const e = new AppError(404, 'IDEA_NOT_FOUND', '없어요');
  assert.ok(e instanceof Error);
  assert.deepEqual([e.status, e.code, e.message], [404, 'IDEA_NOT_FOUND', '없어요']);
});

test('vecParam: pgvector 문자열로, 유한하지 않은 값은 0으로', () => {
  assert.equal(vecParam([1, 0.5, -0.25]), '[1.000000,0.500000,-0.250000]');
  assert.equal(vecParam([NaN, Infinity, 2]), '[0,0,2.000000]');
});

test('시간 상수', () => {
  assert.equal(MINUTE, 60_000);
  assert.equal(HOUR, 3_600_000);
  assert.equal(DAY, 86_400_000);
});

test('RateLimiter: key마다 max번까지, 넘으면 막고, 창이 지나면 다시 허용', (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const l = new RateLimiter();

  assert.ok(l.take('a', 3, MINUTE));
  assert.ok(l.take('a', 3, MINUTE));
  assert.ok(l.take('a', 3, MINUTE));
  assert.ok(!l.take('a', 3, MINUTE));
  assert.ok(!l.take('a', 3, MINUTE));
  assert.ok(l.take('b', 3, MINUTE), '다른 key는 따로 센다');

  now += MINUTE - 1;
  assert.ok(!l.take('a', 3, MINUTE), '창이 끝나기 직전까지는 막힌다');
  now += 1;
  assert.ok(l.take('a', 3, MINUTE), '창이 지나면 처음부터 다시 센다');
});

test('RateLimiter: 기록이 5만 개를 넘으면 지난 창은 정리한다', (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const l = new RateLimiter();
  for (let i = 0; i < 50_000; i++) l.take(`k${i}`, 1, MINUTE);
  now += MINUTE;
  l.take('new', 1, MINUTE); // 크기가 50,001이 되는 순간 정리
  assert.equal((l as any).hits.size, 1);
});

test('AI 중계(배포본): 키 없이 중계 주소 · 토큰이 있으면 Gemini 대신 중계 함수로 보내고, 키는 보내지 않는다', async () => {
  const { createAi } = await import('../src/ai.js');
  const { config } = await import('../src/config.js');
  const cfg = { ...config, gemini: { ...config.gemini, apiKey: '', relayUrl: 'https://relay.example/functions/v1/ai-relay', relayToken: 'relay-token' } };
  // 토큰이 없으면 예시 AI
  assert.equal(createAi({ ...cfg, gemini: { ...cfg.gemini, relayToken: '' } }).name, 'mock');
  const ai = createAi(cfg);
  assert.equal(ai.name, 'gemini');
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Record<string, string> });
    const text = JSON.stringify({ title: '중계 아이디어', content: '중계로 받은 설명.' });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const out = await ai.generateIdea({ categoryName: '음식 개발', words: ['감자', '치즈', '고추'], direction: '' });
    assert.equal(out.title, '중계 아이디어');
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `https://relay.example/functions/v1/ai-relay/${config.gemini.model}:generateContent`);
  assert.equal(seen[0].headers['x-relay-token'], 'relay-token');
  assert.equal(seen[0].headers['x-goog-api-key'], undefined);
});
