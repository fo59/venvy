from fastapi import FastAPI

from app import models
from app.database import engine

models.Base.metadata.create_all(engine)

app = FastAPI()


@app.get("/")
def home() -> dict[str, str]:
    return {"message": "It works"}
