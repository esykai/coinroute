<div align="center">

  <img src="assets/logo.svg" alt="标志" width="96" height="96">

  <h1>CoinRoute</h1>

  <p>加密货币兑换计算器：写下要兑换什么、按什么汇率，网站会展示兑换链、手续费，以及哪个方案到手更多。</p>

  <p>
    <img alt="HTML5" src="https://img.shields.io/badge/HTML5-E34F26?style=flat-square&logo=html5&logoColor=white">
    <img alt="CSS3" src="https://img.shields.io/badge/CSS3-1572B6?style=flat-square&logo=css3&logoColor=white">
    <img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-ES2020-F7DF1E?style=flat-square&logo=javascript&logoColor=black">
    <img alt="OpenAI-compatible" src="https://img.shields.io/badge/API-OpenAI--compatible-412991?style=flat-square">
    <img alt="无需构建" src="https://img.shields.io/badge/%E6%9E%84%E5%BB%BA-%E4%B8%8D%E9%9C%80%E8%A6%81-6e6e73?style=flat-square">
    <img alt="RU EN 中文" src="https://img.shields.io/badge/RU%20EN%20%E4%B8%AD%E6%96%87-8957e5?style=flat-square">
  </p>

</div>

<p align="center"><a href="README.md">English</a> <a href="README.ru.md">Русский</a> <b>中文</b></p>

CoinRoute 是一个不需要构建的静态网站：`index.html`、样式、几个脚本，没有其他依赖。用户粘贴一段
包含金额、汇率和手续费的笔记，模型通过兼容 OpenAI 的 API、Anthropic（Claude）、Google Gemini
或 OpenAI Responses 返回 JSON，页面据此生成可交互的计算。
拖动金额滑块或修改汇率时，汇总、图表和路线卡片会在浏览器里立即重新计算。

<p align="center">
  <img src="assets/screenshots/zh/landing.png" width="920" alt="CoinRoute 首页">
</p>

## 功能

- 解析俄语、英语或中文的随手笔记：缩写、错别字、「忘了多少，帮我算」都会由模型补全。
- 流式显示回答：模型输出推理时，可以看到耗时、大约的词元数和推理内容，请求也可以随时停止。
- 推理级别：`关闭`、`低`、`中`、`高`。「关闭」会关闭推理：OpenAI-compatible 和 Responses 发送 `reasoning_effort: "none"`，Claude 和 Gemini 使用关闭的 thinking 配置，模型不进行推理直接回答。
- 两用计算器汇总：「花掉」按金额计算到手多少，「获得」按目标（100 USDT、0.5 SOL）反推需要投入多少。
- 对比任意数量的方案：每个方案的汇率和手续费都能在「调整汇率和手续费」中修改，方案可以复制和删除。
- 计算切换点：「金额超过 3 729 ₽ 时，T-Crypto → SOL 更划算」。路线是线性的，切换点用解析方法求出，并计入固定手续费和百分比手续费。
- 图表：实际汇率（起点和终点是同一种币时显示回报倍数）、最终到手、各步骤手续费。
- 模型点评，包括笔记中前后矛盾之处的提醒和假设说明。原始回答只在错误卡片的折叠块里展示。
- 界面语言：俄语、英语、中文。在页面右上角切换，首次打开时跟随浏览器语言；模型也会用所选语言回答。
- 保留最近八次计算（含你修改过的金额和汇率）、深色和浅色主题、响应式布局。
- 流式连接中断时（例如网关返回 `APIConnectionError`、`TransferEncodingError`），请求会自动重试一次。

## 截图

<p align="center">
  <img src="assets/screenshots/zh/summary.png" width="920" alt="汇总：金额滑块、方案对比、切换点和可编辑的汇率">
</p>

汇总计算器：金额滑块、方案对比、切换点，以及可以直接在页面上修改的每条路线汇率。

<p align="center">
  <img src="assets/screenshots/zh/charts.png" width="920" alt="图表：实际汇率、最终到手和手续费">
</p>

图表：实际汇率、最终到手金额和每条路线的手续费。

<p align="center">
  <img src="assets/screenshots/zh/routes.png" width="920" alt="路线卡片：步骤、手续费和合计">
</p>

路线卡片：每一步的公式、手续费和最终到手金额。

<p align="center">
  <img src="assets/screenshots/zh/dark.png" width="920" alt="深色主题下的 CoinRoute">
</p>

同一笔计算在深色主题下的样子。

## 工作原理

```text
笔记
  └─▶ POST /chat/completions (stream, SSE) ──▶ 符合模式的 JSON
                                                  │
                                                  ▼
                                       scenario.js: 路线、操作、手续费
                                                  │
                    ┌─────────────────────────────┼─────────────────────────────┐
                    ▼                             ▼                             ▼
              汇总与切换点                  图表与路线卡片                编辑与滑块
```

