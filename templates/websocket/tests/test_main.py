from fastapi.testclient import TestClient

from app.main import app


def test_chat() -> None:
    with TestClient(app).websocket_connect("/ws") as socket:
        socket.send_text("hi")
        assert socket.receive_text() == "hi"
