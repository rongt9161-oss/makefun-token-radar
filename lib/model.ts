// Launch Radar's model: one sealed snapshot in, one ranked board out.
//
// The question the board answers: if this pre-token protocol's token existed
// today and the market priced it the way it prices the protocol's already
// trading peers, what would that token be worth — and what should a farmer
// do about it before launch day?
//
// The value model is peer-anchored. Nothing is priced off a hand-picked
// multiple and no protocol name is ever special-cased:
//
//   peers      = the snapshot's live-token protocols in the same category
//   multiple   = median(market cap / TVL) of those peers, shrunk toward the
//                all-market median by the peer count, then clamped to
//                [0.02, 3.0] so a thin or frothy category cannot dominate
//   base       = TVL x multiple
//   momentum   = 1 + clamp(change_7d, -50, +100) / 100 x 0.35
//                (an unreported change counts as flat, and says so)
//   maturity   = 0.75 + 0.35 x min(age_days, 1460) / 1460
//                (an unknown listing date counts as 0.92, and says so)
//   implied    = max(1, round(base x momentum x maturity))
//
// Every factor is computed from the snapshot's own figures and printed on
// the row, so a reader can recompute any implied value by hand.

/** One protocol record: exactly the ten fields the sealed snapshot carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, named in the dashboard so the page states its model. */
export interface ModelConstants {
  shrink_peers: number;
  multiple_floor: number;
  multiple_cap: number;
  momentum_weight: number;
  momentum_floor_pct: number;
  momentum_cap_pct: number;
  maturity_base: number;
  maturity_span: number;
  maturity_days: number;
  unknown_age_factor: number;
}

export const MODEL: ModelConstants = {
  shrink_peers: 4,
  multiple_floor: 0.02,
  multiple_cap: 3.0,
  momentum_weight: 0.35,
  momentum_floor_pct: -50,
  momentum_cap_pct: 100,
  maturity_base: 0.75,
  maturity_span: 0.35,
  maturity_days: 1460,
  unknown_age_factor: 0.92,
};

export const MODEL_VERSION = 'peer-radar-2';

/** How many early (below-floor) pre-token protocols the board adds to the watchlist. */
export const EARLY_ROWS = 200;

/** How many live-token protocols the dashboard's comparison strip carries. */
export const LIVE_ROWS = 24;

const DAY_MS = 86_400_000;

/** Whole days between the day DefiLlama began tracking a protocol and the snapshot's day. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** One category's peer evidence: how many live tokens, and their raw median multiple. */
export interface PeerStats {
  peers: number;
  raw_median: number | null;
}

/** The peer table the model prices from: per-category medians plus the all-market median. */
export interface PeerTable {
  global_median: number;
  by_category: Map<string, PeerStats>;
}

/** Build the peer table from the snapshot's live-token protocols (market cap and TVL both present). */
export function peerTable(snapshot: Snapshot): PeerTable {
  const ratios: number[] = [];
  const groups = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    ratios.push(ratio);
    const key = p.category ?? '(uncategorised)';
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [ratio]);
    else list.push(ratio);
  }
  const byCategory = new Map<string, PeerStats>();
  for (const [key, list] of groups) byCategory.set(key, { peers: list.length, raw_median: median(list) });
  return { global_median: ratios.length > 0 ? median(ratios) : 0.15, by_category: byCategory };
}

