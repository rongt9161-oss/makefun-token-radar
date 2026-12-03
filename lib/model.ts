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

export const MODEL_VERSION = 'peer-radar-1';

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
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name)) return false;
  return true;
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
    farm_steps: farmSteps(s.p, s.v.age_days),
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
// category picks the core action, its first chain picks the network and the
// gas budget, its TVL picks the position size, its age picks the holding
// window — and every step states what it costs and how long it takes.
// ---------------------------------------------------------------------------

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
  if (c.includes('yield') || c.includes('farm')) return `Deposit $${capital} into ${n}'s main vault on ${chain} and leave the vault shares untouched in the farming wallet.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${n}, then use the bridged funds in one app on the far side before bridging anything back.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the network asset through ${n} on ${chain} and keep the staking receipt in the farming wallet.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${n}'s yield-bearing asset on ${chain} and hold it without wrapping or moving it on.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${n} on ${chain} and hold the balance across weekly snapshots.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${n} and hold one small position in each of two active markets until they settle.`;
  if (c.includes('launchpad')) return `Register the wallet on ${n}, complete its identity or allowlist steps, and take part in one small sale or claim round.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${n} on ${chain} for one month and keep the policy NFT in the farming wallet.`;
  if (c.includes('privacy')) return `Deposit $${capital} through ${n}'s shielded pool on ${chain} and make one private transfer to your own second wallet.`;
  if (c.includes('payments')) return `Route $${capital} of payments through ${n} across at least three separate days in the first month.`;
  if (c.includes('ai')) return `Stake or deposit $${capital} in ${n} on ${chain} and run its agent or node task once a week from the same wallet.`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its main app and keep the position open between weekly visits.`;
}

/** One step of a plan: the action, then its cost and its time, inside the gate's 20..600 characters. */
function step(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  return s;
}

/** A protocol's six-step farm plan, derived from its record alone. */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const multi = p.chains.length > 1 ? ` It also runs on ${p.chains[1]}, and activity there counts from the same wallet.` : '';
  return [
    step(
      `Create one fresh wallet for ${p.name} alone, fund it with the position money plus gas, and store its seed phrase on paper, never in a screenshot or a cloud note.`,
      'no fee to create; the funding transfer costs one network fee',
      '10 minutes',
    ),
    step(
      `${actionFor(p, capital, chain)}${multi}`,
      `$${capital} of capital, about $${gas} of gas on ${chain}`,
      '20 minutes to set up',
    ),
    step(
      `Return once a week and repeat one small qualifying action — a deposit, a swap, a vote or a claim — so the wallet shows a history, not a single visit.`,
      `about $${gas} of gas a week`,
      '10 minutes a week',
    ),
    step(
      `Hold the position for at least ${hold} days without withdrawing below the starting balance, so the activity spans more than one weekly snapshot of the protocol.`,
      `the $${capital} stays committed for the whole window`,
      `${hold} days`,
    ),
    step(
      `Check the protocol's own announcements page and points dashboard from the wallet's browser, and claim only through links the protocol itself publishes — never through a search ad or a direct message.`,
      'nothing to check; a claim that asks for a fee is a scam',
      '10 minutes a week',
    ),
    step(
      `Keep a farm log with the wallet address, every date, amount and transaction hash, so the position can be repeated next season or unwound the day a token is announced.`,
      'nothing but the log itself',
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
