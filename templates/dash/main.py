from dash import Dash, Input, Output, dcc, html

app = Dash(__name__)
app.layout = html.Main([
    html.H1("Dashboard"),
    dcc.Slider(1, 10, 1, value=3, id="count"),
    dcc.Graph(id="chart"),
])


@app.callback(Output("chart", "figure"), Input("count", "value"))
def draw(count: int) -> dict:
    x = list(range(count + 1))
    return {"data": [{"x": x, "y": [n * n for n in x]}]}


if __name__ == "__main__":
    app.run(debug=True)
