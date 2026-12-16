# 앱 웹 화면 + API 서버를 한 이미지로. 빌드 위치: idea-helper/
# Gemini 키 · DB 관리자 비밀번호는 넣지 않는다.
# 수업 배포는 실행할 때 환경 변수를 넘길 수 없어서, dev 배포 때만 Actions가 server/deploy.env를 만들어 넣는다:
#   AI_RELAY_URL · AI_RELAY_TOKEN (키는 중계 함수에만, 여기엔 중계 전용 토큰) + DATABASE_URL (배포 전용 DB 계정)
# 파일이 없으면(PR · main · 로컬 빌드) 예시 AI + 컨테이너 안 DB(다시 배포하면 데이터가 사라짐)로 동작한다.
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
# deploy.env는 없을 수도 있다 (package.json이 함께 있어 COPY가 실패하지 않음)
# 서버는 node 사용자로 돈다 → 주인을 node로 (안 하면 root 소유 600 파일이라 못 읽고 조용히 예시 AI로 뜬다, 12-16)
COPY --chown=node:node server/package.json server/deploy.env* ./
COPY server/src ./src
COPY server/tsconfig.json ./
COPY shared ../shared
COPY --from=web /web ../web
RUN mkdir -p /srv/data && chown node:node /srv/data
ENV NODE_ENV=production PORT=8080 WEB_DIR=/srv/web BASE_PATH=$BASE_PATH TRUST_PROXY=1 \
    PGLITE_DIR=/srv/data/pglite PUBLIC_BASE_URL=https://daelim.minq.live$BASE_PATH \
    DOTENV_CONFIG_PATH=/srv/server/deploy.env
USER node
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/index.ts"]
