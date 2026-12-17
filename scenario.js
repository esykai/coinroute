/* CoinRoute scenario engine.
   Extracts a computable route model (rates, fees, assets) from the model's JSON
   and recalculates it for any amount and any user edit. No DOM. */
(function (root) {
  'use strict';

  const CONVERT_KINDS = ['buy', 'convert'];
  const VALID_KINDS = ['buy', 'convert', 'transfer', 'fee', 'receive', 'other'];
  const CURRENCY_SIGNS = { RUB: '₽', USD: '$', EUR: '€', KZT: '₸', UAH: '₴', GBP: '£' };

  const s = (v) => (typeof v === 'string' ? v.trim() : '');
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
  const sameAsset = (a, b) => up(a) !== '' && up(a) === up(b);

  // «83,75 ₽/USDT» → perTo (from RUB, to USDT); «57,4254 USDT/SOL» → perFrom (from SOL, to USDT)
  function guessPriceMode(st) {
    const rt = s(st && st.rateText);
    const from = up(st && st.from);
    const to = up(st && st.to);
    if (!rt || !from || !to) return null;
    const m = rt.match(/([A-Za-zА-Яа-яЁё₽$€₸₴£]+)\s*\/\s*([A-Za-zА-Яа-яЁё0-9]+)/);
    if (!m) return null;
    const quote = m[1].toUpperCase();
    const has = (asset) => quote.includes(asset) || (CURRENCY_SIGNS[asset] && quote.includes(CURRENCY_SIGNS[asset]));
    const qFrom = has(from);
    const qTo = has(to);
    if (qFrom && !qTo) return 'perTo';
    if (qTo && !qFrom) return 'perFrom';
    return null;
  }

  // Build a scenario from the model's JSON, or null if the routes cannot be recalculated faithfully.
  function extract(data) {
    if (!data || typeof data !== 'object') return null;
    const rawRoutes = Array.isArray(data.routes) ? data.routes.filter((r) => r && typeof r === 'object') : [];
    if (!rawRoutes.length) return null;

    let startAsset = '';
    let startAmount = 0;
    const routes = [];

    for (let i = 0; i < rawRoutes.length; i++) {
      const r = rawRoutes[i];
      const rs = r.start && typeof r.start === 'object' ? r.start : {};
      const rAsset = s(rs.asset);
      if (rAsset) {
        if (!startAsset) startAsset = rAsset;
        else if (up(rAsset) !== up(startAsset)) return null;
      }
      const rAmount = num(rs.amount);
      if (!(startAmount > 0) && rAmount > 0) startAmount = rAmount;

      const steps = [];
      const rawSteps = Array.isArray(r.steps) ? r.steps : [];
      for (const st of rawSteps) {
        if (!st || typeof st !== 'object') continue;
        const kind = VALID_KINDS.includes(st.kind) ? st.kind : 'other';
        const norm = { kind, title: s(st.title), op: null };

        if (kind === 'fee') {
          const pct = num(st.percent);
          const fixed = num(st.amount);
          if (pct != null && pct > 0 && pct < 100) {
            norm.op = { type: 'fee', percent: pct };
          } else if (fixed != null && fixed > 0) {
            norm.op = { type: 'fee-fixed', amount: fixed, asset: s(st.asset) };
          }
        } else if (CONVERT_KINDS.includes(kind)) {
          const from = s(st.from);
          const to = s(st.to);
          const price = num(st.price);
          let pm = st.priceMode === 'perFrom' || st.priceMode === 'perTo' ? st.priceMode : null;
          if (!pm) pm = guessPriceMode(st);
          if (from && to && price != null && price > 0 && pm) {
            const op = { type: 'convert', from, to, price, priceMode: pm };
            const pmin = num(st.priceMin);
            const pmax = num(st.priceMax);
            if (pmin != null && pmin > 0) op.priceMin = pmin;
            if (pmax != null && pmax > 0) op.priceMax = pmax;
            norm.op = op;
          }
        }
        // Real operations (buy/convert/fee) without valid parameters break the faithful recalculation.
        if ((kind === 'fee' || CONVERT_KINDS.includes(kind)) && !norm.op) return null;
        steps.push(norm);
      }

      routes.push({
        side: s(r.side) || (i === 0 ? 'left' : i === 1 ? 'right' : 'r' + (i + 1)),
        short: s(r.short) || s(r.tag) || s(r.label),
        label: s(r.label) || s(r.short) || s(r.tag),
        tag: s(r.tag),
        steps,
      });
    }

    // The start asset may be missing in start; take it from the first conversion step.
    if (!startAsset) {
      outer: for (const r of routes) {
        for (const st of r.steps) {
          if (st.op && st.op.type === 'convert') { startAsset = st.op.from; break outer; }
        }
      }
    }
    if (!startAsset || !(startAmount > 0)) return null;

    const hasConvert = routes.some((r) => r.steps.some((st) => st.op && st.op.type === 'convert'));
    if (!hasConvert) return null;

    const scn = { v: 1, startAsset, startAmount, targetAmount: null, mode: 'spend', routes };

    // Check that every route is computable and ends in the same asset.
    const graph = buildFxGraph(routes);
    const valAsset = pickValAsset(routes, startAsset);
    const endAssets = new Set();
    for (const r of routes) {
      const sim = evalRoute(r, startAmount, startAsset, graph, valAsset);
      if (!sim.ok || !isFinite(sim.amount)) return null;
      endAssets.add(up(sim.asset));
    }
    if (endAssets.size !== 1) return null;

    return scn;
  }

  function pickValAsset(routes, startAsset) {
    const assets = new Set([up(startAsset)]);
    for (const r of routes) {
      for (const st of r.steps) {
        const op = st.op;
        if (!op) continue;
        if (op.type === 'convert') { assets.add(up(op.from)); assets.add(up(op.to)); }
        else if (op.type === 'fee-fixed' && op.asset) assets.add(up(op.asset));
      }
    }
    return assets.has('USDT') ? 'USDT' : startAsset;
  }

  // Rate graph: how many units of "to" one unit of "from" buys.
  function buildFxGraph(routes) {
    const g = new Map();
    const add = (a, b, r) => {
      const A = up(a);
      const B = up(b);
      if (!A || !B || !(r > 0) || !isFinite(r)) return;
      if (!g.has(A)) g.set(A, new Map());
      const m = g.get(A);
      if (!m.has(B)) m.set(B, r);
    };
    for (const route of routes || []) {
      for (const st of (route && route.steps) || []) {
        const op = st && st.op;
        if (op && op.type === 'convert' && op.price > 0) {
          const r = op.priceMode === 'perFrom' ? op.price : 1 / op.price; // 1 from = r to
          add(op.from, op.to, r);
          add(op.to, op.from, 1 / r);
        }
      }
    }
    return g;
  }

  function fxRate(graph, from, to) {
    const A = up(from);
    const B = up(to);
    if (!A || !B) return null;
    if (A === B) return 1;
    if (!graph.has(A)) return null;
    const visited = new Set([A]);
    let frontier = [{ node: A, rate: 1 }];
    while (frontier.length) {
      const next = [];
      for (const cur of frontier) {
        const edges = graph.get(cur.node);
        if (!edges) continue;
        for (const [target, r] of edges) {
          if (visited.has(target)) continue;
          const nr = cur.rate * r;
          if (target === B) return nr;
          visited.add(target);
          next.push({ node: target, rate: nr });
        }
      }
      frontier = next;
    }
    return null;
  }

  // Run a route chain starting with startAmount in startAsset.
  function evalRoute(route, startAmount, startAsset, graph, valAsset) {
    let amount = startAmount;
    let asset = startAsset;
    let ok = true;
    const trace = [];
    const fees = [];

    for (let k = 0; k < route.steps.length; k++) {
      const st = route.steps[k];
      const op = st.op;
      let loss = null;

      if (op && ok) {
        if (op.type === 'convert') {
          if (!sameAsset(asset, op.from) || !(op.price > 0)) {
            ok = false;
          } else {
            amount = op.priceMode === 'perFrom' ? amount * op.price : amount / op.price;
            asset = op.to;
          }
        } else if (op.type === 'fee') {
          const pct = clamp(num(op.percent) ?? 0, 0, 100);
          loss = amount * (pct / 100);
          amount -= loss;
        } else if (op.type === 'fee-fixed') {
          const feeAsset = op.asset || asset;
          let lossCur = null;
          if (sameAsset(feeAsset, asset)) lossCur = op.amount;
          else {
            const r = fxRate(graph, feeAsset, asset);
            if (r != null) lossCur = op.amount * r;
          }
          if (lossCur == null) {
            loss = 0; // could not convert the fee into the current asset, skip it
          } else {
            loss = lossCur;
            amount -= lossCur;
          }
        }
      }

      let value = null;
      if (loss != null && loss !== 0) {
        const vr = valAsset ? fxRate(graph, asset, valAsset) : null;
        value = vr != null ? Math.abs(loss) * vr : null;
        fees.push({ stepIdx: k, title: st.title, asset, amount: Math.abs(loss), value });
      }
      trace.push({ amount, asset, ok, loss });
    }

    return { ok, amount, asset, trace, fees };
  }

  // How much starting amount is needed to receive target (the chain is linear).
  function solveStart(route, target, startAsset, graph, valAsset) {
    if (!(target > 0)) return null;
    const f0 = evalRoute(route, 0, startAsset, graph, valAsset);
    const f1 = evalRoute(route, 1, startAsset, graph, valAsset);
    if (!f0.ok || !f1.ok) return null;
    const A = f1.amount - f0.amount;
    if (!(A > 0)) return null;
    const S = (target - f0.amount) / A;
    if (!(S > 0) || !isFinite(S)) return null;
    return S;
  }

  function simulate(scn) {
    const mode = scn.mode === 'receive' ? 'receive' : 'spend';
    const startAsset = scn.startAsset;
    const startAmount = Math.max(0, num(scn.startAmount) ?? 0);
    const targetAmount = Math.max(0, num(scn.targetAmount) ?? 0);
    const graph = buildFxGraph(scn.routes);
    const valAsset = pickValAsset(scn.routes, startAsset);
    const startToVal = fxRate(graph, startAsset, valAsset);

    const routes = scn.routes.map((route, idx) => {
      let spend = NaN;
      let sim;
      if (mode === 'receive') {
        const solved = solveStart(route, targetAmount, startAsset, graph, valAsset);
        if (solved != null) {
          spend = solved;
          sim = evalRoute(route, spend, startAsset, graph, valAsset);
        } else {
          sim = evalRoute(route, 0, startAsset, graph, valAsset);
        }
      } else {
        spend = startAmount;
        sim = evalRoute(route, spend, startAsset, graph, valAsset);
      }
      const result = sim.ok && isFinite(sim.amount) ? Math.max(0, sim.amount) : NaN;
      const rate = isFinite(spend) && spend > 0 && result > 0 ? spend / result : null;
      const fees = sim.fees || [];
      const feesValue = fees.reduce((acc, f) => acc + (f.value != null ? f.value : 0), 0);
      const startValueVal = isFinite(spend) && startToVal != null ? spend * startToVal : null;
      return {
        idx,
        side: route.side,
        short: route.short,
        label: route.label,
        tag: route.tag,
        spend,
        result,
        rate,
        trace: sim.trace,
        fees,
        feesValue,
        feesPercent: startValueVal != null && startValueVal > 0 ? (feesValue / startValueVal) * 100 : null,
        startValueVal,
        endAsset: sim.ok ? sim.asset : '',
        ok: sim.ok,
      };
    });

    const single = routes.length === 1;
    const endAsset = routes[0] ? routes[0].endAsset : '';
    const comparable = routes.length >= 2 && routes.every((r) => r.ok && isFinite(r.result) && r.result > 0 && isFinite(r.spend) && up(r.endAsset) === up(endAsset));

    let best = null;
    let second = null;
    let tie = false;
    let diff = null;

    if (comparable) {
      const key = (r) => (mode === 'receive' ? r.spend : -r.result);
      const order = routes.slice().sort((a, b) => (key(a) - key(b)) || ((a.rate ?? Infinity) - (b.rate ?? Infinity)));
      best = order[0];
      second = order[1];
      const epsR = Math.max(1, Math.abs(best.result), Math.abs(second.result)) * 1e-9;
      const epsS = Math.max(1, Math.abs(best.spend), Math.abs(second.spend)) * 1e-9;
      tie = Math.abs(best.result - second.result) <= epsR && Math.abs(best.spend - second.spend) <= epsS;

      const dRate = best.rate != null && second.rate != null ? second.rate - best.rate : null;
      diff = {
        result: mode === 'spend' ? best.result - second.result : null,
        percent: mode === 'spend' && second.result > 0 ? ((best.result - second.result) / second.result) * 100 : null,
        startEquiv: mode === 'spend' && best.rate != null ? (best.result - second.result) * best.rate : null,
        spend: mode === 'receive' ? second.spend - best.spend : null,
        spendPercent: mode === 'receive' && second.spend > 0 ? ((second.spend - best.spend) / second.spend) * 100 : null,
        rate: dRate,
        ratePercent: dRate != null && second.rate > 0 ? (dRate / second.rate) * 100 : null,
        betterIdx: tie ? null : best.idx,
      };
    }

    // The point where the best and second routes swap places (chains are linear: result = a*S + b).
    let crossing = null;
    if (comparable && !tie && best && second) {
      const aff = (route) => {
        const f0 = evalRoute(route, 0, startAsset, graph, valAsset);
        const f1 = evalRoute(route, 1, startAsset, graph, valAsset);
        if (!f0.ok || !f1.ok) return null;
        return { a: f1.amount - f0.amount, b: f0.amount };
      };
      const A = aff(scn.routes[best.idx]);
      const B = aff(scn.routes[second.idx]);
      if (A && B && isFinite(A.a) && isFinite(B.a) && isFinite(A.b) && isFinite(B.b)) {
        let x = null;
        if (mode === 'spend') {
          const den = A.a - B.a;
          if (Math.abs(den) > 1e-15) x = (B.b - A.b) / den;
        } else {
          const den = B.a - A.a;
          if (Math.abs(den) > 1e-15) x = (B.a * A.b - A.a * B.b) / den;
        }
        if (x != null && isFinite(x) && x > 0 && x < 1e12) {
          // For larger amounts the route with the higher marginal return per unit of start (a) wins.
          const above = B.a > A.a ? 'second' : 'best';
          crossing = { value: x, kind: mode === 'spend' ? 'spend' : 'target', above };
        }
      }
    }

    return {
      mode,
      startAsset,
      endAsset,
      startAmount,
      targetAmount,
      valAsset,
      single,
      comparable,
      tie,
      bestIdx: best ? best.idx : null,
      secondIdx: second ? second.idx : null,
      best,
      second,
      diff,
      crossing,
      routes,
    };
  }

  function niceMax(v) {
    if (!(v > 0)) return 1;
    const mag = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / mag;
    const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return m * mag;
  }

  function sliderBounds(value) {
    const center = Math.max(0, num(value) ?? 0);
    const max = niceMax(Math.max(center * 4, 1e-6));
    const rawStep = max / 200;
    const smag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const sn = rawStep / smag;
    const step = (sn <= 1 ? 1 : sn <= 2 ? 2 : sn <= 5 ? 5 : 10) * smag;
    return { min: 0, max, step: Number(step.toPrecision(6)) };
  }

  function niceRound(v) {
    const x = Math.abs(num(v) ?? 0);
    if (!(x > 0)) return 0;
    const m = Math.pow(10, Math.floor(Math.log10(x)) - 1);
    return Number((Math.ceil(x / m) * m).toPrecision(6));
  }

  function uniqueShort(routes, base, fallback) {
    const b = s(base) || s(fallback) || 'Option';
    const has = (x) => (routes || []).some((r) => up(r.short) === up(x));
    if (!has(b)) return b;
    for (let n = 2; n < 100; n++) {
      const c = b + ' ' + n;
      if (!has(c)) return c;
    }
    return b + ' *';
  }

  root.CCScenario = {
    extract,
    simulate,
    evalRoute,
    solveStart,
    buildFxGraph,
    fxRate,
    pickValAsset,
    sliderBounds,
    niceRound,
    uniqueShort,
    sameAsset,
  };
})(typeof window !== 'undefined' ? window : globalThis);
