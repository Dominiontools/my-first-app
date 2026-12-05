-- Adds token identity to paper positions and creates the public-wallet watchlist.
ALTER TABLE paper_trades ADD COLUMN token_address TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_trades_open_token
  ON paper_trades(token_address)
  WHERE status = 'OPEN' AND token_address IS NOT NULL;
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