/** The multiple one protocol is priced at: its category's median shrunk toward the market's, clamped. */
export function peerMultiple(p: SnapshotProtocol, table: PeerTable, model: ModelConstants): { multiple: number; peers: number; raw_median: number | null } {
  const stats = table.by_category.get(p.category ?? '(uncategorised)');
  const peers = stats?.peers ?? 0;
  const raw = stats?.raw_median ?? null;
  const blended = raw === null
    ? table.global_median
    : (peers * raw + model.shrink_peers * table.global_median) / (peers + model.shrink_peers);
  const multiple = Math.min(model.multiple_cap, Math.max(model.multiple_floor, blended));
  return { multiple, peers, raw_median: raw };
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/**
 * Whether a below-floor protocol may join the board as an early row: pre-token
 * and a protocol in its own right, not a versioned pool, an exchange, or a
 * wrapped/staked/bridged product of a token that already trades. Watchlist
 * rows are never filtered by this: the list is the floor and is covered whole.
 *
 * The accounting on this snapshot, counted by poolAccounting below: 342 of
 * the 758 protocols record no token. Above the $50M floor, 132 record no
 * token and 40 of them are the watchlist; the other 92 are the ones the
 * house's own watchlist rule keeps off (exchanges, and wrapped, staked or
 * bridged products identified through their parent protocol, such as WBTC,
 * Binance staked ETH and USDT0). Below the floor, 210 record no token; 58
 * carry a product category (Bridge, Canonical Bridge, Liquid Staking, Liquid
 * Restaking, Restaked BTC, CEX), 9 carry a version marker in the name (a
 * later deployment of a protocol, not a first launch), and 5 more are
 * wrapped or staking products by name. That leaves 138 rankable early
 * protocols, so the board's 178 rows (40 watchlist + 138 early) are the
 * honest maximum under the house's own rankability logic. The starter's 200
 * rows reach their number by ranking the product classes above as if they
 * were launches that have not happened; a product of a token that already
 * trades is not one, so this board does not pad itself to a rounder count.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name)) return false;
  return true;
}

/** The pool accounting the dashboard states: where every pre-token record in the snapshot lands. */
export interface PoolAccounting {
  protocols: number;
  pre_token: number;
  watchlist: number;
  above_floor_off_watchlist: number;
  below_floor_pre_token: number;
  excluded_product_category: number;
  excluded_versioned: number;
  excluded_wrapped_name: number;
  rankable_early: number;
}

/**
 * Count the snapshot's pre-token pool the way the board treats it, with the
 * same predicates as isRankable, applied in the same order, so the numbers
 * the dashboard prints are the numbers the board was built by.
 */
export function poolAccounting(snapshot: Snapshot): PoolAccounting {
  const watch = new Set(snapshot.watchlist);
  let preToken = 0;
  let aboveOff = 0;
  let below = 0;
  let prod = 0;
  let ver = 0;
  let wrap = 0;
  let rankable = 0;
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    preToken++;
    if (p.tvl_usd >= snapshot.floor_usd) {
      if (!watch.has(p.slug)) aboveOff++;
      continue;
    }
    if (watch.has(p.slug)) continue;
    below++;
    if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) prod++;
    else if (VERSIONED.test(p.name)) ver++;
    else if (WRAPPED_WORD.test(p.name)) wrap++;
    else rankable++;
  }
  return {
    protocols: snapshot.protocols.length,
    pre_token: preToken,
    watchlist: snapshot.watchlist.length,
    above_floor_off_watchlist: aboveOff,
    below_floor_pre_token: below,
    excluded_product_category: prod,
    excluded_versioned: ver,
    excluded_wrapped_name: wrap,
    rankable_early: rankable,
  };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One protocol's valuation: the implied value and every factor behind it. */
export interface Valuation {
  implied: number;
  peer_multiple: number;
  peer_count: number;
  momentum_factor: number;
  momentum_pct: number | null;
  maturity_factor: number;
  age_days: number | null;
}

/** Price one pre-token protocol under the model. */
export function valueProtocol(p: SnapshotProtocol, asOf: string, table: PeerTable, model: ModelConstants): Valuation {
  const { multiple, peers } = peerMultiple(p, table, model);
  const pct = p.change_7d;
  const clamped = pct === null ? 0 : Math.min(model.momentum_cap_pct, Math.max(model.momentum_floor_pct, pct));
  const momentumFactor = 1 + (clamped / 100) * model.momentum_weight;
  const age = ageDays(asOf, p.listed_at);
  const maturityFactor = age === null
    ? model.unknown_age_factor
    : model.maturity_base + (Math.min(age, model.maturity_days) / model.maturity_days) * model.maturity_span;
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * momentumFactor * maturityFactor));
  return {
    implied,
    peer_multiple: round4(multiple),
    peer_count: peers,
    momentum_factor: round4(momentumFactor),
    momentum_pct: pct,
    maturity_factor: round4(maturityFactor),
    age_days: age,
  };
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    peer_count: number;
    momentum_factor: number;
    maturity_factor: number;
  };
  farm_steps: string[];
}

