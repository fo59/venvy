from PySide6.QtWidgets import QLabel, QMainWindow, QPushButton, QVBoxLayout, QWidget


class Window(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("App")
        self.label = QLabel("It works")
        button = QPushButton("Click me")
        button.clicked.connect(lambda: self.label.setText("Clicked"))

        body = QWidget()
        layout = QVBoxLayout(body)
        layout.addWidget(self.label)
        layout.addWidget(button)
        self.setCentralWidget(body)
