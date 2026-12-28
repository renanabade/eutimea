-- Action-based onboarding v2. Legacy stage events remain intact in their own table.
CREATE TABLE onboarding_action_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK(event IN ('started','chosen_task','chosen_rhythm','chosen_note','chosen_tools','skipped','created_task','created_rhythm','created_note','meaningful_return')),
  occurred_on TEXT NOT NULL DEFAULT(date('now')),
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  PRIMARY KEY(user_id,event,occurred_on)
);
CREATE INDEX idx_onboarding_actions_date ON onboarding_action_events(occurred_on,event);
