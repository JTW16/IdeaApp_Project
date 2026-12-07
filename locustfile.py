"""부하 테스트 (14주차). 우리 팀 주소에만, 최대 30명, 한 번에 2분 이내.
AI를 부르는 API(창조 · 만드는 법)는 넣지 않는다 → 비용이 들지 않는다.

    python -m locust                                   # http://localhost:8089 에서 10명 → 30명
    python -m locust --host http://localhost:4000      # 내 PC 서버
"""
import uuid

import requests
from locust import HttpUser, between, events, task

HOST = "https://daelim.minq.live/team5"
shared = {}


@events.test_start.add_listener
def sign_in(environment, **kwargs):
    # 토큰은 하나만 받아 같이 쓴다 (토큰 발급은 IP당 시간당 30번 제한)
    host = (environment.host or HOST).rstrip("/")
    res = requests.post(f"{host}/auth/anonymous", json={"deviceId": f"loadtest-{uuid.uuid4().hex}"}, timeout=10)
    res.raise_for_status()
    headers = {"Authorization": f"Bearer {res.json()['token']}"}
    cats = requests.get(f"{host}/categories", headers=headers, timeout=10)
    cats.raise_for_status()
    shared.update(headers=headers, category=cats.json()["defaults"][0]["id"])


class Visitor(HttpUser):
    host = HOST
    wait_time = between(1, 3)

    def on_start(self):
        self.client.headers.update(shared.get("headers", {}))

    @task(3)
    def feed(self):
        self.client.get("/posts", name="피드 목록")

    @task(3)
    def draw(self):
        self.client.post("/words/draw", json={"categoryId": shared.get("category", 1), "fixedWordIds": []}, name="단어 다시 뽑기")

    @task(1)
    def health(self):
        self.client.get("/common/health", name="health")
