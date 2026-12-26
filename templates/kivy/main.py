from pathlib import Path

from kivy.app import App
from kivy.lang import Builder
from kivy.properties import NumericProperty
from kivy.uix.boxlayout import BoxLayout


class Home(BoxLayout):
    count = NumericProperty(0)


class MainApp(App):
    title = "App"

    def build(self) -> Home:
        Builder.load_file(str(Path(__file__).parent / "ui" / "home.kv"))
        return Home()


if __name__ == "__main__":
    MainApp().run()
