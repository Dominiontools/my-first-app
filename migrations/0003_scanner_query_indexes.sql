-- Index the hot lookup paths used by the minute scanner.
-- Without these indexes, cache lookups repeatedly scan the growing agent_events log.
CREATE INDEX IF NOT EXISTS idx_agent_events_cache_lookup
  ON agent_events(agent_id, event_type, symbol, id DESC);
CREATE INDEX IF NOT EXISTS idx_agent_events_latest_scan
  ON agent_events(agent_id, event_type, id DESC);
CREATE INDEX IF NOT EXISTS idx_paper_trades_created_at
  ON paper_trades(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_watchlist_scan
  ON wallet_watchlist(enabled, chain, created_at);
