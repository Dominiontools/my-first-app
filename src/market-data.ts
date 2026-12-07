export interface CachedPayload<T> {
  data: T;
  cachedAt: string;
  stale: boolean;
  source: string;
  lastError?: string;
}
interface KrakenTicker {
  c: [string, string];
  h: [string, string];
  l: [string, string];
  o: string;
  v: [string, string];
}
interface KrakenTickerResponse {
  error: string[];
  result: Record<string, KrakenTicker>;
}
type KrakenCandle = [number, string, string, string, string, string, string, number];
interface KrakenOhlcResponse {
  error: string[];
  result: Record<string, KrakenCandle[] | number>;
}
interface CoinbaseTicker {
  price: string;
  volume: string;
  time: string;
}
interface CoinbaseStats {
  open: number;
  high: number;
  low: number;
  volume: number;
}
type CoinbaseCandle = [number, number, number, number, number, number];
interface GeckoToken {
  id: string;
  type: string;
  attributes?: {
    name?: string;
    symbol?: string;
    address?: string;
    image_url?: string;
  };
}
interface GeckoPool {
  id: string;
  type: string;
  attributes: {
    name?: string;
    address?: string;
    fdv_usd?: string | null;
    market_cap_usd?: string | null;
    reserve_in_usd?: string | null;
    pool_created_at?: string;
    base_token_price_usd?: string;
    quote_token_price_usd?: string;
    volume_usd?: Record<string, string>;
    transactions?: Record<string, { buys?: number | string; sells?: number | string }>;
    price_change_percentage?: Record<string, string>;
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}
interface GeckoNewPoolsResponse {
  data?: GeckoPool[];
  included?: GeckoToken[];
}
export interface MajorMarket {
  symbol: string;
  pair: string;
  priceUsd: number;
  change1hPercent: number | null;
  change24hPercent: number;
  high24h: number | null;
  low24h: number | null;
  volume24hUsd: number;
  marketCapUsd: number | null;
  updatedAt: string;
  source: "Kraken / Coinbase public spot APIs";
}
export interface SolanaTokenMarket {
  chain: "solana";
  address: string;
  name: string;
  symbol: string;
  dex: string | null;
  pairAddress: string | null;
  pairUrl: string | null;
  priceUsd: number | null;
  change5mPercent: number | null;
  change1hPercent: number | null;
  change24hPercent: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
  pairCreatedAt: number | null;
  profileUrl: string | null;
  icon: string | null;
}
type CacheBinding = {
  get<T>(key: string, type: "json"): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};
export interface MarketEnv {
  DB?: D1Database;
  CACHE?: CacheBinding;
}
async function cached<T> (
  env: MarketEnv,
  key: string,
  ttlSeconds: number,
  source: string,
  load: () => Promise<T>
): Promise<CachedPayload<T>> {
  const cacheKey = `market:v1:${key}`;
  let cacheRowId: number | null = null;
  let previous: { data: T; cachedAt: string } | null = null;

  // Keep market snapshots in D1 so the one-minute scanner does not exhaust
  // the free KV daily write allowance. KV remains a compatibility fallback.
  if (env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT id, details_json FROM agent_events WHERE agent_id = 'market-cache' AND event_type = 'CACHE_SNAPSHOT' AND symbol = ? ORDER BY id DESC LIMIT 1"
      ).bind(key).first<{ id: number; details_json: string }>();
      if (row) {
        cacheRowId = row.id;
        const parsed = JSON.parse(row.details_json) as { data?: T; cachedAt?: string };
        if (parsed.data !== undefined && typeof parsed.cachedAt === "string") {
          previous = { data: parsed.data, cachedAt: parsed.cachedAt };
        }
      }
    } catch {
      // A cache read failure must not stop live market data from loading.
    }
  }

  // Reuse the old KV snapshot during the one-time migration to D1, or if
  // the D1 cache row is unavailable. KV reads do not consume the write quota.
  if (!previous && env.CACHE) {
    try {
      previous = await env.CACHE.get<{ data: T; cachedAt: string }>(cacheKey, "json");
    } catch {
      // KV is optional; continue with a live source request.
    }
  }

  if (previous && Date.now() - Date.parse(previous.cachedAt) < ttlSeconds * 1000) {
    return { data: previous.data, cachedAt: previous.cachedAt, stale: false, source };
  }

  try {
    const data = await load();
    const cachedAt = new Date().toISOString();
    const payload = JSON.stringify({ data, cachedAt });
    if (env.DB) {
      try {
        if (cacheRowId !== null) {
          await env.DB.prepare(
            "UPDATE agent_events SET details_json = ?, decision = 'CACHED', created_at = CURRENT_TIMESTAMP WHERE id = ?"
          ).bind(payload, cacheRowId).run();
        } else {
          await env.DB.prepare(
            "INSERT INTO agent_events (agent_id, event_type, symbol, decision, details_json) VALUES ('market-cache', 'CACHE_SNAPSHOT', ?, 'CACHED', ?)"
          ).bind(key, payload).run();
        }
      } catch {
        // Cache persistence is best-effort; never mark fresh data stale because
        // a storage write failed or a free-tier quota was reached.
      }
    } else if (env.CACHE) {
      try {
        await env.CACHE.put(cacheKey, payload, {
          expirationTtl: Math.max(ttlSeconds * 4, 600)
        });
      } catch {
        // Live data remains usable when optional cache storage is unavailable.
      }
    }
    return { data, cachedAt, stale: false, source };
  } catch (error) {
    const lastError = error instanceof Error ? error.message : "Unknown market-data fetch error";
    if (previous) {
      return { data: previous.data, cachedAt: previous.cachedAt, stale: true, source, lastError };
    }
    throw error;
  }
}
async function fetchJson<T> (url: string, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "DominionGrok/0.1",
      ...headers
    }
  });
  if (!response.ok) {
    throw new Error(`Market source returned HTTP ${response.status}`);
  }
  return await response.json() as T;
}
function numberOrNull (value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
async function getCoinbaseMajorMarkets(): Promise<MajorMarket[]> {
  const definitions = [
    { symbol: "BTC", product: "BTC-USD" },
    { symbol: "ETH", product: "ETH-USD" },
    { symbol: "SOL", product: "SOL-USD" }
  ];
  const [tickers, stats, btcCandles] = await Promise.all([
    Promise.all(definitions.map((item) =>
      fetchJson<CoinbaseTicker>(`https://api.exchange.coinbase.com/products/${item.product}/ticker`)
    )),
    Promise.all(definitions.map((item) =>
      fetchJson<CoinbaseStats>(`https://api.exchange.coinbase.com/products/${item.product}/stats`)
    )),
    fetchJson<CoinbaseCandle[]>(
      "https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60"
    )
  ]);
  const oneHourAgo = Math.floor(Date.now() / 1000) - 60 * 60;
  const referenceCandle = btcCandles.find((candle) => Number(candle[0]) <= oneHourAgo);
  const btcHourReference = referenceCandle ? Number(referenceCandle[4]) : null;
  return definitions.map((definition, index) => {
    const ticker = tickers[index];
    const day = stats[index];
    const priceUsd = Number(ticker.price);
    const open24h = Number(day.open);
    return {
      symbol: definition.symbol,
      pair: `${definition.symbol}/USD`,
      priceUsd,
      change1hPercent: definition.symbol === "BTC" && btcHourReference && btcHourReference > 0
        ? ((priceUsd - btcHourReference) / btcHourReference) * 100
        : null,
      change24hPercent: open24h > 0 ? ((priceUsd - open24h) / open24h) * 100 : 0,
      high24h: numberOrNull(day.high),
      low24h: numberOrNull(day.low),
      volume24hUsd: Number(day.volume) * priceUsd,
      marketCapUsd: null,
      updatedAt: ticker.time,
      source: "Kraken / Coinbase public spot APIs" as const
    };
  }).filter((market) =>
    Number.isFinite(market.priceUsd) && market.priceUsd > 0 &&
    Number.isFinite(market.change24hPercent)
  );
}
export async function getMajorMarkets (env: MarketEnv): Promise<CachedPayload<MajorMarket[]>> {
  return cached (env, "majors:kraken-coinbase", 60, "Kraken / Coinbase public spot APIs", async () => {
    try {
      const [tickerResponse, ohlcResponse] = await Promise.all([
        fetchJson<KrakenTickerResponse>(
          "https://api.kraken.com/0/public/Ticker?pair=XBTUSD%2CETHUSD%2CSOLUSD"
        ),
        fetchJson<KrakenOhlcResponse>(
          "https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1"
        )
      ]);
      if (tickerResponse.error.length) {
        throw new Error(`Kraken ticker error: ${tickerResponse.error.join(", ")}`);
      }
      if (ohlcResponse.error.length) {
        throw new Error(`Kraken OHLC error: ${ohlcResponse.error.join(", ")}`);
      }
      const btcCandles = Object.values(ohlcResponse.result).find(Array.isArray) as KrakenCandle[] | undefined;
      const oneHourAgo = Math.floor(Date.now() / 1000) - 60 * 60;
      const referenceCandle = btcCandles
        ?.filter((candle) => Number(candle[0]) <= oneHourAgo)
        .at(-1);
      const btcHourReference = referenceCandle ? Number(referenceCandle[4]) : null;
      const definitions = [
        { symbol: "BTC", pair: "XXBTZUSD" },
        { symbol: "ETH", pair: "XETHZUSD" },
        { symbol: "SOL", pair: "SOLUSD" }
      ];
      const markets = definitions.map((definition): MajorMarket | null => {
        const ticker = tickerResponse.result[definition.pair];
        if (!ticker) return null;
        const priceUsd = Number(ticker.c[0]);
        const open24h = Number(ticker.o);
        const volumeBase = Number(ticker.v[1]);
        return {
          symbol: definition.symbol,
          pair: `${definition.symbol}/USD`,
          priceUsd,
          change1hPercent: definition.symbol === "BTC" && btcHourReference && btcHourReference > 0
            ? ((priceUsd - btcHourReference) / btcHourReference) * 100
            : null,
          change24hPercent: open24h > 0 ? ((priceUsd - open24h) / open24h) * 100 : 0,
          high24h: numberOrNull(ticker.h[1]),
          low24h: numberOrNull(ticker.l[1]),
          volume24hUsd: volumeBase * priceUsd,
          marketCapUsd: null,
          updatedAt: new Date().toISOString(),
          source: "Kraken / Coinbase public spot APIs" as const
        };
      }).filter((market): market is MajorMarket =>
        market !== null && Number.isFinite(market.priceUsd) && market.priceUsd > 0
      );
      if (markets.length !== 3) throw new Error("Kraken returned an incomplete major-market set.");
      return markets;
    } catch (krakenError) {
      try {
        const fallback = await getCoinbaseMajorMarkets();
        if (fallback.length !== 3) throw new Error("Coinbase returned an incomplete major-market set.");
        return fallback;
      } catch (coinbaseError) {
        throw new Error(
          `Kraken failed (${krakenError instanceof Error ? krakenError.message : "unknown error"}); Coinbase fallback failed (${coinbaseError instanceof Error ? coinbaseError.message : "unknown error"}).`
        );
      }
    }
  });
}
interface DexScreenerProfile {
  chainId: string;
  tokenAddress: string;
  url?: string;
  icon?: string;
}
interface DexScreenerPair {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address: string; name: string; symbol: string };
  quoteToken?: { address: string; name: string; symbol: string };
  priceUsd?: string | null;
  txns?: Record<string, { buys?: number; sells?: number }>;
  volume?: Record<string, number>;
  priceChange?: Record<string, number>;
  liquidity?: { usd?: number };
  fdv?: number | null;
  marketCap?: number | null;
  pairCreatedAt?: number | null;
  info?: { imageUrl?: string };
}