/** The board: every watchlist slug, plus the strongest early protocols below the floor. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const table = peerTable(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => ({ p, v: valueProtocol(p, snapshot.as_of, table, model) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.v.age_days,
    on_watchlist: watch.has(s.p.slug),
    implied_value_usd: s.v.implied,
    model: {
      peer_multiple: s.v.peer_multiple,
      peer_count: s.v.peer_count,
      momentum_factor: s.v.momentum_factor,
      maturity_factor: s.v.maturity_factor,
    },
    farm_steps: farmSteps(s.p, s.v.age_days, watch.has(s.p.slug)),
  }));
}

/** A live-token protocol, for the dashboard's comparison strip: the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** The largest live-token protocols by market cap. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

/** Everything the dashboard renders, plus the board itself. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: ModelConstants;
  global_median_multiple: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  pool: PoolAccounting;
  rows: BoardRow[];
  live: LiveRow[];
}

/** Build the board and the dashboard's data from one snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const table = peerTable(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model,
    global_median_multiple: round4(table.global_median),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.on_watchlist).length,
    live_size: live.length,
    pool: poolAccounting(snapshot),
    rows: board,
    live,
  };
  return { board, radar };
}

/** Why a board is not one the gate accepts, or null when it is. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is missing or duplicated`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `rank ${byRank[i]!.rank} outvalues rank ${byRank[i - 1]!.rank}`;
  }
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'every row carries the same implied value';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Farm plans. Every plan is generated from the protocol's own record — its
// category picks the core action and the weekly repeat, its first chain
// picks the wallet kind, the network and the gas budget, its TVL picks the
// position size and is quoted back in dollars, its seven-day change picks
// the pacing step, its listing date picks the holding window, and its
// watchlist standing is stated where it changes the advice. The claim step
// quotes the record once more — TVL, age and chain — and writes the plan's
// own totals (the capital committed, the holding window, the weekly visits
// and gas it implies) into the farm log it asks the reader to keep. Every step
// states what it costs and how long it takes, and quotes at least one of
// the protocol's own figures, so two protocols share a step only where
// their records genuinely agree.
// ---------------------------------------------------------------------------

/** A dollar figure the way the dashboard prints it: $1.23B, $45.6M, $789K. */
function usd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n}`;
}

/** How a chain's wallet is named in a plan: the tool a reader actually installs. */
function walletKind(chain: string): string {
  if (chain === 'Solana') return 'Solana wallet (Phantom or Solflare)';
  if (['Ethereum', 'Base', 'Arbitrum', 'Optimism', 'Polygon', 'BSC', 'Avalanche', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast', 'Celo', 'Gnosis'].includes(chain)) {
    return 'EVM wallet (a fresh address in Rabby or MetaMask)';
  }
  return `wallet that supports ${chain}`;
}

/** A stable per-protocol pick from a list, so phrasing varies by protocol and never by run. */
function pick<T>(slug: string, options: readonly T[]): T {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return options[h % options.length]!;
}

/** A rough per-transaction gas budget for a chain, in dollars. */
function gasFor(chain: string): number {
  if (chain === 'Ethereum') return 6;
  if (chain === 'Solana' || chain === 'Base' || chain === 'Arbitrum' || chain === 'Optimism') return 1;
  if (chain === 'BSC' || chain === 'Polygon' || chain === 'Avalanche') return 2;
  return 3;
}

/** The position size a farm plan commits, scaled to the protocol's TVL. */
function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 250_000_000) return 150;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

/** The holding window a plan asks for, from the protocol's age in days. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 540) return 45;
  return 30;
}

/** The core farming action for a category, written as an instruction a reader can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC as collateral in ${n} on ${chain}, then borrow a small amount against it and repay once, so both sides of the market record your wallet.`;
  if (c.includes('dex') || c.includes('swap')) return `Add $${capital} of liquidity to ${n}'s busiest pool on ${chain} and make two small swaps through the same interface in the first week.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Deposit $${capital} of USDC margin on ${n} and trade one small hedged position a week, closing each before the weekend.`;
  if (c.includes('leveraged')) return `Open the smallest leveraged position ${n} offers on ${chain} — $${capital} of collateral at its lowest leverage — and leave it untouched between weekly health checks.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('liquidity manager')) return `Allocate $${capital} into the main vault ${n} runs on ${chain} and leave the vault shares in the farming wallet between weekly visits.`;
  if (c.includes('basis')) return `Open ${n}'s basis position on ${chain} with $${capital} — the spot leg and the hedge it pairs with it — and leave both legs in place between weekly checks.`;
  if (c.includes('interest rate')) return `Take one small fixed-rate position through ${n} on ${chain} with $${capital} and hold it to its first reset date.`;
  if (c.includes('cedefi') || c.includes('yield') || c.includes('farm')) return `Deposit $${capital} into ${n}'s main vault on ${chain} and leave the vault shares untouched in the farming wallet.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${n}, then use the bridged funds in one app on the far side before bridging anything back.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the network asset through ${n} on ${chain} and keep the staking receipt in the farming wallet.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${n}'s yield-bearing asset on ${chain} and hold it without wrapping or moving it on.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${n} on ${chain} and hold the balance across weekly snapshots.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${n} and hold one small position in each of two active markets until they settle.`;
  if (c.includes('launchpad')) return `Register the wallet on ${n}, complete its identity or allowlist steps, and take part in one small sale or claim round.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${n} on ${chain} for one month and keep the policy NFT in the farming wallet.`;
  if (c.includes('privacy')) return `Deposit $${capital} through ${n}'s shielded pool on ${chain} and make one private transfer to your own second wallet.`;
  if (c.includes('payments')) return `Route $${capital} of payments through ${n} across at least three separate days in the first month.`;
  if (c.includes('anchor') || c.includes('decentralized btc') || c.includes('bitcoin')) return `Mint $${capital} of the BTC-backed asset ${n} issues on ${chain} and hold it in the farming wallet without wrapping it on.`;
  if (c.includes('card')) return `Activate ${n}'s card, load $${capital} onto it, and make two small purchases on separate days in the first week.`;
  if (c.includes('index')) return `Buy $${capital} of ${n}'s index product on ${chain} and hold the basket token in the farming wallet.`;
  if (c.includes('governance')) return `Stake or delegate $${capital} through ${n} on ${chain} and vote in one governance poll in the first week.`;
  if (c === 'chain') return `Bridge $${capital} of USDC to ${n} and use two of its native apps in the first week, so the wallet is active on the chain itself.`;
  if (c === 'ai' || c.includes('ai agents') || c.includes('artificial')) return `Stake or deposit $${capital} in ${n} on ${chain} and run its agent or node task once a week from the same wallet.`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its main app and keep the position open between weekly visits.`;
}

/** The small action a plan repeats weekly for a category: the same motion that qualifies, at farm size. */
function repeatFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `borrow a small amount against the supplied collateral in ${n} and repay it the same day, so the borrow side of the ledger keeps moving`;
  if (c.includes('dex') || c.includes('swap')) return `make one small swap through ${n}'s busiest pool and add a thin slice of liquidity beside the main position`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `open one small hedged trade on ${n} and close it before the weekend, keeping margin above the starting deposit`;
  if (c.includes('cedefi')) return `check the yield ${n} reports on its vault and restake the week's interest into the same vault, so the balance compounds on the record`;
  if (c.includes('yield') || c.includes('farm')) return `harvest whatever rewards ${n} has accrued and restake them into the same vault from the same wallet`;
  if (c.includes('bridge')) return `bridge a small amount through ${n} in the other direction and use it in one app on the far side`;
  if (c.includes('staking') || c.includes('restak')) return `claim the staking rewards ${n} shows and restake them, so the receipt balance grows on the record`;
  if (c.includes('rwa')) return `check ${n}'s reported asset value and top the holding up by a small amount if it has drifted below the starting balance`;
  if (c.includes('stable')) return `mint or redeem a small amount through ${n}, alternating direction, so both sides appear in the wallet's history`;
  if (c.includes('prediction')) return `hold or adjust one small position in an active ${n} market until it settles`;
  if (c.includes('launchpad')) return `complete one allowlist, quiz or participation task ${n} lists for its next round`;
  if (c.includes('insurance')) return `extend the ${n} cover by a week, or take a second small policy on a different asset`;
  if (c.includes('privacy')) return `make one small shielded transfer through ${n} to your own second wallet`;
  if (c.includes('payments')) return `route one payment through ${n} on a different day from the last, so the days spread across the month`;
  if (c.includes('leveraged')) return `check the leveraged position's health factor in ${n} and top up collateral if it has drifted toward the liquidation line`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('liquidity manager')) return `top up the same ${n} vault by a small amount, or shift a small slice to its second vault, so the allocation history runs unbroken`;
  if (c.includes('basis')) return `check the hedge ${n} reports for the basis position and rebalance the smaller leg if it has drifted`;
  if (c.includes('interest rate')) return `roll or extend the small fixed-rate position in ${n} as its reset date passes`;
  if (c.includes('anchor') || c.includes('decentralized btc') || c.includes('bitcoin')) return `mint or redeem a small amount of ${n}'s BTC-backed asset, alternating direction each week`;
  if (c.includes('card')) return `make one small purchase on the ${n} card on a different day from the last`;
  if (c.includes('index')) return `top up the ${n} index holding by a small amount after a rebalance it announces`;
  if (c.includes('governance')) return `vote in one ${n} governance poll or temperature check with the staked balance`;
  if (c === 'chain') return `make one small transaction in a native ${n} app, rotating which app each week`;
  if (c === 'ai' || c.includes('ai agents') || c.includes('artificial')) return `run ${n}'s agent or node task once and claim any task points it shows for the week`;
  return `repeat ${n}'s core deposit at a tenth of the starting size, so the wallet's history is a rhythm and not a single visit`;
}

