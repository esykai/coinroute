<div align="center">

  <img src="assets/logo.svg" alt="Logo" width="96" height="96">

  <h1>CoinRoute</h1>

  <p>A crypto swap calculator: describe what you exchange and at what rate, and the site shows the chain, the fees and where the result is bigger.</p>

  <p>
    <img alt="HTML5" src="https://img.shields.io/badge/HTML5-E34F26?style=flat-square&logo=html5&logoColor=white">
    <img alt="CSS3" src="https://img.shields.io/badge/CSS3-1572B6?style=flat-square&logo=css3&logoColor=white">
    <img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-ES2020-F7DF1E?style=flat-square&logo=javascript&logoColor=black">
    <img alt="OpenAI-compatible" src="https://img.shields.io/badge/API-OpenAI--compatible-412991?style=flat-square">
    <img alt="No build" src="https://img.shields.io/badge/build-none-6e6e73?style=flat-square">
    <img alt="RU EN 中文" src="https://img.shields.io/badge/RU%20EN%20%E4%B8%AD%E6%96%87-8957e5?style=flat-square">
  </p>

</div>

<p align="center"><b>English</b> <a href="README.ru.md">Русский</a> <a href="README.zh.md">中文</a></p>

CoinRoute is a static site: `index.html`, styles, a few scripts and no build step. You paste a note
with amounts, rates and fees, the model returns JSON through an OpenAI-compatible, Anthropic
(Claude), Google Gemini or OpenAI Responses API, and the page turns it into an interactive
calculation. The summary, charts and route cards recalculate in the
browser while you drag the amount slider or edit a rate.

<p align="center">
  <img src="assets/screenshots/en/landing.png" width="920" alt="CoinRoute home screen">
</p>

## What it does

- Parses a rough note in Russian, English or Chinese: slang, typos, "forgot how much, calculate it" are filled in by the model.
- Streams the answer: while the model thinks, you see the elapsed time, an approximate token count and the reasoning itself. A request can be stopped.
- Reasoning level: `Off`, `Low`, `Medium`, `High`. "Off" disables thinking: OpenAI-compatible and Responses get `reasoning_effort: "none"`, Claude and Gemini get a thinking config, and the model answers without reasoning.
- Calculator summary in two modes: "Spend" shows what you get for an amount, "Receive" shows how much to invest for a target (100 USDT, 0.5 SOL).
- Compares any number of options: rates and fees of each route are editable in "Adjust rates and fees", routes can be duplicated and removed.
- Computes the switching point: "above 3 729 ₽, T-Crypto → SOL becomes better". Routes are linear, so the point is solved analytically, fixed and percentage fees included.
- Charts: effective rate (or return × when the start and final assets match), net result, fees per step.
- Model commentary with warnings about contradictions in the note and assumptions. The raw model response is shown only behind a disclosure in the error card.
- Interface languages: Russian, English, Chinese. Switch in the header; the first launch picks the browser language. Model answers arrive in the selected language.
- History of the last eight calculations with your edits to the amount and rates, dark and light theme, responsive layout.
- When the stream breaks (gateway errors such as `APIConnectionError`, `TransferEncodingError`), the request is retried once automatically.

## Screenshots

<p align="center">
  <img src="assets/screenshots/en/summary.png" width="920" alt="Summary card: amount slider, route comparison, switching point and editable rates">
</p>

The summary card with the amount slider, the comparison of routes, the switching point and the
editable rates of each route.

<p align="center">
  <img src="assets/screenshots/en/charts.png" width="920" alt="Charts: effective rate, net result and fees">
</p>

Charts: the effective rate, the net result on hand and the fees per route.

<p align="center">
  <img src="assets/screenshots/en/routes.png" width="920" alt="Route cards with steps, fees and totals">
</p>

Route cards: every step with its formula, the fees and the final amount on hand.

<p align="center">
  <img src="assets/screenshots/en/dark.png" width="920" alt="CoinRoute in the dark theme">
</p>

The same calculation in the dark theme.

## How it works

```text
Note
  └─▶ POST /chat/completions (stream, SSE) ──▶ JSON by schema
                                                  │
                                                  ▼
                                       scenario.js: routes, ops, fees
                                                  │
                    ┌─────────────────────────────┼─────────────────────────────┐
                    ▼                             ▼                             ▼
             summary and switching point   charts and route cards      edits and sliders
```

