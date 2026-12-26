from fastapi.testclient import TestClient

from app.main import app


def test_home() -> None:
    assert TestClient(app).get("/").status_code == 200
