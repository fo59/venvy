from pathlib import Path

import matplotlib

matplotlib.use("Agg")  # draw to a file, without a window

import matplotlib.pyplot as plt
import pandas as pd

ROOT = Path(__file__).parent


def main() -> None:
    sales = pd.read_csv(ROOT / "data" / "sales.csv", parse_dates=["date"])
    print(sales.describe())
    sales.plot(x="date", y="amount")
    plt.savefig(ROOT / "sales.png")
    print("Saved sales.png")


if __name__ == "__main__":
    main()
