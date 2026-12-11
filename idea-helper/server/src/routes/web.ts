// (배포) 앱 웹 빌드를 함께 보여 준다. API에 없는 GET 요청만 여기로 온다.
import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.ttf': 'font/ttf',
};

export function webRoutes(app: FastifyInstance, webDir: string) {
  const root = resolve(webDir);
  app.setNotFoundHandler(async (req, reply) => {
    const notFound = () => reply.status(404).send({ error: { code: 'NOT_FOUND', message: '없는 주소입니다' } });
    if (req.method !== 'GET') return notFound();
    let path: string;
    try { path = decodeURIComponent(req.url.split('?')[0]); } catch { return notFound(); }
    const file = resolve(root, `.${path}`);
    if (file !== root && !file.startsWith(root + sep)) return notFound(); // 폴더 밖 접근 차단
    const type = TYPES[extname(file)];
    if (type) {
      const body = await readFile(file).catch(() => null);
      return body ? reply.type(type).send(body) : notFound();
    }
    // 화면 주소(/feed 등)는 모두 index.html (앱이 화면을 고른다)
    return reply.type(TYPES['.html']).send(await readFile(resolve(root, 'index.html')));
  });
}