The prompt asks the model for strict JSON: routes (`routes`) built from `buy` / `convert` / `fee`
steps with `from`, `to`, `price`, `priceMode`, a `percent` fee or a fixed `amount`, plus a verdict,
warnings and assumptions. `scenario.js` turns the steps into a computable model and runs the chain
for any amount: buy, convert, fixed or percentage fee. The "Receive" mode solves the inverse
problem; since the chain is linear, two trial runs give the required starting amount. When routes
cannot be recalculated (a rate is missing, start or final assets differ), the page falls back to a
static calculation with the model's numbers and hides the calculator.

## Quick start

Open `index.html` by double click, or serve the folder with any static server:

```bash
npx serve .
# or
python -m http.server 8080
```

On first launch the settings dialog opens: pick the API provider (OpenAI-compatible, Claude,
Google Gemini or OpenAI Responses), leave the Base URL empty to use the provider's default address
or enter your own, and type your API key. The model list loads from the provider's models endpoint;
the default model is `deepseek-v4.1-flash`. After saving, paste a note and press "Calculate" or
`Ctrl + Enter`.

## Settings

Open with the gear in the header. Everything lives in the browser's `localStorage`
(`cryptocheck.settings.v1`, `cryptocheck.history.v1`, `coinroute.lang`, and so on).

<p align="center">
  <img src="assets/screenshots/en/settings.png" width="920" alt="Settings dialog: API provider, Base URL, API key, reasoning level and language">
</p>

| Setting | Where | Purpose |
|---|---|---|
| Provider | gear | OpenAI-compatible (Chat Completions), Claude / Anthropic Messages, Google Gemini or OpenAI Responses |
| Base URL | gear | API address; prefilled when the provider changes, editable for proxies, e.g. `https://api.example.com/v1` |
| API key | gear | sent as `Authorization: Bearer`, `x-api-key` (Anthropic) or `x-goog-api-key` (Gemini); not present in the code or the repository |
| Model | header menu | list from the provider's models endpoint; the context size is shown when the provider reports it |
| Reasoning | model menu, gear | Off / Low / Medium / High: OpenAI-compatible and Responses get `reasoning_effort` (`"none"` for Off), Claude and Gemini get a thinking config |
| Show reasoning | gear | whether to stream `reasoning_content` into the waiting card |
| Language | `RU` / `EN` / `中` button | Russian, English, Chinese; kept between visits |

## Model response format

The model returns one JSON object: `title`, `summary`, `verdict { winner, badge, detail, saving }`,
`routes[] { side, short, label, tag, start, steps[], final, fees[], feesTotal, effectiveRate }`,
`comparison` (only for two routes), `insights[]`, `warnings[]`, `assumptions[]`.
A conversion step must contain `from`, `to`, `price` and `priceMode` (`perTo` means "1 to = price from",
`perFrom` means "1 from = price to"); a fee step carries either `percent` or a fixed `amount` in the
asset held at that moment. A rate range goes into `price` as the midpoint with `priceMin` / `priceMax`
for the bounds. Assumptions and contradictions found in the note go to `warnings` instead of being
hidden in rounding.

## Layout

```text
.
├── index.html                     markup: header, composer, landing, settings dialog
├── styles.css                     Apple-like theme, light and dark, responsive
├── i18n.js                        interface dictionaries: ru, en, zh
├── providers.js                   API providers: request builders, model lists, SSE and JSON parsers
├── scenario.js                    engine: extracts the scenario from JSON, runs chains, fees and the switching point
├── app.js                         API requests, streaming, rendering, charts, history, settings
├── assets/logo.svg                logo for README and the header
├── assets/screenshots/{ru,en,zh}/ screenshots for each README language
├── .github/workflows/pages.yml    GitHub Pages deployment
├── README.md / README.ru.md / README.zh.md
```

## Privacy and limitations

- Base URL and API key are entered by the user and stay in their browser. The sources contain
  no API keys and no third-party proxy addresses; only the official default provider addresses
  are set in `providers.js`. If you host the site publicly, note that the key
  entered in the browser is sent straight to the chosen API in requests, so for public access it is
  better to proxy requests through your own server.
- "Model commentary", warnings and assumptions are generated by AI from the original note. After
  editing rates, rely on the live summary and charts. When the interface language changes, the old
  model commentary stays in the language it was generated in.
- `app.js` exposes a debug hook `window.__cc.render(data, ctx)` that draws any JSON without a model
  request. Handy for checking layout.
- Calculations are for reference: exchange and network fees and rates change, and the model can be wrong.
