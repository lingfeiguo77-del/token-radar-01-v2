// Token Launch Radar — offline dashboard. Reads window.RADAR_DATA only.
// No network, no fetch, no imports. All numbers recompute from the snapshot.
(function () {
  var D = window.RADAR_DATA;
  if (!D) { document.body.innerHTML = '<p class="warn">No data.</p>'; return; }
  var rows = D.rows, live = D.live, meta = D.meta;
  var maxVal = rows.length ? rows[0].implied_value_usd : 1;
  var maxTvl = Math.max.apply(null, rows.map(function (r) { return r.tvl_usd; }));
  var state = { view: 'board', tier: 'all', cat: 'all', chain: 'all', q: '', sort: 'rank', dir: 1 };
  var $ = function (id) { return document.getElementById(id); };

  function usd(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) { var m = n / 1e6; return m >= 999.95 ? '$' + (n / 1e9).toFixed(2) + 'B' : '$' + m.toFixed(1) + 'M'; }
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function pct(v) { return v === null || v === undefined ? 'n/a' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }
  function mult(x) { return x.toFixed(2) + 'x'; }
  function ageFmt(d) { return d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd'; }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function daysBetween(a, b) {
    var p = a.split('-').map(Number), q = b.split('-').map(Number);
    return Math.max(0, Math.round((Date.UTC(q[0], q[1] - 1, q[2]) - Date.UTC(p[0], p[1] - 1, p[2])) / 86400000));
  }
  // Frontend mirror of the model, for the drawer recompute check.
  function implied(p) {
    var base = Math.sqrt(p.tvl_usd) * 5000;
    var g = Math.max(-60, Math.min(120, p.change_7d === null || p.change_7d === undefined ? 0 : p.change_7d));
    var growth = 1 + (g / 100) * (g >= 0 ? 0.55 : 1.10);
    var age = p.listed_at ? daysBetween(p.listed_at, D.as_of) : 365;
    var mat = 0.55 + Math.min(age, 1095) / 1095 * 0.45;
    var ch = 1 + 0.03 * Math.min(Math.max(0, p.chains.length - 1), 6);
    return { value: Math.max(1, Math.min(100000000000000, Math.round(base * growth * mat * ch))), base: base, growth: growth, mat: mat, ch: ch, age: age };
  }

  // ---------- KPIs ----------
  $('subtitle').textContent = 'Sealed snapshot ' + D.as_of + ' · 758 protocols · ' + rows.length + ' ranked · offline';
  $('kpis').innerHTML =
    kpi('Watchlist', meta.watchlist_covered + ' / 40', 'every watchlist protocol ranked') +
    kpi('Board', String(meta.board_rows), 'ranked by implied value') +
    kpi('Rank shifts vs TVL', meta.rank_shifts + ' / ' + meta.board_rows, 'avg ' + meta.avg_rank_shift + ' · max ' + meta.max_rank_shift + ' · ' + meta.early_in_top40 + ' early in top 40') +
    kpi('Live Tokens', String(meta.live_rows), 'have a token on record');
  function kpi(k, v, s) { return '<div class="kpi"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + s + '</div></div>'; }

  // ---------- filter options ----------
  function fillSel(el, values, label) {
    el.innerHTML = '<option value="all">' + label + '</option>' + values.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + '</option>'; }).join('');
  }
  var cats = [], chains = [];
  rows.forEach(function (r) {
    if (cats.indexOf(r.category) < 0) cats.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  cats.sort(); chains.sort();
  fillSel($('catSel'), cats, 'All categories');
  fillSel($('chainSel'), chains, 'All chains');

  // ---------- filtering + sorting ----------
  function filtered() {
    var q = state.q.toLowerCase();
    var list = state.view === 'live' ? live.slice() : rows.filter(function (r) {
      if (state.tier !== 'all' && r.tier !== state.tier) return false;
      if (state.cat !== 'all' && r.category !== state.cat) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var k = state.sort, d = state.dir;
    function cmp(a, b, f) { return (f(a) < f(b) ? -1 : f(a) > f(b) ? 1 : 0) * d; }
    var keys = {
      rank: function (r) { return r.rank; }, name: function (r) { return r.name.toLowerCase(); },
      tvl: function (r) { return r.tvl_usd; }, change: function (r) { return r.change_7d === null ? -9999 : r.change_7d; },
      age: function (r) { return r.age_days; }, chains: function (r) { return r.chains.length; },
      value: function (r) { return r.implied_value_usd; }, growth: function (r) { return r.change_7d === null ? -9999 : r.change_7d; },
      mcap: function (r) { return r.mcap_usd === null ? 0 : r.mcap_usd; }, mcaptvl: function (r) { return r.mcap_tvl === null ? 0 : r.mcap_tvl; }
    };
    if (state.view === 'live') {
      list.sort(function (a, b) { return cmp(a, b, keys[state.sort] || keys.mcap); });
    } else {
      list.sort(function (a, b) { return cmp(a, b, keys[state.sort] || keys.rank); });
    }
    return list;
  }

  function deltaBadge(d) {
    if (d > 0) return '<span class="up">▲' + d + '</span>';
    if (d < 0) return '<span class="down">▼' + (-d) + '</span>';
    return '<span class="mut">—</span>';
  }
  function tierBadge(t) { return t === 'watchlist' ? '<span class="tier w">WATCHLIST</span>' : '<span class="tier e">EARLY</span>'; }

  function render() {
    var list = filtered();
    var liveMode = state.view === 'live';
    $('count').textContent = 'Showing ' + list.length + ' of ' + (liveMode ? live.length : rows.length);
    var heads = liveMode
      ? [['rank', '#'], ['name', 'Protocol'], ['tvl', 'TVL'], ['mcap', 'MCap'], ['mcaptvl', 'MCap/TVL'], ['change', '7d']]
      : [['rank', 'Rank'], ['name', 'Protocol'], ['tvl', 'TVL'], ['change', '7d'], ['age', 'Age'], ['chains', 'Chains'], ['value', 'Implied Value'], [null, 'Δ vs TVL'], [null, 'Capital · Steps']];
    $('thead').innerHTML = '<tr>' + heads.map(function (h) {
      var arrow = state.sort === h[0] ? (state.dir === 1 ? ' ↑' : ' ↓') : '';
      return h[0] ? '<th data-k="' + h[0] + '">' + h[1] + arrow + '</th>' : '<th>' + h[1] + '</th>';
    }).join('') + '</tr>';
    $('tbody').innerHTML = list.map(function (r) {
      if (liveMode) {
        return '<tr data-slug="' + esc(r.slug) + '"><td class="num">' + (live.indexOf(r) + 1) + '</td><td><b>' + esc(r.name) + '</b> <span class="slug">' + esc(r.slug) + '</span></td><td class="num">' + usd(r.tvl_usd) + '</td><td class="num">' + (r.mcap_usd === null ? 'n/a' : usd(r.mcap_usd)) + '</td><td class="num">' + (r.mcap_tvl === null ? 'n/a' : r.mcap_tvl.toFixed(2) + 'x') + '</td><td class="num ' + (r.change_7d !== null && r.change_7d < 0 ? 'down' : 'up') + '">' + pct(r.change_7d) + '</td></tr>';
      }
      var m = r.growth_multiplier * r.maturity_multiplier * r.chain_multiplier;
      return '<tr data-slug="' + esc(r.slug) + '"><td class="num">' + r.rank + '</td><td><b>' + esc(r.name) + '</b> <span class="slug">' + esc(r.slug) + '</span><br>' + tierBadge(r.tier) + '</td><td class="num">' + usd(r.tvl_usd) + '</td><td class="num ' + (r.change_7d !== null && r.change_7d < 0 ? 'down' : 'up') + '">' + pct(r.change_7d) + '</td><td class="num">' + ageFmt(r.age_days) + '</td><td class="num">' + r.chains.length + '</td><td class="num"><b>' + usd(r.implied_value_usd) + '</b><div class="vbar"><i style="width:' + Math.round(r.implied_value_usd / maxVal * 100) + '%"></i></div><span class="mut">' + mult(m) + '</span></td><td class="num">' + deltaBadge(r.rank_delta) + '</td><td class="num">' + usd(r.main_capital_usd) + ' · ' + r.farm_steps.length + ' steps</td></tr>';
    }).join('');
    renderDist(list);
  }

  function renderDist(list) {
    var counts = {};
    list.forEach(function (r) {
      var c = r.category || 'General';
      if (!counts[c]) counts[c] = { w: 0, e: 0 };
      if (r.tier === 'watchlist') counts[c].w++; else counts[c].e++;
    });
    var top = Object.keys(counts).map(function (c) { return { c: c, w: counts[c].w, e: counts[c].e, t: counts[c].w + counts[c].e }; })
      .sort(function (a, b) { return b.t - a.t; }).slice(0, 12);
    var max = top.length ? top[0].t : 1;
    $('mixsub').textContent = '· ' + list.length + ' rows';
    $('dist').innerHTML = top.map(function (x) {
      return '<div class="row"><span class="nm">' + esc(x.c) + '</span><span class="bar"><i class="w" style="width:' + Math.round(x.w / max * 100) + '%"></i><i class="e" style="width:' + Math.round(x.e / max * 100) + '%"></i></span><span class="ct">' + x.w + ' + ' + x.e + '</span></div>';
    }).join('') || '<p class="mut">No rows match.</p>';
  }

  // ---------- drawer ----------
  function openDrawer(slug) {
    var r = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].slug === slug) { r = rows[i]; break; }
    if (!r) { for (var j = 0; j < live.length; j++) if (live[j].slug === slug) { r = live[j]; break; } }
    if (!r || r.farm_steps === undefined) { $('drawer').hidden = true; return; }
    var m = implied(r);
    var ok = m.value === r.implied_value_usd;
    var gPct = r.change_7d === null ? 0 : r.change_7d;
    var gPos = (m.growth - 0.34) / (1.66 - 0.34) * 100;
    var html = '<p class="mut">' + tierBadge(r.tier) + ' · Rank #' + r.rank + ' · TVL rank #' + r.tvl_rank + ' (' + deltaBadge(r.rank_delta) + ')</p>'
      + '<h2>' + esc(r.name) + '</h2><p class="mut">' + esc(r.slug) + ' · ' + esc(r.category || 'General') + ' · ' + r.chains.map(esc).join(', ') + '</p>'
      + '<div class="dgrid">'
      + '<div class="dcell"><div class="k">Implied value</div><div class="v">' + usd(r.implied_value_usd) + '</div></div>'
      + '<div class="dcell"><div class="k">TVL</div><div class="v">' + usd(r.tvl_usd) + '</div></div>'
      + '<div class="dcell"><div class="k">7d change</div><div class="v">' + pct(r.change_7d) + '</div></div>'
      + '<div class="dcell"><div class="k">Age</div><div class="v">' + ageFmt(r.age_days) + (r.age_fallback ? ' (fallback)' : '') + '</div></div>'
      + '</div>'
      + fbar('Sqrt(TVL) anchor — √TVL × 5000 = ' + usd(Math.round(m.base)), Math.round(Math.sqrt(r.tvl_usd) / Math.sqrt(maxTvl) * 100), false)
      + fbar('7d growth — ' + pct(r.change_7d) + ' → ' + mult(m.growth), gPos, true)
      + fbar('Maturity — ' + r.age_days + 'd → ' + mult(m.mat) + ' (cap 1095d)', Math.round(Math.min(r.age_days, 1095) / 1095 * 100), false)
      + fbar('Chains — ' + r.chains.length + ' → ' + mult(m.ch) + ' (cap 7)', Math.round(Math.min(Math.max(0, r.chains.length - 1), 6) / 6 * 100), false)
      + '<p>Frontend recompute: ' + usd(m.value) + ' <span class="' + (ok ? 'match' : 'mismatch') + '">' + (ok ? '✓ matches board.json' : '✗ MISMATCH') + '</span></p>'
      + '<h2>Farm plan — $' + r.main_capital_usd + ' main · $' + r.secondary_capital_usd + ' secondary · hold ' + r.hold_days + 'd</h2>'
      + '<div class="farm">' + r.farm_steps.map(function (s, i) {
        var mm = s.match(/^Cost ([^·]+)·\s*([^—]+)—\s*/);
        var body = mm ? s.slice(mm[0].length) : s;
        var hl = /records no token in this snapshot/.test(body) ? ' hl' : '';
        return '<div class="fstep' + hl + '"><div class="caps">' + (mm ? '<span class="cap">Cost ' + esc(mm[1].trim()) + '</span><span class="cap t">' + esc(mm[2].trim()) + '</span>' : '') + '<span class="cap">Step ' + (i + 1) + '</span></div><p>' + esc(body) + '</p></div>';
      }).join('') + '</div>'
      + '<p class="warn">This protocol records no token in this snapshot; no airdrop or token launch is promised or guaranteed.</p>';
    $('detail').innerHTML = html;
    $('drawer').hidden = false;
  }
  function fbar(label, pctW, centered) {
    var inner = centered
      ? '<span class="mid"></span><span class="fl" style="left:' + (pctW < 50 ? pctW : 50) + '%;width:' + Math.abs(pctW - 50) + '%"></span>'
      : '<span class="fl" style="left:0;width:' + Math.max(0, Math.min(100, pctW)) + '%"></span>';
    return '<div class="fbar"><div class="lb"><span>' + esc(label) + '</span></div><div class="tr">' + inner + '</div></div>';
  }

  // ---------- events ----------
  $('thead').addEventListener('click', function (ev) {
    var th = ev.target.closest('th[data-k]');
    if (!th) return;
    var k = th.getAttribute('data-k');
    if (state.sort === k) state.dir = -state.dir; else { state.sort = k; state.dir = k === 'rank' || k === 'name' ? 1 : -1; }
    render();
  });
  $('tbody').addEventListener('click', function (ev) {
    var tr = ev.target.closest('tr[data-slug]');
    if (tr) openDrawer(tr.getAttribute('data-slug'));
  });
  $('close').addEventListener('click', function () { $('drawer').hidden = true; });
  $('viewGroup').addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-view]'); if (!b) return;
    state.view = b.getAttribute('data-view');
    Array.prototype.forEach.call($('viewGroup').children, function (x) { x.classList.toggle('on', x === b); });
    state.sort = state.view === 'live' ? 'mcap' : 'rank'; state.dir = -1; if (state.sort === 'rank') state.dir = 1;
    render();
  });
  $('tierGroup').addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-tier]'); if (!b) return;
    state.tier = b.getAttribute('data-tier');
    Array.prototype.forEach.call($('tierGroup').children, function (x) { x.classList.toggle('on', x === b); });
    render();
  });
  $('catSel').addEventListener('change', function () { state.cat = $('catSel').value; render(); });
  $('chainSel').addEventListener('change', function () { state.chain = $('chainSel').value; render(); });
  $('search').addEventListener('input', function () { state.q = $('search').value; render(); });
  $('reset').addEventListener('click', function () {
    state = { view: 'board', tier: 'all', cat: 'all', chain: 'all', q: '', sort: 'rank', dir: 1 };
    $('catSel').value = 'all'; $('chainSel').value = 'all'; $('search').value = '';
    Array.prototype.forEach.call($('viewGroup').children, function (x, i) { x.classList.toggle('on', i === 0); });
    Array.prototype.forEach.call($('tierGroup').children, function (x, i) { x.classList.toggle('on', i === 0); });
    render();
  });

  // ---------- initial state from hash / query ----------
  function params() {
    var out = {};
    function add(s) {
      if (!s) return;
      s.split('&').forEach(function (kv) {
        var p = kv.split('='); if (p.length === 2) out[decodeURIComponent(p[0])] = decodeURIComponent(p[1].replace(/\+/g, ' '));
      });
    }
    add(window.location.search.slice(1));
    add(window.location.hash.slice(1));
    return out;
  }
  var P = params();
  if (P.chain) { state.chain = P.chain; $('chainSel').value = P.chain; }
  if (P.tier) { state.tier = P.tier; }
  if (P.view) { state.view = P.view; }
  if (P.sort) { state.sort = P.sort; state.dir = -1; }
  render();
  if (P.p) openDrawer(P.p);
})();
