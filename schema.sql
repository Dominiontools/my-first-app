-- Dominion Grok initial D1 schema. Paper trades only.

CREATE TABLE IF NOT EXISTS paper_portfolio (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  starting_balance REAL NOT NULL DEFAULT 20.00,
  cash_balance REAL NOT NULL DEFAULT 20.00,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO paper_portfolio (id, starting_balance, cash_balance)
VALUES (1, 20.00, 20.00);

CREATE TABLE IF NOT EXISTS paper_trades (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  chain TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  quantity REAL NOT NULL,
  entry_price REAL NOT NULL,
  exit_price REAL,
  fees_usd REAL NOT NULL DEFAULT 0,
  slippage_usd REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED', 'REJECTED')),
  strategy_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  symbol TEXT,
  decision TEXT,
  details_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_paper_trades_status ON paper_trades(status);
CREATE TABLE IF NOT EXISTS wallet_watchlist (
  wallet_address TEXT PRIMARY KEY,
  chain TEXT NOT NULL DEFAULT 'solana',
  label TEXT,
  minimum_buy_usd REAL NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_signature TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_agent_events_created ON agent_events(created_at);

-- Query indexes for production scanner and portfolio lookups.
CREATE INDEX IF NOT EXISTS idx_agent_events_cache_lookup
  ON agent_events(agent_id, event_type, symbol, id DESC);
CREATE INDEX IF NOT EXISTS idx_agent_events_latest_scan
  ON agent_events(agent_id, event_type, id DESC);
CREATE INDEX IF NOT EXISTS idx_paper_trades_created_at
  ON paper_trades(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_watchlist_scan
  ON wallet_watchlist(enabled, chain, created_at);
