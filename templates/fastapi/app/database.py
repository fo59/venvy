from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

engine = create_engine("sqlite:///app.db", connect_args={"check_same_thread": False})


def get_session() -> Iterator[Session]:
    """Use in a route: session: Session = Depends(get_session)"""
    with Session(engine) as session:
        yield session
