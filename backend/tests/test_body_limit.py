"""One huge upload can't fill the server's memory: 413 before the route runs."""
from app.main import MAX_BODY

AUTH = {"Authorization": "Bearer test-token"}


def test_oversized_body_is_refused(client):
    r = client.post("/api/v1/telemetry/batch", content=b"x" * (MAX_BODY + 1),
                    headers={**AUTH, "Content-Type": "application/json"})
    assert r.status_code == 413


def test_oversized_chunked_body_is_refused(client):
    def chunks():
        for _ in range(5):
            yield b"x" * (1024 * 1024)
    r = client.post("/api/v1/telemetry/batch", content=chunks(), headers={**AUTH, "Content-Type": "application/json"})
    assert r.status_code == 413


def test_normal_body_still_works(client):
    r = client.post("/api/v1/telemetry/batch", json={"device_id": "p", "machine_id": "x", "rows": []}, headers=AUTH)
    assert r.status_code != 413
