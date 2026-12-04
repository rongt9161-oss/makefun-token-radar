// Launch Radar's dashboard. Reads window.RADAR (written beside dashboard/ by
// main.ts) and renders the ranked board, a detail view per protocol with its
// farm plan, and the live-token comparison strip. No network: every byte it
// shows arrived in data.js. Views can be deep-linked for screenshots with a
// hash, e.g. index.html#detail=uniswap-v4 or index.html#watch=1&cat=Lending.
'use strict';

var D = window.RADAR;
var rows = D.rows;
var bySlug = {};
rows.forEach(function (r) { bySlug[r.slug] = r; });

function money(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n;
}
function pct(n) {
  if (n === null || n === undefined) return '<span class="flat">n/r</span>';
  var cls = n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
}
function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

// Header: the snapshot's own counts and the model, stated on the page. The
// covered count is counted from the rows themselves, not restated from the
// watchlist size, so the number on the page is the number on the board.
var covered = 0;
rows.forEach(function (r) { if (r.on_watchlist) covered++; });
el('stats').innerHTML =
  stat(D.board_size, 'board rows') + stat(covered + '/' + D.watchlist_size, 'watchlist covered') +
  stat(D.early_size, 'early finds') + stat(rows.length ? money(rows[0].implied_value_usd) : '—', 'top implied value');
function stat(v, label) { return '<div class="stat"><b>' + v + '</b><span>' + label + '</span></div>'; }

el('model-line').innerHTML =
  'The model: <code>implied = TVL x peer multiple x momentum x maturity</code> — the peer multiple is the median ' +
  'market-cap/TVL of the category\'s already-trading protocols, shrunk toward the all-market median ' + D.global_median_multiple.toFixed(3) +
  ' by the peer count and clamped to 0.02–3.0, momentum follows the 7-day TVL change, maturity follows the days tracked with no token recorded. ' +
  'A protocol is listed as recording no token; the snapshot is DefiLlama\'s record, not proof a token does not exist.';

// How the board is built: the pool accounting, counted by the model from the
// snapshot itself (lib/model.ts poolAccounting), so the page states why it
// ranks the rows it ranks and leaves the rest off.
var P = D.pool;
el('method-body').textContent =
  'The snapshot holds ' + P.protocols + ' protocols at or above $5M of TVL; ' + P.pre_token + ' of them record no token. ' +
  'This board ranks ' + D.board_size + ': the watchlist\'s ' + P.watchlist + ' (every one covered) plus the ' + P.rankable_early +
  ' strongest early protocols below the $50M floor. The rest are left off for the reason the watchlist itself gives: above the floor, ' +
  P.above_floor_off_watchlist + ' pre-token records are exchanges or wrapped, staked and bridged products of tokens that already trade; below it, ' +
  P.excluded_product_category + ' carry a product category (bridges, liquid staking and restaking, exchanges), ' + P.excluded_versioned +
  ' carry a version marker — a later deployment, not a first launch — and ' + P.excluded_wrapped_name +
  ' more are wrapped or staking products by name. A product of a token that already trades is not a launch that has not happened, ' +
  'so the board does not pad itself to a rounder number.';
el('method-model').textContent =
  'Every row is priced by the one formula in the masthead, and the detail view shows each row\'s own factors, ' +
  'so any implied value on the board can be recomputed by hand. No protocol name is special-cased, and the protocols that ' +
  'already record a token are never ranked here: they are the peer set, shown apart below with the market\'s own values.';
el('foot-model').textContent =
  'Model ' + D.model_version + '. Every implied value is this entry\'s own claim, computed from the snapshot\'s figures ' +
  'by the formula above; no protocol name is special-cased. Farm plans are generated from each protocol\'s category, ' +
  'chains, TVL and age, and each step states its cost and time.';
el('foot-src').textContent = 'Snapshot: ' + D.source + ' · as of ' + D.as_of + ' · watchlist floor ' + money(D.floor_usd);

// Filter vocabularies, from the data itself.
var cats = {}, chains = {};
rows.forEach(function (r) {
  if (r.category) cats[r.category] = 1;
  r.chains.forEach(function (c) { chains[c] = 1; });
});
Object.keys(cats).sort().forEach(function (c) { el('cat').add(new Option(c, c)); });
Object.keys(chains).sort().forEach(function (c) { el('chain').add(new Option(c, c)); });

var selected = null;

function currentList() {
  var q = el('q').value.trim().toLowerCase();
  var cat = el('cat').value, chain = el('chain').value, watch = el('watch').checked;
  var list = rows.filter(function (r) {
    if (watch && !r.on_watchlist) return false;
    if (cat && r.category !== cat) return false;
    if (chain && r.chains.indexOf(chain) === -1) return false;
    if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
    return true;
  });
  var sort = el('sort').value;
  var key = {
    value: function (r) { return -r.implied_value_usd; },
    tvl: function (r) { return -r.tvl_usd; },
    change: function (r) { return -(r.change_7d === null ? -1e9 : r.change_7d); },
    age: function (r) { return -(r.age_days === null ? -1 : r.age_days); },
  }[sort];
  return list.sort(function (a, b) { return key(a) - key(b) || a.rank - b.rank; });
}

