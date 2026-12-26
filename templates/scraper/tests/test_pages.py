from scraper.pages import parse


def test_parse() -> None:
    assert parse('<a href="/a"> One </a><a>skip</a>') == [{"text": "One", "url": "/a"}]