async function getDexScreenerLatestTokens(): Promise<SolanaTokenMarket[]> {
  const profiles = await fetchJson<DexScreenerProfile[]>(
    "https://api.dexscreener.com/token-profiles/latest/v1"
  );
  const profileByAddress = new Map(
    profiles.filter((profile) => profile.chainId === "solana")
      .map((profile) => [profile.tokenAddress, profile])
  );
  const addresses = Array.from(profileByAddress.keys()).slice(0, 30);
  if (addresses.length === 0) throw new Error("DexScreener returned no Solana token profiles.");
  const pairs = await fetchJson<DexScreenerPair[]>(
    `https://api.dexscreener.com/tokens/v1/solana/${addresses.join(",")}`
  );
  const bestPairs = new Map<string, DexScreenerPair>();
  for (const pair of pairs) {
    if (pair.chainId !== "solana" || !pair.baseToken || !pair.quoteToken) continue;
    const address = addresses.includes(pair.baseToken.address)
      ? pair.baseToken.address
      : addresses.includes(pair.quoteToken.address)
        ? pair.quoteToken.address
        : null;
    if (!address) continue;
    const previous = bestPairs.get(address);
    if (!previous || (pair.liquidity?.usd ?? 0) > (previous.liquidity?.usd ?? 0)) {
      bestPairs.set(address, pair);
    }
  }
  return Array.from(bestPairs.entries()).map(([address, pair]) => {
    const isBase = pair.baseToken?.address === address;
    const token = isBase ? pair.baseToken! : pair.quoteToken!;
    const profile = profileByAddress.get(address);
    const h24 = pair.txns?.h24;
    return {
      chain: "solana" as const,
      address,
      name: token.name,
      symbol: token.symbol,
      dex: pair.dexId ?? null,
      pairAddress: pair.pairAddress ?? null,
      pairUrl: pair.url ?? null,
      priceUsd: numberOrNull(pair.priceUsd),
      change5mPercent: numberOrNull(pair.priceChange?.m5),
      change1hPercent: numberOrNull(pair.priceChange?.h1),
      change24hPercent: numberOrNull(pair.priceChange?.h24),
      volume24hUsd: numberOrNull(pair.volume?.h24),
      liquidityUsd: numberOrNull(pair.liquidity?.usd),
      marketCapUsd: numberOrNull(pair.marketCap),
      fdvUsd: numberOrNull(pair.fdv),
      buys24h: numberOrNull(h24?.buys),
      sells24h: numberOrNull(h24?.sells),
      pairCreatedAt: pair.pairCreatedAt ?? null,
      profileUrl: profile?.url ?? null,
      icon: profile?.icon ?? pair.info?.imageUrl ?? null
    };
  }).sort((a, b) => (b.pairCreatedAt ?? 0) - (a.pairCreatedAt ?? 0));
}

