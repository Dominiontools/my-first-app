export interface WalletWatchResult {
  walletsChecked: number;
  transactionsChecked: number;
  eventsFlagged: number;
  errors: string[];
  warnings: string[];
  scannedAt: string;
}

interface WalletWatchRow {
  wallet_address: string;
  label: string | null;
  minimum_buy_usd: number;
  last_signature: string | null;
}

interface SignatureInfo {
  signature: string;
  err: unknown;
}

interface TokenBalance {
  mint: string;
  owner?: string;
  uiTokenAmount?: {
    uiAmount?: number | null;
    uiAmountString?: string;
  };
}

interface ParsedTransaction {
  transaction?: {
    message?: {
      accountKeys?: Array<string | { pubkey?: string }>;
    };
  };
  meta?: {
    err?: unknown;
    fee?: number;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
  } | null;
}

interface RpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string };
}

// Deployment refresh after restoring the Cloudflare GitHub integration (2026-12-06).
const SOLANA_RPCS = [
  // Official canonical hostname; keep the beta hostname as a separate fallback.
  "https://api.mainnet.solana.com",
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://public-solana-mainnet.rpcnode.dev",
  "https://solana.leorpc.com/?api_key=FREE"
];
let rpcStartIndex = 0;
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const MAX_WALLETS_PER_SCAN = 2;
const MAX_TRANSACTIONS_PER_WALLET_PER_SCAN = 3;

async function solanaRpc<T>(
  method: string,
  params: unknown[],
  preferredEndpoint?: string
): Promise<T> {
  const failures: string[] = [];
  let configuredEndpoint: string | undefined;
  if (preferredEndpoint) {
    try {
      if (new URL(preferredEndpoint).protocol === "https:") configuredEndpoint = preferredEndpoint;
    } catch {
      // Ignore a malformed optional endpoint and retain the public RPC fallbacks.
    }
  }
  const endpoints = configuredEndpoint
    ? [configuredEndpoint, ...SOLANA_RPCS.filter((endpoint) => endpoint !== configuredEndpoint)]
    : SOLANA_RPCS;
  const startIndex = configuredEndpoint ? 0 : rpcStartIndex++ % endpoints.length;
  for (let attempt = 0; attempt < endpoints.length; attempt += 1) {
    const endpoint = endpoints[(startIndex + attempt) % endpoints.length];
    const host = new URL(endpoint).host;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "dominion-grok",
          method,
          params
        })
      });
      if (!response.ok) {
        const failure = `${host} HTTP ${response.status}`;
        failures.push(failure);
        if ([400, 403, 408, 429, 500, 502, 503, 504].includes(response.status)) continue;
        throw new Error(`All Solana RPC providers failed for ${method}: ${failures.join("; ")}`);
      }
      const payload = await response.json() as RpcResponse<T>;
      if (payload.error) {
        failures.push(`${host} RPC ${payload.error.code ?? "unknown"}: ${payload.error.message ?? "unspecified error"}`);
        // A shared public provider may reject a method or fail internally; try the next free provider.
        continue;
      }
      if (payload.result === undefined) {
        failures.push(`${host} returned no result`);
        continue;
      }
      return payload.result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown network error";
      if (message.startsWith("All Solana RPC providers failed")) throw error;
      failures.push(`${host}: ${message}`);
      continue;
    }
  }
  throw new Error(`All Solana RPC providers failed for ${method}: ${failures.join("; ") || "no response"}`);
}

function tokenAmount(balance: TokenBalance): number {
  const raw = balance.uiTokenAmount?.uiAmountString ?? balance.uiTokenAmount?.uiAmount ?? 0;
  const amount = Number(raw);
  return Number.isFinite(amount) ? amount : 0;
}

