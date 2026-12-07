// 00 앱 처음 실행: 익명 토큰 — POST /auth/anonymous
import type { FastifyInstance } from 'fastify';
import type { AuthRequest, AuthResponse } from '../../../shared/api.js';
import type { Ctx } from '../context.js';
import { DAY, HOUR } from '../limits.js';

export function authRoutes(app: FastifyInstance, { config, db, limit }: Ctx) {
  app.post<{ Body: AuthRequest }>('/auth/anonymous', {
    schema: {
      body: {
        type: 'object', required: ['deviceId'], additionalProperties: false,
        properties: { deviceId: { type: 'string', minLength: 8, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' } },
      },
    },
  }, async (req): Promise<AuthResponse> => {
    limit(`auth:${req.ip}`, config.limits.authPerHourPerIp, HOUR);
    const nickname = `익명의 발상가 #${String(Math.floor(1000 + Math.random() * 9000))}`;
    const r = await db.query<{ id: string; nickname: string }>(
      `INSERT INTO anon_users (device_id, nickname) VALUES ($1, $2)
       ON CONFLICT (device_id) DO UPDATE SET device_id = EXCLUDED.device_id RETURNING id, nickname`,
      [req.body.deviceId, nickname],
    );
    const user = r.rows[0];
    const token = app.jwt.sign({ sub: user.id, nick: user.nickname }, { expiresIn: `${config.tokenDays}d` });
    return { userId: user.id, nickname: user.nickname, token, expiresAt: new Date(Date.now() + config.tokenDays * DAY).toISOString() };
  });
}
