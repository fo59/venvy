from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


# class Item(Base):
#     __tablename__ = "items"
#     id: Mapped[int] = mapped_column(primary_key=True)
#     name: Mapped[str]
