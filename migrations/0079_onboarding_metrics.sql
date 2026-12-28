-- First visit to each stage, once per account. No choices or personal content are recorded.
CREATE TABLE onboarding_metric_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK(event IN ('started','areas_viewed','rhythm_viewed','tasks_viewed','setup_started','setup_completed','first_interaction','offer_viewed','checkout_started','checkout_failed','finished','skipped')),
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  PRIMARY KEY(user_id, event)
);
CREATE INDEX idx_onboarding_metric_created ON onboarding_metric_events(created_at, event);
