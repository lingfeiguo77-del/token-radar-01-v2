// Token Launch Radar — entrypoint. Reads the sealed snapshot, ranks the board
// with the v3 model, writes board.json + data.js, copies dashboard/ and
// screenshots/ into the output directory, and writes dossier.json.
// Standard library only. No network, no randomness, no clock, never deletes
// the output directory (creates it if missing). Two runs write identical bytes.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import { buildBoard, fmtUsd, fmtPct, fmtMult } from './lib/model.ts';
import type { Protocol } from './lib/model.ts';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MODEL_VERSION = 'v3';

function arg(name: string, argv: string[]): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : null;
}

function readSnapshot(path: string): { as_of: string; floor_usd: number; protocols: Protocol[]; watchlist: string[] } {
  let p = path;
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'snapshot.json');
  const d = JSON.parse(readFileSync(p, 'utf8'));
  if (!Array.isArray(d.protocols) || !Array.isArray(d.watchlist) || typeof d.as_of !== 'string' || typeof d.floor_usd !== 'number') {
    throw new Error('snapshot: unexpected shape (need as_of, floor_usd, protocols, watchlist)');
  }
  return d;
}

function copyTree(srcDir: string, dstDir: string): string[] {
  const names: string[] = [];
  if (!existsSync(srcDir)) return names;
  mkdirSync(dstDir, { recursive: true });
  for (const name of readdirSync(srcDir).sort()) {
    const src = join(srcDir, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(dstDir, name));
    names.push(name);
  }
  return names;
}

function main(): void {
  const argv = process.argv.slice(2);
  const input = arg('--input', argv) ?? '/input/snapshot.json';
  const outDir = resolve(arg('--output', argv) ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  mkdirSync(outDir, { recursive: true });

  const snap = readSnapshot(input);
  const built = buildBoard(snap.protocols, snap.watchlist, snap.floor_usd, snap.as_of);

  const rows = built.rows.map((e) => ({
    slug: e.p.slug,
    name: e.p.name,
    category: e.p.category,
    chains: e.p.chains,
    tvl_usd: e.p.tvl_usd,
    change_7d: e.p.change_7d,
    mcap_usd: e.p.mcap_usd,
    listed_at: e.p.listed_at,
    gecko_id: e.p.gecko_id,
    symbol: e.p.symbol,
    tier: e.tier,
    rank: e.rank,
    tvl_rank: e.tvlRank,
    rank_delta: e.rankDelta,
    implied_value_usd: e.model.value,
    base_anchor_usd: Math.round(e.model.base),
    growth_multiplier: e.model.growth,
    maturity_multiplier: e.model.maturity,
    chain_multiplier: e.model.chain,
    age_days: e.model.ageDays,
    age_fallback: e.model.ageFallback,
    main_capital_usd: e.capital.main,
    secondary_capital_usd: e.capital.secondary,
    hold_days: e.holdDays,
    farm_steps: e.farmSteps,
  }));

  const live = built.live.map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    mcap_tvl: p.tvl_usd > 0 && p.mcap_usd !== null ? p.mcap_usd / p.tvl_usd : null,
  }));

  const board = {
    model_version: MODEL_VERSION,
    as_of: snap.as_of,
    formula: 'implied_value_usd = clamp(round(sqrt(tvl_usd)*5000 * growth * maturity * chain), 1, 1e14)',
    meta: {
      board_rows: built.stats.boardRows,
      watchlist_covered: built.stats.watchlistCovered,
      rank_shifts: built.stats.rankShifts,
      avg_rank_shift: built.stats.avgRankShift,
      max_rank_shift: built.stats.maxRankShift,
      early_in_top40: built.stats.earlyInTop40,
      live_rows: built.stats.liveRows,
    },
    rows,
  };
  writeFileSync(join(outDir, 'board.json'), JSON.stringify(board, null, 2) + '\n', 'utf8');

  const data = { model_version: MODEL_VERSION, as_of: snap.as_of, meta: board.meta, rows, live };
  writeFileSync(join(outDir, 'data.js'), 'window.RADAR_DATA = ' + JSON.stringify(data) + ';\n', 'utf8');

  const dashCopied = copyTree(join(ROOT, 'dashboard'), join(outDir, 'dashboard'));
  const shotsCopied = copyTree(join(ROOT, 'screenshots'), join(outDir, 'screenshots'));

  if (shotsCopied.length > 0) {
    const dossier = buildDossier(outDir, {
      text_max_bytes: 65536,
      screenshots: { max: 4, max_bytes: 524288 },
      dashboard: { max_files: 400, max_bytes: 4194304 },
    });
    writeFileSync(join(outDir, 'dossier.json'), dossier);
    console.log(`dossier.json written (${dossier.length} bytes)`);
  } else {
    console.log('no screenshots/ in repo yet — dossier skipped (render screenshots first, then re-run)');
  }

  const top = rows[0]!;
  console.log(`board: ${rows.length} rows, watchlist ${built.stats.watchlistCovered}/40, rank shifts ${built.stats.rankShifts}/200 (avg ${built.stats.avgRankShift}, max ${built.stats.maxRankShift}), early in top 40: ${built.stats.earlyInTop40}, live: ${live.length}`);
  console.log(`rank 1: ${top.slug} ${fmtUsd(top.implied_value_usd)} (TVL ${fmtUsd(top.tvl_usd)}, 7d ${fmtPct(top.change_7d)}, mult ${fmtMult(top.growth_multiplier * top.maturity_multiplier * top.chain_multiplier)})`);
  console.log(`dashboard files copied: ${dashCopied.join(', ')}; screenshots copied: ${shotsCopied.join(', ') || 'none'}`);
}

main();
