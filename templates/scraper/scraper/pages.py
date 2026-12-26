import httpx
from bs4 import BeautifulSoup


def fetch(url: str) -> str:
    response = httpx.get(url, follow_redirects=True, timeout=20)
    response.raise_for_status()
    return response.text


def parse(html: str) -> list[dict[str, str]]:
    page = BeautifulSoup(html, "html.parser")
    return [{"text": link.get_text(strip=True), "url": str(link["href"])} for link in page.select("a[href]")]
