# main 배포 설명서 (준비 중)

Argo CD가 `apps/team5`를 읽어 `team5` 공간에 앱을 띄운다. **아직 Argo CD에 등록하지 않았다.** 등록 전에 교수님 확인이 필요하다.

- `apps/team5/app.yaml`: 앱 Deployment 1개 + Service. DB는 컨테이너 안(PGlite)이라 Pod를 바꾸면 데이터가 사라진다.
- `apps/team5/kustomization.yaml`: 네임스페이스 `team5`, 이미지 이름과 태그(digest).
- 이미지: main에 합치면 Actions(`image-main` 작업)가 `docker.minq.live/team5/idea-support-server:main-커밋번호`로 올린다.
- 필요한 시크릿(저장소 전체 시크릿): `REGISTRY_USER`, `REGISTRY_PASSWORD`. 없으면 올리기를 건너뛴다.
- 아직 없는 것: 바깥 주소 연결(public). 수업 서버의 Caddy 설정이 필요해서 교수님이 정해 줘야 한다.
- Argo CD 앱 값: Repository `https://github.com/JTW16/IdeaApp_Project.git`, Revision `main`, Path `deploy/classroom-eks/apps/team5`, Namespace `team5`.
