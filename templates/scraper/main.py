import csv

from scraper.pages import fetch, parse

URL = "https://quotes.toscrape.com"


def main() -> None:
    rows = parse(fetch(URL))
    with open("results.csv", "w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=["text", "url"])
        writer.writeheader()
        writer.writerows(rows)
    print(f"Saved {len(rows)} links to results.csv")


if __name__ == "__main__":
    main()
