from app.schema import schema


def test_hello() -> None:
    result = schema.execute_sync('{ hello(name: "Ada") }')
    assert result.data == {"hello": "Hello, Ada"}
