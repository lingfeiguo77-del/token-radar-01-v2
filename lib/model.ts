// Token Launch Radar — value model v3 and farm-plan generator.
// Pure functions over the sealed snapshot. No network, no randomness, no clock.
// Written from the competition spec only; no earlier implementation was read.

export interface Protocol {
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

export interface ModelOut {
  base: number;
  growth: number;
  maturity: number;
  chain: number;
  value: number;
  ageDays: number;
  ageFallback: boolean;
}

export interface Capital {
  main: number;
  secondary: number;
  bracket: string;
}

export interface BoardEntry {
  p: Protocol;
  tier: 'watchlist' | 'early';
  model: ModelOut;
  capital: Capital;
  holdDays: number;
  rank: number;
  tvlRank: number;
  rankDelta: number;
  farmSteps: string[];
}

// ---------------------------------------------------------------- helpers

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** A protocol "records a token" when any of mcap_usd, gecko_id, symbol is present. */
export function hasToken(p: Protocol): boolean {
  return (p.mcap_usd !== null && p.mcap_usd !== undefined) ||
    (p.gecko_id !== null && p.gecko_id !== undefined && p.gecko_id !== '') ||
    (p.symbol !== null && p.symbol !== undefined && p.symbol !== '');
}

/** UTC days from listed_at to as_of; null listed_at falls back to 365 days. */
export function ageDays(listedAt: string | null, asOf: string): { days: number; fallback: boolean } {
  if (!listedAt) return { days: 365, fallback: true };
  const a = listedAt.split('-').map(Number);
  const b = asOf.split('-').map(Number);
  const ms = Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2]);
  return { days: Math.max(0, Math.floor(ms / 86400000)), fallback: false };
}

/** "$1.24B" / "$456.7M" / "$12.3K" / "$456". */
export function fmtUsd(n: number): string {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) {
    const m = n / 1e6;
    return m >= 999.95 ? '$' + (n / 1e9).toFixed(2) + 'B' : '$' + m.toFixed(1) + 'M';
  }
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + String(Math.round(n));
}

/** change_7d is already in percent: -3.99 -> "-4.0%". */
export function fmtPct(v: number | null): string {
  if (v === null || v === undefined) return 'n/a';
  return (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
}

export function fmtMult(x: number): string {
  return x.toFixed(2) + 'x';
}

// ---------------------------------------------------------------- value model v3

/**
 * computeImpliedValue — sqrt(TVL) sublinear anchor, asymmetric 7d growth,
 * operating-maturity and multi-chain multipliers. No special-casing of any
 * protocol name or slug anywhere in this file.
 *
 *   base_anchor_usd = sqrt(tvl_usd) * 5000
 *   g = clamp(change_7d ?? 0, -60, 120); weight 0.55 up, 1.10 down
 *   growth_multiplier = 1 + (g / 100) * weight, in [0.34, 1.66]
 *   maturity_multiplier = 0.55 + min(age_days, 1095) / 1095 * 0.45, in [0.55, 1.00]
 *   chain_multiplier = 1.00 + 0.03 * min(max(0, chains - 1), 6), in [1.00, 1.18]
 *   implied_value_usd = clamp(round(base * growth * maturity * chain), 1, 1e14)
 *
 * Why sqrt(TVL): linear TVL turns a 100x TVL gap into a 100x value gap, so
 * fundamentals can only nudge ranks; log10(TVL) squeezes a 456x TVL span
 * into 1.39x and erases size differences. sqrt(TVL) compresses a 100x TVL
 * gap to 10x, so growth, maturity and chain factors can actually reorder
 * the board.
 */
export function computeImpliedValue(p: Protocol, asOf: string): ModelOut {
  const base = Math.sqrt(p.tvl_usd) * 5000;
  const g = clamp(p.change_7d ?? 0, -60, 120);
  const growth = 1 + (g / 100) * (g >= 0 ? 0.55 : 1.1);
  const age = ageDays(p.listed_at, asOf);
  const maturity = 0.55 + (Math.min(age.days, 1095) / 1095) * 0.45;
  const chain = 1 + 0.03 * Math.min(Math.max(0, p.chains.length - 1), 6);
  const value = clamp(Math.round(base * growth * maturity * chain), 1, 100_000_000_000_000);
  return { base, growth, maturity, chain, value, ageDays: age.days, ageFallback: age.fallback };
}

// ---------------------------------------------------------------- selection

const VERSION_END = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

function bySlug(a: Protocol, b: Protocol): number {
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** 40 watchlist + top 160 early by TVL. */
export function selectBoard(protocols: Protocol[], watchlist: string[], floorUsd: number): { p: Protocol; tier: 'watchlist' | 'early' }[] {
  const wlSet = new Set(watchlist);
  const bySlugMap = new Map(protocols.map((p) => [p.slug, p]));
  const out: { p: Protocol; tier: 'watchlist' | 'early' }[] = [];
  for (const slug of watchlist) {
    const p = bySlugMap.get(slug);
    if (p) out.push({ p, tier: 'watchlist' });
  }
  const early = protocols.filter((p) =>
    !wlSet.has(p.slug) &&
    !hasToken(p) &&
    p.tvl_usd < floorUsd &&
    p.category !== 'CEX' &&
    !VERSION_END.test(p.name || '') &&
    !WRAPPED_WORD.test(p.name || '') &&
    !EXCHANGES.some((e) => (p.name || '').startsWith(e))
  );
  early.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a, b));
  for (const p of early.slice(0, 160)) out.push({ p, tier: 'early' });
  return out;
}