function render() {
  var list = currentList();
  var top = rows.length ? rows[0].implied_value_usd : 1;
  el('count').textContent = list.length + ' of ' + rows.length + ' protocols';
  var bodyHtml = list.map(function (r) {
    var share = Math.max(1, Math.round((r.implied_value_usd / top) * 100));
    return '<tr data-slug="' + esc(r.slug) + '"' + (selected === r.slug ? ' class="sel"' : '') + '>' +
      '<td class="num rank">' + r.rank + '</td>' +
      '<td><span class="name">' + esc(r.name) + '</span>' + (r.on_watchlist ? '<span class="wl">WATCHLIST</span>' : '') +
      '<br><span class="slug">' + esc(r.slug) + '</span></td>' +
      '<td class="cat">' + esc(r.category || '—') + '</td>' +
      '<td class="chains">' + esc(r.chains.join(', ') || '—') + '</td>' +
      '<td class="num">' + money(r.tvl_usd) + '</td>' +
      '<td class="num">' + pct(r.change_7d) + '</td>' +
      '<td class="num">' + r.model.peer_multiple.toFixed(3) + '</td>' +
      '<td class="num value">' + money(r.implied_value_usd) + '</td>' +
      '<td><div class="bar"><i style="width:' + share + '%"></i></div></td></tr>';
  }).join('');
  if (bodyHtml === '') {
    bodyHtml = '<tr><td colspan="9" class="empty">No protocols match these filters. Clear the search, or widen the category and chain.</td></tr>';
  }
  el('rows').innerHTML = bodyHtml;
  Array.prototype.forEach.call(el('rows').querySelectorAll('tr'), function (tr) {
    tr.addEventListener('click', function () { showDetail(tr.getAttribute('data-slug'), true); });
  });
}

function showDetail(slug, scroll) {
  var r = bySlug[slug];
  if (!r) return;
  selected = slug;
  var age = r.age_days === null ? 'not reported' : r.age_days + ' days';
  var mom = r.change_7d === null ? 'unreported, counted flat' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '% over 7 days';
  var catRows = r.category ? rows.filter(function (x) { return x.category === r.category; }) : [];
  var catPos = 0;
  catRows.forEach(function (x, i) { if (x.slug === r.slug) catPos = i + 1; });
  var standing = catRows.length > 1 ? ' · #' + catPos + ' of ' + catRows.length + ' ' + r.category + ' rows on this board' : '';
  el('detail').hidden = false;
  el('detail').innerHTML =
    '<button class="close" id="detail-close" type="button">Close ✕</button>' +
    '<h2>' + esc(r.name) + (r.on_watchlist ? '<span class="wl">WATCHLIST</span>' : '') + '</h2>' +
    '<p class="sub">Rank #' + r.rank + ' of ' + rows.length + ' · ' + esc(r.category || 'uncategorised') + ' · ' +
    esc(r.chains.join(', ') || 'chain not reported') + ' · records no token in the snapshot' +
    (r.listed_at ? ' · tracked since ' + r.listed_at : '') + esc(standing) + '</p>' +
    '<div class="factors">' +
    factor(money(r.implied_value_usd), 'implied value') +
    factor(money(r.tvl_usd), 'TVL') +
    factor(r.model.peer_multiple.toFixed(3) + ' x', 'peer multiple · ' + r.model.peer_count + ' trading peers') +
    factor(r.model.momentum_factor.toFixed(3) + ' x', 'momentum · ' + mom) +
    factor(r.model.maturity_factor.toFixed(3) + ' x', 'maturity · age ' + age) +
    '</div>' +
    '<p class="formula">' + money(r.tvl_usd) + ' TVL x ' + r.model.peer_multiple.toFixed(3) + ' peer multiple x ' +
    r.model.momentum_factor.toFixed(3) + ' momentum x ' + r.model.maturity_factor.toFixed(3) + ' maturity = ' +
    money(r.implied_value_usd) + ' implied value</p>' +
    '<h3>How to farm it</h3><ol class="steps">' +
    r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
    '</ol>';
  el('detail-close').addEventListener('click', function () {
    el('detail').hidden = true;
    selected = null;
    render();
  });
  render();
  if (scroll) el('detail').scrollIntoView({ block: 'start' });
}
function factor(v, label) { return '<div class="factor"><b>' + v + '</b><span>' + label + '</span></div>'; }

el('live-rows').innerHTML = D.live.map(function (r) {
  var ratio = r.mcap_usd !== null && r.tvl_usd > 0 ? (r.mcap_usd / r.tvl_usd).toFixed(3) : '—';
  return '<tr><td><span class="name">' + esc(r.name) + '</span></td><td class="cat">' + esc(r.category || '—') + '</td>' +
    '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + money(r.mcap_usd) + '</td><td class="num">' + ratio + '</td></tr>';
}).join('');

['q', 'cat', 'chain', 'sort', 'watch'].forEach(function (id) {
  el(id).addEventListener('input', render);
  el(id).addEventListener('change', render);
});

// Deep links (used for the entry's screenshots): #detail=, #cat=, #chain=, #watch=1, #q=, #sort=
(function applyHash() {
  var params = {};
  location.hash.replace(/^#/, '').split('&').forEach(function (pair) {
    var kv = pair.split('=');
    if (kv.length === 2) params[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1]);
  });
  if (params.cat) el('cat').value = params.cat;
  if (params.chain) el('chain').value = params.chain;
  if (params.watch === '1') el('watch').checked = true;
  if (params.q) el('q').value = params.q;
  if (params.sort) el('sort').value = params.sort;
  render();
  if (params.detail) showDetail(params.detail, false);
})();
