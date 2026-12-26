import typer

app = typer.Typer()


# With a second @app.command(), each one becomes a subcommand: python main.py hello
@app.command()
def hello(name: str = "world") -> None:
    """Greet someone."""
    typer.echo(f"Hello, {name}")