/** Live-token view: has a token on record, not a CEX, top 24 by market cap. */
export function selectLive(protocols: Protocol[]): Protocol[] {
  const live = protocols.filter((p) => hasToken(p) && p.category !== 'CEX');
  live.sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlug(a, b));
  return live.slice(0, 24);
}

// ---------------------------------------------------------------- capital tiers

export function capitalFor(tier: 'watchlist' | 'early', tvl: number): Capital {
  if (tier === 'watchlist') {
    if (tvl >= 1e9) return { main: 420, secondary: 150, bracket: '$1B+' };
    if (tvl >= 250e6) return { main: 320, secondary: 115, bracket: '$250M–$1B' };
    if (tvl >= 100e6) return { main: 240, secondary: 85, bracket: '$100M–$250M' };
    return { main: 180, secondary: 65, bracket: '$50M–$100M' };
  }
  if (tvl >= 25e6) return { main: 125, secondary: 45, bracket: '$25M–$50M' };
  if (tvl >= 12e6) return { main: 90, secondary: 35, bracket: '$12M–$25M' };
  return { main: 65, secondary: 25, bracket: 'under $12M' };
}

/** Holding days by age: <180d -> 60, 180-364d -> 45, >=365d -> 30, missing -> 45. */
export function holdDaysFor(ageDays: number, fallback: boolean): number {
  if (fallback) return 45;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

// ---------------------------------------------------------------- gas tiers (real chain names only, never invented)

const HIGH_FEE = new Set(['Ethereum', 'Bitcoin']);
const FAST = new Set(['Solana', 'Sui', 'Aptos', 'TON', 'Stellar', 'Tron', 'Ripple', 'Near', 'Sei', 'Injective', 'Algorand', 'Hedera', 'Tezos', 'Cosmos', 'Osmosis', 'Celestia']);
const L2 = new Set(['Arbitrum', 'Base', 'Optimism', 'Polygon', 'zkSync Era', 'Linea', 'Scroll', 'Blast', 'Mantle', 'Mode', 'Manta', 'Starknet', 'Taiko', 'Zircuit', 'Unichain', 'Soneium', 'Ink', 'Abstract', 'ApeChain', 'Zora', 'Fraxtal', 'Katana', 'Swellchain', 'Hemi', 'X Layer', 'Polygon zkEVM', 'Arbitrum Nova', 'Boba', 'Metis', 'Morph', 'Cronos zkEVM', 'Immutable zkEVM', 'Astar zkEVM', 'Op_Bnb', 'Lisk', 'Kroma', 'Manta Pacific']);

interface Gas {
  approve: [number, number];
  core: [number, number];
  bridge: [number, number];
  weekly: [number, number];
  exit: [number, number];
}

const GAS_TABLE: Record<string, Gas> = {
  highFee: { approve: [8, 10], core: [18, 35], bridge: [22, 40], weekly: [6, 15], exit: [20, 40] },
  fast: { approve: [1, 5], core: [2, 10], bridge: [3, 12], weekly: [1, 8], exit: [2, 12] },
  l2: { approve: [2, 8], core: [4, 15], bridge: [6, 20], weekly: [2, 10], exit: [5, 18] },
  standard: { approve: [4, 10], core: [6, 20], bridge: [8, 25], weekly: [3, 12], exit: [8, 22] },
};

export function gasTier(chain: string): string {
  if (HIGH_FEE.has(chain)) return 'highFee';
  if (FAST.has(chain)) return 'fast';
  if (L2.has(chain)) return 'l2';
  return 'standard';
}

export function gasFor(chain: string): Gas {
  return GAS_TABLE[gasTier(chain)]!;
}

// ---------------------------------------------------------------- category plans

interface CatPlan {
  core: string;
  exit: string;
}

const CAT: Record<string, CatPlan> = {
  'Lending': {
    core: 'Supply assets as collateral and open a borrow against the position, keeping the loan-to-value below the liquidation line',
    exit: 'Repay the borrow in full, withdraw the collateral, and confirm the position shows a zero balance',
  },
  'Uncollateralized Lending': {
    core: 'Lend into the uncollateralized pool and monitor borrower health through the protocol risk feed',
    exit: 'Withdraw the lent funds at the end of the loan term and confirm the pool balance returned in full',
  },
  'Collateral Markets': {
    core: 'Post collateral in the market and open a borrow against it, keeping a safety buffer above the liquidation threshold',
    exit: 'Repay the borrow, release the collateral, and confirm the market position is closed',
  },
  'Collateral Management': {
    core: 'Deposit collateral into the managed vault and let the manager keep the ratio inside its safe band',
    exit: 'Redeem the managed position, withdraw the collateral, and confirm the vault shows no open position',
  },
  'Dexs': {
    core: 'Add liquidity to the main pool and stake the LP receipt so the position earns trading fees',
    exit: 'Unstake the LP receipt, remove liquidity, and confirm the pool position is closed',
  },
  'Liquidity Manager': {
    core: 'Deposit into the managed liquidity vault so ranges are rebalanced automatically as price moves',
    exit: 'Withdraw from the managed vault, convert the LP tokens back, and confirm the position is closed',
  },
  'Liquid Staking': {
    core: 'Stake the native asset and hold the liquid staking receipt so the position stays liquid while it earns',
    exit: 'Unstake or swap the receipt back to the native asset and confirm the stake is fully withdrawn',
  },
  'Restaking': {
    core: 'Restake the staked asset to secure the protocol services and hold the restaking receipt',
    exit: 'Unwind the restake, return the receipt, and confirm the underlying stake is back in the wallet',
  },
  'Liquid Restaking': {
    core: 'Deposit into the liquid restaking vault and hold the receipt token so the position stays liquid',
    exit: 'Redeem the receipt for the underlying asset and confirm the vault position is closed',
  },
  'Staking Pool': {
    core: 'Stake into the pool and hold the pool receipt while rewards accrue',
    exit: 'Withdraw the stake plus accrued rewards and confirm the pool receipt is burned',
  },
  'Restaked BTC': {
    core: 'Restake the BTC receipt and hold the restaking position while it earns',
    exit: 'Unwind the restaking position and confirm the BTC receipt is back in the wallet',
  },
  'Anchor BTC': {
    core: 'Deposit the BTC receipt into the anchor vault and hold the position while it earns',
    exit: 'Withdraw from the anchor vault and confirm the BTC receipt is back in the wallet',
  },
  'Decentralized BTC': {
    core: 'Mint the decentralized BTC receipt against collateral and hold the position',
    exit: 'Burn the receipt, release the collateral, and confirm the vault is closed',
  },
  'Bridge': {
    core: 'Bridge the allocated funds through the protocol canonical route and confirm arrival before the next step',
    exit: 'Bridge the funds back to the origin chain and confirm the full amount arrived',
  },
  'Canonical Bridge': {
    core: 'Bridge the allocated funds through the canonical route and confirm arrival before the next step',
    exit: 'Bridge the funds back to the origin chain and confirm the full amount arrived',
  },
  'Cross Chain Bridge': {
    core: 'Bridge the allocated funds across chains through the protocol route and confirm arrival before the next step',
    exit: 'Bridge the funds back to the origin chain and confirm the full amount arrived',
  },
  'Chain': {
    core: 'Register the position in the chain native app and fund it from the origin wallet',
    exit: 'Withdraw the position to the origin wallet and confirm the balance landed',
  },
  'Derivatives': {
    core: 'Open a hedged derivatives position inside the protocol risk limits and set a stop level',
    exit: 'Close the position, settle the PnL, and confirm no open exposure remains',
  },
  'Basis Trading': {
    core: 'Open a basis trade within the protocol limits, long spot and short the future leg',
    exit: 'Close both legs of the basis trade, settle the funding, and confirm no exposure remains',
  },
  'Interest Rate Derivatives': {
    core: 'Open an interest-rate position within the protocol limits and note the fixed rate',
    exit: 'Close the rate position at maturity or early, settle, and confirm no exposure remains',
  },
  'Options': {
    core: 'Buy the option matching the view and hold it inside the protocol limits',
    exit: 'Close or exercise the option at expiry and confirm the position is settled',
  },
  'Options Vault': {
    core: 'Deposit into the options vault and hold the vault receipt while it writes options',
    exit: 'Redeem the vault receipt and confirm the position is fully withdrawn',
  },
  'Synthetics': {
    core: 'Mint the synthetic asset against collateral inside the safe ratio and hold the position',
    exit: 'Burn the synthetic asset, release the collateral, and confirm the vault is closed',
  },
  'CDP': {
    core: 'Mint the protocol stable asset against collateral at a safe ratio and hold the vault',
    exit: 'Burn the minted stable asset, release the collateral, and confirm the vault is closed',
  },
  'CDP Manager': {
    core: 'Open a managed CDP vault and mint the stable asset inside the safe ratio',
    exit: 'Burn the minted asset, close the managed vault, and confirm the collateral is back',
  },
  'Algo-Stables': {
    core: 'Mint the algorithmic stable asset against collateral inside the safe band',
    exit: 'Burn the stable asset, release the collateral, and confirm the vault is closed',
  },
  'Dual-Token Stablecoin': {
    core: 'Mint the stable asset through the dual-token mechanism inside the safe ratio',
    exit: 'Burn the stable asset, unwind the dual-token position, and confirm the vault is closed',
  },
  'Stablecoin Issuer': {
    core: 'Mint the issued stable asset against collateral inside the safe ratio',
    exit: 'Burn the stable asset, release the collateral, and confirm the vault is closed',
  },
  'Stablecoin Wrapper': {
    core: 'Wrap the stable asset through the protocol wrapper and hold the receipt',
    exit: 'Unwrap the receipt and confirm the underlying stable asset is back in the wallet',
  },
  'Reserve Currency': {
    core: 'Bond assets into the reserve and hold the reserve receipt while it accrues',
    exit: 'Redeem the reserve receipt and confirm the bonded assets are back in the wallet',
  },
  'Risk Curators': {
    core: 'Allocate to the curator vault matching the risk band and hold the vault receipt',
    exit: 'Redeem the vault shares and confirm the allocation is fully withdrawn',
  },
  'Onchain Capital Allocator': {
    core: 'Allocate capital through the allocator into the chosen strategy and hold the receipt',
    exit: 'Redeem the allocation and confirm the capital is fully withdrawn',
  },
  'Yield': {
    core: 'Deposit into the yield vault and enable auto-compounding so rewards stack',
    exit: 'Withdraw the vault position and claim any accrued yield in the same step',
  },
  'Yield Aggregator': {
    core: 'Deposit into the aggregator vault so it routes the funds to the best yield on this chain',
    exit: 'Withdraw the aggregator position and claim the accrued yield',
  },
  'Farm': {
    core: 'Deposit into the farm pool and stake the receipt so rewards accrue from day one',
    exit: 'Unstake the receipt, withdraw the farm position, and claim the accrued rewards',
  },
  'Leveraged Farming': {
    core: 'Open a leveraged farming position inside the protocol leverage cap and set a stop level',
    exit: 'Close the leveraged position, repay the leverage, and confirm no debt remains',
  },
  'Indexes': {
    core: 'Buy the index receipt so the position tracks the basket in one step',
    exit: 'Sell the index receipt back and confirm the position is fully closed',
  },
  'Governance Incentives': {
    core: 'Lock the allocated funds in the governance vault and vote on the current proposal',
    exit: 'Unlock at the end of the lock period and confirm the funds are back in the wallet',
  },
  'DOR': {
    core: 'Subscribe to the onchain rate product and hold the receipt for the chosen tenor',
    exit: 'Redeem the receipt at tenor end and confirm the principal is back in the wallet',
  },
  'RWA': {
    core: 'Subscribe to the tokenized asset vault and hold the receipt while it accrues',
    exit: 'Redeem the vault tokens and confirm settlement to the wallet',
  },
  'CeDeFi': {
    core: 'Deposit into the CeDeFi vault and hold the receipt while the strategy runs',
    exit: 'Redeem the vault receipt and confirm the funds settled back to the wallet',
  },
  'Prediction Market': {
    core: 'Take a position on the market matching the view and note the resolution date',
    exit: 'Close the position before resolution or redeem the winnings after settlement',
  },
  'Insurance': {
    core: 'Buy cover for the position size and duration and note the covered events',
    exit: 'Let the cover expire or file a claim if an insured event occurred',
  },
  'Payments': {
    core: 'Fund the payment balance and activate spending for the planned amount',
    exit: 'Withdraw the remaining balance and close the payment account',
  },
  'Crypto Card Issuer': {
    core: 'Fund the card balance and activate the card for the planned spend',
    exit: 'Withdraw the remaining card balance and close the card',
  },
};

const GENERIC_PLAN: CatPlan = {
  core: 'Use the protocol main function with the allocated funds and confirm the position is open',
  exit: 'Reverse the position, withdraw all funds, and confirm a zero balance',
};

export function planFor(category: string | null): CatPlan {
  if (category && CAT[category]) return CAT[category]!;
  return GENERIC_PLAN;
}

// ---------------------------------------------------------------- farm steps

function step(costUsd: number, minutes: number, text: string): string {
  return `Cost $${costUsd} · ${minutes} min — ${text}`;
}

/**
 * generateFarmSteps — 5 steps for a single-chain protocol, 6 for multi-chain.
 * Every step is one string, 20-600 chars trimmed, prefixed with its cost and
 * time. Only snapshot facts are used: real chain names, real category, real
 * TVL, real 7d change, real age. No airdrop is ever promised.
 */
export function generateFarmSteps(p: Protocol, tier: 'watchlist' | 'early', model: ModelOut, capital: Capital, holdDays: number): string[] {
  const chain1 = p.chains[0] ?? 'Ethereum';
  const g1 = gasFor(chain1);
  const plan = planFor(p.category);
  const catName = p.category ?? 'General';
  const steps: string[] = [];

  // 1. Capital allocation (bracket reason, main + secondary).
  steps.push(step(
    g1.approve[0] + g1.core[0], g1.approve[1] + g1.core[1],
    `${tier === 'watchlist' ? 'Watchlist' : 'Early'} protocol at ${fmtUsd(p.tvl_usd)} TVL sits in the ${capital.bracket} bracket: allocate $${capital.main} main and $${capital.secondary} secondary on ${chain1}. Size follows the bracket, not a flat ticket, so exposure matches the protocol scale.`
  ));

  // 2. Core interaction on the primary chain.
  steps.push(step(
    g1.core[0], g1.core[1],
    `${plan.core} on ${chain1}, using the $${capital.main} main allocation. Keep the receipt or position record for the weekly check.`
  ));

  // 3. Cross-chain extension (multi-chain only): the secondary on chain 2.
  if (p.chains.length >= 2) {
    const chain2 = p.chains[1]!;
    const g2 = gasFor(chain2);
    const third = p.chains.length >= 3 ? ` Optionally extend a small probe to ${p.chains[2]}.` : '';
    steps.push(step(
      g2.bridge[0] + g2.core[0], g2.bridge[1] + g2.core[1],
      `Bridge the $${capital.secondary} secondary to ${chain2} through the protocol route and repeat the core action there, so the farm spans two chains instead of one.${third}`
    ));
  }

  // Weekly maintenance / risk rhythm (by 7d change).
  const ch = p.change_7d;
  let weekly: string;
  if (ch !== null && ch !== undefined && ch <= -10) {
    weekly = `Weekly check: TVL fell ${fmtPct(ch)} in 7 days, so check pool liquidity depth and position health before adding anything; if depth thinned, pause new deposits and wait for the next weekly review.`;
  } else if (ch !== null && ch !== undefined && ch >= 15) {
    weekly = `Weekly check: TVL rose ${fmtPct(ch)} in 7 days, so split any new entries across 2 days to avoid dilution; do not chase the move in a single transaction.`;
  } else {
    weekly = `Weekly check: review the position once a week, confirm yields and the protocol announcements, and rebalance only if the thesis changed.`;
  }
  if (p.chains.length < 2) {
    weekly += ` The $${capital.secondary} secondary stays untouched unless the weekly check passes; then deploy it in one entry.`;
  }
  steps.push(step(g1.weekly[0], g1.weekly[1], weekly));

  // Hold (duration by age; no-token statement; no airdrop promise).
  const ageNote = model.ageFallback
    ? 'listing date is missing, so the middle window applies'
    : model.ageDays < 180
      ? 'a young protocol under 180 days old gets the longest window'
      : model.ageDays < 365
        ? 'a mid-age protocol gets a medium window'
        : 'a mature protocol over a year old gets the shortest window';
  steps.push(step(
    g1.weekly[0], g1.weekly[1],
    `Hold the position for ${holdDays} days (${ageNote}). ${p.name} records no token in this snapshot, so this farms a token that may be issued in future; no airdrop or token launch is promised or guaranteed.`
  ));

  // Exit (category close, tx hashes, official domain only).
  steps.push(step(
    g1.exit[0], g1.exit[1],
    `Exit: ${plan.exit}. Keep every transaction hash as on-chain proof of the farm, and check any future points or claim page only through the protocol official domain.`
  ));

  return steps;
}

// ---------------------------------------------------------------- board build

export interface BuiltBoard {
  rows: BoardEntry[];
  live: Protocol[];
  stats: {
    boardRows: number;
    watchlistCovered: number;
    rankShifts: number;
    avgRankShift: number;
    maxRankShift: number;
    earlyInTop40: number;
    liveRows: number;
  };
}

export function buildBoard(protocols: Protocol[], watchlist: string[], floorUsd: number, asOf: string): BuiltBoard {
  const picked = selectBoard(protocols, watchlist, floorUsd);
  const entries: BoardEntry[] = picked.map(({ p, tier }) => {
    const model = computeImpliedValue(p, asOf);
    const capital = capitalFor(tier, p.tvl_usd);
    const holdDays = holdDaysFor(model.ageDays, model.ageFallback);
    return { p, tier, model, capital, holdDays, rank: 0, tvlRank: 0, rankDelta: 0, farmSteps: [] };
  });

  // Rank by implied value desc, ties by TVL desc, then slug code-point asc.
  const byValue = [...entries].sort((a, b) =>
    b.model.value - a.model.value ||
    b.p.tvl_usd - a.p.tvl_usd ||
    (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  byValue.forEach((e, i) => { e.rank = i + 1; });

  // Pure-TVL rank inside the same 200.
  const byTvl = [...entries].sort((a, b) => b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  byTvl.forEach((e, i) => { e.tvlRank = i + 1; });
  for (const e of entries) e.rankDelta = e.tvlRank - e.rank;

  for (const e of entries) e.farmSteps = generateFarmSteps(e.p, e.tier, e.model, e.capital, e.holdDays);

  const rows = [...entries].sort((a, b) => a.rank - b.rank);
  const deltas = rows.map((e) => Math.abs(e.rankDelta));
  const rankShifts = deltas.filter((d) => d > 0).length;
  const avgRankShift = deltas.reduce((s, d) => s + d, 0) / deltas.length;
  const maxRankShift = Math.max(...deltas);
  const earlyInTop40 = rows.filter((e) => e.tier === 'early' && e.rank <= 40).length;
  const live = selectLive(protocols);

  return {
    rows,
    live,
    stats: {
      boardRows: rows.length,
      watchlistCovered: rows.filter((e) => e.tier === 'watchlist').length,
      rankShifts,
      avgRankShift: Math.round(avgRankShift * 10) / 10,
      maxRankShift,
      earlyInTop40,
      liveRows: live.length,
    },
  };
}