function tokenDeltas(transaction: ParsedTransaction, walletAddress: string) {
  const pre = new Map<string, number>();
  const post = new Map<string, number>();
  for (const balance of transaction.meta?.preTokenBalances ?? []) {
    if (balance.owner === walletAddress) pre.set(balance.mint, (pre.get(balance.mint) ?? 0) + tokenAmount(balance));
  }
  for (const balance of transaction.meta?.postTokenBalances ?? []) {
    if (balance.owner === walletAddress) post.set(balance.mint, (post.get(balance.mint) ?? 0) + tokenAmount(balance));
  }
  const mints = new Set([...pre.keys(), ...post.keys()]);
  return Array.from(mints).map((mint) => ({
    mint,
    delta: (post.get(mint) ?? 0) - (pre.get(mint) ?? 0)
  })).filter((item) =>
    item.delta > 0 && item.mint !== USDC_MINT && item.mint !== USDT_MINT && item.mint !== WRAPPED_SOL_MINT
  );
}

function estimatedSpendUsd(
  transaction: ParsedTransaction,
  walletAddress: string,
  solPriceUsd: number
): number {
  const pre = new Map<string, number>();
  const post = new Map<string, number>();
  for (const balance of transaction.meta?.preTokenBalances ?? []) {
    if (balance.owner === walletAddress) pre.set(balance.mint, (pre.get(balance.mint) ?? 0) + tokenAmount(balance));
  }
  for (const balance of transaction.meta?.postTokenBalances ?? []) {
    if (balance.owner === walletAddress) post.set(balance.mint, (post.get(balance.mint) ?? 0) + tokenAmount(balance));
  }
  const stablecoinSpend = [USDC_MINT, USDT_MINT].reduce((sum, mint) =>
    sum + Math.max(0, (pre.get(mint) ?? 0) - (post.get(mint) ?? 0)), 0
  );

  const accountKeys = transaction.transaction?.message?.accountKeys ?? [];
  const walletIndex = accountKeys.findIndex((key) =>
    typeof key === "string" ? key === walletAddress : key.pubkey === walletAddress
  );
  let solSpendUsd = 0;
  if (walletIndex >= 0 && Number.isFinite(solPriceUsd) && solPriceUsd > 0) {
    const before = transaction.meta?.preBalances?.[walletIndex] ?? 0;
    const after = transaction.meta?.postBalances?.[walletIndex] ?? 0;
    const fee = walletIndex === 0 ? transaction.meta?.fee ?? 0 : 0;
    solSpendUsd = Math.max(0, before - after - fee) / 1_000_000_000 * solPriceUsd;
  }

  // Use the larger estimate rather than adding both paths, avoiding double-counting
  // a swap that routes through both a stablecoin and wrapped SOL.
  return Math.max(stablecoinSpend, solSpendUsd);
}

async function setWalletCursor(
  db: D1Database,
  walletAddress: string,
  signature: string | null
): Promise<void> {
  await db.prepare(
    "UPDATE wallet_watchlist SET last_signature = COALESCE(?, last_signature), last_checked_at = CURRENT_TIMESTAMP WHERE wallet_address = ?"
  ).bind(signature, walletAddress).run();
}

export async function countEnabledWallets(db: D1Database): Promise<number> {
  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM (SELECT wallet_address FROM wallet_watchlist WHERE enabled = 1 AND chain = 'solana' ORDER BY created_at ASC LIMIT 5)"
  ).first<{ count: number }>();
  return row?.count ?? 0;
}

