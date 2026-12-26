from datetime import datetime


def hello() -> None:
    print(f"{datetime.now():%H:%M:%S} It works")
