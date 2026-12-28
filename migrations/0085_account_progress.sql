-- Onboarding completion and dismissed first-visit hints move from each browser's localStorage to
-- the account. Before this, a new browser replayed both for any existing account.
-- Additive: older Workers ignore both columns.
ALTER TABLE users ADD COLUMN onboarded_at TEXT;
ALTER TABLE users ADD COLUMN hints_seen TEXT NOT NULL DEFAULT '[]';

-- Accounts that already existed are not new. The one exception is a very recent account that is
-- still empty: it keeps its introduction.
UPDATE users
SET onboarded_at = created_at,
    hints_seen = '["today","calendar","now"]'
WHERE created_at < datetime('now', '-2 days')
   OR EXISTS (SELECT 1 FROM sources s WHERE s.user_id = users.id AND s.type <> 'picker')
   OR EXISTS (SELECT 1 FROM note_pages n WHERE n.user_id = users.id);
