// 여러 API가 함께 쓰는 오류 · 텍스트 규칙 (DB · AI를 쓰지 않는 순수 함수)
import { randomBytes } from 'node:crypto';
import { nameKey } from './seed.js';

/** API가 앱에 돌려줄 오류: { error: { code, message } }와 상태 코드 */
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const BANNED = ['시발', '씨발', 'ㅅㅂ', '병신', 'ㅄ', '개새', '좆', '존나', '니애미', '느금', '썅', 'fuck', 'shit', 'bitch'];
/** 금칙어 검사 (공백 · 대소문자 무시). 카테고리 이름과 AI 결과에 쓴다. */
export const hasBanned = (s: string) => BANNED.some((b) => nameKey(s).includes(b));
// '술'은 기술 · 미술에도, '카페'는 카페 창업에도 들어가서 뺐다 (음식 카테고리로 잘못 판단)
const FOOD_RE = /음식|요리|레시피|메뉴|디저트|베이킹|음료|간식|반찬|빵|과자|안주|주류|칵테일|도시락|밀키트/;
/** 만드는 법 종류: 음식 카테고리면 재료 · 만드는 순서, 아니면 준비물 · 실행 단계 */
export const recipeKind = (categoryName: string): 'food' | 'plan' => (FOOD_RE.test(categoryName) ? 'food' : 'plan');

export const normalizeText = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
export const comboKey = (categoryId: number, wordIds: number[], direction: string) =>
  `${categoryId}:${[...wordIds].sort((a, b) => a - b).join(',')}:${direction}`;

export const shuffle = <T>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};
export const shareCode = () => randomBytes(8).toString('base64url');
/** 아이디어 설명을 문장마다 나눈다 (공유 웹 페이지에서 문단으로 보이게, 앱의 IdeaText와 같은 규칙) */
export const sentences = (text: string) => text.replace(/([.!?])\s+/g, '$1\n').split('\n').map((s) => s.trim()).filter(Boolean);
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