/** Where a protocol's own announcements live, named for its category. */
function claimSurface(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'its app, its governance forum and its announcements page';
  if (c.includes('dex') || c.includes('swap') || c.includes('yield') || c.includes('farm') || c.includes('curator') || c.includes('allocator')) return 'its app, its points dashboard and its announcements page';
  if (c.includes('bridge') || c.includes('staking') || c.includes('restak')) return 'its app and its announcements page';
  return 'its own site and announcements page';
}

/** One step of a plan: the action, then its cost and its time, inside the gate's 20..600 characters. */
function step(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  return s;
}

/** A protocol's six-step farm plan, derived from its record alone. */
export function farmSteps(p: SnapshotProtocol, age: number | null, onWatchlist: boolean): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const tvl = usd(p.tvl_usd);
  const visits = Math.max(1, Math.round(hold / 7));
  const claimStanding = age === null || p.listed_at === null
    ? `${p.name} holds ${tvl} of TVL on ${chain}, with no listing date and no token in the snapshot, so a claim will be counted from early-wallet snapshots`
    : `${p.name} holds ${tvl} of TVL on ${chain} and has run ${age} days, no token recorded, so a claim will be counted from early-wallet snapshots`;
  const multi = p.chains.length > 2
    ? ` It also runs on ${p.chains[1]} and ${p.chains[2]}, and activity on any of its ${p.chains.length} chains counts from the same wallet.`
    : p.chains.length === 2
      ? ` It also runs on ${p.chains[1]}, and activity there counts from the same wallet.`
      : ` It runs only on ${chain}, so there is no second network to spread the activity across.`;
  const standing = onWatchlist
    ? ` ${p.name} sits on the house watchlist — TVL at or above the $50M floor — so its snapshots are the ones a launch would most likely be counted from.`
    : ` ${p.name} sits below the $50M watchlist floor, which makes it an early find: size and patience matter more here than speed.`;
  const ageText = age === null || p.listed_at === null
    ? `The snapshot gives no listing date for ${p.name}`
    : `DefiLlama has tracked ${p.name} since ${p.listed_at} — ${age} days with no token recorded`;
  const pct = p.change_7d;
  const momentum = pct === null
    ? step(
        `The snapshot reports no seven-day TVL change for ${p.name}, so its momentum is unproven: keep the standard $${capital} size and let two weekly visits, not one headline, judge whether to add.`,
        'nothing beyond the planned position',
        '5 minutes to check, weekly',
      )
    : pct >= 10
      ? step(
          `TVL is up ${pct.toFixed(1)}% in seven days, and snapshot windows fill quickly when a launch nears: finish the wallet setup and the first deposit this week rather than this month.${standing}`,
          'the planned position, moved a week earlier',
          '30 minutes this week',
        )
      : pct <= -10
        ? step(
            `TVL is down ${Math.abs(pct).toFixed(1)}% in seven days: start with half the planned $${capital} in ${p.name}, and add the second half only after two weekly checks show the outflow has stopped.${standing}`,
            `half the position ($${Math.round(capital / 2)}) at first`,
            '5 minutes to check, weekly',
          )
        : step(
            `TVL moved ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% in seven days — no rush and no alarm: run the standard $${capital} plan at the standard weekly pace and let the holding window do the work.${standing}`,
            'the planned position, at the planned pace',
            '5 minutes to check, weekly',
          );
  return [
    step(
      `Create one fresh ${walletKind(chain)} for ${p.name} alone, fund it with the $${capital} position plus about $${gas * 12} of ${chain} gas for the season's actions, and store its seed phrase on paper, never in a screenshot or a cloud note.`,
      'no fee to create; the funding transfer costs one network fee',
      '10 minutes',
    ),
    step(
      `${actionFor(p, capital, chain)} ${p.name} records ${tvl} of TVL in the snapshot; this plan works it from ${chain}.${multi}`,
      `$${capital} of capital, about $${gas} of gas on ${chain}`,
      '20 minutes to set up',
    ),
    step(
      `Return once a week and ${repeatFor(p)}.`,
      `about $${gas} of gas a week on ${chain}`,
      '10 minutes a week',
    ),
    momentum,
    step(
      `${ageText}. Hold the position for at least ${hold} days without withdrawing below the starting balance, so the activity spans more than one weekly snapshot of the protocol.`,
      `the $${capital} stays committed for the whole window`,
      `${hold} days`,
    ),
    step(
      `Follow ${claimSurface(p)} for ${p.name}'s points or token announcement. ${claimStanding}. Claim only through links it publishes; a claim page asking for a fee or a seed phrase is a scam. ${pick(p.slug, [
        `Keep a farm log — wallet address, dates, amounts, hashes — so by the end of the ${hold}-day window it shows about ${visits} weekly visits, ready to repeat or unwind.`,
        `Write down the wallet address, dates, amounts and hashes as you go — the log proves the $${capital} position was held across the ${hold}-day window if a snapshot is disputed.`,
        `Log every visit with its date and hash; a full log turns the season's $${gas * 12} of ${chain} gas into proof the wallet was active all window, not just on claim day.`,
        `Keep the farm log beside the paper seed phrase — address, dates, amounts, hashes — enough to repeat next season or unwind within a day of the announcement.`,
      ])}`,
      'nothing yet',
      '5 minutes a week',
    ),
  ];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** The snapshot out of a file's text, refused unless it carries the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string' || o.source.length === 0) throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`protocol ${i} lacks a slug, a name or a TVL`);
    }
    const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
    return {
      slug: p.slug,
      name: p.name,
      category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: num(p.change_7d),
      mcap_usd: num(p.mcap_usd),
      listed_at: str(p.listed_at),
      gecko_id: str(p.gecko_id),
      symbol: str(p.symbol),
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** The dashboard's data as one script: window.RADAR, no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
