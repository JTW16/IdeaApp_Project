// AI 중계 함수 (Supabase Edge Function, Deno).
// 수업 배포본(팀 주소)은 이미지에 Gemini 키를 넣을 수 없어서, 키는 여기(Supabase 비밀값)에만 두고
// 배포본 서버는 '중계 전용 토큰'으로 이 함수를 부른다. 함수가 키를 붙여 Gemini로 넘기고 답을 그대로 돌려준다.
//
// 받는 주소: POST https://<프로젝트>.supabase.co/functions/v1/ai-relay/<모델>:<메서드>
//   (서버 ai.ts가 Gemini 주소 대신 이 주소 뒤에 같은 '/모델:메서드'를 붙여 부른다)
// 막는 것: 토큰이 틀리면 401, 정해진 모델 · 메서드가 아니면 403, 요청이 너무 크면 413.
//   → 토큰이 새도 할 수 있는 일은 '우리 모델로 글 만들기 · 임베딩'뿐이고, RELAY_TOKEN을 바꾸면 바로 막힌다.
//
// 비밀값 (Supabase 대시보드 → Edge Functions → Secrets): GEMINI_API_KEY, RELAY_TOKEN
// 설정: 'Verify JWT'(Enforce JWT verification)는 끈다 — Supabase 로그인 토큰 대신 x-relay-token으로 확인한다.

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
const ALLOWED: Record<string, string[]> = {
  generateContent: (Deno.env.get('RELAY_TEXT_MODELS') ?? 'gemini-3.5-flash,gemini-flash-latest').split(','),
  batchEmbedContents: (Deno.env.get('RELAY_EMBED_MODELS') ?? 'gemini-embedding-001').split(','),
};
const MAX_BODY = 256 * 1024; // 임베딩 100개 묶음도 넉넉히 들어가는 크기
const MAX_OUTPUT_TOKENS = 8192; // 만드는 법(가장 긴 답)보다 넉넉히

/** 길이가 달라도 시간 차이로 토큰을 짐작하지 못하게 끝까지 비교한다 */
function sameToken(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const json = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { code: status, message } }), { status, headers: { 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  const key = Deno.env.get('GEMINI_API_KEY') ?? '';
  const token = Deno.env.get('RELAY_TOKEN') ?? '';
  if (!key || token.length < 32) return json(500, '중계 함수 비밀값(GEMINI_API_KEY, RELAY_TOKEN 32자 이상)이 없습니다');
  if (req.method !== 'POST') return json(405, 'POST만 받습니다');
  if (!sameToken(req.headers.get('x-relay-token') ?? '', token)) return json(401, '중계 토큰이 올바르지 않습니다');

  // 주소 끝의 '<모델>:<메서드>'만 본다 (앞부분 /functions/v1/ai-relay는 환경마다 다를 수 있음)
  const last = decodeURIComponent(new URL(req.url).pathname.split('/').pop() ?? '');
  const [model, method] = last.split(':');
  if (!model || !method || !ALLOWED[method]?.includes(model)) return json(403, `허용하지 않는 요청입니다: ${last}`);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, '요청이 너무 큽니다');
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, 'JSON이 아닙니다');
  }
  if (method === 'generateContent') {
    body.generationConfig = { ...(body.generationConfig ?? {}) };
    body.generationConfig.maxOutputTokens = Math.min(Number(body.generationConfig.maxOutputTokens) || MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
  } else if (!Array.isArray(body.requests) || body.requests.length > 100) {
    return json(400, '임베딩은 한 번에 100개까지');
  }

  const res = await fetch(`${GEMINI}/${model}:${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
  });
  // 상태 코드와 본문을 그대로 넘긴다 → 서버의 429(한도) · 503(붐빔) 처리와 예비 모델 전환이 그대로 동작
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
});
