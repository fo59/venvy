from nicegui import ui


@ui.page("/")
def home() -> None:
    ui.label("It works").classes("text-2xl")
    ui.button("Click me", on_click=lambda: ui.notify("Hello"))


if __name__ in {"__main__", "__mp_main__"}:
    ui.run(title="App", show=False)