export async function scanWalletWatchlist(
  db: D1Database,
  solPriceUsd: number | null,
  preferredRpcEndpoint?: string
): Promise<WalletWatchResult> {
  const scannedAt = new Date().toISOString();
  const result: WalletWatchResult = {
    walletsChecked: 0,
    transactionsChecked: 0,
    eventsFlagged: 0,
    errors: [],
    warnings: [],
    scannedAt
  };
  const rows = await db.prepare(
    "SELECT wallet_address, label, minimum_buy_usd, last_signature FROM wallet_watchlist WHERE enabled = 1 AND chain = 'solana' ORDER BY created_at ASC LIMIT 5"
  ).all<WalletWatchRow>();
  const enabledWallets = rows.results ?? [];
  const startWallet = enabledWallets.length > 0
    ? (Math.floor(Date.now() / 60_000) * MAX_WALLETS_PER_SCAN) % enabledWallets.length
    : 0;
  const walletsToScan = Array.from(
    { length: Math.min(MAX_WALLETS_PER_SCAN, enabledWallets.length) },
    (_, index) => enabledWallets[(startWallet + index) % enabledWallets.length]
  );

  for (const wallet of walletsToScan) {
    try {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet.wallet_address)) {
        throw new Error("Invalid Solana wallet address in watchlist.");
      }
      const minimumBuyUsd = Math.max(100, Number(wallet.minimum_buy_usd) || 100);
      const signatures = await solanaRpc<SignatureInfo[]>(
        "getSignaturesForAddress",
        [wallet.wallet_address, { limit: 100, commitment: "confirmed" }],
        preferredRpcEndpoint
      );
      result.walletsChecked += 1;
      const latest = signatures[0]?.signature ?? null;
      if (!wallet.last_signature) {
        await setWalletCursor(db, wallet.wallet_address, latest);
        continue;
      }
      const cursorIndex = signatures.findIndex((item) => item.signature === wallet.last_signature);
      if (cursorIndex < 0 && latest !== wallet.last_signature) {
        // The public RPC only exposes the latest 100 signatures here. Do not
        // pretend older activity was scanned: record the history gap, then
        // establish a fresh baseline so subsequent activity can be monitored.
        const gap = {
          walletAddress: wallet.wallet_address,
          previousCursor: wallet.last_signature,
          newBaseline: latest,
          reason: "Previous signature fell outside the public RPC 100-signature lookback; activity before the new baseline was not recovered.",
          recordedAt: new Date().toISOString()
        };
        await db.prepare(
          "INSERT INTO agent_events (agent_id, event_type, decision, details_json) VALUES ('copy-watch', 'WALLET_HISTORY_GAP', 'BASELINE_RESET_WITH_GAP', ?)"
        ).bind(JSON.stringify(gap)).run();
        await setWalletCursor(db, wallet.wallet_address, latest);
        result.warnings.push(`${wallet.wallet_address.slice(0, 6)}…: history gap recorded; monitoring resumes from the latest signature.`);
        continue;
      }
      const pending = signatures.slice(0, Math.max(0, cursorIndex)).reverse()
        .slice(0, MAX_TRANSACTIONS_PER_WALLET_PER_SCAN);

      for (const signatureInfo of pending) {
        if (signatureInfo.err) {
          await setWalletCursor(db, wallet.wallet_address, signatureInfo.signature);
          continue;
        }
        const transaction = await solanaRpc<ParsedTransaction | null>(
          "getTransaction",
          [signatureInfo.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
          preferredRpcEndpoint
        );
        if (!transaction?.meta) throw new Error("A wallet transaction could not be loaded; its cursor was left unchanged.");
        result.transactionsChecked += 1;
        if (!transaction.meta.err) {
          const spentUsd = estimatedSpendUsd(transaction, wallet.wallet_address, solPriceUsd ?? 0);
          if (spentUsd >= minimumBuyUsd) {
            for (const received of tokenDeltas(transaction, wallet.wallet_address)) {
              await db.prepare(
                "INSERT INTO agent_events (agent_id, event_type, symbol, decision, details_json) VALUES ('copy-watch', 'WALLET_BUY_OBSERVED', ?, 'FLAGGED_FOR_REVIEW', ?)"
              ).bind(received.mint.slice(0, 20), JSON.stringify({
                walletAddress: wallet.wallet_address,
                walletLabel: wallet.label,
                signature: signatureInfo.signature,
                tokenAddress: received.mint,
                tokenAmountReceived: received.delta,
                estimatedBuyUsd: Number(spentUsd.toFixed(2)),
                minimumBuyUsd,
                valuationMethod: "public Solana RPC native/stablecoin balance deltas",
                observedAt: new Date().toISOString()
              })).run();
              result.eventsFlagged += 1;
            }
          }
        }
        await setWalletCursor(db, wallet.wallet_address, signatureInfo.signature);
      }
      await setWalletCursor(db, wallet.wallet_address, null);
    } catch (error) {
      result.errors.push(`${wallet.wallet_address.slice(0, 6)}…: ${error instanceof Error ? error.message : "Unknown wallet scan error"}`);
      await setWalletCursor(db, wallet.wallet_address, null).catch(() => undefined);
    }
  }
  return result;
}
