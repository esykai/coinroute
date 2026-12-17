/* CoinRoute: crypto swap calculator (vanilla JS, no build step) */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------

  // API keys and the Base URL are not hardcoded: the user enters them in settings;
  // they stay only in the browser localStorage.
  const DEFAULT_SETTINGS = {
    provider: 'openai', // 'openai' | 'anthropic' | 'google' | 'responses'
    baseUrl: '',
    apiKey: '',
    model: 'deepseek-v4.1-flash',
    showReasoning: true,
    reasoning: 'low', // 'off' | 'low' | 'medium' | 'high'
  };

  const REASONING_LEVELS = [
    { id: 'off', key: 'r_off', hintKey: 'r_off_hint' },
    { id: 'low', key: 'r_low', hintKey: 'r_low_hint' },
    { id: 'medium', key: 'r_med', hintKey: 'r_med_hint' },
    { id: 'high', key: 'r_high', hintKey: 'r_high_hint' },
  ];
  const reasoningLabel = (id) => {
    const f = REASONING_LEVELS.find((x) => x.id === id) || REASONING_LEVELS[1];
    return t(f.key);
  };

  const LS = {
    settings: 'cryptocheck.settings.v1',
    theme: 'cryptocheck.theme',
    models: 'cryptocheck.models.v1',
    history: 'cryptocheck.history.v1',
    draft: 'cryptocheck.draft.v1',
    lang: 'coinroute.lang',
  };

  const MAX_TOKENS = 65536;
  const HISTORY_MAX = 8;

  const getExamples = () => [1, 2, 3].map((n) => ({ label: t('ex' + n + '_label'), text: t('ex' + n + '_text') }));

  const SYSTEM_PROMPT_TPL = `Ты — встроенный аналитик-калькулятор приложения CoinRoute. Пользователь пишет черновую заметку о покупке, переводе и конвертации криптовалюты: суммы, курсы, комиссии, сравнения («где дешевле», «сколько потратил», «посчитай»). Заметка может быть на любом языке, с сокращениями («скок», «юсдт», «т крипто»), опечатками и пропущенными числами.

Разбери заметку, пересчитай всё, что нужно, сравни варианты и верни СТРОГО один валидный JSON-объект по схеме ниже. Никакого markdown, комментариев и текста вокруг JSON. Считай аккуратно с первого раза — не перепроверяй одни и те же числа по кругу.

Правила:
1. {{LANG_FIELDS}} Числа в JSON — числами с точкой (21.84), а в текстовых полях (display, detail, rateText, feeText, summary, verdict, insights) — {{LANG_NUMBERS}}. Округляй до 2–4 знаков после запятой.
2. Считай сам. Если написано «посчитай», «забыл скок», «итог» — вычисли и подставь. Короткую формулу показывай в detail (например, «1829 ÷ 83,75 = 21,84»).
3. Проверяй арифметику. Если числа в заметке противоречат друг другу — опирайся на явно названные пользователем результаты (что он реально получил или потратил), а расхождение обязательно опиши в warnings: с числами и с альтернативным результатом при пересчёте.
4. Не выдумывай курсы, комиссии и суммы, которых нет в заметке. Недостающие допущения перечисли в assumptions.
5. Маршруты. Если в заметке сравниваются способы купить, перевести или продать (например, «1 USDT = 83,75 ₽ в T-Крипто vs 85–87 ₽ в Bybit»: слева — цепочка через T-Крипто и SOL, справа — прямая покупка USDT в Bybit), построй по маршруту на каждый вариант: side "left" — основной, "right" — второй, дальше "r3", "r4", … (маршрутов может быть сколько угодно, от 1 до 6). Все маршруты стартуют с одной и той же суммы из заметки; start.amount — сумма как в заметке, ничего не пересчитывай. Маршрут альтернативы содержит только сам альтернативный способ — не копируй в него шаги других маршрутов (если сравнивается только цена покупки — это один шаг покупки). Если маршрут один — verdict.winner = "none", comparison = null. Если вариантов больше двух — выбери лучший по главной метрике и укажи его side в verdict.winner, а comparison = null.
6. Шаги маршрута (steps) идут по порядку: покупка → конвертация → перевод → комиссия → получение.
   - Шаг покупки, конвертации или продажи (kind "buy" или "convert") обязан содержать from, to, price, priceMode. priceMode "perTo" — если цена задана как «1 {to} = price {from}» (покупка USDT за рубли: from "RUB", to "USDT", price 83.75, priceMode "perTo"; или «1 SOL = 58,35 USDT»: from "USDT", to "SOL", price 58.35, priceMode "perTo"). priceMode "perFrom" — если «1 {from} = price {to}» (продажа SOL за USDT: from "SOL", to "USDT", price 57.4254, priceMode "perFrom"). Если цена — диапазон (85–87 ₽), в price ставь середину (86), а границы — в priceMin и priceMax.
   - Шаг комиссии (kind "fee") содержит либо percent (число: % от суммы на руках в этот момент — для биржевых комиссий вроде 0,1%), либо фиксированный amount в валюте asset, совпадающей с валютой на руках в этот момент (для сетевых комиссий вроде 0,008 SOL). Если комиссия в заметке указана в другой валюте — пересчитай её в валюту на руках по курсам из заметки и опиши это в detail.
   - Шаги "transfer", "receive", "other" — информационные, у них может не быть from/to/price.
   - Общие поля шага: title — короткое действие; detail — формула; amount + asset — что на руках после шага (для fee — размер комиссии); display — строка для показа; rateText — курс с единицами или ""; feeText — текст комиссии или ""; computed = true, если число посчитано тобой, а не взято из заметки дословно.
   - Спреды и потери не добавляй отдельными шагами, если это не действие: спред уже заложен в разнице курсов.
7. Для каждого маршрута обязательно: side; short — очень короткое имя для графиков (до 22 символов: «T-Крипто → SOL», «Bybit напрямую»); label — название маршрута; tag — короткая метка; start {amount, asset, display}; steps; final — сколько валюты на руках после последнего шага (не прибыль!) {amount, asset, min, max, display}; fees — все потери (сетевые комиссии, комиссии бирж, спред), каждая с valueUsdt; feesTotal {valueUsdt — сумма всех valueUsdt, percent — потери в % от стартовой суммы в USDT}; effectiveRate {value = start.amount ÷ final.amount, display с единицами, label — короткая подпись, например «₽ за 1 USDT на руки»}.
8. comparison — только когда маршрутов ровно два: {metric, unit, lowerIsBetter, left {value, min, max, display}, right {…}, diff {abs, percent, betterSide}}. Иначе comparison = null.
9. verdict: winner — side лучшего маршрута ("left", "right", "r3"…), "tie" или "none"; badge — 2–5 слов («Выгоднее через T-Крипто»); detail — 1–3 предложения с цифрами; saving.text — коротко, сколько экономишь (или пустая строка).
10. insights — 2–4 наблюдения с цифрами; warnings — противоречия, риски, что проверить; assumptions — допущения. Массивы строк; пустой массив допустим.

Схема ответа:
{
  "title": "...",
  "summary": "...",
  "verdict": { "winner": "left", "badge": "...", "detail": "...", "saving": { "text": "..." } },
  "routes": [
    {
      "side": "left",
      "short": "T-Крипто → SOL",
      "label": "...",
      "tag": "...",
      "start": { "amount": 0, "asset": "RUB", "display": "..." },
      "steps": [
        { "kind": "buy", "title": "...", "detail": "...", "from": "RUB", "to": "USDT", "price": 0, "priceMode": "perTo", "priceMin": null, "priceMax": null, "amount": 0, "asset": "USDT", "display": "...", "rateText": "...", "feeText": "", "computed": false },
        { "kind": "fee", "title": "...", "detail": "...", "percent": null, "amount": 0, "asset": "SOL", "display": "...", "rateText": "", "feeText": "", "computed": false },
        { "kind": "receive", "title": "...", "detail": "...", "amount": 0, "asset": "SOL", "display": "...", "rateText": "", "feeText": "", "computed": false }
      ],
      "final": { "amount": 0, "asset": "USDT", "min": null, "max": null, "display": "..." },
      "fees": [ { "label": "...", "amount": 0, "asset": "USDT", "valueUsdt": 0 } ],
      "feesTotal": { "valueUsdt": 0, "percent": 0 },
      "effectiveRate": { "value": 0, "display": "...", "label": "..." }
    }
  ],
  "comparison": {
    "metric": "...",
    "unit": "₽/USDT",
    "lowerIsBetter": true,
    "left": { "value": 0, "min": null, "max": null, "display": "..." },
    "right": { "value": 0, "min": null, "max": null, "display": "..." },
    "diff": { "abs": 0, "percent": 0, "betterSide": "left" }
  },
  "insights": ["..."],
  "warnings": ["..."],
  "assumptions": ["..."]
}`;

  // Language of the model's text fields and number formatting inside them.
  const PROMPT_LANG = {
    ru: { fields: 'Все текстовые поля — на русском языке (даже если заметка на другом).', numbers: 'в русской записи, с запятой (21,84 USDT)' },
    en: { fields: 'All text fields — in English (even if the note is in another language).', numbers: 'with a dot as the decimal separator (21.84 USDT)' },
    zh: { fields: '所有文本字段使用简体中文（即使笔记是其他语言）。', numbers: 'with a dot as the decimal separator (21.84 USDT)' },
  };
  function buildSystemPrompt() {
    const pl = PROMPT_LANG[state.lang] || PROMPT_LANG.ru;
    return SYSTEM_PROMPT_TPL.replace('{{LANG_FIELDS}}', pl.fields).replace('{{LANG_NUMBERS}}', pl.numbers);
  }

  // ---------------------------------------------------------------------------
  // Localization
  // ---------------------------------------------------------------------------

  const I18N_META = window.CCI18n || { LANGS: [{ id: 'ru', label: 'Русский', short: 'RU', htmlLang: 'ru', locale: 'ru-RU' }], dict: { ru: {} } };
  const I18N_LANGS = I18N_META.LANGS;
  const I18N_DICT = I18N_META.dict;

  function t(key, vars) {
    const lang = state && state.lang ? state.lang : 'ru';
    const table = I18N_DICT[lang] || I18N_DICT.ru || {};
    let text = table[key];
    if (text == null) text = (I18N_DICT.ru || {})[key];
    if (text == null) text = key;
    if (!vars) return text;
    return String(text).replace(/\{(\w+)\}/g, (m, name) => (vars[name] != null ? String(vars[name]) : m));
  }
  function curLangMeta() {
    return I18N_LANGS.find((l) => l.id === state.lang) || I18N_LANGS[0];
  }
  function curLocale() {
    return curLangMeta().locale || 'ru-RU';
  }
  function detectLang() {
    let nav = '';
    try { nav = (navigator.languages && navigator.languages[0]) || navigator.language || ''; } catch (_) { nav = ''; }
    nav = String(nav).toLowerCase();
    if (nav.startsWith('ru')) return 'ru';
    if (nav.startsWith('zh')) return 'zh';
    if (nav.startsWith('en')) return 'en';
    return 'ru';
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  const SC = window.CCScenario || null;
  const P = window.CCProviders || null;

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
  const s = (v) => {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' && isFinite(v)) return String(v);
    return '';
  };
  const up = (v) => s(v).toUpperCase();
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const num = (v) => {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.replace(/[\s\u00a0\u202f]+/g, '').replace(',', '.'));
      return isFinite(n) ? n : null;
    }
    return null;
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const cloneJson = (v) => JSON.parse(JSON.stringify(v));
  const letterOf = (i) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i] || String(i + 1);

  const lsGet = (key, fallback = null) => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  };
  const lsSet = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* ignore */ }
  };

  const ASSET_SYMBOLS = {
    RUB: '₽', USD: '$', EUR: '€', GBP: '£', UAH: '₴', KZT: '₸', TRY: '₺', CNY: '¥', JPY: '¥', BYN: 'Br', GEL: '₾',
  };
  function assetSymbol(asset) {
    const a = s(asset);
    if (!a) return '';
    return ASSET_SYMBOLS[a.toUpperCase()] || a;
  }

  const nfCache = new Map();
  function nf(maxDigits) {
    const key = curLocale() + ':' + maxDigits;
    let f = nfCache.get(key);
    if (!f) {
      f = new Intl.NumberFormat(curLocale(), { maximumFractionDigits: maxDigits });
      nfCache.set(key, f);
    }
    return f;
  }
  // Rates, prices and exact numbers: up to 4 decimals (up to 6 for very small values).
  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    const abs = Math.abs(n);
    const digits = abs >= 1000 ? 2 : abs >= 0.001 ? 4 : 6;
    return nf(digits).format(n);
  }
  // Plain number for <input> values: no grouping separators, dot as the decimal separator.
  function fmtInput(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    const rounded = Math.round(n * 1e6) / 1e6;
    if (rounded === 0 && n !== 0) return String(Number(n.toPrecision(12)));
    return String(rounded);
  }
  // Parse a number typed into an input; separators depend on the interface language.
  function parseInput(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    let str = String(v == null ? '' : v).trim().replace(/[\s\u00a0\u202f]+/g, '');
    if (!str) return null;
    str = str.replace(/[\u2212\u2013]/g, '-');
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)e[+-]?\d+$/i.test(str)) {
      const e = Number(str);
      return isFinite(e) ? e : null;
    }
    const ru = state && state.lang === 'ru';
    let sign = '';
    if (/^[+-]/.test(str)) { sign = str[0]; str = str.slice(1); }
    if (!/^[\d.,]+$/.test(str)) return null;
    const dots = (str.match(/\./g) || []).length;
    const commas = (str.match(/,/g) || []).length;
    let norm;
    if (dots && commas) {
      // Both separators present: the rightmost one is the decimal point, the other groups digits.
      if (str.lastIndexOf(',') > str.lastIndexOf('.')) norm = str.replace(/\./g, '').replace(/,/g, '.');
      else norm = str.replace(/,/g, '');
    } else if (commas) {
      if (/^\d{1,3}(,\d{3})+$/.test(str) && (ru ? commas > 1 : true)) {
        norm = str.replace(/,/g, '');
      } else if (commas === 1) {
        norm = str.replace(',', '.');
      } else {
        norm = str.replace(/,/g, '');
      }
    } else if (dots > 1) {
      if (/^\d{1,3}(\.\d{3})+$/.test(str)) norm = str.replace(/\./g, '');
      else return null;
    } else {
      norm = str;
    }
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(norm)) return null;
    const n = Number(sign + norm);
    return isFinite(n) ? n : null;
  }
  // Money amounts: up to 2 decimals while the value is >= 1.
  function fmtAmt(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    const abs = Math.abs(n);
    const digits = abs >= 1 ? 2 : abs >= 0.001 ? 4 : 6;
    return nf(digits).format(n);
  }
  // Percentages.
  function fmtPct(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    return nf(Math.abs(n) >= 0.01 ? 2 : 4).format(n);
  }
  // Compact form for chart labels: 123456 -> "123.46K", 1250000 -> "1.25M".
  function fmtCompact(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    const abs = Math.abs(n);
    if (abs < 100000) return fmtAmt(n);
    try {
      return new Intl.NumberFormat(curLocale(), { notation: 'compact', maximumFractionDigits: 2 }).format(n);
    } catch (_) {
      return fmtAmt(n);
    }
  }
  // CSS class to fit long numbers into their container.
  function numLenClass(text) {
    const len = String(text == null ? '' : text).length;
    if (len <= 11) return '';
    if (len <= 15) return ' is-long';
    if (len <= 21) return ' is-xlong';
    return ' is-xxlong';
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function fmtInt(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    return nf(0).format(n);
  }
  function fmtDuration(ms) {
    if (!isFinite(ms) || ms < 0) return '';
    const sec = ms / 1000;
    if (sec < 60) return t('dur_sec', { s: nf(sec < 10 ? 1 : 0).format(sec) });
    const m = Math.floor(sec / 60);
    const r = Math.round(sec % 60);
    return `${m}:${String(r).padStart(2, '0')}`;
  }
  function fmtClock(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }
  // For Russian, a decimal dot in the model's text becomes a comma; for en/zh it stays a dot.
  function ruNumText(str) {
    if (!state || state.lang !== 'ru') return s(str);
    return s(str).replace(/(\d)\.(\d)/g, '$1,$2');
  }

  // ---------------------------------------------------------------------------
  // Icons
  // ---------------------------------------------------------------------------

  const ICONS = {
    chevron: '<path d="M6 9l6 6 6-6"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20.5 13.2A8.5 8.5 0 1 1 10.8 3.5a6.6 6.6 0 0 0 9.7 9.7z"/>',
    sliders: '<path d="M4 7h8M17 7h3M4 17h3M12 17h8"/><circle cx="14.5" cy="7" r="2.2"/><circle cx="9.5" cy="17" r="2.2"/>',
    check: '<path d="M5 12.8l4.4 4.4L19 7.6"/>',
    equals: '<path d="M5 9.5h14M5 14.5h14"/>',
    spark: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/>',
    warn: '<path d="M12 3.5l9.3 16.5H2.7L12 3.5z"/><path d="M12 10v4.5M12 17.4h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor" stroke="none"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M4 4l16 16M9.9 5.9A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17.6 17.6 0 0 1-2.7 3.5M6.1 7.7A16.8 16.8 0 0 0 2.5 12S6 18.5 12 18.5c1.3 0 2.5-.3 3.6-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.4L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.4L20 16M20 20v-4h-4"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    buy: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    convert: '<path d="M4 8.5h15M15.5 5l3.5 3.5-3.5 3.5M20 15.5H5M8.5 12L5 15.5 8.5 19"/>',
    transfer: '<path d="M21 3.5L3 10.5l7 2.5 2.5 7L21 3.5z"/><path d="M10 13l4.5-4.5"/>',
    fee: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
    receive: '<circle cx="12" cy="12" r="9"/><path d="M8 12.4l2.8 2.8L16 9.6"/>',
    other: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  };
  const icon = (name, size = 18, cls = '') =>
    `<svg class="ico${cls ? ' ' + cls : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

  const KIND_LIST = ['buy', 'convert', 'transfer', 'fee', 'receive'];

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  let settings = { ...DEFAULT_SETTINGS };
  const state = {
    lang: 'ru',
    busy: false,
    abort: null,
    lastNote: '',
    current: null,      // { note, data, ctx, ts, scenario? }
    lastError: null,    // last failed request, redrawn when the interface language changes
    scenario: null,     // live editable scenario
    comp: null,         // last scenario calculation
    models: [{ id: DEFAULT_SETTINGS.model, ctx: null }],
    modelsLoading: false,
    modelsError: null,
    modelsAbort: null,  // AbortController of the running model-list request
    history: [],
  };

  const els = {};

  function cacheEls() {
    const map = {
      topbar: '.topbar', brandLink: '#brandLink', modelPicker: '#modelPicker', modelBtn: '#modelBtn',
      modelBtnName: '#modelBtnName', modelMenu: '#modelMenu', themeBtn: '#themeBtn', settingsBtn: '#settingsBtn',
      modelBtnLevel: '#modelBtnLevel', langBtn: '#langBtn', langBtnText: '#langBtnText', langMenu: '#langMenu', langPicker: '#langPicker',
      metaDesc: '#metaDesc',
      composer: '#composer', note: '#note', clearBtn: '#clearBtn', submitBtn: '#submitBtn',
      examples: '#examples', history: '#history', historyChips: '#historyChips', results: '#results',
      landing: '#landing', settingsDialog: '#settingsDialog', settingsForm: '#settingsForm',
      settingsClose: '#settingsClose', settingsCancel: '#settingsCancel', setProvider: '#setProvider', setUrl: '#setUrl', setKey: '#setKey',
      toggleKey: '#toggleKey', setReasoning: '#setReasoning', settingsStatus: '#settingsStatus',
      setReasoningLevels: '#setReasoningLevels',
      toast: '#toast', themeColor: '#themeColor',
    };
    for (const id of Object.keys(map)) els[id] = document.querySelector(map[id]);
  }

  // ---------------------------------------------------------------------------
  // Settings and theme
  // ---------------------------------------------------------------------------

  function loadSettings() {
    const raw = lsGet(LS.settings, null);
    const o = raw && typeof raw === 'object' ? raw : {};
    return {
      provider: P ? P.normalizeProvider(o.provider) : 'openai',
      baseUrl: typeof o.baseUrl === 'string' ? o.baseUrl.trim() : '',
      apiKey: typeof o.apiKey === 'string' ? o.apiKey.trim() : '',
      model: typeof o.model === 'string' && o.model.trim() ? o.model.trim() : DEFAULT_SETTINGS.model,
      showReasoning: o.showReasoning !== false,
      reasoning: REASONING_LEVELS.some((r) => r.id === o.reasoning) ? o.reasoning : DEFAULT_SETTINGS.reasoning,
    };
  }
  function persistSettings() {
    lsSet(LS.settings, settings);
  }
  // Whether the API connection is configured (Base URL and key are entered by the user).
  function hasApiConfig() {
    return !!(settings.baseUrl && settings.apiKey);
  }
  function providerMeta(id) {
    return P ? P.providerMeta(id) : { id: 'openai', label: 'OpenAI-compatible', defaultUrl: '', keyPlaceholder: 'sk-…' };
  }
  function fillProviderSelect(selected) {
    if (!els.setProvider || !P) return;
    els.setProvider.innerHTML = P.PROVIDERS.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');
    els.setProvider.value = P.normalizeProvider(selected);
  }
  function updateProviderPlaceholders() {
    if (!els.setProvider) return;
    const meta = providerMeta(els.setProvider.value);
    if (els.setUrl) els.setUrl.placeholder = meta.defaultUrl || 'https://api.example.com/v1';
    if (els.setKey) els.setKey.placeholder = meta.keyPlaceholder || 'sk-…';
  }

  const systemTheme = () => (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    if (els.themeColor) els.themeColor.setAttribute('content', theme === 'dark' ? '#000000' : '#f5f5f7');
    if (els.themeBtn) {
      els.themeBtn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 18);
      els.themeBtn.setAttribute('aria-label', t(theme === 'dark' ? 'theme_to_light' : 'theme_to_dark'));
      els.themeBtn.title = t(theme === 'dark' ? 'theme_light_title' : 'theme_dark_title');
    }
  }
  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    lsSet(LS.theme, next);
    applyTheme(next);
  }

  // ---------------------------------------------------------------------------
  // Toasts
  // ---------------------------------------------------------------------------

  let toastTimer = 0;
  function toast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('is-on'), 2400);
  }

  // ---------------------------------------------------------------------------
  // Errors
  // ---------------------------------------------------------------------------

  class AppError extends Error {
    constructor(message, extra) {
      super(message);
      this.name = 'AppError';
      if (extra) Object.assign(this, extra);
    }
  }

  // Error whose text is rebuilt in the current interface language when the card is redrawn.
  function appError(key, vars, extra) {
    return new AppError(t(key, vars), Object.assign({ i18nKey: key, i18nVars: vars || null }, extra || {}));
  }

  function errorText(err) {
    if (err && err.i18nKey) return t(err.i18nKey, err.i18nVars) + (err.i18nSuffix || '');
    if (err instanceof AppError) return err.message || t('err_unknown');
    return friendlyError(err);
  }

  function extractError(err) {
    if (!err) return '';
    if (typeof err === 'string') return err;
    if (typeof err.message === 'string') return err.message;
    if (typeof err.error === 'string') return err.error;
    try { return JSON.stringify(err); } catch (_) { return ''; }
  }

  function httpError(status, text) {
    let detail = '';
    try {
      const j = JSON.parse(text);
      detail = extractError(j && (j.error || j));
    } catch (_) {
      detail = String(text || '').trim().slice(0, 300);
    }
    let key, vars;
    if (status === 401 || status === 403) key = 'err_401';
    else if (status === 404) key = 'err_404';
    else if (status === 429) key = 'err_429';
    else if (status === 400) key = 'err_400';
    else if (status >= 500) { key = 'err_5xx'; vars = { status }; }
    else { key = 'err_status'; vars = { status }; }
    const suffix = detail && !/^HTTP\s+\d+/i.test(detail) ? `\n${detail.slice(0, 400)}` : '';
    const msg = t(key, vars) + suffix;
    const err = new AppError(msg, { status, raw: text, i18nKey: key, i18nVars: vars || null, i18nSuffix: suffix });
    if (status === 429 || status >= 500) err.retryable = true;
    return err;
  }

  const CONN_ERR_RE = /APIConnectionError|TransferEncodingError|payload is not completed|not enough data|upstream connect|connection reset|ECONNRESET|socket hang up|other side closed|remote end closed|premature close|terminated|network error|fetch failed/i;

  // An error came from the gateway/model server: turn the technical text into a readable message.
  function serverError(message, raw) {
    const text = String(message || '');
    if (CONN_ERR_RE.test(text) || /incomplete|internal_server_error/i.test(text)) {
      return appError('err_conn_retry', null, { raw, retryable: true });
    }
    if (/rate.?limit|too many requests/i.test(text)) {
      return appError('err_rate', null, { raw, retryable: true });
    }
    return appError('err_server', { msg: text.slice(0, 300) || t('err_unknown_word') }, { raw, retryable: true });
  }

  function isRetryableError(err) {
    if (!err || err.name === 'AbortError') return false;
    if (err.retryable) return true;
    const text = `${err.message || ''} ${err.raw || ''}`;
    return CONN_ERR_RE.test(text) || /Failed to fetch|NetworkError|Load failed/i.test(text);
  }

  function friendlyError(err) {
    const msg = err && err.message ? String(err.message) : t('err_unknown');
    if (/Failed to fetch|NetworkError|Load failed|network error|fetch failed/i.test(msg)) {
      return t('err_network');
    }
    return msg;
  }

  // ---------------------------------------------------------------------------
  // Model JSON parser
  // ---------------------------------------------------------------------------

  function parseModelJson(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) throw new Error('empty');
    try { return JSON.parse(raw); } catch (_) { /* next */ }
    const unfenced = raw.replace(/^```[a-zA-Z]*\s*/, '').replace(/\s*```$/, '').trim();
    if (unfenced !== raw) {
      try { return JSON.parse(unfenced); } catch (_) { /* next */ }
    }
    const src = unfenced;
    const start = src.indexOf('{');
    if (start < 0) throw new Error('no json');
    let depth = 0, inStr = false, escp = false, end = -1;
    for (let i = start; i < src.length; i++) {
      const ch = src[i];
      if (inStr) {
        if (escp) escp = false;
        else if (ch === '\\') escp = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end > start) {
      try { return JSON.parse(src.slice(start, end + 1)); } catch (_) { /* next */ }
    }
    const last = src.lastIndexOf('}');
    if (last > start) {
      try { return JSON.parse(src.slice(start, last + 1)); } catch (_) { /* next */ }
    }
    throw new Error('invalid json');
  }

  // ---------------------------------------------------------------------------
  // Shared render helpers
  // ---------------------------------------------------------------------------

  function toStrList(v) {
    if (!Array.isArray(v)) return [];
    return v.map((x) => (typeof x === 'string' ? x.trim() : s(x))).filter(Boolean);
  }

  function noteCard(kind, title, iconName, items, idx) {
    return `
      <section class="note-card card reveal${kind === 'warn' ? ' is-warn' : ''}" style="--i:${idx}">
        <h3 class="note-head">${icon(iconName, 18)}${esc(title)}</h3>
        <ul class="note-list">${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      </section>`;
  }

  function animateCounts(root) {
    if (reducedMotion()) return;
    root.querySelectorAll('[data-count]').forEach((el) => {
      const target = parseFloat(el.dataset.count);
      if (!isFinite(target)) return;
      const duration = 800;
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / duration);
        const e = 1 - Math.pow(1 - p, 3);
        el.textContent = fmtNum(target * e);
        if (p < 1) requestAnimationFrame(tick);
      };
      el.textContent = fmtNum(0);
      requestAnimationFrame(tick);
    });
  }

  // ---------------------------------------------------------------------------
  // STATIC renderer (fallback when routes cannot be recalculated)
  // ---------------------------------------------------------------------------

  function routeShort(route, idx) {
    const fallback = t('variant_letter', { letter: letterOf(idx) });
    if (!route || typeof route !== 'object') return fallback;
    return s(route.short) || s(route.tag) || s(route.label) || fallback;
  }

  function aiWinnerIdx(data) {
    const routes = Array.isArray(data.routes) ? data.routes : [];
    const v = data.verdict && typeof data.verdict === 'object' ? data.verdict : {};
    const w = s(v.winner);
    if (!w || w === 'none' || w === 'tie') return -1;
    const bySide = routes.findIndex((r) => r && s(r.side) === w);
    if (bySide >= 0) return bySide;
    if (w === 'left') return routes.length ? 0 : -1;
    if (w === 'right') return routes.length > 1 ? 1 : -1;
    return -1;
  }

  function staticVerdictCard(data, ctx, idx) {
    const routes = Array.isArray(data.routes) ? data.routes : [];
    const v = data.verdict && typeof data.verdict === 'object' ? data.verdict : {};
    const winIdx = aiWinnerIdx(data);
    const hasWin = winIdx >= 0 && routes.length > 1;
    const winRoute = hasWin ? routes[winIdx] : null;
    let badge = s(v.badge);
    if (!badge) badge = hasWin ? t('winner_prefix', { name: routeShort(winRoute, winIdx) }) : (s(v.winner) === 'tie' ? t('tie_badge') : t('calc_ready'));
    const badgeIcon = hasWin ? 'check' : s(v.winner) === 'tie' ? 'equals' : '';
    const title = s(data.title) || t('result_none');
    const summary = s(data.summary);
    const detail = s(v.detail);
    const saving = s(v.saving && v.saving.text);

    const metaBits = [];
    if (ctx && ctx.model) metaBits.push(s(ctx.model));
    if (ctx && isNum(ctx.elapsedMs)) metaBits.push(fmtDuration(ctx.elapsedMs));
    if (ctx && isNum(ctx.tokens)) metaBits.push(t('tok_meta', { n: fmtInt(ctx.tokens) }));
    const meta = metaBits.join(', ');

    return `
      <section class="verdict card reveal ${hasWin ? 'is-win' : ''}" style="--i:${idx}">
        <div class="verdict-top">
          <span class="badge ${hasWin ? 'badge-win' : 'badge-neutral'}">${badgeIcon ? icon(badgeIcon, 14) : ''}${esc(badge)}</span>
          ${meta ? `<span class="verdict-model" title="${esc(t('meta_title'))}">${esc(meta)}</span>` : ''}
        </div>
        <h2 class="result-title">${esc(title)}</h2>
        ${summary ? `<p class="result-summary">${esc(summary)}</p>` : ''}
        ${(detail || saving) ? `
          <div class="verdict-grid"${(detail && saving) ? '' : ' style="grid-template-columns:1fr"'}>
            ${detail ? `<div class="verdict-detail"><span class="label">${esc(t('static_verdict_label'))}</span><p>${esc(detail)}</p></div>` : ''}
            ${saving ? `<div class="verdict-saving${hasWin ? '' : ' is-neutral'}"><span class="label">${esc(t('static_saving_label'))}</span><p class="saving-text">${esc(saving)}</p></div>` : ''}
          </div>` : ''}
      </section>`;
  }

  function sidePoint(src, name) {
    if (!src || typeof src !== 'object') return null;
    const value = num(src.value);
    if (value == null) return null;
    return { name, value, min: num(src.min), max: num(src.max), display: ruNumText(src.display) };
  }

  function staticMetricChart(data, idx) {
    const routes = Array.isArray(data.routes) ? data.routes : [];
    const cmp = data.comparison && typeof data.comparison === 'object' ? data.comparison : null;
    const names = routes.map((r, i) => routeShort(r, i));
    let metric = '', unit = '', lower = true, points = [];

    if (cmp) {
      const L = sidePoint(cmp.left, names[0] || t('variant_letter', { letter: 'A' }));
      const R = sidePoint(cmp.right, names[1] || t('variant_letter', { letter: 'B' }));
      if (L && R) {
        points = [{ ...L, idx: 0 }, { ...R, idx: 1 }];
        metric = s(cmp.metric) || t('metric_key');
        unit = s(cmp.unit);
        lower = cmp.lowerIsBetter !== false;
      }
    }
    if (!points.length && routes.length >= 2) {
      routes.forEach((r, i) => {
        const p = sidePoint(r && r.effectiveRate, names[i]);
        if (p) points.push({ ...p, idx: i });
      });
      metric = t('effective_rate');
      lower = true;
    }
    if (points.length < 2) return null;
    const scale = Math.max(...points.map((p) => Math.max(p.value, p.max ?? 0)));
    if (!(scale > 0)) return null;
    const pct = (x) => clamp((x / scale) * 100, 0, 100);

    const bestPoint = points.reduce((a, b) => (lower ? (b.value < a.value ? b : a) : (b.value > a.value ? b : a)), points[0]);
    const others = points.filter((p) => p !== bestPoint);
    const secondPoint = others.reduce((a, b) => (lower ? (b.value < a.value ? b : a) : (b.value > a.value ? b : a)));
    const tie = Math.abs(bestPoint.value - secondPoint.value) <= Math.max(Math.abs(bestPoint.value), 1) * 1e-9;

    const fmtVal = (p) => {
      const hasRange = isNum(p.min) && isNum(p.max) && p.max - p.min > 1e-12;
      const core = hasRange ? `${fmtNum(p.min)}–${fmtNum(p.max)}` : fmtNum(p.value);
      if (unit) return `${core} ${unit}`;
      return p.display || core;
    };

    const rows = points.map((p, k) => {
      const hasRange = isNum(p.min) && isNum(p.max) && p.max - p.min > 1e-12;
      const w = Math.max(3, pct(p.value));
      const rangeHtml = hasRange
        ? `<span class="hbar-range" style="left:${pct(p.min).toFixed(2)}%;width:${Math.max(1.5, pct(p.max) - pct(p.min)).toFixed(2)}%"></span>`
        : '';
      const isBetter = !tie && p === bestPoint;
      const mid = unit ? `${fmtNum(p.value)} ${unit}` : fmtNum(p.value);
      return `
        <div class="hbar-row${isBetter ? ' is-better' : ''}">
          <div class="hbar-top">
            <span class="hbar-name" title="${esc(p.name)}">${esc(p.name)}</span>
            <span class="hbar-val">${esc(fmtVal(p))}${isBetter ? `<span class="win-chip">${esc(t('better_chip'))}</span>` : ''}</span>
          </div>
          <div class="hbar-track">${rangeHtml}<span class="hbar-fill" style="--w:${w.toFixed(2)}%;--d:${(0.25 + k * 0.1).toFixed(2)}s"></span></div>
          ${hasRange ? `<div class="hbar-foot">${esc(t('range_mid', { mid }))}</div>` : ''}
        </div>`;
    }).join('');

    const abs = Math.abs(bestPoint.value - secondPoint.value);
    const percent = Math.abs(secondPoint.value) > 0 ? (abs / Math.abs(secondPoint.value)) * 100 : null;
    let foot = '';
    if (tie) {
      foot = `<div class="chart-foot"><span class="delta-badge is-neutral">=</span><span>${esc(t('variants_equal'))}</span></div>`;
    } else {
      const badge = percent != null ? `${lower ? '↓' : '↑'} ${fmtNum(percent)}%` : fmtNum(abs);
      const absText = unit ? `${fmtNum(abs)} ${unit}` : fmtNum(abs);
      foot = `<div class="chart-foot"><span class="delta-badge">${esc(badge)}</span><span>${t('chart_better_diff', { name: esc(bestPoint.name), diff: esc(absText) })}</span></div>`;
    }

    return `
      <div class="chart-card card reveal" style="--i:${idx}">
        <div class="chart-head">
          <h3>${esc(t('metric_key'))}</h3>
          <span class="chart-cap">${esc(t(lower ? 'less_better' : 'more_better'))}</span>
        </div>
        <p class="chart-sub">${esc(metric)}</p>
        <div class="hbar-list">${rows}</div>
        ${foot}
      </div>`;
  }

  function staticFinalChart(data, idx) {
    const routes = Array.isArray(data.routes) ? data.routes : [];
    if (routes.length < 2) return null;
    const vals = [];
    for (let i = 0; i < routes.length; i++) {
      const f = routes[i] && routes[i].final && typeof routes[i].final === 'object' ? routes[i].final : null;
      const amount = f ? num(f.amount) : null;
      if (amount == null) return null;
      vals.push({ idx: i, name: routeShort(routes[i], i), asset: s(f.asset), amount, min: num(f.min), max: num(f.max) });
    }
    if (new Set(vals.map((v) => up(v.asset))).size !== 1) return null;
    const unit = assetSymbol(vals[0].asset);
    const scale = Math.max(...vals.map((v) => Math.max(v.amount, v.max ?? 0)));
    if (!(scale > 0)) return null;
    const maxV = Math.max(...vals.map((v) => v.amount));
    const minV = Math.min(...vals.map((v) => v.amount));
    const tie = Math.abs(maxV - minV) <= Math.max(Math.abs(maxV), 1) * 1e-9;

    const cols = vals.map((v, k) => {
      const h = clamp((v.amount / scale) * 100, 4, 100);
      let range = '';
      if (isNum(v.min) && isNum(v.max) && v.max - v.min > 1e-12 && v.amount > 0) {
        const rb = clamp((v.min / v.amount) * 100, 0, 100);
        const rh = clamp(((v.max - v.min) / v.amount) * 100, 2.5, 100);
        range = `<span class="vcol-range" style="--rb:${rb.toFixed(2)}%;--rh:${rh.toFixed(2)}%"></span>`;
      }
      const isBest = !tie && Math.abs(v.amount - maxV) <= 1e-12;
      const bigV = Math.abs(v.amount) >= 100000;
      const vTxt = bigV ? fmtCompact(v.amount) : fmtNum(v.amount);
      const vInner = bigV ? esc(vTxt) : `<span data-count="${v.amount}">${esc(vTxt)}</span>`;
      return `
        <div class="vcol${isBest ? ' is-better' : ''}">
          <div class="vcol-val${numLenClass(vTxt)}">${vInner}${unit ? `<small>${esc(unit)}</small>` : ''}</div>
          <div class="vcol-track"><div class="vcol-bar" style="--h:${h.toFixed(2)}%;--d:${(0.3 + k * 0.12).toFixed(2)}s">${range}</div></div>
          <div class="vcol-name" title="${esc(v.name)}">${esc(v.name)}</div>
        </div>`;
    }).join('');

    let foot;
    if (tie) {
      foot = `<div class="chart-foot"><span class="delta-badge is-neutral">=</span><span>${esc(t('same_result'))}</span></div>`;
    } else {
      const w = vals.find((v) => Math.abs(v.amount - maxV) <= 1e-12);
      const abs = maxV - minV;
      const pct = minV > 0 ? (abs / minV) * 100 : null;
      foot = `<div class="chart-foot"><span class="delta-badge">+${esc(fmtNum(abs))}${unit ? ' ' + esc(unit) : ''}</span><span>${pct != null ? esc(t('plus_pct_more', { pct: fmtNum(pct) })) : ''}<strong>${esc(w.name)}</strong></span></div>`;
    }

    return `
      <div class="chart-card card reveal" style="--i:${idx}">
        <div class="chart-head">
          <h3>${esc(t('final_hand'))}</h3>
          <span class="chart-cap">${esc(unit || t('total_cap'))}</span>
        </div>
        <p class="chart-sub">${esc(t('final_chart_sub'))}</p>
        <div class="vcols" style="grid-template-columns:repeat(${vals.length},minmax(0,1fr))">${cols}</div>
        ${foot}
      </div>`;
  }

  function staticFeesChart(data, idx) {
    const routes = Array.isArray(data.routes) ? data.routes : [];
    if (!routes.length) return null;
    const blocks = [];
    let anyFees = false;

    routes.forEach((r, i) => {
      const name = routeShort(r, i);
      const finalObj = r && r.final && typeof r.final === 'object' ? r.final : {};
      const finalAmount = num(finalObj.amount);
      const finalIsUsdt = up(finalObj.asset) === 'USDT';
      const items = (Array.isArray(r.fees) ? r.fees : [])
        .map((f) => ({ label: ruNumText(f && f.label) || t('fee_word'), valueUsdt: num(f && f.valueUsdt) ?? 0 }))
        .filter((f) => f.valueUsdt > 0);
      const ft = r && r.feesTotal && typeof r.feesTotal === 'object' ? r.feesTotal : {};
      let total = num(ft.valueUsdt);
      if (total == null || total < 0) total = items.reduce((acc, f) => acc + f.valueUsdt, 0);
      let percent = num(ft.percent);

      if (!(total > 0) && items.length === 0) {
        blocks.push(`
          <div class="fee-block">
            <div class="fee-head"><span class="hbar-name" title="${esc(name)}">${esc(name)}</span><span class="fee-total">0 USDT</span></div>
            <div class="fee-empty">${esc(t('no_fees_static'))}</div>
          </div>`);
        return;
      }
      anyFees = true;

      let base = 0;
      if (total > 0 && percent != null && percent > 0) base = total / (percent / 100);
      else if (finalIsUsdt && finalAmount != null && finalAmount + total > 0) base = finalAmount + total;
      else base = total > 0 ? total : items.reduce((acc, f) => acc + f.valueUsdt, 0);
      if (percent == null && base > 0) percent = (total / base) * 100;

      const share = (v) => (base > 0 ? clamp((v / base) * 100, 0, 100) : 0);
      let segs = '';
      let sumW = 0;
      if (items.length) {
        items.forEach((f, k) => {
          const p = share(f.valueUsdt);
          sumW += p;
          segs += `<span class="fee-seg" style="--w:${Math.max(1.6, p).toFixed(2)}%;--c:var(--chart-${(k % 5) + 1});--d:${(0.3 + k * 0.1).toFixed(2)}s"></span>`;
        });
        sumW = Math.min(100, sumW);
      } else {
        const p = share(total);
        sumW = Math.min(100, p);
        segs = `<span class="fee-seg" style="--w:${Math.max(1.6, p).toFixed(2)}%;--c:var(--chart-1);--d:.3s"></span>`;
      }
      const restW = Math.max(0, 100 - sumW);
      const legend = items.map((f, k) =>
        `<li><span class="fee-dot" style="--c:var(--chart-${(k % 5) + 1})"></span><span class="fee-label">${esc(f.label)}</span><span class="fee-val">${esc(fmtNum(f.valueUsdt))} USDT</span></li>`).join('');

      blocks.push(`
        <div class="fee-block">
          <div class="fee-head">
            <span class="hbar-name" title="${esc(name)}">${esc(name)}</span>
            <span class="fee-total">${esc(fmtNum(total))} USDT${percent != null ? ` <small>(${esc(fmtNum(percent))}%)</small>` : ''}</span>
          </div>
          <div class="fee-track">${segs}${restW > 0.5 ? `<span class="fee-rest" style="--w:${restW.toFixed(2)}%;--d:.48s"></span>` : ''}</div>
          ${legend ? `<ul class="fee-legend">${legend}</ul>` : ''}
        </div>`);
    });

    if (!anyFees) return null;
    return `
      <div class="chart-card card reveal" style="--i:${idx}">
        <div class="chart-head">
          <h3>${esc(t('fees_title'))}</h3>
          <span class="chart-cap">${esc(t('fees_cap_val', { sym: 'USDT' }))}</span>
        </div>
        <p class="chart-sub">${esc(t('fees_sub_static'))}</p>
        <div class="fees-list">${blocks.join('')}</div>
      </div>`;
  }

  function staticStepDisplay(step) {
    const disp = ruNumText(step.display);
    if (disp) return disp;
    const amount = num(step.amount);
    if (amount == null) return '';
    const sym = assetSymbol(step.asset);
    return sym ? `${fmtNum(amount)} ${sym}` : fmtNum(amount);
  }

  function staticStepHtml(step, k) {
    const kind = KIND_LIST.includes(step.kind) ? step.kind : 'other';
    const title = s(step.title) || t('kind_' + kind);
    const detail = s(step.detail);
    const amountText = staticStepDisplay(step);
    const rate = ruNumText(step.rateText);
    const feeText = ruNumText(step.feeText);
    const pills = [];
    if (rate) pills.push(`<span class="step-pill">${esc(rate)}</span>`);
    if (feeText && kind !== 'fee' && feeText !== amountText) {
      pills.push(`<span class="step-pill step-pill-fee">${esc(t('fee_pill_prefix'))}${esc(feeText)}</span>`);
    }
    return `
      <li class="step step-${kind}">
        <span class="step-icon">${icon(kind, 15)}</span>
        <div class="step-main">
          <div class="step-title">${esc(title)}</div>
          ${detail ? `<div class="step-detail">${esc(detail)}</div>` : ''}
          ${pills.length ? `<div class="step-meta">${pills.join('')}</div>` : ''}
        </div>
        <div class="step-side"><div class="step-amount${numLenClass(amountText)}">${esc(amountText)}</div></div>
      </li>`;
  }

  function staticRouteCard(route, i, data, idx) {
    const routes = Array.isArray(data.routes) ? data.routes : [];
    const count = routes.length;
    const isWinner = i === aiWinnerIdx(data) && count > 1;
    const single = count < 2;
    const sideLabel = single ? t('route_single') : t('variant_letter', { letter: letterOf(i) });
    const label = s(route.label) || s(route.short) || routeShort(route, i);
    const tag = s(route.tag);
    const steps = Array.isArray(route.steps) ? route.steps.filter((x) => x && typeof x === 'object') : [];

    const start = route.start && typeof route.start === 'object' ? route.start : null;
    let startText = '';
    if (start) {
      const amt = num(start.amount);
      const sym = assetSymbol(start.asset);
      startText = amt != null ? `${fmtNum(amt)}${sym ? ' ' + sym : ''}` : ruNumText(start.display);
    }

    const final = route.final && typeof route.final === 'object' ? route.final : {};
    const finalAmount = num(final.amount);
    const finalMin = num(final.min);
    const finalMax = num(final.max);
    const finalUnit = assetSymbol(final.asset);
    const hasRange = isNum(finalMin) && isNum(finalMax) && finalMax - finalMin > 1e-12;
    const hasFinal = finalAmount != null || hasRange || !!s(final.display);
    let finalHtml = '';
    if (hasRange) {
      finalHtml = `${esc(fmtNum(finalMin))}–${esc(fmtNum(finalMax))}${finalUnit ? ` <span class="unit">${esc(finalUnit)}</span>` : ''}`;
    } else if (finalAmount != null) {
      finalHtml = `<span data-count="${finalAmount}">${esc(fmtNum(finalAmount))}</span>${finalUnit ? ` <span class="unit">${esc(finalUnit)}</span>` : ''}`;
    } else {
      finalHtml = esc(ruNumText(final.display) || '—');
    }

    const er = route.effectiveRate && typeof route.effectiveRate === 'object' ? route.effectiveRate : null;
    const erValue = er ? num(er.value) : null;
    const erDisplay = er ? (ruNumText(er.display) || (erValue != null ? fmtNum(erValue) : '')) : '';
    const erLabel = er ? s(er.label) : '';
    const finalCls = numLenClass(hasRange ? `${fmtNum(finalMin)}–${fmtNum(finalMax)}` : finalAmount != null ? fmtNum(finalAmount) : s(final.display));
    const erCls = numLenClass(erDisplay);

    return `
      <article class="route card reveal${isWinner ? ' is-winner' : ''}${single ? ' is-single' : ''}" style="--i:${idx}">
        <header class="route-head">
          <div class="route-meta">
            <span class="route-side">${esc(sideLabel)}</span>
            ${tag ? `<span class="route-tag" title="${esc(tag)}">${esc(tag)}</span>` : ''}
            ${isWinner ? `<span class="route-win-badge">${icon('check', 13)}${esc(t('route_win'))}</span>` : ''}
          </div>
          <h3 class="route-label">${esc(label)}</h3>
          ${startText ? `<div class="route-start">${t('start_label', { amount: esc(startText) })}</div>` : ''}
        </header>
        ${steps.length ? `<ol class="steps">${steps.map(staticStepHtml).join('')}</ol>` : ''}
        ${hasFinal ? `
        <footer class="route-foot">
          <div>
            <span class="label">${esc(t('final_hand'))}</span>
            <div class="final-val${finalCls}">${finalHtml}</div>
          </div>
          ${erDisplay ? `
          <div class="final-side">
            <span class="label">${esc(erLabel || t('effective_rate'))}</span>
            <div class="final-rate${erCls}">${esc(erDisplay)}</div>
          </div>` : ''}
        </footer>` : ''}
      </article>`;
  }

  function staticNotesHtml(data, startIdx) {
    let i = startIdx;
    const insights = toStrList(data.insights);
    const warnings = toStrList(data.warnings);
    const assumptions = toStrList(data.assumptions);
    if (!insights.length && !warnings.length && !assumptions.length) return { html: '', next: i };
    const left = insights.length ? noteCard('', t('what_matters'), 'info', insights, i++) : '';
    const rightParts = [];
    if (warnings.length) rightParts.push(noteCard('warn', t('attention'), 'warn', warnings, i++));
    if (assumptions.length) rightParts.push(noteCard('', t('assumptions'), 'info', assumptions, i++));
    const right = rightParts.join('');
    const html = left && right
      ? `<div class="notes-grid"><div class="notes-col">${left}</div><div class="notes-col">${right}</div></div>`
      : `<div class="notes-grid is-single">${left || right}</div>`;
    return { html, next: i };
  }

  function staticResultHtml(data, ctx) {
    let i = 0;
    const blocks = [];
    blocks.push(staticVerdictCard(data, ctx, i++));

    const charts = [];
    for (const builder of [staticMetricChart, staticFinalChart, staticFeesChart]) {
      const html = builder(data, i);
      if (html) { charts.push(html); i++; }
    }
    if (charts.length) blocks.push(`<div class="charts">${charts.join('')}</div>`);

    const routes = Array.isArray(data.routes) ? data.routes : [];
    if (routes.length) {
      const cards = routes.map((r, k) => staticRouteCard(r && typeof r === 'object' ? r : {}, k, data, i++)).join('');
      const style = routes.length === 1 ? ' style="grid-template-columns:minmax(0,1fr)"' : '';
      blocks.push(`<div class="routes"${style}>${cards}</div>`);
    }

    const notes = staticNotesHtml(data, i);
    if (notes.html) blocks.push(notes.html);

    return `<div class="result">${blocks.join('')}</div>`;
  }

  function showStaticResult(data, ctx) {
    stopThinking();
    state.scenario = null;
    state.comp = null;
    els.results.innerHTML = staticResultHtml(data, ctx || {});
    els.landing.hidden = true;
    animateCounts(els.results);
  }

  // ---------------------------------------------------------------------------
  // INTERACTIVE scenario renderer (live recalculation)
  // ---------------------------------------------------------------------------

  const rateUnit = (comp) => `${assetSymbol(comp.startAsset)}/${comp.endAsset}`;

  function simBadgeState(comp, data) {
    if (comp && comp.comparable && comp.best) {
      if (comp.tie) return { cls: 'badge-neutral', iconName: 'equals', text: t('tie_badge'), win: false };
      return { cls: 'badge-win', iconName: 'check', text: t('winner_prefix', { name: comp.best.short }), win: true };
    }
    const origCount = data && Array.isArray(data.routes) ? data.routes.length : 0;
    const untouched = !!(comp && comp.routes && comp.routes.length === origCount);
    const fallback = (untouched ? s(data && data.verdict && data.verdict.badge) : '') || t('result_none');
    return { cls: 'badge-neutral', iconName: '', text: fallback, win: false };
  }

  function countParams(scn) {
    return scn.routes.reduce((acc, r) => acc + r.steps.filter((st) => st.op).length, 0);
  }

  function calcControlsHtml(scn, comp) {
    const isReceive = scn.mode === 'receive';
    const unit = assetSymbol(isReceive ? comp.endAsset : scn.startAsset);
    const value = Math.max(0, num(isReceive ? scn.targetAmount : scn.startAmount) ?? 0);
    const b = SC.sliderBounds(value);
    const pct = b.max > b.min ? clamp(((value - b.min) / (b.max - b.min)) * 100, 0, 100) : 0;
    return `
      <div class="calc-modes" role="tablist" aria-label="${esc(t('calc_modes_aria'))}">
        <button type="button" class="calc-mode${!isReceive ? ' is-active' : ''}" data-calc="mode" data-mode="spend" role="tab" aria-selected="${!isReceive ? 'true' : 'false'}">${esc(t('calc_spend_btn'))}</button>
        <button type="button" class="calc-mode${isReceive ? ' is-active' : ''}" data-calc="mode" data-mode="receive" role="tab" aria-selected="${isReceive ? 'true' : 'false'}">${esc(t('calc_receive_btn'))}</button>
      </div>
      <label class="calc-amount">
        <span class="calc-amount-label">${esc(t(isReceive ? 'calc_receive_label' : 'calc_spend_label'))}</span>
        <span class="calc-amount-field">
          <input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" class="calc-input" id="calcAmount" data-calc="amount" value="${esc(fmtInput(value))}" aria-label="${esc(t(isReceive ? 'calc_amount_aria_receive' : 'calc_amount_aria_spend'))}">
          <span class="calc-unit">${esc(unit)}</span>
        </span>
      </label>
      <input type="range" class="range" id="calcSlider" data-calc="slider" min="${b.min}" max="${b.max}" step="${b.step}" value="${clamp(value, b.min, b.max)}" style="--p:${pct.toFixed(2)}%" aria-label="${esc(t('calc_slider_aria'))}">
      <div class="range-scale"><span id="rangeMinLbl">${esc(fmtNum(b.min))}</span><span><span id="rangeMaxLbl">${esc(fmtNum(b.max))}</span> ${esc(unit)}</span></div>`;
  }

  function summaryOutHtml(comp, scn) {
    const isReceive = comp.mode === 'receive';
    const startSym = assetSymbol(comp.startAsset);
    const endSym = assetSymbol(comp.endAsset);
    const lead = comp.comparable && comp.best ? comp.best : null;
    const bestIdx = lead && !comp.tie ? lead.idx : null;

    const rows = comp.routes.map((r) => {
      const isBest = bestIdx === r.idx;
      const val = isReceive ? r.spend : r.result;
      const valText = isNum(val) ? fmtAmt(val) : '—';
      const unit = isReceive ? startSym : endSym;
      let tail = '';
      if (isBest) {
        tail = `<span class="win-chip">${esc(t('better_chip'))}</span>`;
      } else if (lead) {
        const d = isReceive ? r.spend - lead.spend : lead.result - r.result;
        const eps = Math.max(1, Math.abs(lead.result)) * 1e-9;
        if (isNum(d) && Math.abs(d) > eps) {
          const prefix = isReceive ? (d >= 0 ? '+' : '−') : (d >= 0 ? '−' : '+');
          tail = `<span class="sum-delta">${prefix}${esc(fmtAmt(Math.abs(d)))}</span>`;
        } else if (comp.tie) {
          tail = '<span class="sum-delta">=</span>';
        }
      }
      return `<div class="sum-row${isBest ? ' is-best' : ''}">
        <span class="sum-dot"></span>
        <span class="sum-name" title="${esc(r.label)}">${esc(r.short)}</span>
        <span class="sum-val${numLenClass(valText)}">${esc(valText)} <span class="sum-unit">${esc(unit)}</span></span>
        ${tail}
      </div>`;
    }).join('');

    let diffHtml = '';
    if (comp.single) {
      const r = comp.routes[0];
      if (r && up(comp.startAsset) === up(comp.endAsset) && isNum(r.result) && r.spend > 0) {
        const profit = r.result - r.spend;
        const pct = (profit / r.spend) * 100;
        const amount = `${profit >= 0 ? '+' : '−'}${fmtAmt(Math.abs(profit))}`;
        const pctTxt = `${profit >= 0 ? '+' : '−'}${fmtPct(Math.abs(pct))}%`;
        diffHtml = `<div class="sum-diff">${t('sum_single_profit', { amount: esc(amount), unit: esc(endSym), pct: esc(pctTxt) })}</div>`;
      } else {
        diffHtml = `<div class="sum-diff">${t('sum_single_only')}</div>`;
      }
    } else if (comp.comparable && comp.tie) {
      diffHtml = `<div class="sum-diff">${t('sum_tie')}</div>`;
    } else if (comp.comparable && comp.best && comp.second && comp.diff) {
      const d = comp.diff;
      if (isReceive) {
        const pctHtml = d.spendPercent != null ? `<span class="sum-muted">(${esc(fmtPct(d.spendPercent))}%)</span>` : '';
        diffHtml = `<div class="sum-diff">${t('sum_better_receive', {
          amount: esc(fmtAmt(d.spend)), unit: esc(startSym), pct: pctHtml,
          best: esc(comp.best.short), second: esc(comp.second.short),
          secondVal: `${esc(fmtAmt(comp.second.spend))} ${esc(startSym)}`,
        })}</div>`;
      } else {
        const extra = d.startEquiv != null && d.startEquiv > 0 ? `, ≈ ${esc(fmtAmt(d.startEquiv))} ${esc(startSym)}` : '';
        const pctHtml = d.percent != null ? `<span class="sum-muted">(${esc(fmtPct(d.percent))}%${extra})</span>` : '';
        diffHtml = `<div class="sum-diff">${t('sum_better_spend', {
          amount: esc(fmtAmt(d.result)), unit: esc(endSym), pct: pctHtml,
          best: esc(comp.best.short), second: esc(comp.second.short),
          secondVal: `${esc(fmtAmt(comp.second.result))} ${esc(endSym)}`,
        })}</div>`;
      }
    }

    let crossHtml = '';
    if (comp.crossing && comp.best && comp.second && !comp.tie) {
      const c = comp.crossing;
      const unit = c.kind === 'spend' ? startSym : endSym;
      const more = c.above === 'second';
      const word = t(c.kind === 'spend' ? 'word_amount' : 'word_target');
      const key = more ? 'sum_cross_more' : 'sum_cross_less';
      crossHtml = `<div class="sum-cross">${icon('convert', 14)}<span>${esc(t(key, { word, value: fmtAmt(c.value), unit, name: comp.second.short }))}</span></div>`;
    }

    return `<div class="sum-cap">${esc(t(isReceive ? 'sum_need' : 'sum_got'))}</div>
      <div class="sum-rows">${rows}</div>
      ${diffHtml}
      ${crossHtml}`;
  }

  function editorHtml(scn) {
    const blocks = scn.routes.map((r, ri) => {
      const rows = [];
      r.steps.forEach((st, si) => {
        const op = st.op;
        if (!op) return;
        let prefix = '';
        let unit = '';
        let hint = '';
        let field = '';
        let value = 0;
        if (op.type === 'convert') {
          field = 'price';
          value = op.price;
          if (op.priceMode === 'perTo') {
            prefix = `1 ${op.to} =`;
            unit = assetSymbol(op.from);
          } else {
            prefix = `1 ${op.from} =`;
            unit = assetSymbol(op.to);
          }
          if (isNum(op.priceMin) && isNum(op.priceMax) && op.priceMax > op.priceMin) {
            hint = t('ed_note_range', { range: `${fmtNum(op.priceMin)}–${fmtNum(op.priceMax)} ${assetSymbol(op.from)}` });
          }
        } else if (op.type === 'fee') {
          field = 'percent';
          value = op.percent;
          prefix = t('ed_commission');
          unit = '%';
          hint = t('ed_of_holdings');
        } else if (op.type === 'fee-fixed') {
          field = 'amount';
          value = op.amount;
          prefix = t('ed_commission');
          unit = assetSymbol(op.asset || '');
          hint = t('ed_fixed');
        }
        const valStr = fmtInput(value);
        rows.push(`
          <div class="param-row">
            <span class="param-title" title="${esc(st.title)}">${esc(st.title)}</span>
            <span class="param-field">
              ${prefix ? `<span class="param-expr">${esc(prefix)}</span>` : ''}
              <input class="param-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-param="${ri}:${si}:${field}" value="${esc(valStr)}" style="width:min(calc(${Math.max(3, Math.min(22, valStr.length))}ch + 26px), 100%)" aria-label="${esc(st.title)}">
              ${unit ? `<span class="param-unit">${esc(unit)}</span>` : ''}
            </span>
            ${hint ? `<span class="param-hint">${esc(hint)}</span>` : ''}
          </div>`);
      });
      return `
        <div class="param-group">
          <div class="param-group-head">
            <span class="param-letter">${esc(letterOf(ri))}</span>
            <span class="param-group-name" title="${esc(r.label)}">${esc(r.short || r.label)}</span>
            <span class="param-group-actions">
              <button type="button" class="mini-btn" data-scn-action="dup" data-ri="${ri}" title="${esc(t('ed_dup_title'))}" aria-label="${esc(t('ed_dup_aria', { name: r.short }))}">${icon('copy', 14)}</button>
              ${scn.routes.length > 1 ? `<button type="button" class="mini-btn" data-scn-action="del" data-ri="${ri}" title="${esc(t('ed_del_title'))}" aria-label="${esc(t('ed_del_aria', { name: r.short }))}">${icon('x', 14)}</button>` : ''}
            </span>
          </div>
          ${rows.length ? rows.join('') : `<div class="param-empty">${esc(t('ed_empty'))}</div>`}
        </div>`;
    });
    return blocks.join('') + `<div class="param-foot"><span>${esc(t('ed_foot'))}</span></div>`;
  }

  function metricChartSim(comp) {
    const list = comp.routes.filter((r) => r.rate != null && r.rate > 0);
    if (list.length < 2) return null;
    const bestIdx = comp.comparable && !comp.tie && comp.best ? comp.best.idx : null;
    const sameUnit = up(comp.startAsset) === up(comp.endAsset);
    let rowsHtml = '';
    let title = '';
    let cap = '';
    let sub = '';
    let foot = '';

    if (sameUnit) {
      const vals = list.map((r) => ({ r, v: r.spend > 0 ? r.result / r.spend : 0 }));
      const maxV = Math.max(...vals.map((x) => x.v));
      if (!(maxV > 0)) return null;
      rowsHtml = vals.map((x, k) => {
        const w = Math.max(3, clamp((x.v / maxV) * 100, 0, 100));
        const isBest = bestIdx === x.r.idx;
        const valTxt = `×${fmtNum(x.v)}`;
        return `<div class="hbar-row${isBest ? ' is-better' : ''}">
          <div class="hbar-top"><span class="hbar-name" title="${esc(x.r.label)}">${esc(x.r.short)}</span><span class="hbar-val${numLenClass(valTxt)}">${esc(valTxt)}${isBest ? `<span class="win-chip">${esc(t('better_chip'))}</span>` : ''}</span></div>
          <div class="hbar-track"><span class="hbar-fill" style="--w:${w.toFixed(2)}%;--d:${(0.25 + k * 0.1).toFixed(2)}s"></span></div>
        </div>`;
      }).join('');
      title = t('chart_return');
      cap = t('more_better');
      sub = t('chart_return_sub', { sym: assetSymbol(comp.startAsset) });
      if (comp.comparable && comp.tie) {
        foot = `<div class="chart-foot"><span class="delta-badge is-neutral">=</span><span>${esc(t('equal_word'))}</span></div>`;
      } else if (comp.comparable && comp.best && comp.second) {
        const mb = comp.best.spend > 0 ? comp.best.result / comp.best.spend : 0;
        const ms = comp.second.spend > 0 ? comp.second.result / comp.second.spend : 0;
        const pct = ms > 0 ? ((mb - ms) / ms) * 100 : null;
        foot = `<div class="chart-foot"><span class="delta-badge">↑ ${esc(fmtPct(pct ?? 0))}%</span><span>${t('chart_better_return', { name: esc(comp.best.short), a: esc(fmtNum(mb)), b: esc(fmtNum(ms)) })}</span></div>`;
      }
    } else {
      const maxV = Math.max(...list.map((r) => r.rate));
      if (!(maxV > 0)) return null;
      const unitTxt = rateUnit(comp);
      rowsHtml = list.map((r, k) => {
        const w = Math.max(3, clamp((r.rate / maxV) * 100, 0, 100));
        const isBest = bestIdx === r.idx;
        const rateTxt = Math.abs(r.rate) >= 100000 ? fmtCompact(r.rate) : fmtNum(r.rate);
        const valTxt = `${rateTxt} ${unitTxt}`;
        return `<div class="hbar-row${isBest ? ' is-better' : ''}">
          <div class="hbar-top"><span class="hbar-name" title="${esc(r.label)}">${esc(r.short)}</span><span class="hbar-val${numLenClass(valTxt)}">${esc(valTxt)}${isBest ? `<span class="win-chip">${esc(t('better_chip'))}</span>` : ''}</span></div>
          <div class="hbar-track"><span class="hbar-fill" style="--w:${w.toFixed(2)}%;--d:${(0.25 + k * 0.1).toFixed(2)}s"></span></div>
        </div>`;
      }).join('');
      title = t('effective_rate');
      cap = t('less_better');
      sub = t('rate_sub', { startSym: assetSymbol(comp.startAsset), end: comp.endAsset });
      if (comp.comparable && comp.tie) {
        foot = `<div class="chart-foot"><span class="delta-badge is-neutral">=</span><span>${esc(t('rates_equal'))}</span></div>`;
      } else if (comp.comparable && comp.diff && comp.diff.rate != null) {
        foot = `<div class="chart-foot"><span class="delta-badge">↓ ${esc(fmtPct(comp.diff.ratePercent ?? 0))}%</span><span>${t('chart_better_diff', { name: esc(comp.best.short), diff: esc(`${fmtNum(comp.diff.rate)} ${unitTxt}`) })}</span></div>`;
      }
    }

    return `<div class="chart-card card">
      <div class="chart-head"><h3>${esc(title)}</h3><span class="chart-cap">${esc(cap)}</span></div>
      <p class="chart-sub">${esc(sub)}</p>
      <div class="hbar-list">${rowsHtml}</div>
      ${foot}
    </div>`;
  }

  function finalChartSim(comp) {
    const list = comp.routes.filter((r) => r.ok && isFinite(r.result) && isFinite(r.spend));
    if (list.length < 2) return null;
    const isReceive = comp.mode === 'receive';
    const vals = list.map((r) => ({ r, v: isReceive ? r.spend : r.result }));
    const scale = Math.max(...vals.map((x) => x.v));
    if (!(scale > 0)) return null;
    const bestIdx = comp.comparable && !comp.tie && comp.best ? comp.best.idx : null;
    const unit = assetSymbol(isReceive ? comp.startAsset : comp.endAsset);

    const cols = vals.map((x, k) => {
      const h = clamp((x.v / scale) * 100, 4, 100);
      const isBest = bestIdx === x.r.idx;
      const bigV = Math.abs(x.v) >= 100000;
      const vTxt = bigV ? fmtCompact(x.v) : fmtAmt(x.v);
      const vInner = bigV ? esc(vTxt) : `<span data-count="${x.v}">${esc(vTxt)}</span>`;
      return `<div class="vcol${isBest ? ' is-better' : ''}">
        <div class="vcol-val${numLenClass(vTxt)}">${vInner}${unit ? `<small>${esc(unit)}</small>` : ''}</div>
        <div class="vcol-track"><div class="vcol-bar" style="--h:${h.toFixed(2)}%;--d:${(0.3 + k * 0.12).toFixed(2)}s"></div></div>
        <div class="vcol-name" title="${esc(x.r.label)}">${esc(x.r.short)}</div>
      </div>`;
    }).join('');

    let foot = '';
    if (comp.comparable && comp.tie) {
      foot = `<div class="chart-foot"><span class="delta-badge is-neutral">=</span><span>${esc(t('equal_word'))}</span></div>`;
    } else if (bestIdx != null && comp.best && comp.diff) {
      if (isReceive) {
        const pctTxt = comp.diff.spendPercent != null ? `, −${fmtPct(comp.diff.spendPercent)}%` : '';
        foot = `<div class="chart-foot"><span class="delta-badge">−${esc(fmtAmt(comp.diff.spend))} ${esc(unit)}</span><span>${t('final_foot_receive', { name: esc(comp.best.short), pct: esc(pctTxt) })}</span></div>`;
      } else {
        const pctTxt = comp.diff.percent != null ? `, +${fmtPct(comp.diff.percent)}%` : '';
        foot = `<div class="chart-foot"><span class="delta-badge">+${esc(fmtAmt(comp.diff.result))} ${esc(unit)}</span><span>${t('final_foot_spend', { name: esc(comp.best.short), pct: esc(pctTxt) })}</span></div>`;
      }
    }

    const sub = isReceive
      ? t('final_sub_receive', { sym: assetSymbol(comp.startAsset), target: fmtAmt(comp.targetAmount), endSym: assetSymbol(comp.endAsset) })
      : t('final_chart_sub');

    return `<div class="chart-card card">
      <div class="chart-head"><h3>${esc(t(isReceive ? 'sum_need' : 'final_hand'))}</h3><span class="chart-cap">${esc(unit || t('total_cap'))}</span></div>
      <p class="chart-sub">${esc(sub)}</p>
      <div class="vcols" style="grid-template-columns:repeat(${vals.length},minmax(0,1fr))">${cols}</div>
      ${foot}
    </div>`;
  }

  function feesChartSim(comp) {
    const valSym = assetSymbol(comp.valAsset);
    const blocks = [];
    let any = false;

    comp.routes.forEach((r) => {
      const items = (r.fees || []).filter((f) => f.value != null && f.value > 0);
      if (!items.length) {
        blocks.push(`
          <div class="fee-block">
            <div class="fee-head"><span class="hbar-name" title="${esc(r.label)}">${esc(r.short)}</span><span class="fee-total">0 ${esc(valSym)}</span></div>
            <div class="fee-empty">${esc(t('no_fees_sim'))}</div>
          </div>`);
        return;
      }
      any = true;
      const base = r.startValueVal != null && r.startValueVal > 0 ? r.startValueVal : Math.max(r.feesValue, 1e-9);
      const share = (v) => clamp((v / base) * 100, 0, 100);
      let sum = 0;
      const segs = items.map((f, k) => {
        const p = share(f.value);
        sum += p;
        return `<span class="fee-seg" style="--w:${Math.max(1.6, p).toFixed(2)}%;--c:var(--chart-${(k % 5) + 1});--d:${(0.3 + k * 0.1).toFixed(2)}s"></span>`;
      }).join('');
      const rest = Math.max(0, 100 - Math.min(100, sum));
      const legend = items.map((f, k) =>
        `<li><span class="fee-dot" style="--c:var(--chart-${(k % 5) + 1})"></span><span class="fee-label">${esc(f.title)} <span class="fee-amt">(${esc(fmtNum(f.amount))} ${esc(assetSymbol(f.asset))})</span></span><span class="fee-val">${esc(fmtAmt(f.value))} ${esc(valSym)}</span></li>`).join('');
      blocks.push(`
        <div class="fee-block">
          <div class="fee-head">
            <span class="hbar-name" title="${esc(r.label)}">${esc(r.short)}</span>
            <span class="fee-total">${esc(fmtAmt(r.feesValue))} ${esc(valSym)}${r.feesPercent != null ? ` <small>(${esc(fmtPct(r.feesPercent))}%)</small>` : ''}</span>
          </div>
          <div class="fee-track">${segs}${rest > 0.5 ? `<span class="fee-rest" style="--w:${rest.toFixed(2)}%;--d:.45s"></span>` : ''}</div>
          <ul class="fee-legend">${legend}</ul>
        </div>`);
    });

    if (!any) return null;
    return `<div class="chart-card card">
      <div class="chart-head"><h3>${esc(t('fees_title_short'))}</h3><span class="chart-cap">${esc(t('fees_cap_val', { sym: valSym }))}</span></div>
      <p class="chart-sub">${esc(t('fees_sub_sim'))}</p>
      <div class="fees-list">${blocks.join('')}</div>
    </div>`;
  }

  function chartsSimHtml(comp) {
    const cards = [];
    const metric = metricChartSim(comp);
    if (metric) cards.push(metric);
    const finalC = finalChartSim(comp);
    if (finalC) cards.push(finalC);
    const fees = feesChartSim(comp);
    if (fees) cards.push(fees);
    if (!cards.length) return '';
    return `<div class="charts">${cards.join('')}</div>`;
  }

  function stepHtmlSim(st, before, tr) {
    const kind = KIND_LIST.includes(st.kind) ? st.kind : 'other';
    const op = st.op;
    const title = s(st.title) || t('kind_' + kind);
    let detail = '';
    const pills = [];
    let amountText = '';

    if (op && op.type === 'convert') {
      const fromSym = assetSymbol(op.from);
      const toSym = assetSymbol(op.to);
      if (op.priceMode === 'perFrom') {
        detail = `${fmtAmt(before.amount)} × ${fmtNum(op.price)} = ${fmtAmt(tr.amount)}`;
        pills.push(`1 ${op.from} = ${fmtNum(op.price)} ${toSym}`);
      } else {
        detail = `${fmtAmt(before.amount)} ÷ ${fmtNum(op.price)} = ${fmtAmt(tr.amount)}`;
        pills.push(`1 ${op.to} = ${fmtNum(op.price)} ${fromSym}`);
      }
      if (isNum(op.priceMin) && isNum(op.priceMax) && op.priceMax > op.priceMin) {
        pills.push(t('step_note_range', { range: `${fmtNum(op.priceMin)}–${fmtNum(op.priceMax)}` }));
      }
      amountText = `${fmtAmt(tr.amount)} ${toSym}`;
    } else if (op && op.type === 'fee') {
      const loss = typeof tr.loss === 'number' ? Math.abs(tr.loss) : 0;
      const sym = assetSymbol(before.asset);
      detail = t('step_fee_pct_detail', { pct: fmtNum(op.percent), before: fmtAmt(before.amount), sym, loss: fmtAmt(loss) });
      pills.push(`−${fmtNum(op.percent)}%`);
      amountText = `−${fmtAmt(loss)} ${sym}`;
    } else if (op && op.type === 'fee-fixed') {
      const loss = typeof tr.loss === 'number' ? Math.abs(tr.loss) : 0;
      const sym = assetSymbol(before.asset);
      const feeSym = assetSymbol(op.asset || before.asset);
      if (SC.sameAsset(op.asset || before.asset, before.asset)) {
        detail = t('step_fee_fixed', { amount: fmtNum(op.amount), sym: feeSym });
      } else {
        detail = `${fmtNum(op.amount)} ${feeSym} ≈ ${fmtAmt(loss)} ${sym}`;
        pills.push(t('step_fee_pill', { amount: fmtNum(op.amount), sym: feeSym }));
      }
      amountText = `−${fmtAmt(loss)} ${sym}`;
    } else {
      amountText = `${fmtAmt(tr.amount)} ${assetSymbol(tr.asset)}`;
    }

    return `
      <li class="step step-${kind}">
        <span class="step-icon">${icon(kind, 15)}</span>
        <div class="step-main">
          <div class="step-title">${esc(title)}</div>
          ${detail ? `<div class="step-detail">${esc(detail)}</div>` : ''}
          ${pills.length ? `<div class="step-meta">${pills.map((p) => `<span class="step-pill">${esc(p)}</span>`).join('')}</div>` : ''}
        </div>
        <div class="step-side"><div class="step-amount${numLenClass(amountText)}">${esc(amountText)}</div></div>
      </li>`;
  }

  function routeCardSim(r, model, comp, k) {
    const count = comp.routes.length;
    const single = count < 2;
    const sideLabel = single ? t('route_single') : t('variant_letter', { letter: letterOf(k) });
    const isWinner = !!(comp.comparable && !comp.tie && comp.best && comp.best.idx === r.idx);
    const startSym = assetSymbol(comp.startAsset);
    const endSym = assetSymbol(comp.endAsset);
    const modelRoute = model || { steps: [] };

    const stepsHtml = modelRoute.steps.map((st, si) => {
      const tr = r.trace[si] || { amount: 0, asset: comp.startAsset, loss: null };
      const before = si === 0 ? { amount: isFinite(r.spend) ? r.spend : 0, asset: comp.startAsset } : (r.trace[si - 1] || { amount: 0, asset: comp.startAsset });
      return stepHtmlSim(st, before, tr);
    }).join('');

    const startLine = comp.mode === 'receive'
      ? t('route_need', { amount: esc(fmtAmt(r.spend)), sym: esc(startSym) })
      : t('start_label', { amount: `${esc(fmtAmt(comp.startAmount))} ${esc(startSym)}` });

    let mainLabel = '';
    let mainVal = '';
    let sideLabel2 = '';
    let sideVal = '';
    if (comp.mode === 'receive') {
      mainLabel = t('sum_need');
      mainVal = `${esc(fmtAmt(r.spend))} <span class="unit">${esc(startSym)}</span>`;
      if (up(comp.startAsset) === up(comp.endAsset) && r.spend > 0 && isNum(r.result)) {
        sideLabel2 = t('chart_return');
        sideVal = `×${fmtNum(r.result / r.spend)}`;
      } else {
        sideLabel2 = t('effective_rate');
        sideVal = r.rate != null ? `${fmtNum(r.rate)} ${rateUnit(comp)}` : '—';
      }
    } else {
      mainLabel = t('final_hand');
      mainVal = `<span data-count="${isNum(r.result) ? r.result : 0}">${esc(fmtAmt(r.result))}</span> <span class="unit">${esc(endSym)}</span>`;
      if (single && up(comp.startAsset) === up(comp.endAsset) && r.spend > 0 && isNum(r.result)) {
        const profit = r.result - r.spend;
        const pct = (profit / r.spend) * 100;
        sideLabel2 = profit >= 0 ? t('profit_word') : t('loss_word');
        sideVal = `${profit >= 0 ? '+' : '−'}${fmtAmt(Math.abs(profit))} ${endSym} (${profit >= 0 ? '+' : '−'}${fmtPct(Math.abs(pct))}%)`;
      } else {
        sideLabel2 = t('effective_rate');
        sideVal = r.rate != null ? `${fmtNum(r.rate)} ${rateUnit(comp)}` : '—';
      }
    }

    const mainCls = numLenClass(mainVal.replace(/<[^>]*>/g, ''));
    const sideCls = numLenClass(sideVal);

    return `
      <article class="route card${isWinner ? ' is-winner' : ''}${single ? ' is-single' : ''}">
        <header class="route-head">
          <div class="route-meta">
            <span class="route-side">${esc(sideLabel)}</span>
            ${r.tag ? `<span class="route-tag" title="${esc(r.tag)}">${esc(r.tag)}</span>` : ''}
            ${isWinner ? `<span class="route-win-badge">${icon('check', 13)}${esc(t('route_win'))}</span>` : ''}
          </div>
          <h3 class="route-label">${esc(r.label || r.short || '')}</h3>
          <div class="route-start">${startLine}</div>
        </header>
        <ol class="steps">${stepsHtml}</ol>
        <footer class="route-foot">
          <div><span class="label">${esc(mainLabel)}</span><div class="final-val${mainCls}">${mainVal}</div></div>
          <div class="final-side"><span class="label">${esc(sideLabel2)}</span><div class="final-rate${sideCls}">${esc(sideVal)}</div></div>
        </footer>
      </article>`;
  }

  function routesSimHtml(comp, scn) {
    const count = comp.routes.length;
    const cards = comp.routes.map((r, k) => routeCardSim(r, scn.routes[r.idx], comp, k)).join('');
    const style = count === 1 ? ' style="grid-template-columns:minmax(0,1fr)"' : '';
    return `<div class="routes"${style}>${cards}</div>`;
  }

  function interactiveNotesHtml(data, startIdx) {
    let i = startIdx;
    const v = data.verdict && typeof data.verdict === 'object' ? data.verdict : {};
    const commentary = [s(data.summary), s(v.detail), s(v.saving && v.saving.text)].filter(Boolean);
    const insights = toStrList(data.insights);
    const warnings = toStrList(data.warnings);
    const assumptions = toStrList(data.assumptions);

    const left = [];
    if (commentary.length) left.push(noteCard('', t('comment_model'), 'info', commentary, i++));
    if (insights.length) left.push(noteCard('', t('what_matters'), 'info', insights, i++));
    const right = [];
    if (warnings.length) right.push(noteCard('warn', t('attention'), 'warn', warnings, i++));
    if (assumptions.length) right.push(noteCard('', t('assumptions'), 'info', assumptions, i++));

    let html = '';
    if (left.length && right.length) {
      html = `<div class="notes-grid"><div class="notes-col">${left.join('')}</div><div class="notes-col">${right.join('')}</div></div>`;
    } else if (left.length || right.length) {
      html = `<div class="notes-grid is-single">${left.join('')}${right.join('')}</div>`;
    }
    return { html, next: i };
  }

  function renderScenarioResult(data, ctx, scn) {
    stopThinking();
    state.scenario = scn;
    const comp = SC.simulate(scn);
    state.comp = comp;

    const badge = simBadgeState(comp, data);
    const metaBits = [];
    if (ctx && ctx.model) metaBits.push(s(ctx.model));
    if (ctx && isNum(ctx.elapsedMs)) metaBits.push(fmtDuration(ctx.elapsedMs));
    if (ctx && isNum(ctx.tokens)) metaBits.push(t('tok_meta', { n: fmtInt(ctx.tokens) }));
    const meta = metaBits.join(', ');
    const title = s(data.title) || t('result_none');
    const paramsCount = countParams(scn);

    const notes = interactiveNotesHtml(data, 3);

    els.results.innerHTML = `
      <div class="result is-interactive" data-ts="${esc(state.current ? state.current.ts : '')}">
        <section class="verdict card reveal${badge.win ? ' is-win' : ''}" id="verdictCard" style="--i:0">
          <div class="verdict-top">
            <span id="verdictBadge" class="badge ${badge.cls}">${badge.iconName ? icon(badge.iconName, 14) : ''}${esc(badge.text)}</span>
            ${meta ? `<span class="verdict-model" title="${esc(t('meta_title'))}">${esc(meta)}</span>` : ''}
          </div>
          <h2 class="result-title">${esc(title)}</h2>
          <div class="calc">
            <div class="calc-grid">
              <div class="calc-controls" id="calcControls">${calcControlsHtml(scn, comp)}</div>
              <div class="calc-out" id="calcOut">${summaryOutHtml(comp, scn)}</div>
            </div>
          </div>
          ${paramsCount ? `
          <details class="params" id="paramsBox" open>
            <summary>${icon('sliders', 16)}<span>${esc(t('params_title'))}</span><span class="params-count" id="paramsCount">${paramsCount}</span>${icon('chevron', 16, 'params-chev')}</summary>
            <div class="params-body" id="paramsBody">${editorHtml(scn)}</div>
          </details>` : ''}
        </section>
        <div id="dynCharts" class="reveal" style="--i:1">${chartsSimHtml(comp)}</div>
        <div id="dynRoutes" class="reveal" style="--i:2">${routesSimHtml(comp, scn)}</div>
        ${notes.html}
      </div>`;
    els.landing.hidden = true;
    animateCounts(els.results);
    fitAmountInput();
  }

  let dynRaf = 0;
  function scheduleDynamic() {
    if (dynRaf) return;
    dynRaf = requestAnimationFrame(() => {
      dynRaf = 0;
      updateDynamic();
    });
  }

  function updateDynamic() {
    const scn = state.scenario;
    if (!scn || !els.results) return;
    const comp = SC.simulate(scn);
    state.comp = comp;
    const root = els.results;
    const resultEl = root.querySelector('.result');
    if (!resultEl) return;
    resultEl.classList.add('is-live');

    const data = state.current ? state.current.data : {};
    const badge = simBadgeState(comp, data);
    const badgeEl = root.querySelector('#verdictBadge');
    if (badgeEl) {
      badgeEl.className = 'badge ' + badge.cls;
      badgeEl.innerHTML = `${badge.iconName ? icon(badge.iconName, 14) : ''}${esc(badge.text)}`;
    }
    const card = root.querySelector('#verdictCard');
    if (card) card.classList.toggle('is-win', !!badge.win);

    const out = root.querySelector('#calcOut');
    if (out) out.innerHTML = summaryOutHtml(comp, scn);
    const charts = root.querySelector('#dynCharts');
    if (charts) charts.innerHTML = chartsSimHtml(comp);
    const routes = root.querySelector('#dynRoutes');
    if (routes) routes.innerHTML = routesSimHtml(comp, scn);
    saveScenarioSoon();
  }

  // Fit the amount font size to the number length so large amounts do not break the layout.
  function fitAmountInput() {
    const input = els.results ? els.results.querySelector('[data-calc="amount"]') : null;
    if (!input) return;
    const field = input.closest('.calc-amount-field');
    const unit = field ? field.querySelector('.calc-unit') : null;
    const total = field ? field.clientWidth : 260;
    const avail = Math.max(80, total - (unit ? unit.offsetWidth + 10 : 0) - 4);
    const len = Math.max(1, String(input.value || '').length);
    const size = clamp(avail / (len * 0.68), 14, 42);
    input.style.fontSize = size.toFixed(1) + 'px';
  }

  function refreshCalcControls() {
    const box = els.results.querySelector('#calcControls');
    if (!box || !state.scenario) return;
    const comp = SC.simulate(state.scenario);
    state.comp = comp;
    box.innerHTML = calcControlsHtml(state.scenario, comp);
    fitAmountInput();
  }

  function renderEditor() {
    const scn = state.scenario;
    if (!scn) return;
    const body = els.results.querySelector('#paramsBody');
    if (body) body.innerHTML = editorHtml(scn);
    const cnt = els.results.querySelector('#paramsCount');
    if (cnt) cnt.textContent = String(countParams(scn));
  }

  function syncSlider(value) {
    const slider = els.results.querySelector('[data-calc="slider"]');
    if (!slider) return;
    const b = SC.sliderBounds(value);
    slider.min = String(b.min);
    slider.max = String(b.max);
    slider.step = String(b.step);
    slider.value = String(clamp(value, b.min, b.max));
    const pct = b.max > b.min ? clamp(((value - b.min) / (b.max - b.min)) * 100, 0, 100) : 0;
    slider.style.setProperty('--p', pct.toFixed(2) + '%');
    const minLbl = els.results.querySelector('#rangeMinLbl');
    if (minLbl) minLbl.textContent = fmtNum(b.min);
    const maxLbl = els.results.querySelector('#rangeMaxLbl');
    if (maxLbl) maxLbl.textContent = fmtNum(b.max);
  }

  function setScenarioMode(mode) {
    const scn = state.scenario;
    if (!scn) return;
    const m = mode === 'receive' ? 'receive' : 'spend';
    if (scn.mode === m) return;
    if (m === 'receive' && !(num(scn.targetAmount) > 0)) {
      const compSpend = SC.simulate({ ...scn, mode: 'spend' });
      const baseRoute = compSpend.best || compSpend.routes[0];
      const base = baseRoute && isNum(baseRoute.result) ? baseRoute.result : 0;
      scn.targetAmount = SC.niceRound(base > 0 ? base : 100);
    }
    scn.mode = m;
    refreshCalcControls();
    updateDynamic();
  }

  function handleScnAction(act, ri) {
    const scn = state.scenario;
    if (!scn) return;
    if (act === 'dup') {
      const src = scn.routes[ri];
      if (!src) return;
      const copy = cloneJson(src);
      copy.side = 'r' + (scn.routes.length + 1);
      copy.short = SC.uniqueShort(scn.routes, src.short || t('variant'));
      const copyWord = t('ed_copy');
      copy.label = `${src.label} (${copyWord})`;
      copy.tag = src.tag ? `${src.tag} (${copyWord})` : copyWord;
      scn.routes.splice(ri + 1, 0, copy);
    } else if (act === 'del') {
      if (scn.routes.length <= 1) return;
      scn.routes.splice(ri, 1);
    } else {
      return;
    }
    renderEditor();
    updateDynamic();
  }

  function resolveParam(key) {
    const parts = String(key || '').split(':');
    const ri = Number(parts[0]);
    const si = Number(parts[1]);
    const field = parts[2];
    const scn = state.scenario;
    if (!scn) return null;
    const route = scn.routes[ri];
    const step = route && route.steps[si];
    const op = step && step.op;
    if (!op || !['price', 'percent', 'amount'].includes(field)) return null;
    return { ri, si, field, op, step, route };
  }

  function paramValid(field, v) {
    if (v == null || !isFinite(v)) return false;
    if (field === 'price') return v > 0;
    if (field === 'percent') return v >= 0 && v < 100;
    if (field === 'amount') return v >= 0;
    return false;
  }

  let scnSaveTimer = 0;
  function saveScenarioSoon() {
    if (!state.current || !state.scenario) return;
    state.current.scenario = state.scenario;
    clearTimeout(scnSaveTimer);
    scnSaveTimer = setTimeout(() => {
      try {
        if (!state.current) return;
        const list = loadHistory();
        const i = list.findIndex((x) => x.ts === state.current.ts);
        if (i >= 0) {
          list[i].scenario = state.scenario;
          lsSet(LS.history, list);
          state.history = list;
        }
      } catch (_) { /* ignore */ }
    }, 300);
  }

  function showCurrent() {
    const item = state.current;
    if (!item) return;
    let scn = null;
    if (item.scenario && typeof item.scenario === 'object') {
      try { scn = cloneJson(item.scenario); } catch (_) { scn = null; }
    } else if (SC) {
      scn = SC.extract(item.data);
    }
    if (scn && SC) {
      let valid = false;
      try {
        const c = SC.simulate(scn);
        valid = !!c && Array.isArray(scn.routes) && c.routes.length === scn.routes.length && c.routes.every((r) => r.ok);
      } catch (_) { valid = false; }
      if (valid) {
        item.scenario = scn;
        renderScenarioResult(item.data, item.ctx || {}, scn);
        return;
      }
    }
    showStaticResult(item.data, item.ctx || {});
  }

  // ---------------------------------------------------------------------------
  // Thinking state
  // ---------------------------------------------------------------------------

  let think = null;

  function startThinking() {
    stopThinking();
    els.results.innerHTML = `
      <div class="thinking card reveal">
        <div class="thinking-head">
          <div class="ai-loader" aria-hidden="true">
            <span class="ai-loader-glow"></span>
            <span class="ai-loader-orbit ol-a"><span class="ai-loader-ring"><i class="ai-loader-dot"></i></span></span>
            <span class="ai-loader-orbit ol-b"><span class="ai-loader-ring"><i class="ai-loader-dot"></i></span></span>
            <span class="ai-loader-core"></span>
          </div>
          <div class="thinking-info">
            <div class="thinking-title" id="thinkTitle">${esc(t('think_analyzing'))}<span class="dots"><i>.</i><i>.</i><i>.</i></span></div>
            <div class="thinking-meta">
              <span>${esc(settings.model)}</span><span id="thinkTime">0:00</span><span id="thinkTok" hidden></span>
            </div>
          </div>
          <div class="thinking-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="stop">${icon('stop', 12)}${esc(t('think_stop'))}</button>
          </div>
        </div>
        ${settings.showReasoning ? `<div class="thinking-reason" id="thinkReason" hidden><div class="thinking-reason-inner" id="thinkReasonText" data-label="${esc(t('think_reason'))}"></div></div>` : ''}
        <div class="skeleton" aria-hidden="true"><div class="sk sk-1"></div><div class="sk sk-2"></div><div class="sk sk-3"></div></div>
      </div>`;
    think = {
      start: performance.now(),
      timer: null,
      raf: 0,
      reasonBuf: '',
      titleKey: 'think_analyzing',
      contentStarted: false,
      tokShown: 0,
      titleEl: document.getElementById('thinkTitle'),
      timeEl: document.getElementById('thinkTime'),
      tokEl: document.getElementById('thinkTok'),
      reasonEl: document.getElementById('thinkReason'),
      reasonTextEl: document.getElementById('thinkReasonText'),
    };
    think.timer = setInterval(() => {
      if (think && think.timeEl) think.timeEl.textContent = fmtClock(performance.now() - think.start);
    }, 500);
  }

  function stopThinking() {
    if (think) {
      if (think.timer) clearInterval(think.timer);
      if (think.raf) cancelAnimationFrame(think.raf);
    }
    think = null;
  }

  function thinkingReasoning(text) {
    if (!think) return;
    think.reasonBuf = text;
    scheduleThinkFlush();
  }

  function thinkingContent() {
    if (!think) return;
    if (!think.contentStarted) {
      think.contentStarted = true;
      think.titleKey = 'think_forming';
      if (think.titleEl) think.titleEl.innerHTML = `${esc(t('think_forming'))}<span class="dots"><i>.</i><i>.</i><i>.</i></span>`;
    }
    scheduleThinkFlush();
  }

  // Redraw the visible thinking card in the new language without restarting its timer.
  function refreshThinkingLabels() {
    if (!think) return;
    if (think.titleEl && think.titleKey) {
      think.titleEl.innerHTML = `${esc(t(think.titleKey))}<span class="dots"><i>.</i><i>.</i><i>.</i></span>`;
    }
    const stopBtn = els.results.querySelector('.thinking [data-action="stop"]');
    if (stopBtn) stopBtn.innerHTML = `${icon('stop', 12)}${esc(t('think_stop'))}`;
    if (think.reasonTextEl) think.reasonTextEl.dataset.label = t('think_reason');
  }

  function scheduleThinkFlush() {
    if (!think || think.raf) return;
    think.raf = requestAnimationFrame(() => {
      if (!think) return;
      think.raf = 0;
      const est = Math.round(think.reasonBuf.length / 3.4);
      if (est > 0 && think.tokEl) {
        if (think.tokEl.hidden) think.tokEl.hidden = false;
        if (Math.abs(est - think.tokShown) >= 40 || est < think.tokShown) {
          think.tokShown = est;
          think.tokEl.textContent = t('tok_approx', { n: fmtInt(est) });
        }
      }
      if (think.reasonEl && think.reasonTextEl) {
        if (!think.reasonBuf) {
          think.reasonEl.hidden = true;
        } else {
          think.reasonEl.hidden = false;
          const tail = think.reasonBuf.length > 6000 ? '…' + think.reasonBuf.slice(-6000) : think.reasonBuf;
          think.reasonTextEl.textContent = tail;
          think.reasonEl.scrollTop = think.reasonEl.scrollHeight;
        }
      }
    });
  }

  function renderError(message, raw) {
    stopThinking();
    els.results.innerHTML = `
      <div class="error card reveal">
        <div class="error-head">${icon('warn', 20)}${esc(t('err_title'))}</div>
        <p class="error-msg">${esc(message)}</p>
        ${raw ? `<details class="error-raw"><summary>${esc(t('err_show_raw'))}</summary><pre>${esc(String(raw).slice(0, 6000))}</pre></details>` : ''}
        <div class="error-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="retry">${icon('refresh', 14)}${esc(t('err_retry'))}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="open-settings">${icon('sliders', 14)}${esc(t('err_settings'))}</button>
        </div>
      </div>`;
    els.landing.hidden = true;
  }

  // ---------------------------------------------------------------------------
  // Model request (streaming SSE with fallback variants)
  // ---------------------------------------------------------------------------

  async function askModel(note, signal, hooks) {
    if (!hasApiConfig()) throw appError('err_need_config');
    if (!P) throw new Error('providers.js is not loaded');
    const provider = P.normalizeProvider(settings.provider);
    const level = REASONING_LEVELS.some((r) => r.id === settings.reasoning) ? settings.reasoning : 'low';
    const opts = {
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      reasoning: level,
      maxTokens: MAX_TOKENS,
    };
    const system = buildSystemPrompt();

    // First the selected reasoning level; if the provider rejects optional parameters (reasoning
    // settings, token limits, temperature, usage options), retry with fewer of them.
    const variants = ['requested', 'plain', 'minimal'];
    const seenBodies = new Set();
    let res = null;
    let lastErr = null;
    for (let vi = 0; vi < variants.length; vi++) {
      const req = P.buildRequest(provider, opts, variants[vi], system, note);
      const bodyKey = JSON.stringify(req.body);
      if (seenBodies.has(bodyKey)) continue;
      seenBodies.add(bodyKey);
      res = await fetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: bodyKey,
        signal,
      });
      if (res.ok) break;
      const text = await res.text().catch(() => '');
      lastErr = httpError(res.status, text);
      if (res.status === 400 && vi < variants.length - 1) { res = null; continue; }
      throw lastErr;
    }
    if (!res || !res.ok) throw lastErr || appError('err_no_answer');

    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    // Some gateways ignore stream and return plain JSON.
    if (!contentType.includes('text/event-stream')) {
      const json = await res.json();
      if (json && json.error) throw serverError(P.errorMessage(json.error), JSON.stringify(json));
      const out = P.parseJson(provider, json);
      if (!out.model) out.model = settings.model;
      if (out.reasoning && hooks.onReasoning) hooks.onReasoning(out.reasoning);
      if (out.content && hooks.onContent) hooks.onContent(out.content);
      return out;
    }

    if (!res.body) throw appError('err_no_stream');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const stream = P.createStream(provider, hooks);
    let buf = '';

    const handleLine = (line) => {
      try {
        stream.push(line);
      } catch (e) {
        if (e && e.providerError) throw serverError(e.message, e.raw || '');
        throw e;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        handleLine(line);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) handleLine(buf);

    return {
      content: stream.state.content,
      reasoning: stream.state.reasoning,
      finish: stream.state.finish,
      usage: stream.state.usage,
      model: stream.state.model || settings.model,
    };
  }

  // ---------------------------------------------------------------------------
  // Main request flow
  // ---------------------------------------------------------------------------

  // Parse and validate the model's answer; errors are flagged when a retry makes sense.
  function parseModelOutput(out) {
    let data;
    try {
      data = parseModelJson(out.content);
    } catch (_) {
      if (out.finish === 'length' && !out.content.trim()) {
        throw appError('err_len_empty', null, { retryable: true });
      }
      if (out.finish === 'length') {
        throw appError('err_len_partial', null, { raw: out.content, retryable: true });
      }
      if (!out.finish) {
        // The stream ended without finish_reason: the connection almost certainly dropped.
        throw appError('err_truncated', null, { raw: out.content, retryable: true });
      }
      throw appError('err_bad_json', null, { raw: out.content });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw appError('err_bad_shape', null, { raw: out.content, retryable: true });
    }
    if (!Array.isArray(data.routes) || data.routes.length === 0) {
      throw appError('err_no_routes', null, { raw: out.content });
    }
    return data;
  }

  function scrollToResults() {
    if (!els.results) return;
    const top = els.results.getBoundingClientRect().top + window.scrollY - 72;
    window.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  function setComposerBusy(busy) {
    els.submitBtn.classList.toggle('is-loading', busy);
    els.submitBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.submitBtn.querySelector('.btn-label').textContent = t(busy ? 'btn_counting' : 'btn_count');
    syncComposer();
  }

  function syncComposer() {
    const has = els.note.value.trim().length > 0;
    els.clearBtn.hidden = !els.note.value;
    els.submitBtn.disabled = state.busy || !has;
  }

  async function runRequest(note) {
    if (state.busy) return;
    state.busy = true;
    state.lastNote = note;
    state.lastError = null;
    setComposerBusy(true);
    els.landing.hidden = true;
    startThinking();
    scrollToResults();

    const controller = new AbortController();
    state.abort = controller;
    const t0 = performance.now();

    try {
      let out = null;
      let data = null;
      for (let attempt = 1; ; attempt++) {
        try {
          out = await askModel(note, controller.signal, {
            onReasoning: thinkingReasoning,
            onContent: thinkingContent,
          });
          data = parseModelOutput(out);
          break;
        } catch (err) {
          const canRetry = attempt < 2 && !controller.signal.aborted && isRetryableError(err);
          if (!canRetry) throw err;
          toast(t('toast_retry'));
          await sleep(700);
          if (controller.signal.aborted) throw err;
          startThinking();
          if (think) {
            think.titleKey = 'think_retry';
            if (think.titleEl) think.titleEl.innerHTML = `${esc(t('think_retry'))}<span class="dots"><i>.</i><i>.</i><i>.</i></span>`;
          }
        }
      }
      const elapsedMs = performance.now() - t0;

      const ctx = {
        model: out.model || settings.model,
        elapsedMs,
        tokens: out.usage && isNum(out.usage.total_tokens) ? out.usage.total_tokens : null,
      };
      let scn = null;
      if (SC) {
        try { scn = SC.extract(data); } catch (_) { scn = null; }
      }
      const item = { note, data, ctx, ts: Date.now() };
      if (scn) item.scenario = scn;
      state.current = item;
      showCurrent();
      scrollToResults();
      addHistory(item);
      if (out.finish === 'length') toast(t('toast_limit'));
    } catch (err) {
      stopThinking();
      if (controller.signal.aborted || (err && err.name === 'AbortError')) {
        if (state.current) showCurrent();
        else { els.results.innerHTML = ''; els.landing.hidden = false; }
        toast(t('toast_stopped'));
      } else {
        state.lastError = err;
        renderError(errorText(err), err && err.raw ? err.raw : '');
      }
    } finally {
      if (state.abort === controller) state.abort = null;
      state.busy = false;
      setComposerBusy(false);
    }
  }

  function submit() {
    if (state.busy) return;
    if (!hasApiConfig()) {
      toast(t('toast_need_config'));
      openSettings();
      return;
    }
    const note = els.note.value.trim();
    if (!note) {
      toast(t('toast_empty_note'));
      els.note.focus();
      return;
    }
    runRequest(note);
  }

  // ---------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------

  function loadHistory() {
    const raw = lsGet(LS.history, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter((x) => x && typeof x === 'object' && typeof x.note === 'string' && x.data && typeof x.data === 'object');
  }

  function addHistory(item) {
    let list;
    try {
      list = loadHistory().filter((x) => x.note !== item.note);
      list.unshift(item);
      while (list.length > HISTORY_MAX) list.pop();
      lsSet(LS.history, list);
    } catch (_) {
      list = state.history;
    }
    state.history = list;
    renderHistory();
  }

  function renderHistory() {
    const list = state.history;
    els.history.hidden = list.length === 0;
    if (!list.length) { els.historyChips.innerHTML = ''; return; }
    els.historyChips.innerHTML = list.map((item, k) => {
      const title = s(item.data && item.data.title) || String(item.note || '').split('\n')[0].slice(0, 42);
      let time = '';
      try {
        time = new Date(item.ts || Date.now()).toLocaleTimeString(curLocale(), { hour: '2-digit', minute: '2-digit' });
      } catch (_) { time = ''; }
      const active = state.current && state.current.ts === item.ts;
      return `<button type="button" class="chip-btn chip-btn-history${active ? ' is-active' : ''}" data-history="${k}" title="${esc(item.note)}">${icon('clock', 14)}<span class="chip-btn-text">${esc(title)}</span>${time ? `<span class="chip-time">${esc(time)}</span>` : ''}</button>`;
    }).join('');
  }

  // ---------------------------------------------------------------------------
  // Models
  // ---------------------------------------------------------------------------

  function formatCtx(n) {
    if (!isNum(n) || n <= 0) return '';
    if (n >= 1000000) {
      const v = Math.round((n / 1000000) * 10) / 10;
      return t('ctx_fmt', { v: `${nf(v % 1 === 0 ? 0 : 1).format(v)}M` });
    }
    if (n >= 1000) return t('ctx_fmt', { v: `${Math.round(n / 1000)}K` });
    return t('ctx_fmt', { v: String(n) });
  }

  function reasoningOptionsHtml() {
    return REASONING_LEVELS.map((r) => {
      const active = settings.reasoning === r.id;
      return `<button type="button" class="reason-opt${active ? ' is-active' : ''}" data-reasoning="${r.id}" aria-pressed="${active ? 'true' : 'false'}" title="${esc(t(r.hintKey))}">${esc(t(r.key))}</button>`;
    }).join('');
  }

  function setReasoning(level) {
    if (!REASONING_LEVELS.some((r) => r.id === level)) return;
    settings.reasoning = level;
    persistSettings();
    updateModelButton();
    if (els.setReasoningLevels) els.setReasoningLevels.innerHTML = reasoningOptionsHtml();
    renderModelMenu();
  }

  function updateModelButton() {
    if (!els.modelBtnName) return;
    els.modelBtnName.textContent = settings.model;
    const m = state.models.find((x) => x.id === settings.model);
    const ctxTxt = m && m.ctx ? `, ${formatCtx(m.ctx)}` : '';
    els.modelBtn.title = t('model_btn_title', { model: settings.model, ctx: ctxTxt, level: reasoningLabel(settings.reasoning) });
    if (els.modelBtnLevel) els.modelBtnLevel.textContent = reasoningLabel(settings.reasoning);
    const dot = els.modelBtn.querySelector('.model-dot');
    if (dot) dot.classList.toggle('is-off', !hasApiConfig() || !!state.modelsError);
  }

  function renderModelMenu() {
    if (!els.modelMenu) return;
    const scrollBox = els.modelMenu.querySelector('.model-menu-scroll');
    const prevScroll = scrollBox ? scrollBox.scrollTop : 0;
    let list = state.models.slice();
    if (!list.some((m) => m.id === settings.model)) list = [{ id: settings.model, ctx: null }, ...list];
    const rows = list.map((m) => `
      <button type="button" class="model-item${m.id === settings.model ? ' is-active' : ''}" role="option" aria-selected="${m.id === settings.model ? 'true' : 'false'}" data-model="${esc(m.id)}">
        <span class="model-item-id">${esc(m.id)}</span>
        ${m.ctx ? `<span class="model-item-tag">${esc(formatCtx(m.ctx))}</span>` : ''}
        ${icon('check', 15)}
      </button>`).join('');
    let note = '';
    if (!hasApiConfig()) note = `<div class="model-menu-note">${esc(t('mm_note_noconfig'))}</div>`;
    else if (state.modelsError) note = `<div class="model-menu-note">${esc(t('mm_note', { err: state.modelsError }))}</div>`;
    els.modelMenu.innerHTML = `
      <div class="model-menu-scroll">
        <div class="model-menu-head">
          <span>${esc(t('mm_model'))}</span>
          <button type="button" class="model-refresh${state.modelsLoading ? ' is-loading' : ''}" data-action="refresh-models">${icon('refresh', 13)}${esc(t(state.modelsLoading ? 'mm_loading' : 'mm_refresh'))}</button>
        </div>
        ${rows}
        ${note}
      </div>
      <div class="model-menu-reason">
        <div class="model-menu-head">
          <span>${esc(t('mm_reason'))}</span>
          <span class="model-menu-hint">${esc(reasoningLabel(settings.reasoning))}</span>
        </div>
        <div class="reason-opts" role="group" aria-label="${esc(t('mm_reason_aria'))}">${reasoningOptionsHtml()}</div>
      </div>`;
    const newScrollBox = els.modelMenu.querySelector('.model-menu-scroll');
    if (newScrollBox && prevScroll) newScrollBox.scrollTop = prevScroll;
  }

  let modelsSeq = 0;
  async function loadModels() {
    const seq = ++modelsSeq;
    if (state.modelsAbort) {
      try { state.modelsAbort.abort(); } catch (_) { /* ignore */ }
      state.modelsAbort = null;
    }
    if (!hasApiConfig()) {
      // Without Base URL and key the model list cannot load; wait until the user fills in settings.
      state.modelsLoading = false;
      state.modelsError = null;
      state.models = [{ id: settings.model, ctx: null }];
      renderModelMenu();
      updateModelButton();
      updateSettingsStatus();
      return;
    }
    const provider = P ? P.normalizeProvider(settings.provider) : 'openai';
    const cacheKey = `${provider}|${settings.baseUrl}`;
    const cached = lsGet(LS.models, null);
    if (cached && cached.key === cacheKey && Array.isArray(cached.list) && cached.list.length) {
      state.models = cached.list;
    }
    state.modelsLoading = true;
    state.modelsError = null;
    renderModelMenu();
    updateModelButton();
    updateSettingsStatus();

    const ctrl = new AbortController();
    state.modelsAbort = ctrl;
    const timeoutId = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, 15000);
    try {
      if (!P) throw new Error('providers.js is not loaded');
      const req = P.buildModelsRequest(provider, { baseUrl: settings.baseUrl, apiKey: settings.apiKey });
      const res = await fetch(req.url, { headers: req.headers, signal: ctrl.signal });
      if (seq !== modelsSeq) return;
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) throw appError('mm_err_denied');
        if (res.status === 429) throw appError('err_429');
        if (res.status >= 500) throw appError('err_5xx', { status: res.status });
        throw appError('mm_err_http', { status: res.status });
      }
      const json = await res.json();
      if (seq !== modelsSeq) return;
      const list = P.parseModels(provider, json, settings.apiKey);
      if (!list.length) throw appError('mm_err_empty');
      if (!list.some((m) => m.id === settings.model)) list.unshift({ id: settings.model, ctx: null });
      state.models = list;
      state.modelsError = null;
      lsSet(LS.models, { key: cacheKey, list, ts: Date.now() });
    } catch (e) {
      if (seq !== modelsSeq) return;
      if (e && e.name === 'AbortError') state.modelsError = t('mm_err_timeout');
      else if (e instanceof AppError) state.modelsError = e.message;
      else if (e instanceof TypeError || /Failed to fetch|NetworkError|Load failed|fetch failed/i.test(String(e && e.message))) state.modelsError = t('mm_err_net');
      else state.modelsError = (e && e.message) || t('mm_err_net');
      if (!state.models.length) state.models = [{ id: settings.model, ctx: null }];
    } finally {
      clearTimeout(timeoutId);
      if (seq === modelsSeq) {
        state.modelsLoading = false;
        state.modelsAbort = null;
        renderModelMenu();
        updateModelButton();
        updateSettingsStatus();
      }
    }
  }

  function toggleModelMenu(open) {
    const wantOpen = typeof open === 'boolean' ? open : els.modelMenu.hidden;
    els.modelMenu.hidden = !wantOpen;
    els.modelBtn.setAttribute('aria-expanded', wantOpen ? 'true' : 'false');
    if (wantOpen) renderModelMenu();
  }

  // ---------------------------------------------------------------------------
  // Settings (dialog)
  // ---------------------------------------------------------------------------

  function updateEyeIcon() {
    if (!els.toggleKey || !els.setKey) return;
    const hidden = els.setKey.type === 'password';
    els.toggleKey.innerHTML = icon(hidden ? 'eye' : 'eyeOff', 18);
    const label = t(hidden ? 'set_show_key' : 'set_hide_key');
    els.toggleKey.setAttribute('aria-label', label);
    els.toggleKey.title = label;
  }

  function updateSettingsStatus() {
    if (!els.settingsStatus) return;
    els.settingsStatus.classList.remove('is-ok', 'is-err');
    if (!hasApiConfig()) {
      els.settingsStatus.textContent = t('set_not_configured');
      els.settingsStatus.classList.add('is-err');
      return;
    }
    if (state.modelsLoading) {
      els.settingsStatus.textContent = t('set_checking');
      return;
    }
    if (state.modelsError) {
      els.settingsStatus.textContent = t('set_models_err', { err: state.modelsError });
      els.settingsStatus.classList.add('is-err');
      return;
    }
    els.settingsStatus.textContent = t('set_models_ok', { n: state.models.length });
    els.settingsStatus.classList.add('is-ok');
  }

  function openSettings() {
    els.setUrl.value = settings.baseUrl;
    fillProviderSelect(settings.provider);
    updateProviderPlaceholders();
    els.setKey.value = settings.apiKey;
    els.setReasoning.checked = settings.showReasoning;
    els.setKey.type = 'password';
    updateEyeIcon();
    if (els.setReasoningLevels) els.setReasoningLevels.innerHTML = reasoningOptionsHtml();
    updateSettingsStatus();
    if (typeof els.settingsDialog.showModal === 'function') {
      if (!els.settingsDialog.open) els.settingsDialog.showModal();
    } else {
      els.settingsDialog.setAttribute('open', '');
    }
  }

  function closeSettings() {
    if (typeof els.settingsDialog.close === 'function' && els.settingsDialog.open) els.settingsDialog.close();
    else els.settingsDialog.removeAttribute('open');
  }

  function saveSettingsFromDialog() {
    const provider = P ? P.normalizeProvider(els.setProvider ? els.setProvider.value : settings.provider) : 'openai';
    const url = els.setUrl.value.trim();
    const key = els.setKey.value.trim();
    const baseUrl = url || providerMeta(provider).defaultUrl || '';
    const showReasoning = els.setReasoning.checked;
    const connChanged = provider !== settings.provider || baseUrl !== settings.baseUrl || key !== settings.apiKey;
    const baseChanged = provider !== settings.provider || baseUrl !== settings.baseUrl;
    settings = {
      provider,
      baseUrl,
      apiKey: key,
      model: settings.model,
      showReasoning,
      reasoning: settings.reasoning,
    };
    persistSettings();
    if (connChanged) {
      if (baseChanged) {
        state.modelsError = null;
        state.models = [{ id: settings.model, ctx: null }];
      }
      loadModels();
    }
  }

  // ---------------------------------------------------------------------------
  // Note (textarea)
  // ---------------------------------------------------------------------------

  let draftTimer = 0;
  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => lsSet(LS.draft, els.note.value), 250);
  }

  function autoGrow() {
    const ta = els.note;
    ta.style.height = 'auto';
    const h = Math.min(Math.max(ta.scrollHeight, 132), 420);
    ta.style.height = h + 'px';
  }

  function setNote(text) {
    els.note.value = text;
    autoGrow();
    syncComposer();
    saveDraft();
  }

  // ---------------------------------------------------------------------------
  // Delegated handlers for the interactive result
  // ---------------------------------------------------------------------------

  function onResultInput(e) {
    const t = e.target;
    if (!t || !t.dataset || !state.scenario || !SC) return;
    const calc = t.dataset.calc;
    if (calc === 'slider') {
      const v = Number(t.value);
      if (!isFinite(v)) return;
      if (state.scenario.mode === 'receive') state.scenario.targetAmount = v;
      else state.scenario.startAmount = v;
      const inp = els.results.querySelector('[data-calc="amount"]');
      if (inp) {
        inp.value = fmtInput(v);
        inp.classList.remove('is-invalid');
      }
      const pct = Number(t.max) > Number(t.min) ? ((v - Number(t.min)) / (Number(t.max) - Number(t.min))) * 100 : 0;
      t.style.setProperty('--p', clamp(pct, 0, 100).toFixed(2) + '%');
      fitAmountInput();
      scheduleDynamic();
    } else if (calc === 'amount') {
      const v = parseInput(t.value);
      const ok = v != null && v >= 0;
      t.classList.toggle('is-invalid', !ok);
      fitAmountInput();
      if (!ok) return;
      if (state.scenario.mode === 'receive') state.scenario.targetAmount = v;
      else state.scenario.startAmount = v;
      syncSlider(v);
      scheduleDynamic();
    } else if (t.dataset.param) {
      const p = resolveParam(t.dataset.param);
      if (!p) return;
      t.style.width = 'min(calc(' + Math.max(3, Math.min(22, t.value.length)) + 'ch + 26px), 100%)';
      const v = parseInput(t.value);
      const ok = paramValid(p.field, v);
      t.classList.toggle('is-invalid', !ok);
      if (!ok) return;
      p.op[p.field] = v;
      scheduleDynamic();
    }
  }

  function onResultChange(e) {
    const t = e.target;
    if (!t || !t.dataset || !state.scenario || !SC) return;
    if (t.dataset.calc === 'amount') {
      const v = parseInput(t.value);
      const cur = state.scenario.mode === 'receive' ? state.scenario.targetAmount : state.scenario.startAmount;
      if (v == null || v < 0) {
        t.value = fmtInput(Math.max(0, num(cur) ?? 0));
        t.classList.remove('is-invalid');
      } else {
        t.value = fmtInput(v);
      }
      fitAmountInput();
      scheduleDynamic();
    } else if (t.dataset.param) {
      const p = resolveParam(t.dataset.param);
      if (!p) return;
      const v = parseInput(t.value);
      const ok = paramValid(p.field, v);
      t.classList.toggle('is-invalid', !ok);
      const val = ok ? v : p.op[p.field];
      p.op[p.field] = val;
      t.value = fmtInput(val);
      t.classList.remove('is-invalid');
      t.style.width = 'min(calc(' + Math.max(3, Math.min(22, t.value.length)) + 'ch + 26px), 100%)';
      scheduleDynamic();
    }
  }

  // ---------------------------------------------------------------------------
  // Interface language
  // ---------------------------------------------------------------------------

  function applyStaticI18n() {
    const meta = curLangMeta();
    document.documentElement.lang = meta.htmlLang || meta.id;
    document.title = t('doc_title');
    if (els.metaDesc) els.metaDesc.setAttribute('content', t('doc_desc'));
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)); });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.setAttribute('title', t(el.dataset.i18nTitle)); });
    if (els.langBtnText) els.langBtnText.textContent = meta.short || String(meta.id).toUpperCase();
    if (els.langBtn) {
      const label = t('lang_btn_aria');
      els.langBtn.setAttribute('aria-label', label);
      els.langBtn.title = label;
    }
  }

  function renderLangMenu() {
    if (!els.langMenu) return;
    els.langMenu.innerHTML = I18N_LANGS.map((l) => `
      <button type="button" class="lang-item${l.id === state.lang ? ' is-active' : ''}" role="menuitemradio" aria-checked="${l.id === state.lang ? 'true' : 'false'}" data-lang="${esc(l.id)}">
        <span>${esc(l.label)}</span>${l.id === state.lang ? icon('check', 15) : ''}
      </button>`).join('');
  }

  function toggleLangMenu(open) {
    if (!els.langMenu || !els.langBtn) return;
    const wantOpen = typeof open === 'boolean' ? open : els.langMenu.hidden;
    els.langMenu.hidden = !wantOpen;
    els.langBtn.setAttribute('aria-expanded', wantOpen ? 'true' : 'false');
    if (wantOpen) renderLangMenu();
  }

  function setLang(id) {
    if (!I18N_LANGS.some((l) => l.id === id)) { toggleLangMenu(false); return; }
    if (state.lang !== id) {
      state.lang = id;
      lsSet(LS.lang, id);
    }
    toggleLangMenu(false);
    applyStaticI18n();
    applyTheme(document.documentElement.dataset.theme);
    renderExamples();
    updateEyeIcon();
    updateModelButton();
    renderModelMenu();
    if (els.setReasoningLevels) els.setReasoningLevels.innerHTML = reasoningOptionsHtml();
    updateSettingsStatus();
    setComposerBusy(state.busy);
    renderHistory();
    // Redraw the current result, error or thinking card in the new language (the calculation is kept).
    if (state.busy) refreshThinkingLabels();
    else if (state.current) showCurrent();
    else if (state.lastError) renderError(errorText(state.lastError), state.lastError.raw || '');
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  function renderExamples() {
    els.examples.innerHTML = getExamples().map((ex, i) =>
      `<button type="button" class="chip-btn" data-example="${i}"><span class="chip-btn-text">${esc(ex.label)}</span></button>`).join('');
  }

  function bindEvents() {
    els.composer.addEventListener('submit', (e) => {
      e.preventDefault();
      submit();
    });

    els.note.addEventListener('input', () => {
      autoGrow();
      syncComposer();
      saveDraft();
    });

    els.note.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });

    els.clearBtn.addEventListener('click', () => {
      setNote('');
      els.note.focus();
    });

    els.examples.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-example]');
      if (!chip) return;
      const ex = getExamples()[Number(chip.dataset.example)];
      if (!ex) return;
      setNote(ex.text);
      els.note.focus();
    });

    els.historyChips.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-history]');
      if (!chip || state.busy) return;
      const item = state.history[Number(chip.dataset.history)];
      if (!item) return;
      state.current = item;
      els.note.value = item.note;
      autoGrow();
      syncComposer();
      saveDraft();
      showCurrent();
      renderHistory();
      scrollToResults();
    });

    els.results.addEventListener('input', onResultInput);
    els.results.addEventListener('change', onResultChange);

    els.results.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      const actionBtn = target.closest('[data-action]');
      if (actionBtn) {
        const act = actionBtn.dataset.action;
        if (act === 'stop') {
          if (state.abort) state.abort.abort();
        } else if (act === 'retry') {
          const note = state.lastNote || els.note.value.trim();
          if (note) runRequest(note);
        } else if (act === 'open-settings') {
          openSettings();
        }
        return;
      }
      const modeBtn = target.closest('[data-calc="mode"]');
      if (modeBtn) {
        setScenarioMode(modeBtn.dataset.mode);
        return;
      }
      const scnBtn = target.closest('[data-scn-action]');
      if (scnBtn) {
        handleScnAction(scnBtn.dataset.scnAction, Number(scnBtn.dataset.ri));
      }
    });

    els.themeBtn.addEventListener('click', toggleTheme);

    els.settingsBtn.addEventListener('click', openSettings);
    els.settingsClose.addEventListener('click', closeSettings);
    els.settingsCancel.addEventListener('click', closeSettings);
    els.settingsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveSettingsFromDialog();
      closeSettings();
      toast(t('toast_settings_saved'));
    });
    els.settingsDialog.addEventListener('click', (e) => {
      if (e.target === els.settingsDialog) closeSettings();
    });
    els.toggleKey.addEventListener('click', () => {
      els.setKey.type = els.setKey.type === 'password' ? 'text' : 'password';
      updateEyeIcon();
    });
    if (els.setProvider) {
      els.setProvider.addEventListener('change', () => {
        const provider = els.setProvider.value;
        const defaults = (P ? P.PROVIDERS : []).map((p) => String(p.defaultUrl || '').replace(/\/+$/, ''));
        const cur = els.setUrl.value.trim().replace(/\/+$/, '');
        const next = providerMeta(provider).defaultUrl || '';
        if (!cur || defaults.includes(cur)) els.setUrl.value = next;
        updateProviderPlaceholders();
        updateSettingsStatus();
      });
    }

    els.modelBtn.addEventListener('click', () => toggleModelMenu());

    if (els.langBtn) els.langBtn.addEventListener('click', () => toggleLangMenu());
    if (els.langMenu) {
      els.langMenu.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.target.closest('[data-lang]');
        if (btn) setLang(btn.dataset.lang);
      });
    }

    els.modelMenu.addEventListener('click', (e) => {
      // The menu re-renders its content on click, so do not let the event reach document:
      // otherwise it treats the click as outside (the target is already detached) and closes the panel.
      e.stopPropagation();
      const refresh = e.target.closest('[data-action="refresh-models"]');
      if (refresh) {
        if (!state.modelsLoading) loadModels();
        return;
      }
      const reasonBtn = e.target.closest('[data-reasoning]');
      if (reasonBtn) {
        setReasoning(reasonBtn.dataset.reasoning);
        return;
      }
      const item = e.target.closest('[data-model]');
      if (!item) return;
      const id = item.dataset.model;
      if (id && id !== settings.model) {
        settings.model = id;
        persistSettings();
        updateModelButton();
      }
      toggleModelMenu(false);
    });

    document.addEventListener('click', (e) => {
      const rBtn = e.target && e.target.closest ? e.target.closest('[data-reasoning]') : null;
      if (rBtn) {
        setReasoning(rBtn.dataset.reasoning);
        return;
      }
      if (!els.modelPicker.contains(e.target) && !els.modelMenu.hidden) toggleModelMenu(false);
      if (els.langPicker && els.langMenu && !els.langMenu.hidden && !els.langPicker.contains(e.target)) toggleLangMenu(false);
    });

    window.addEventListener('resize', () => { fitAmountInput(); });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!els.modelMenu.hidden) toggleModelMenu(false);
      if (els.langMenu && !els.langMenu.hidden) toggleLangMenu(false);
    });

    const onScroll = () => els.topbar.classList.toggle('is-scrolled', window.scrollY > 6);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = (ev) => {
        if (!lsGet(LS.theme, null)) applyTheme(ev.matches ? 'dark' : 'light');
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  // ---------------------------------------------------------------------------
  // Initialization
  // ---------------------------------------------------------------------------

  function init() {
    cacheEls();
    settings = loadSettings();

    // Language: saved choice, else the browser language (ru / en / zh), else Russian.
    const storedLang = lsGet(LS.lang, null);
    state.lang = I18N_LANGS.some((l) => l.id === storedLang) ? storedLang : detectLang();
    applyStaticI18n();
    renderLangMenu();

    const storedTheme = lsGet(LS.theme, null);
    applyTheme(storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : systemTheme());

    els.settingsBtn.innerHTML = icon('sliders', 18);
    els.settingsClose.innerHTML = icon('x', 18);

    renderExamples();
    state.history = loadHistory();

    const draft = lsGet(LS.draft, '');
    const last = state.history[0] || null;
    if (last) {
      state.current = last;
      els.note.value = typeof draft === 'string' && draft.trim() ? draft : last.note;
      showCurrent();
    } else if (typeof draft === 'string' && draft) {
      els.note.value = draft;
    }
    renderHistory();
    autoGrow();
    syncComposer();
    bindEvents();
    loadModels();

    // Nothing works without Base URL and API key: open settings right away.
    if (!hasApiConfig()) {
      setTimeout(() => { if (!hasApiConfig() && !els.settingsDialog.open) openSettings(); }, 450);
    }

    // Debug/test hook: render arbitrary JSON without a model request.
    window.__cc = {
      render(data, ctx) {
        if (!data || typeof data !== 'object') return;
        const meta = {
          model: (ctx && ctx.model) || settings.model,
          elapsedMs: ctx && ctx.elapsedMs,
          tokens: ctx && ctx.tokens,
        };
        state.current = { note: els.note.value, data, ctx: meta, ts: Date.now() };
        showCurrent();
        scrollToResults();
      },
      state,
      parseModelJson,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
