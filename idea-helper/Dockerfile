# 앱 웹 화면 + API 서버를 한 이미지로. 빌드 위치: idea-helper/
# 비밀값(GEMINI_API_KEY · DATABASE_URL · JWT_SECRET)은 넣지 않는다 → 실행할 때 환경 변수로.
# 값이 없으면 예시 AI + 컨테이너 안 DB(다시 배포하면 데이터가 사라짐)로 동작한다.
FROM node:24-slim AS web
ARG BASE_PATH=/team5
WORKDIR /build/app
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app ./
COPY shared ../shared
RUN node -e "const f='app.json',c=require('./'+f);c.expo.experiments.baseUrl=process.argv[1];require('fs').writeFileSync(f,JSON.stringify(c))" "$BASE_PATH" \
 && EXPO_PUBLIC_API_URL="$BASE_PATH" npx expo export --platform web --output-dir /web

FROM node:24-slim
ARG BASE_PATH=/team5
WORKDIR /srv/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/src ./src
COPY server/tsconfig.json ./
COPY shared ../shared
COPY --from=web /web ../web
RUN mkdir -p /srv/data && chown node:node /srv/data
ENV NODE_ENV=production PORT=8080 WEB_DIR=/srv/web BASE_PATH=$BASE_PATH TRUST_PROXY=1 \
    PGLITE_DIR=/srv/data/pglite PUBLIC_BASE_URL=https://daelim.minq.live$BASE_PATH
USER node
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/index.ts"]
