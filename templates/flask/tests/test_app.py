from app import create_app


def test_home() -> None:
    assert create_app().test_client().get("/").status_code == 200
