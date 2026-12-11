// 배포 설정: 수업 서버 상태 확인, 주소 앞부분(/team5), 앱 화면 함께 보여 주기
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../src/db.js';
import { createAi } from '../src/ai.js';
import { seedWords } from '../src/seed.js';
import { config } from '../src/config.js';
import { buildApp } from '../src/app.js';

test('배포 설정: /common/health, /team5 접두어, 앱 화면, 폴더 밖 접근 차단', async () => {
  const webDir = await mkdtemp(join(tmpdir(), 'web-'));
  await writeFile(join(webDir, 'index.html'), '<title>app</title>');
  const cfg = { ...config, gemini: { ...config.gemini, apiKey: '' }, webDir, basePath: '/team5' };
  const db = await openDb({ pgliteDir: 'memory://' });
  await migrate(db);
  await seedWords(db, () => {});
  const app = await buildApp({ config: cfg, db, ai: createAi(cfg), quiet: true });
  try {
    for (const url of ['/common/health', '/team5/common/health']) {
      const r = await app.inject({ url });
      assert.equal(r.statusCode, 200);
      assert.equal(r.json().status, 'ok');
      assert.equal(r.json().database, 'up');
    }
    for (const url of ['/', '/team5', '/team5/feed']) assert.match((await app.inject({ url })).body, /<title>app/);
    assert.equal((await app.inject({ url: '/team5/nothing.js' })).statusCode, 404);
    assert.equal((await app.inject({ url: '/..%2f..%2fetc%2fhosts.json' })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: '/nothing' })).statusCode, 404);
    assert.equal((await app.inject({ url: '/team5/categories' })).statusCode, 401);
  } finally {
    await app.close();
    await db.close();
  }
});
