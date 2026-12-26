from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

app = FastAPI()
clients: set[WebSocket] = set()


@app.get("/")
def home() -> FileResponse:
    return FileResponse(Path(__file__).parent / "index.html")


@app.websocket("/ws")
async def chat(client: WebSocket) -> None:
    await client.accept()
    clients.add(client)
    try:
        while True:
            text = await client.receive_text()
            for other in list(clients):
                await other.send_text(text)
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(client)
