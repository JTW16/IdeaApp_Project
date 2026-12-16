-- 수업 배포본(팀 주소) 전용 DB 계정 · 공간 만들기. Supabase 대시보드 → SQL Editor에서 한 번 실행한다.
--
-- 왜: 배포본 이미지에 DB 주소를 넣어야 하는데, 관리자(postgres) 비밀번호를 넣으면 이미지를 받는 사람이 DB 전체를 쓸 수 있다.
--     그래서 '자기 공간(team5_deploy 스키마)만 쓸 수 있는 계정'을 따로 만들어 그 비밀번호만 이미지에 넣는다.
--     로컬 시연용 데이터(public 스키마)는 이 계정으로 읽을 수도 고칠 수도 없다. 새면 이 계정만 지우면 된다.
--
-- 실행 전에 아래 '여기에_비밀번호' 한 곳을 바꾼다: 영문 대소문자 + 숫자만, 24자 이상 (특수문자는 주소에서 깨질 수 있음).
-- 실행 후 GitHub 시크릿 DEPLOY_DATABASE_URL 값(Session pooler 주소):
--   postgresql://team5_deploy.<프로젝트ID>:<위 비밀번호>@<풀러 호스트>:5432/postgres
--   (대시보드 Connect → Session pooler 주소에서 'postgres.' 부분만 'team5_deploy.'으로, 비밀번호만 바꾼 것)

CREATE ROLE team5_deploy LOGIN PASSWORD '여기에_비밀번호' CONNECTION LIMIT 10;

-- 이 계정만의 공간. 서버가 켜질 때 schema.sql로 여기에 테이블을 만든다.
-- (AUTHORIZATION team5_deploy로 주인을 바꾸면 Supabase에서 'must be able to SET ROLE' 오류 → 권한만 준다)
CREATE SCHEMA IF NOT EXISTS team5_deploy;
GRANT USAGE, CREATE ON SCHEMA team5_deploy TO team5_deploy;

-- pgvector의 vector 타입을 쓸 수 있게 (확장이 public · extensions 중 어디에 있든)
GRANT USAGE ON SCHEMA public TO team5_deploy;
GRANT USAGE ON SCHEMA extensions TO team5_deploy;

-- 접속하면 자기 공간이 먼저 보이게. 테이블 이름이 같아도 로컬 데이터(public)와 섞이지 않는다
ALTER ROLE team5_deploy SET search_path = team5_deploy, public, extensions;
-- 오래 걸리는 질의가 DB를 붙잡지 않게
ALTER ROLE team5_deploy SET statement_timeout = '15s';

-- 확인: 아래 두 줄이 모두 false여야 한다 (로컬 시연 데이터에 손대지 못함)
SELECT has_table_privilege('team5_deploy', 'public.words', 'SELECT') AS can_read_local_words,
       has_table_privilege('team5_deploy', 'public.ideas', 'INSERT') AS can_write_local_ideas;

-- 되돌리기(배포본 데이터까지 모두 지움):
--   DROP SCHEMA team5_deploy CASCADE; DROP ROLE team5_deploy;
