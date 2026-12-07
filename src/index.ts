import { AGENTS, STRATEGY_DEFAULTS } from "./agents";
import { evaluateAgents } from "./agent-engine";
import {
  closePaperTrade,
  createPaperBuy,
  readPaperTrades,
  readPortfolio,
  stopLossTriggered
} from "./paper-engine";
import { RISK_RULES, validatePaperEntry, type EntryRiskInput } from "./risk-engine";
import { evaluateSolanaCandidateDiagnostics, evaluateSolanaCandidates } from "./strategy";
import { countEnabledWallets, scanWalletWatchlist, type WalletWatchResult } from "./wallet-watch";
import {
  getLatestSolanaTokens,
  getMajorMarkets,
  getMarketDataStatus,
  getSolanaTokenPrices,
  getSolanaTokenSafety
} from "./market-data";

interface Env {
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
  DB?: D1Database;
  CACHE?: KVNamespace;
  ASSETS?: Fetcher;
  SOLANA_RPC_URL?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    }
  });

async function getLastWalletScan(db: D1Database): Promise<WalletWatchResult | null> {
  const row = await db.prepare(
    "SELECT details_json FROM agent_events WHERE agent_id = 'scanner' AND event_type = 'SCHEDULED_SCAN' ORDER BY id DESC LIMIT 1"
  ).first<{ details_json: string | null }>();
  if (!row?.details_json) return null;
  try {
    const snapshot = JSON.parse(row.details_json) as { walletWatch?: WalletWatchResult };
    return snapshot.walletWatch ?? null;
  } catch {
    return null;
  }
}

function selectRotatingTokens<
  T extends {
    priceUsd: number | null;
    liquidityUsd: number | null;
    marketCapUsd: number | null;
    volume24hUsd: number | null;
  }
