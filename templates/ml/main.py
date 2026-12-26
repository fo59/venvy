from sklearn.datasets import load_iris
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split

from model.train import build


def main() -> None:
    x, y = load_iris(return_X_y=True)
    x_train, x_test, y_train, y_test = train_test_split(x, y, random_state=0)
    model = build().fit(x_train, y_train)
    print(f"Accuracy: {accuracy_score(y_test, model.predict(x_test)):.2f}")


if __name__ == "__main__":
    main()