提示词要求模型返回严格的 JSON：路线（`routes`）由 `buy` / `convert` / `fee` 步骤组成，带
`from`、`to`、`price`、`priceMode`，手续费写 `percent` 或固定 `amount`，另外还有结论、警告和假设。
`scenario.js` 把步骤整理成可计算的模型，并对任意金额重放整条链：买入、兑换、固定或百分比手续费。
「获得」模式解的是反问题；整条链是线性的，用两次试算就能求出所需的起始金额。如果路线无法重算
（缺少汇率、起点币种或终点币种不一致），页面会退回按模型给出的数字做静态展示，不显示计算器。

## 快速开始

直接双击 `index.html`，或用任意静态服务器托管这个目录：

```bash
npx serve .
# 或
python -m http.server 8080
```

首次打开时会弹出设置：选择 API 提供商（OpenAI-compatible、Claude、Google Gemini 或 OpenAI
Responses），Base URL 留空则使用提供商的默认地址，也可以填写自己的地址，然后填写 API 密钥。
模型列表从提供商的模型接口加载，默认模型是 `deepseek-v4.1-flash`。保存后粘贴笔记，点击「计算」
或按 `Ctrl + Enter`。

## 设置

在页面右上角的齿轮中打开。所有数据都保存在浏览器的 `localStorage` 里
（`cryptocheck.settings.v1`、`cryptocheck.history.v1`、`coinroute.lang` 等）。

<p align="center">
  <img src="assets/screenshots/zh/settings.png" width="920" alt="设置：API 提供商、Base URL、API 密钥、推理级别和语言">
</p>

| 设置 | 在哪里修改 | 用途 |
|---|---|---|
| 提供商 | 齿轮 | OpenAI-compatible（Chat Completions）、Claude / Anthropic Messages、Google Gemini 或 OpenAI Responses |
| Base URL | 齿轮 | API 地址，按提供商自动填入，也可改成代理地址，例如 `https://api.example.com/v1` |
| API 密钥 | 齿轮 | 以 `Authorization: Bearer`、`x-api-key`（Anthropic）或 `x-goog-api-key`（Gemini）发送；代码和仓库里都没有 |
| 模型 | 顶部菜单 | 来自提供商模型接口的列表；提供商返回上下文长度时会显示 |
| 推理 | 模型菜单、齿轮 | 关闭 / 低 / 中 / 高：OpenAI-compatible 和 Responses 使用 `reasoning_effort`（关闭时为 `"none"`），Claude 和 Gemini 使用 thinking 配置 |
| 显示推理过程 | 齿轮 | 是否在等待卡片里显示 `reasoning_content` 流 |
| 语言 | `RU` / `EN` / `中` 按钮 | 俄语、英语、中文；选择会保留到下次访问 |

## 模型返回格式

模型返回一个 JSON 对象：`title`、`summary`、`verdict { winner, badge, detail, saving }`、
`routes[] { side, short, label, tag, start, steps[], final, fees[], feesTotal, effectiveRate }`、
`comparison`（仅两个路线时）、`insights[]`、`warnings[]`、`assumptions[]`。
兑换步骤必须包含 `from`、`to`、`price` 和 `priceMode`（`perTo` 表示「1 to = price from」，
`perFrom` 表示「1 from = price to」）；手续费步骤写 `percent` 或当时所持币种的固定 `amount`。
汇率区间把中点写入 `price`，上下限写入 `priceMin` / `priceMax`。笔记中的假设和矛盾统一写进
`warnings`，而不是藏在四舍五入里。

## 目录结构

```text
.
├── index.html                     页面结构：顶栏、输入框、首页介绍、设置对话框
├── styles.css                     类 Apple 主题，浅色与深色，响应式
├── i18n.js                        界面词典：ru、en、zh
├── providers.js                   API 提供商：请求构造、模型列表、SSE 与 JSON 解析
├── scenario.js                    引擎：从 JSON 提取场景，计算链条、手续费和切换点
├── app.js                         API 请求、流式读取、渲染、图表、历史、设置
├── assets/logo.svg                README 与顶栏使用的标志
├── assets/screenshots/{ru,en,zh}/ 各语言 README 的截图
├── .github/workflows/pages.yml    GitHub Pages 部署
├── README.md / README.ru.md / README.zh.md
```

## 隐私与限制

- Base URL 和 API 密钥由用户自己填写，只保存在其浏览器里。源码中没有任何密钥或第三方代理
  地址，`providers.js` 里只写了各提供商的官方默认地址。如果要把网站公开，请注意：浏览器里
  填写的密钥会在请求中直接发往所选的 API，公开访问时最好通过自己的服务器代理请求。
- 「模型对笔记的说明」、警告和假设由 AI 根据原始笔记生成。修改汇率后请以实时汇总和图表为准。
  切换界面语言时，旧的模型说明仍保持生成时的语言。
- `app.js` 里有一个调试钩子 `window.__cc.render(data, ctx)`：不请求模型直接渲染任意 JSON，
  方便检查页面布局。
- 计算结果仅供参考：交易所和链上手续费以及汇率都会变化，模型也可能出错。
