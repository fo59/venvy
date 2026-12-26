import customtkinter as ctk


class Window(ctk.CTk):
    def __init__(self) -> None:
        super().__init__()
        self.title("App")
        self.geometry("420x240")
        self.label = ctk.CTkLabel(self, text="It works")
        self.label.pack(pady=(60, 16))
        ctk.CTkButton(self, text="Click me", command=self.on_click).pack()

    def on_click(self) -> None:
        self.label.configure(text="Clicked")
