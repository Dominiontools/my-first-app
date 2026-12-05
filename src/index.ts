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
import { evaluateSolanaCandidates } from "./strategy";
import {
  getLatestSolanaTokens,
  getMajorMarkets,
  getMarketDataStatus,
  getSolanaTokenPrices,
  getSolanaTokenSafety
} from "./market-data";

interface Env {
  AI?: { run: (model: string, input: Record&lt;string, unknown&gt;) =&gt; Promise&lt;unknown&gt; };
  DB?: D1Database;
  CACHE?: KVNamespace;
  ASSETS?: Fetcher;
}

const json = (data: unknown, status = 200) =&gt;
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    }
  });

export default {
  async fetch(request: Request, env: Env): Promise&lt;Response&gt; {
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

    if (request.method === "GET" &amp;&amp; url.pathname === "/") {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return json({
        name: "Dominion Grok",
        status: "dashboard_asset_binding_missing",
        mode: "paper_trading_only",
        message: "The backend is online, but the dashboard asset binding is not configured."
      });
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/health") {
      return json({
        ok: true,
        project: "dominion-grok",
        paperTradingOnly: true,
        aiBindingConfigured: Boolean(env.AI),
        databaseConfigured: Boolean(env.DB),
        cacheConfigured: Boolean(env.CACHE),
        timestamp: new Date().toISOString()
      });
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/agents") {
      return json({ agents: AGENTS, count: AGENTS.length });
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/agents/status") {
      try {
        const [majorResult, solanaResult] = await Promise.allSettled([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        const major = majorResult.status === "fulfilled" ? majorResult.value : null;
        const solana = solanaResult.status === "fulfilled" ? solanaResult.value : null;
        const safetyResults = await Promise.allSettled(
          (solana?.data ?? []).slice(0, 3).map((token) =&gt; getSolanaTokenSafety(env, token.address))
        );
        const safetyEvidence = safetyResults
          .filter((result): result is PromiseFulfilledResult&lt;Awaited&lt;ReturnType&lt;typeof getSolanaTokenSafety&gt;&gt;&gt; =&gt;
            result.status === "fulfilled"
          )
          .map((result) =&gt; ({ report: result.value.data, stale: result.value.stale }));
        const safetyChecks = safetyEvidence.map((item) =&gt; item.report);
        const marketStatus = {
          ok: Boolean(major &amp;&amp; solana &amp;&amp; !major.stale &amp;&amp; !solana.stale),
          staleSources: [
            ...(major?.stale ? [major.source] : []),
            ...(solana?.stale ? [solana.source] : [])
          ],
          errors: {
            majors: majorResult.status === "rejected" ? String(majorResult.reason) : null,
            solana: solanaResult.status === "rejected" ? String(solanaResult.reason) : null
          }
        };
        const btcHourlyChangePercent = major?.data.find((market) =&gt; market.symbol === "BTC")?.change1hPercent ?? null;
        const approvedCandidates = evaluateSolanaCandidates(
          solana?.data ?? [],
          safetyEvidence,
          btcHourlyChangePercent,
          marketStatus.ok
        );
        let openPaperPositions = 0;
        if (env.DB) {
          const row = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'OPEN'"
          ).first&lt;{ count: number }&gt;();
          openPaperPositions = row?.count ?? 0;
        }
        return json({
          ...evaluateAgents({
            majors: major?.data ?? [],
            solana: solana?.data ?? [],
            marketDataStale: !marketStatus.ok,
            databaseConfigured: Boolean(env.DB),
            openPaperPositions,
            safetyChecks,
            approvedCandidatesCount: approvedCandidates.length
          }),
          marketStatus,
          safetyChecks,
          approvedCandidates: approvedCandidates.map((candidate) =&gt; ({
            symbol: candidate.token.symbol,
            address: candidate.token.address,
            priceUsd: candidate.token.priceUsd,
            liquidityUsd: candidate.token.liquidityUsd ?? candidate.safety.liquidityUsd,
            riskScoreNormalized: candidate.safety.riskScoreNormalized,
            top10HolderPercent: candidate.safety.top10HolderPercent,
            positionPercent: candidate.positionPercent
          }))
        });
      } catch (error) {
        return json({
          error: "Agent status could not be evaluated because market data is unavailable.",
          detail: error instanceof Error ? error.message : "Unknown agent status error"
        }, 502);
      }
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/risk/rules") {
      return json({
        rules: RISK_RULES,
        entryGate: "VALIDATOR_GATED",
        simulationCosts: { feePercentPerSide: 0.10, slippagePercentPerSide: 0.20 },
        note: "Paper-only defaults: $10,000 minimum liquidity, maximum 25% top-10 holder concentration, maximum RugCheck normalized score 40, 20% stop-loss, 5%/8% sizing. The 40% tier is disabled. Missing or stale evidence blocks entries."
      });
    }

    if (request.method === "POST" &amp;&amp; url.pathname === "/api/risk/validate") {
      let body: EntryRiskInput;
      try {
        body = await request.json() as EntryRiskInput;
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }
      return json(validatePaperEntry(body));
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/paper/portfolio") {
      if (!env.DB) return json({ error: "D1 database binding is not configured." }, 503);
      try {
        const portfolio = await readPortfolio(env.DB);
        const open = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'OPEN'"
        ).first&lt;{ count: number }&gt;();
        const closed = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'CLOSED'"
        ).first&lt;{ count: number }&gt;();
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

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/paper/trades") {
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

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/strategy") {
      return json({
        defaults: STRATEGY_DEFAULTS,
        note: "Demonstration settings are preserved for paper testing. The 40% sizing tier is highly aggressive and disabled by default. Market-cap and minimum-liquidity thresholds remain unset pending confirmation."
      });
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/markets/majors") {
      try {
        const result = await getMajorMarkets(env);
        return json({
          source: result.source,
          updatedAt: result.cachedAt,
          stale: result.stale,
          markets: result.data
        });
      } catch (error) {
        return json({
          error: "Major-market data is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/markets/solana/latest") {
      try {
        const result = await getLatestSolanaTokens(env);
        return json({
          source: result.source,
          updatedAt: result.cachedAt,
          stale: result.stale,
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


    if (request.method === "GET" &amp;&amp; url.pathname === "/api/markets/solana/safety") {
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

    if (request.method === "GET" &amp;&amp; url.pathname === "/api/markets/overview") {
      try {
        const [majorResult, solanaResult] = await Promise.allSettled([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        const major = majorResult.status === "fulfilled" ? majorResult.value : null;
        const solana = solanaResult.status === "fulfilled" ? solanaResult.value : null;
        const errors = {
          majors: majorResult.status === "rejected" ? String(majorResult.reason) : null,
          solana: solanaResult.status === "rejected" ? String(solanaResult.reason) : null
        };
        return json({
          status: {
            ok: Boolean(major &amp;&amp; solana &amp;&amp; !major.stale &amp;&amp; !solana.stale),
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

    if (request.method === "POST" &amp;&amp; url.pathname === "/api/ai/analyze") {
      if (!env.AI) return json({ error: "Workers AI binding is not configured." }, 503);
      const contentLength = Number(request.headers.get("content-length") ?? "0");
      if (contentLength > 6000) return json({ error: "Analysis request is too large." }, 413);
      if (env.CACHE) {
        const clientIp = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const rateKey = `ai-rate:v1:${clientIp}`;
        const used = await env.CACHE.get&lt;number&gt;(rateKey, "json") ?? 0;
        if (used >= 5) return json({ error: "AI analysis rate limit reached. Try again later." }, 429);
        await env.CACHE.put(rateKey, JSON.stringify(used + 1), { expirationTtl: 3600 });
      }
      let body: Record&lt;string, unknown&gt;;
      try {
        body = await request.json() as Record&lt;string, unknown&gt;;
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

    if (env.ASSETS &amp;&amp; request.method === "GET" &amp;&amp; !url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    return json({ error: "Not found" }, 404);
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise&lt;void&gt; {
    ctx.waitUntil((async () =&gt; {
      const lockKey = "system:paper-scan-lock";
      let acquiredLock = false;
      try {
        if (env.CACHE) {
          const lock = await env.CACHE.get&lt;{ startedAt: number }&gt;(lockKey, "json");
          if (lock &amp;&amp; Date.now() - lock.startedAt &lt; 55000) return;
          await env.CACHE.put(lockKey, JSON.stringify({ startedAt: Date.now() }), {
            expirationTtl: 60
          });
          acquiredLock = true;
        }

        const [major, solana] = await Promise.all([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        const marketStatus = getMarketDataStatus(major, solana);
        const safetyResults = await Promise.allSettled(
          solana.data.slice(0, 3).map((token) =&gt; getSolanaTokenSafety(env, token.address))
        );
        const safetyEvidence = safetyResults
          .filter((result): result is PromiseFulfilledResult&lt;Awaited&lt;ReturnType&lt;typeof getSolanaTokenSafety&gt;&gt;&gt; =&gt;
            result.status === "fulfilled"
          )
          .map((result) =&gt; ({ report: result.value.data, stale: result.value.stale }));
        const btcHourlyChangePercent = major.data.find((market) =&gt; market.symbol === "BTC")?.change1hPercent ?? null;
        const candidates = evaluateSolanaCandidates(
          solana.data,
          safetyEvidence,
          btcHourlyChangePercent,
          marketStatus.ok
        );

        const closedTokens = new Set&lt;string&gt;();
        let closedByStopLoss = 0;
        let openedTrade: string | null = null;

        if (env.DB) {
          const existingTrades = await readPaperTrades(env.DB, 250);
          const openTrades = existingTrades.filter((item) =&gt; item.status === "OPEN");
          const openAddresses = openTrades
            .map((trade) =&gt; trade.token_address)
            .filter((address): address is string =&gt; Boolean(address));
          let openTokenPrices: Record&lt;string, number&gt; = {};
          try {
            const prices = await getSolanaTokenPrices(env, openAddresses);
            if (!prices.stale) openTokenPrices = prices.data;
          } catch {
            // Do not trigger exits from missing or stale prices.
          }
          for (const trade of openTrades) {
            const currentPrice = trade.chain === "solana"
              ? openTokenPrices[trade.token_address ?? ""] ??
                (!solana.stale ? solana.data.find((token) =&gt; token.address === trade.token_address)?.priceUsd ?? null : null)
              : major.data.find((market) =&gt; market.symbol === trade.symbol)?.priceUsd ?? null;
            if (currentPrice !== null &amp;&amp; stopLossTriggered(
              trade.entry_price,
              currentPrice,
              RISK_RULES.stopLossPercent
            )) {
              await closePaperTrade(env.DB, trade.id, currentPrice);
              if (trade.token_address) closedTokens.add(trade.token_address);
              closedByStopLoss += 1;
            }
          }

          const openCount = existingTrades.filter((item) =&gt;
            item.status === "OPEN" &amp;&amp; !closedTokens.has(item.token_address ?? "")
          ).length;
          const nextCandidate = candidates.find((candidate) =&gt;
            !existingTrades.some((trade) =&gt;
              trade.status === "OPEN" &amp;&amp; trade.token_address === candidate.token.address
            ) &amp;&amp; !closedTokens.has(candidate.token.address)
          );

          if (
            nextCandidate &amp;&amp;
            openCount &lt; RISK_RULES.maximumOpenPaperPositions &amp;&amp;
            RISK_RULES.maximumNewPaperTradesPerScan &gt; 0
          ) {
            const result = await createPaperBuy(env.DB, {
              symbol: nextCandidate.token.symbol,
              chain: "solana",
              tokenAddress: nextCandidate.token.address,
              priceUsd: nextCandidate.token.priceUsd as number,
              positionPercent: nextCandidate.positionPercent,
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

        const snapshot = {
          scheduledAt: new Date().toISOString(),
          cron: controller.cron,
          majorMarkets: major.data.length,
          solanaProfiles: solana.data.length,
          safetyReports: safetyEvidence.length,
          approvedCandidates: candidates.length,
          closedByStopLoss,
          openedTrade,
          marketStatus,
          paperTradingOnly: true,
          paperEntryGate: candidates.length &gt; 0 ? "OPEN" : "CLOSED"
        };
        if (env.CACHE) {
          await env.CACHE.put("system:last-scan", JSON.stringify(snapshot), {
            expirationTtl: 3600
          });
        }
        if (env.DB) {
          await env.DB.prepare(
            "INSERT INTO agent_events (agent_id, event_type, decision, details_json) VALUES ('scanner', 'SCHEDULED_SCAN', 'CANDIDATES_APPROVED', ?)"
          ).bind(JSON.stringify(snapshot)).run();
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Unknown scheduled scan error";
        if (env.CACHE) {
          await env.CACHE.put("system:last-scan-error", JSON.stringify({
            at: new Date().toISOString(),
            error: detail
          }), {
            expirationTtl: 3600
          });
        }
        if (env.DB) {
          await env.DB.prepare(
            "INSERT INTO agent_events (agent_id, event_type, decision, details_json) VALUES ('scanner', 'SCHEDULED_SCAN', 'FAILED', ?)"
          ).bind(JSON.stringify({ error: detail })).run();
        }
      } finally {
        if (env.CACHE &amp;&amp; acquiredLock) await env.CACHE.delete(lockKey);
      }
    })());
  }
};
