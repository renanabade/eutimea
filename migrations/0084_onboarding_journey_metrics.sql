-- Funil v3 separado dos percursos legados. Só enumera etapas e tipo de ação;
-- nenhum título, escolha pessoal, identificador de conteúdo ou payload livre.
CREATE TABLE onboarding_journey_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK(event IN (
    'journey_started','step_known','step_configure','step_begin','step_premium',
    'first_action_entered','first_action_completed','continued_free','journey_finished','checkout_started'
  )),
  action_kind TEXT NOT NULL DEFAULT 'none' CHECK(action_kind IN (
    'none','task','rhythm','calendar_event','calendar_import','google_calendar','note','tool','area'
  )),
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  PRIMARY KEY(user_id,event,action_kind),
  CHECK((event IN ('first_action_entered','first_action_completed') AND action_kind!='none') OR
        (event NOT IN ('first_action_entered','first_action_completed') AND action_kind='none'))
);
CREATE INDEX onboarding_journey_event_time ON onboarding_journey_events(created_at,event,action_kind);