>(tokens: T[], limit: number): T[] {
  // Never spend RugCheck calls on pools that already fail the configured
  // minimum liquidity or lack the price/market-cap evidence required to size.
  // Rank the qualifying universe by executable-market quality, then rotate
  // through it so the same three newest pools are not repeatedly inspected.
  const eligible = tokens
    .filter((token) =>
      token.priceUsd !== null && Number.isFinite(token.priceUsd) && token.priceUsd > 0 &&
      token.marketCapUsd !== null && Number.isFinite(token.marketCapUsd) && token.marketCapUsd > 0 &&
      token.liquidityUsd !== null && Number.isFinite(token.liquidityUsd) &&
      token.liquidityUsd >= RISK_RULES.minimumLiquidityUsd
    )
    .sort((a, b) =>
      (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0) ||
      (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0)
    );
  if (eligible.length <= limit) return eligible.slice(0, limit);
  const start = (Math.floor(Date.now() / 60_000) * limit) % eligible.length;
  return Array.from(
    { length: Math.min(limit, eligible.length) },
    (_, index) => eligible[(start + index) % eligible.length]
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type"
        }
      });
    }

    if (request.method === "GET" && url.pathname === "/") {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return json({
        name: "Dominion Grok",
        status: "dashboard_asset_binding_missing",
        mode: "paper_trading_only",
        message: "The backend is online, but the dashboard asset binding is not configured."
      });
    }

    if (request.method === "GET" && url.pathname === "/api/health") {
      return json({
        ok: true,
        project: "dominion-grok",
        paperTradingOnly: true,
        aiBindingConfigured: Boolean(env.AI),
        databaseConfigured: Boolean(env.DB),
        cacheConfigured: Boolean(env.CACHE),
        walletRpcConfigured: Boolean(env.SOLANA_RPC_URL),
        timestamp: new Date().toISOString()
      });
    }

    if (request.method === "GET" && url.pathname === "/api/agents") {
      return json({ agents: AGENTS, count: AGENTS.length });
    }
    if (request.method === "GET" && url.pathname === "/api/agents/events") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? "60") || 60));
        const result = await env.DB.prepare(
          "SELECT id, agent_id, event_type, symbol, decision, details_json, created_at FROM agent_events WHERE id > 0 AND agent_id != 'market-cache' ORDER BY id DESC LIMIT ?"
        ).bind(limit).all();
        return json({ count: result.results?.length ?? 0, events: result.results ?? [] });
      } catch (error) {
        return json({
          error: "Agent activity could not be loaded.",
          detail: error instanceof Error ? error.message : "Unknown database error"
        }, 500);
      }
    }
    if (request.method === "GET" && url.pathname === "/api/wallets/watchlist") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const result = await env.DB.prepare(
          "SELECT wallet_address, label, minimum_buy_usd, enabled, last_signature, last_checked_at, created_at FROM wallet_watchlist ORDER BY created_at DESC LIMIT 100"
        ).all();
        return json({ count: result.results?.length ?? 0, wallets: result.results ?? [] });
      } catch (error) {
        return json({
          error: "Wallet watchlist could not be loaded.",
          detail: error instanceof Error ? error.message : "Unknown database error"
        }, 500);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/wallets/events") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const result = await env.DB.prepare(
          "SELECT id, symbol, decision, details_json, created_at FROM agent_events WHERE agent_id = 'copy-watch' AND event_type = 'WALLET_BUY_OBSERVED' ORDER BY id DESC LIMIT 50"
        ).all();
        return json({ count: result.results?.length ?? 0, events: result.results ?? [] });
      } catch (error) {
        return json({
          error: "Wallet activity events could not be loaded.",
          detail: error instanceof Error ? error.message : "Unknown database error"
        }, 500);
      }
    }
    if (request.method === "GET" && url.pathname === "/api/wallets/status") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const [walletCount, snapshot] = await Promise.all([
          countEnabledWallets(env.DB),
          getLastWalletScan(env.DB)
        ]);
        return json({
          walletCount,
          rpcConfigured: Boolean(env.SOLANA_RPC_URL),
          feedHealthy: Boolean(
            walletCount > 0 &&
            snapshot &&
            Date.now() - Date.parse(snapshot.scannedAt) < 5 * 60 * 1000 &&
            snapshot.errors.length === 0 &&
            (snapshot.warnings?.length ?? 0) === 0
          ),
          lastScan: snapshot ?? null
        });
      } catch (error) {
        return json({
          error: "Wallet monitor status could not be loaded.",
          detail: error instanceof Error ? error.message : "Unknown status error"
        }, 500);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/agents/status") {
      try {
        const [majorResult, solanaResult] = await Promise.allSettled([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        const major = majorResult.status === "fulfilled" ? majorResult.value : null;
        const solana = solanaResult.status === "fulfilled" ? solanaResult.value : null;
        const safetyTokens = selectRotatingTokens(solana?.data ?? [], 3);
        const safetyResults = await Promise.allSettled(
          safetyTokens.map((token) => getSolanaTokenSafety(env, token.address))
        );
        const safetyEvidence = safetyResults
          .filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof getSolanaTokenSafety>>> =>
            result.status === "fulfilled"
          )
          .map((result) => ({ report: result.value.data, stale: result.value.stale }));
        // Agent readiness must only count fresh RugCheck evidence.
        const safetyChecks = safetyEvidence
          .filter((item) => !item.stale)
          .map((item) => item.report);
        const marketStatus = {
          ok: Boolean(major && solana && !major.stale && !solana.stale),
          staleSources: [
            ...(major?.stale ? [major.source] : []),
            ...(solana?.stale ? [solana.source] : [])
          ],
          errors: {
            majors: majorResult.status === "rejected" ? String(majorResult.reason) : null,
            solana: solanaResult.status === "rejected" ? String(solanaResult.reason) : null
          }
        };
        const btcHourlyChangePercent = major?.data.find((market) => market.symbol === "BTC")?.change1hPercent ?? null;
        const walletWatchlistCount = env.DB ? await countEnabledWallets(env.DB) : 0;
        const walletScanSnapshot = env.DB
          ? await getLastWalletScan(env.DB)
          : null;
        const walletWatchFeedHealthy = Boolean(
          walletWatchlistCount > 0 &&
          walletScanSnapshot &&
          Date.now() - Date.parse(walletScanSnapshot.scannedAt) < 5 * 60 * 1000 &&
          walletScanSnapshot.errors.length === 0 &&
          (walletScanSnapshot.warnings?.length ?? 0) === 0
        );
        const candidateDiagnostics = evaluateSolanaCandidateDiagnostics(
          safetyTokens,
          safetyEvidence,
          btcHourlyChangePercent,
          marketStatus.ok
        );
        const approvedCandidates = candidateDiagnostics.filter((candidate) =>
          candidate.validation.approved && candidate.safety !== null && candidate.positionPercent !== null
        );
        let openPaperPositions = 0;
        if (env.DB) {
          const row = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'OPEN'"
          ).first<{ count: number }>();
          openPaperPositions = row?.count ?? 0;
        }
        return json({
          ...evaluateAgents({
            majors: major?.data ?? [],
            solana: solana?.data ?? [],
            marketDataStale: !marketStatus.ok,
            databaseConfigured: Boolean(env.DB),
            walletWatchlistCount,
            walletWatchFeedHealthy,
            openPaperPositions,
            safetyChecks,
            approvedCandidatesCount: approvedCandidates.length
          }),
          marketStatus,
          safetyChecks,
          approvedCandidates: approvedCandidates.map((candidate) => ({
            symbol: candidate.token.symbol,
            address: candidate.token.address,
            priceUsd: candidate.token.priceUsd,
            liquidityUsd: candidate.token.liquidityUsd ?? candidate.safety?.liquidityUsd ?? null,
            riskScoreNormalized: candidate.safety?.riskScoreNormalized ?? null,
            top10HolderPercent: candidate.safety?.top10HolderPercent ?? null,
            positionPercent: candidate.positionPercent
          })),
          candidateDiagnostics: candidateDiagnostics.slice(0, 20).map((candidate) => ({
            symbol: candidate.token.symbol,
            address: candidate.token.address,
            approved: candidate.validation.approved,
            reasons: candidate.validation.reasons,
            missingEvidence: candidate.validation.missingEvidence,
            safetyReportStale: candidate.safetyReportStale,
            liquidityUsd: candidate.token.liquidityUsd ?? candidate.safety?.liquidityUsd ?? null,
            top10HolderPercent: candidate.safety?.top10HolderPercent ?? null,
            rugCheckScoreNormalized: candidate.safety?.riskScoreNormalized ?? null
          }))
        });
      } catch (error) {
        return json({
          error: "Agent status could not be evaluated because market data is unavailable.",
          detail: error instanceof Error ? error.message : "Unknown agent status error"
        }, 502);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/risk/rules") {
      return json({
        rules: RISK_RULES,
        entryGate: "VALIDATOR_GATED",
        simulationCosts: { feePercentPerSide: 0.10, slippagePercentPerSide: 0.20 },
        note: "Paper-only defaults: $10,000 minimum liquidity, maximum 25% top-10 holder concentration, maximum RugCheck normalized score 40, 20% stop-loss trigger, 5%/8% sizing halved when BTC drops 2.5% or more in one hour, and each simulated order capped at 3% of token market cap. The 40% tier is disabled. New entries are also blocked above 50% one-hour momentum or 15% five-minute momentum to reduce chasing sharp spikes. The stop-loss is checked on the one-minute scan; gaps can produce worse fills. Missing or stale evidence blocks entries."
      });
    }

    if (request.method === "POST" && url.pathname === "/api/risk/validate") {
      let body: EntryRiskInput;
      try {
        body = await request.json() as EntryRiskInput;
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }
      return json(validatePaperEntry(body));
    }

    if (request.method === "GET" && url.pathname === "/api/paper/portfolio") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const portfolio = await readPortfolio(env.DB);
        const open = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'OPEN'"
        ).first<{ count: number }>();
        const closed = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'CLOSED'"
        ).first<{ count: number }>();
        return json({
          mode: "paper_only",
          portfolio,
          openTrades: open?.count ?? 0,
          closedTrades: closed?.count ?? 0
        });
      } catch (error) {
        return json({
          error: "Paper portfolio could not be loaded.",
          detail: error instanceof Error ? error.message : "Unknown database error"
        }, 500);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/paper/trades") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const requestedLimit = Number(url.searchParams.get("limit") ?? "100");
        const trades = await readPaperTrades(env.DB, Number.isFinite(requestedLimit) ? requestedLimit : 100);
        return json({ mode: "paper_only", count: trades.length, trades });
      } catch (error) {
        return json({
          error: "Paper trade history could not be loaded.",
          detail: error instanceof Error ? error.message : "Unknown database error"
        }, 500);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/reports") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const [portfolio, trades, open] = await Promise.all([
          readPortfolio(env.DB),
          readPaperTrades(env.DB, 250),
          env.DB.prepare("SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'OPEN'").first<{ count: number }>()
        ]);
        const closed = trades.filter((trade) =>
          trade.status === "CLOSED" && trade.side === "BUY" && trade.exit_price !== null
        );
        const realized = closed.map((trade) => ({
          id: trade.id,
          symbol: trade.symbol,
          realizedPnlUsd: trade.quantity * ((trade.exit_price as number) - trade.entry_price) - trade.fees_usd
        }));
        const totalRealizedPnlUsd = realized.reduce((sum, trade) => sum + trade.realizedPnlUsd, 0);
        const wins = realized.filter((trade) => trade.realizedPnlUsd > 0).length;
        const losses = realized.filter((trade) => trade.realizedPnlUsd < 0).length;
        const reconciliationAvailable = (open?.count ?? 0) === 0 && trades.length < 250;
        const expectedCashBalance = portfolio.starting_balance + totalRealizedPnlUsd;
        return json({
          mode: "paper_only",
          generatedAt: new Date().toISOString(),
          portfolio,
          closedTradeCount: closed.length,
          openTradeCount: open?.count ?? 0,
          wins,
          losses,
          totalRealizedPnlUsd,
          totalFeesUsd: closed.reduce((sum, trade) => sum + trade.fees_usd, 0),
          totalSlippageUsd: closed.reduce((sum, trade) => sum + trade.slippage_usd, 0),
          reconciliation: {
            available: reconciliationAvailable,
            expectedCashBalance: reconciliationAvailable ? expectedCashBalance : null,
            actualCashBalance: reconciliationAvailable ? portfolio.cash_balance : null,
            differenceUsd: reconciliationAvailable ? portfolio.cash_balance - expectedCashBalance : null,
            note: "Slippage is already reflected in simulated entry and exit fill prices; it is reported separately and is not deducted a second time."
          },
          trades: realized
        });
      } catch (error) {
        return json({
          error: "Paper trading report could not be generated.",
          detail: error instanceof Error ? error.message : "Unknown reporting error"
        }, 500);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/strategy") {
      return json({
        defaults: STRATEGY_DEFAULTS,
        note: "Paper testing uses 5% standard and 8% strong-momentum sizing, halved when BTC falls 2.5% or more in one hour. Each order is additionally capped at 3% of the token market cap. The 40% tier is disabled. The paper scanner rejects tokens above 50% one-hour momentum or 15% five-minute momentum to reduce chasing sharp spikes. The 20% stop-loss is a trigger, not a guaranteed maximum loss; one-minute scans and price gaps can cause worse fills."
      });
    }

    if (request.method === "GET" && url.pathname === "/api/markets/majors") {
      try {
        const result = await getMajorMarkets(env);
        return json({
          source: result.source,
          updatedAt: result.cachedAt,
          stale: result.stale,
          lastError: result.lastError ?? null,
          markets: result.data
        });
      } catch (error) {
        return json({
          error: "Major-market data is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/markets/solana/latest") {
      try {
        const result = await getLatestSolanaTokens(env);
        return json({
          source: result.source,
          updatedAt: result.cachedAt,
          stale: result.stale,
          lastError: result.lastError ?? null,
          count: result.data.length,
          markets: result.data
        });
      } catch (error) {
        return json({
          error: "Solana token discovery is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }


    if (request.method === "GET" && url.pathname === "/api/markets/solana/safety") {
      const address = url.searchParams.get("address") ?? "";
      try {
        const result = await getSolanaTokenSafety(env, address);
        return json({
          source: result.source,
          checkedAt: result.cachedAt,
          stale: result.stale,
          safety: result.data
        });
      } catch (error) {
        return json({
          error: "Solana token safety report is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown safety report error"
        }, 502);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/markets/overview") {
      try {
        const [majorResult, solanaResult] = await Promise.allSettled([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        const major = majorResult.status === "fulfilled" ? majorResult.value : null;
        const solana = solanaResult.status === "fulfilled" ? solanaResult.value : null;
        const errors = {
          majors: majorResult.status === "rejected" ? String(majorResult.reason) : major?.lastError ?? null,
          solana: solanaResult.status === "rejected" ? String(solanaResult.reason) : solana?.lastError ?? null
        };
        return json({
          status: {
            ok: Boolean(major && solana && !major.stale && !solana.stale),
            staleSources: [
              ...(major?.stale ? [major.source] : []),
              ...(solana?.stale ? [solana.source] : [])
            ],
            errors
          },
          majors: major?.data ?? [],
          solana: {
            count: solana?.data.length ?? 0,
            markets: solana?.data ?? []
          },
          tradingMode: "paper_only"
        });
      } catch (error) {
        return json({
          error: "Market overview is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }

    if (request.method === "POST" && url.pathname === "/api/ai/analyze") {
      if (!env.AI) return json({ error: "Workers AI binding is not configured." }, 503);
      const contentLength = Number(request.headers.get("content-length") ?? "0");
      if (contentLength > 6000) return json({ error: "Analysis request is too large." }, 413);
      if (env.CACHE) {
        const clientIp = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const rateKey = `ai-rate:v1:${clientIp}`;
        const used = await env.CACHE.get<number>(rateKey, "json") ?? 0;
        if (used >= 5) return json({ error: "AI analysis rate limit reached. Try again later." }, 429);
        await env.CACHE.put(rateKey, JSON.stringify(used + 1), { expirationTtl: 3600 });
      }
      let body: Record<string, unknown>;
      try {
        body = await request.json() as Record<string, unknown>;
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }
      const snapshot = JSON.stringify(body).slice(0, 5000);
      try {
        const output = await env.AI.run("@cf/zai-org/glm-4.7-flash", {
          messages: [
            {
              role: "system",
              content: "You are Dominion Grok's advisory market analyst. Analyse only the supplied market snapshot. State uncertainty and missing evidence. Never invent prices, wallet activity, holder data, contract safety or performance. Never instruct or claim that a trade has been executed. The deterministic risk validator, not you, controls paper-entry approval. Return a concise summary with risks and missing checks."
            },
            {
              role: "user",
              content: snapshot
            }
          ],
          max_tokens: 350
        }) as { response?: string };
        return json({
          model: "@cf/zai-org/glm-4.7-flash",
          advisoryOnly: true,
          tradingAuthority: "none",
          analysis: output.response ?? output
        });
      } catch (error) {
        return json({
          error: "Workers AI analysis failed or its free daily allowance may be exhausted.",
          detail: error instanceof Error ? error.message : "Unknown AI error",
          tradingAuthority: "none"
        }, 503);
      }
    }

    if (env.ASSETS && request.method === "GET" && !url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    return json({ error: "Not found" }, 404);
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil((async () => {
      let acquiredLock = false;
      try {
        // Use one reserved D1 event row as a scan lease instead of per-minute
        // KV writes. The conditional UPSERT is atomic and the row is reused.
        if (env.DB) {
          const lock = await env.DB.prepare(
            "INSERT INTO agent_events (id, agent_id, event_type, decision, details_json, created_at) VALUES (-1, 'scanner', 'SCAN_LOCK', 'ACQUIRED', ?, CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET decision = 'ACQUIRED', details_json = excluded.details_json, created_at = CURRENT_TIMESTAMP WHERE agent_events.created_at < datetime('now', '-55 seconds')"
          ).bind(JSON.stringify({ startedAt: Date.now() })).run();
          if ((lock.meta.changes ?? 0) === 0) return;
          acquiredLock = true;
        }

        const [major, solana] = await Promise.all([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        const marketStatus = getMarketDataStatus(major, solana);
        let walletWatchResult: WalletWatchResult = {
          walletsChecked: 0,
          transactionsChecked: 0,
          eventsFlagged: 0,
          errors: [],
          warnings: [],
          scannedAt: new Date().toISOString()
        };
        if (env.DB) {
          try {
            const solPriceUsd = major.data.find((market) => market.symbol === "SOL")?.priceUsd ?? null;
            walletWatchResult = await scanWalletWatchlist(env.DB, solPriceUsd, env.SOLANA_RPC_URL);
          } catch (error) {
            walletWatchResult.errors.push(error instanceof Error ? error.message : "Unknown wallet watch error");
          }
        }
        const safetyTokens = selectRotatingTokens(solana.data, 3);
        const safetyResults = await Promise.allSettled(
          safetyTokens.map((token) => getSolanaTokenSafety(env, token.address))
        );
        const safetyEvidence = safetyResults
          .filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof getSolanaTokenSafety>>> =>
            result.status === "fulfilled"
          )
          .map((result) => ({ report: result.value.data, stale: result.value.stale }));
        const btcHourlyChangePercent = major.data.find((market) => market.symbol === "BTC")?.change1hPercent ?? null;
        const candidates = evaluateSolanaCandidates(
          safetyTokens,
          safetyEvidence,
          btcHourlyChangePercent,
          marketStatus.ok
        );

        const closedTokens = new Set<string>();
        let closedByStopLoss = 0;
        let openedTrade: string | null = null;
        let paperEntryEligible = false;
        let openPositionCount = 0;

        if (env.DB) {
          const existingTrades = await readPaperTrades(env.DB, 250);
          const openTrades = existingTrades.filter((item) => item.status === "OPEN");
          const openAddresses = openTrades
            .map((trade) => trade.token_address)
            .filter((address): address is string => Boolean(address));
          let openTokenPrices: Record<string, number> = {};
          try {
            const prices = await getSolanaTokenPrices(env, openAddresses);
            if (!prices.stale) openTokenPrices = prices.data;
          } catch {
            // Do not trigger exits from missing or stale prices.
          }
          for (const trade of openTrades) {
            const currentPrice = trade.chain === "solana"
              ? openTokenPrices[trade.token_address ?? ""] ??
                (!solana.stale ? solana.data.find((token) => token.address === trade.token_address)?.priceUsd ?? null : null)
              : (!major.stale ? major.data.find((market) => market.symbol === trade.symbol)?.priceUsd ?? null : null);
            if (currentPrice !== null && stopLossTriggered(
              trade.entry_price,
              currentPrice,
              RISK_RULES.stopLossPercent
            )) {
              const priceSource = trade.chain === "solana"
                ? (openTokenPrices[trade.token_address ?? ""] !== undefined
                  ? "fresh-token-price-endpoint"
                  : "fresh-solana-market-snapshot")
                : "fresh-major-market-snapshot";
              await closePaperTrade(env.DB, trade.id, currentPrice, {
                reason: "STOP_LOSS",
                stopLossPercent: RISK_RULES.stopLossPercent,
                priceSource
              });
              if (trade.token_address) closedTokens.add(trade.token_address);
              closedByStopLoss += 1;
            }
          }

          const openCount = existingTrades.filter((item) =>
            item.status === "OPEN" && !closedTokens.has(item.token_address ?? "")
          ).length;
          openPositionCount = openCount;
          const nextCandidate = candidates.find((candidate) =>
            !existingTrades.some((trade) =>
              trade.status === "OPEN" && trade.token_address === candidate.token.address
            ) && !closedTokens.has(candidate.token.address)
          );

          paperEntryEligible = Boolean(
            nextCandidate &&
            openCount < RISK_RULES.maximumOpenPaperPositions &&
            RISK_RULES.maximumNewPaperTradesPerScan > 0
          );
          if (paperEntryEligible && nextCandidate) {
            const result = await createPaperBuy(env.DB, {
              symbol: nextCandidate.token.symbol,
              chain: "solana",
              tokenAddress: nextCandidate.token.address,
              priceUsd: nextCandidate.token.priceUsd as number,
              positionPercent: nextCandidate.positionPercent,
              marketCapUsd: nextCandidate.token.marketCapUsd as number,
              strategyReason: `All paper-entry checks passed. Liquidity ${nextCandidate.token.liquidityUsd ?? nextCandidate.safety.liquidityUsd ?? 0} USD; top-10 holders ${nextCandidate.safety.top10HolderPercent ?? 0}%; RugCheck ${nextCandidate.safety.riskScoreNormalized ?? "unknown"}; 1h ${nextCandidate.token.change1hPercent ?? 0}%; 5m ${nextCandidate.token.change5mPercent ?? 0}%.`,
              checks: {
                marketDataFresh: true,
                liquidityPass: true,
                holderDistributionPass: true,
                contractSafetyPass: true,
                macroRiskPass: true,
                trendPass: true,
                rugCheckPass: true
              }
            });
            openedTrade = result.trade.id;
          }
        }

        const scanTime = new Date().toISOString();
        const diagnostics = evaluateSolanaCandidateDiagnostics(
          safetyTokens,
          safetyEvidence,
          btcHourlyChangePercent,
          marketStatus.ok
        );
        const eventRows: Array<{agent:string; type:string; symbol?:string|null; decision:string; details:Record<string,unknown>}> = [
          { agent:"scanner", type:"MARKET_SCAN", decision:marketStatus.ok ? "SCAN_COMPLETE" : "DATA_DEGRADED", details:{ majorMarkets:major.data.length, discoveredProfiles:solana.data.length, safetyCandidates:safetyTokens.length, feedStatus:marketStatus, scannedAt:scanTime } },
          { agent:"copy-watch", type:"WALLET_SCAN", decision:walletWatchResult.errors.length ? "SCAN_ERROR" : walletWatchResult.eventsFlagged > 0 ? "BUYS_FLAGGED" : "NO_ACTIVITY", details:{ ...walletWatchResult, watchlistWallets:env.DB ? await countEnabledWallets(env.DB) : 0, note:walletWatchResult.eventsFlagged > 0 ? "Observed wallet transactions were flagged for review." : "No qualifying wallet buy was observed in this scan; no copy order was placed." } },
          { agent:"holder-watch", type:"HOLDER_CHECK", decision:safetyEvidence.length ? "REPORTS_RECEIVED" : "NO_REPORTS", details:{ reports:safetyEvidence.length, tokens:safetyEvidence.map(item=>({ symbol:(safetyTokens.find(token=>token.address===item.report.address)?.symbol ?? item.report.address.slice(0,8)), top10HolderPercent:item.report.top10HolderPercent, stale:item.stale })) } },
          { agent:"liquidity", type:"LIQUIDITY_CHECK", decision:safetyTokens.length ? "CANDIDATES_MEASURED" : "NO_ELIGIBLE_POOLS", details:{ minimumLiquidityUsd:RISK_RULES.minimumLiquidityUsd, candidates:safetyTokens.map(token=>({symbol:token.symbol,liquidityUsd:token.liquidityUsd,volume24hUsd:token.volume24hUsd,passes:(token.liquidityUsd??0)>=RISK_RULES.minimumLiquidityUsd})) } },
          { agent:"contract-safety", type:"CONTRACT_CHECK", decision:safetyEvidence.length ? "SAFETY_EVIDENCE_RECEIVED" : "WAITING_FOR_EVIDENCE", details:{ reports:safetyEvidence.map(item=>({symbol:(safetyTokens.find(token=>token.address===item.report.address)?.symbol ?? item.report.address.slice(0,8)),mintAuthorityRevoked:item.report.mintAuthorityRevoked,freezeAuthorityRevoked:item.report.freezeAuthorityRevoked,rugged:item.report.rugged,riskScoreNormalized:item.report.riskScoreNormalized,stale:item.stale})) } },
          { agent:"chief-market", type:"MACRO_CHECK", decision:btcHourlyChangePercent===null ? "WAITING_FOR_BTC" : btcHourlyChangePercent<=-2.5 ? "RISK_OFF" : "NORMAL", details:{btcHourlyChangePercent, riskOffTriggerPercent:-2.5} },
          { agent:"trend", type:"TREND_CHECK", decision:diagnostics.some(item=>item.token.change1hPercent!==null&&item.token.change5mPercent!==null) ? "MOMENTUM_MEASURED" : "WAITING_FOR_MOMENTUM", details:{ candidates:diagnostics.map(item=>({symbol:item.token.symbol,change1hPercent:item.token.change1hPercent,change5mPercent:item.token.change5mPercent,momentumAvailable:item.token.change1hPercent!==null&&item.token.change5mPercent!==null})) } },
          { agent:"validator", type:"SIGNAL_VALIDATION", decision:candidates.length ? "SIGNALS_APPROVED" : "NO_SIGNAL_PASSED", details:{ approved:candidates.length, evaluated:diagnostics.length, candidates:diagnostics.map(item=>({symbol:item.token.symbol,approved:item.validation.approved,reasons:item.validation.reasons,missingEvidence:item.validation.missingEvidence})) } },
          { agent:"sizer", type:"POSITION_SIZING", decision:candidates.length ? "SIZES_CALCULATED" : "NO_APPROVED_SIGNAL", details:{ sizes:candidates.map(item=>({symbol:item.token.symbol,positionPercent:item.positionPercent,liquidityUsd:item.token.liquidityUsd,marketCapUsd:item.token.marketCapUsd})), standardPercent:STRATEGY_DEFAULTS.standardPositionPercent,strongPercent:STRATEGY_DEFAULTS.strongSignalPositionPercent } },
          { agent:"stop-loss", type:"POSITION_MONITOR", decision:closedByStopLoss ? "STOP_LOSS_EXECUTED" : openPositionCount > 0 ? "POSITIONS_CHECKED" : "NO_OPEN_POSITIONS", details:{ openPositions:openPositionCount,closedByStopLoss,priceSources:"fresh market prices only; missing/stale prices do not trigger exits" } },
          { agent:"paper-execution", type:"PAPER_EXECUTION", decision:openedTrade ? "PAPER_BUY_FILLED" : candidates.length ? "NO_ORDER_PLACED" : "ENTRY_BLOCKED", details:{ openedTrade,approvedCandidates:candidates.length,openPositionLimit:RISK_RULES.maximumOpenPaperPositions, paperTradingOnly:true, reason:openedTrade ? "Validated paper order was recorded." : candidates.length ? "No eligible new order after duplicate-position and capacity checks." : "No candidate passed validation; no order was fabricated." } },
          { agent:"reporting", type:"SCAN_REPORT", decision:"SCAN_RECORDED", details:{ paperTradingOnly:true, scannedAt:scanTime, closedByStopLoss,openedTrade,approvedCandidates:candidates.length,openPositions:openPositionCount } }
        ];
        if (env.DB) {
          const statements = eventRows.map(event => env.DB!.prepare(
            "INSERT INTO agent_events (agent_id,event_type,symbol,decision,details_json) VALUES (?,?,?,?,?)"
          ).bind(event.agent,event.type,event.symbol ?? null,event.decision,JSON.stringify(event.details)));
          statements.push(env.DB.prepare(
            "INSERT INTO agent_events (agent_id,event_type,decision,details_json) VALUES ('scanner','SCHEDULED_SCAN','CANDIDATES_APPROVED',?)"
          ).bind(JSON.stringify({
            scheduledAt:scanTime,cron:controller.cron,majorMarkets:major.data.length,solanaProfiles:solana.data.length,
            safetyReports:safetyEvidence.length,walletWatch:walletWatchResult,approvedCandidates:candidates.length,
            closedByStopLoss,openedTrade,marketStatus,paperTradingOnly:true,paperEntryGate:paperEntryEligible ? "OPEN" : "CLOSED"
          })));
          await env.DB.batch(statements);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Unknown scheduled scan error";
        if (env.DB) {
          await env.DB.prepare(
            "INSERT INTO agent_events (agent_id, event_type, decision, details_json) VALUES ('scanner', 'SCHEDULED_SCAN', 'FAILED', ?)"
          ).bind(JSON.stringify({ error: detail })).run();
        }
      } finally {
        if (env.DB && acquiredLock) {
          await env.DB.prepare(
            "UPDATE agent_events SET decision = 'RELEASED', created_at = datetime('now', '-60 seconds') WHERE id = -1 AND agent_id = 'scanner' AND event_type = 'SCAN_LOCK'"
          ).run().catch(() => undefined);
        }
      }
    })());
  }
};