export async function getLatestSolanaTokens (env: MarketEnv): Promise<CachedPayload<SolanaTokenMarket[]>> {
  return cached (env, "solana:geckoterminal-new-pools", 60, "GeckoTerminal / DexScreener public DEX APIs", async () => {
    try {
    const accept = { accept: "application/json;version=20230203" };
    const [newPoolsResult, topPoolsResult, trendingPoolsResult] = await Promise.allSettled([
      fetchJson<GeckoNewPoolsResponse>(
        "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,quote_token,dex&page=1",
        accept
      ),
      fetchJson<GeckoNewPoolsResponse>(
        "https://api.geckoterminal.com/api/v2/networks/solana/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc&page=1",
        accept
      ),
      fetchJson<GeckoNewPoolsResponse>(
        "https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?include=base_token,quote_token,dex&duration=5m&page=1",
        accept
      )
    ]);
    const feeds = [newPoolsResult, topPoolsResult, trendingPoolsResult]
      .filter((result): result is PromiseFulfilledResult<GeckoNewPoolsResponse> =>
        result.status === "fulfilled"
      )
      .map((result) => result.value);
    if (feeds.length === 0) {
      const failures = [newPoolsResult, topPoolsResult, trendingPoolsResult]
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => result.reason instanceof Error ? result.reason.message : "unknown feed error");
      throw new Error(`All GeckoTerminal Solana feeds failed: ${failures.join("; ")}`);
    }
    const pools = feeds.flatMap((feed) => feed.data ?? []);
    const included = new Map(feeds.flatMap((feed) => feed.included ?? []).map((item) => [item.id, item]));
    const stableSymbols = new Set(["SOL", "WSOL", "USDC", "USDT", "USDS", "USD"]);
    const tokensByAddress = new Map<string, SolanaTokenMarket>();
    for (const pool of pools) {
      const attributes = pool.attributes;
      const baseId = pool.relationships?.base_token?.data?.id;
      const quoteId = pool.relationships?.quote_token?.data?.id;
      const base = baseId ? included.get(baseId) : undefined;
      const quote = quoteId ? included.get(quoteId) : undefined;
      const baseAttrs = base?.attributes;
      const quoteAttrs = quote?.attributes;
      if (!baseAttrs?.address || !baseAttrs.symbol || !quoteAttrs?.address || !quoteAttrs.symbol) {
        continue;
      }
      const baseIsQuoteAsset = stableSymbols.has(baseAttrs.symbol.toUpperCase());
      const quoteIsQuoteAsset = stableSymbols.has(quoteAttrs.symbol.toUpperCase());
      if (baseIsQuoteAsset && quoteIsQuoteAsset) continue;
      const token = baseIsQuoteAsset ? quoteAttrs : baseAttrs;
      const isBaseToken = !baseIsQuoteAsset;
      const address = token.address ?? "";
      if (!address || !token.symbol || stableSymbols.has(token.symbol.toUpperCase())) continue;
      const createdAt = attributes.pool_created_at ? Date.parse(attributes.pool_created_at) : null;
      const previous = tokensByAddress.get(address);
      const poolLiquidity = numberOrNull(attributes.reserve_in_usd) ?? 0;
      const poolVolume = numberOrNull(attributes.volume_usd?.h24) ?? 0;
      if (previous) {
        const previousLiquidity = previous.liquidityUsd ?? 0;
        const previousVolume = previous.volume24hUsd ?? 0;
        if (previousLiquidity > poolLiquidity ||
          (previousLiquidity === poolLiquidity && previousVolume >= poolVolume)) continue;
      }
      const dexId = pool.relationships?.dex?.data?.id;
      const dexName = dexId ? included.get(dexId)?.attributes?.name ?? dexId : null;
      const priceChange = attributes.price_change_percentage ?? {};
      const volume = attributes.volume_usd ?? {};
      const txns = attributes.transactions?.h24;
      const tokenPrice = numberOrNull(
        isBaseToken ? attributes.base_token_price_usd : attributes.quote_token_price_usd
      );
      const sign = isBaseToken ? 1 : -1;
      tokensByAddress.set(address, {
        chain: "solana",
        address,
        name: token.name ?? "Unknown token",
        symbol: token.symbol,
        dex: dexName,
        pairAddress: attributes.address ?? null,
        pairUrl:
          attributes.address
            ? `https://www.geckoterminal.com/solana/pools/${attributes.address}`
            : null,
        priceUsd: tokenPrice,
        change5mPercent: numberOrNull(priceChange.m5) === null ? null : sign * Number(priceChange.m5),
        change1hPercent: numberOrNull(priceChange.h1) === null ? null : sign * Number(priceChange.h1),
        change24hPercent: numberOrNull(priceChange.h24) === null ? null : sign * Number(priceChange.h24),
        volume24hUsd: numberOrNull(volume.h24),
        liquidityUsd: numberOrNull(attributes.reserve_in_usd),
        marketCapUsd: numberOrNull(attributes.market_cap_usd),
        fdvUsd: numberOrNull(attributes.fdv_usd),
        buys24h: numberOrNull(txns?.buys),
        sells24h: numberOrNull(txns?.sells),
        pairCreatedAt: createdAt,
        profileUrl: null,
        icon: token.image_url ?? null
      });
    }
    const geckoTokens = Array.from(tokensByAddress.values()).sort((a, b) =>
      (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0) ||
      (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0)
    );

    // Enrich GeckoTerminal's new-pool feed with DexScreener pair data.
    // GeckoTerminal can omit liquidity or short-interval momentum on new pools;
    // missing values must remain missing if the secondary feed also lacks them.
    try {
      const addresses = geckoTokens.map((token) => token.address).slice(0, 30);
      const dexPairs = await fetchJson<DexScreenerPair[]>(
        `https://api.dexscreener.com/tokens/v1/solana/${addresses.join(",")}`
      );
      const bestPairs = new Map<string, DexScreenerPair>();
      for (const pair of dexPairs) {
        const address = pair.chainId === "solana" ? pair.baseToken?.address : undefined;
        if (!address || !tokensByAddress.has(address)) continue;
        const previous = bestPairs.get(address);
        if (!previous || (pair.liquidity?.usd ?? 0) > (previous.liquidity?.usd ?? 0)) {
          bestPairs.set(address, pair);
        }
      }
      for (const token of geckoTokens) {
        const pair = bestPairs.get(token.address);
        if (!pair) continue;
        if (numberOrNull(pair.priceUsd) !== null) token.priceUsd = numberOrNull(pair.priceUsd);
        if (numberOrNull(pair.priceChange?.m5) !== null) token.change5mPercent = numberOrNull(pair.priceChange?.m5);
        if (numberOrNull(pair.priceChange?.h1) !== null) token.change1hPercent = numberOrNull(pair.priceChange?.h1);
        if (numberOrNull(pair.priceChange?.h24) !== null) token.change24hPercent = numberOrNull(pair.priceChange?.h24);
        if (numberOrNull(pair.volume?.h24) !== null) token.volume24hUsd = numberOrNull(pair.volume?.h24);
        if (numberOrNull(pair.liquidity?.usd) !== null) token.liquidityUsd = numberOrNull(pair.liquidity?.usd);
        if (numberOrNull(pair.marketCap) !== null) token.marketCapUsd = numberOrNull(pair.marketCap);
        if (numberOrNull(pair.fdv) !== null) token.fdvUsd = numberOrNull(pair.fdv);
        if (numberOrNull(pair.txns?.h24?.buys) !== null) token.buys24h = numberOrNull(pair.txns?.h24?.buys);
        if (numberOrNull(pair.txns?.h24?.sells) !== null) token.sells24h = numberOrNull(pair.txns?.h24?.sells);
        token.dex = pair.dexId ?? token.dex;
        token.pairAddress = pair.pairAddress ?? token.pairAddress;
        token.pairUrl = pair.url ?? token.pairUrl;
        token.pairCreatedAt = pair.pairCreatedAt ?? token.pairCreatedAt;
      }
    } catch {
      // Keep the GeckoTerminal snapshot; unavailable enrichment is not a pass.
    }

    return geckoTokens.sort((a, b) =>
      (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0) ||
      (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0)
    );
    } catch (geckoError) {
      try {
        return await getDexScreenerLatestTokens();
      } catch (dexError) {
        throw new Error(`GeckoTerminal failed (${geckoError instanceof Error ? geckoError.message : "unknown error"}); DexScreener fallback failed (${dexError instanceof Error ? dexError.message : "unknown error"}).`);
      }
    }
  });
}
interface RugCheckReport {
  token?: {
    mintAuthority?: string | null;
    freezeAuthority?: string | null;
  };
  tokenMeta?: { mutable?: boolean };
  score_normalised?: number;
  score_normalized?: number;
  score?: number;
  riskLevel?: string;
  topHolders?: Array<{ pct?: number | string }>;
  totalHolders?: number;
  totalMarketLiquidity?: number;
  rugged?: boolean;
  risks?: Array<{ name?: string; level?: string; description?: string }>;
}
export interface SolanaTokenSafety {
  address: string;
  source: "RugCheck public token report";
  checkedAt: string;
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  metadataMutable: boolean | null;
  top10HolderPercent: number | null;
  riskScoreNormalized: number | null;
  riskLevel: string | null;
  totalHolders: number | null;
  liquidityUsd: number | null;
  rugged: boolean | null;
  risks: Array<{ name: string; level: string; description: string }>;
}
export async function getSolanaTokenSafety (
  env: MarketEnv,
  address: string
): Promise<CachedPayload<SolanaTokenSafety>> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    throw new Error("Invalid Solana token mint address.");
  }
  return cached (
    env,
    `solana:rugcheck:${address}`,
    300,
    "RugCheck public token report",
    async () => {
      const report = await fetchJson<RugCheckReport> (
        `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report`
      );
      const holders = report.topHolders ?? [];
      const top10HolderPercent = holders.length
        ? holders.slice(0, 10).reduce((sum, holder) => sum + (Number(holder.pct) || 0), 0)
        : null;
      return {
        address,
        source: "RugCheck public token report",
        checkedAt: new Date().toISOString(),
        mintAuthorityRevoked: report.token?.mintAuthority === undefined
          ? null : report.token.mintAuthority === null,
        freezeAuthorityRevoked: report.token?.freezeAuthority === undefined
          ? null : report.token.freezeAuthority === null,
        metadataMutable: typeof report.tokenMeta?.mutable === "boolean"
          ? report.tokenMeta.mutable
          : null,
        top10HolderPercent,
        riskScoreNormalized: numberOrNull(report.score_normalised ?? report.score_normalized),
        riskLevel: report.riskLevel ?? null,
        totalHolders: numberOrNull(report.totalHolders),
        liquidityUsd: numberOrNull(report.totalMarketLiquidity),
        rugged: typeof report.rugged === "boolean" ? report.rugged : null,
        risks: (report.risks ?? []).map((risk) => ({
          name: risk.name ?? "Unnamed risk",
          level: risk.level ?? "unknown",
          description: risk.description ?? ""
        }))
      };
    }
  );
}
interface GeckoSimplePriceResponse {
  data?: {
    attributes?: {
      token_prices?: Record<string, string>;
    };
  };
}
export async function getSolanaTokenPrices (
  env: MarketEnv,
  addresses: string[]
): Promise<CachedPayload<Record<string, number>>> {
  const unique = Array.from(new Set(addresses)).filter((address) =>
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
  ).slice(0, 30).sort();
  if (unique.length === 0) {
    return {
      data: {},
      cachedAt: new Date().toISOString(),
      stale: false,
      source: "GeckoTerminal public DEX API"
    };
  }
  return cached (
    env,
    `solana:prices:${unique.join(",")}`,
    60,
    "GeckoTerminal / DexScreener public DEX APIs",
    async () => {
      try {
        const response = await fetchJson<GeckoSimplePriceResponse> (
          `https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${unique.join(",")}`,
          { accept: "application/json;version=20230203" }
        );
        const prices = response.data?.attributes?.token_prices ?? {};
        return Object.fromEntries(
          Object.entries(prices)
            .map(([address, value]): [string, number] => [address, Number(value)])
            .filter((entry) => Number.isFinite(entry[1]) && entry[1] > 0)
        );
      } catch {
        const pairs = await fetchJson<DexScreenerPair[]>(
          `https://api.dexscreener.com/tokens/v1/solana/${unique.join(",")}`
        );
        const result: Record<string, number> = {};
        const bestLiquidity: Record<string, number> = {};
        for (const pair of pairs) {
          const address = pair.baseToken?.address;
          const price = numberOrNull(pair.priceUsd);
          if (!address || !unique.includes(address) || price === null || price <= 0) continue;
          const liquidity = pair.liquidity?.usd ?? 0;
          if (liquidity > (bestLiquidity[address] ?? -1)) {
            bestLiquidity[address] = liquidity;
            result[address] = price;
          }
        }
        return result;
      }
    }
  );
}
export function getMarketDataStatus (
  major: CachedPayload<MajorMarket[]>,
  solana: CachedPayload<SolanaTokenMarket[]>
) {
  return {
    ok: !major.stale && !solana.stale,
    staleSources: [
 ...(major.stale ? [major.source] : []),
 ...(solana.stale ? [solana.source] : [])
    ],
    updatedAt: {
      majors: major.cachedAt,
      solana: solana.cachedAt
    }
  };
}
