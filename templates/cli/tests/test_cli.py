from typer.testing import CliRunner

from app.cli import app


def test_hello() -> None:
    result = CliRunner().invoke(app, ["--name", "Ada"])
    assert result.output == "Hello, Ada\n"
