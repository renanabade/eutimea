# Migrations

Migrations that have already been published are never edited, so their comments remain in Portuguese. This page
says in English what each one does. Write the comments of new migrations in English. Rules for changing the
schema are in [DATABASE.md](DATABASE.md). Numbers 0095 and 0096 do not exist.

| Migration | What it does |
| --- | --- |
| 0001_init | Initial schema: accounts, sessions, categories, sources, items, completion log, calendar events |
| 0002_seed_demo | Seeds the read-only demo account |
| 0003_default_theme_neutro | Default theme changes to `neutro` |
| 0004_writing | `note_pages`: the Writing folder and page tree |
| 0005_auth_tokens | Single-use auth tokens, stored only as a hash |
| 0006_suggestions | Feedback sent by signed-in users |
| 0007_sharing | Sources shared between accounts: members, invites and item authorship |
| 0008_email_verify | Email confirmation |
| 0009_demo_full | Completes the demo account |
| 0010_item_flags_source | `item_flags.source_id`, so members can read and write flags |
| 0011_scenarios | Switchable routine profiles |
| 0012_note_sharing | Sharing of Notebook pages and folders |
| 0013_user_source_prefs | Per-person preferences for a source |
| 0014_perf_indexes | Indexes for existing queries |
| 0015_demo_caderno | Notebook content for the demo account |
| 0016_currency | Display currency per account |
| 0017_area_links | A Notebook folder can point to an Area |
| 0018_theme_claims | Permanent right to a theme already in use |
| 0019_encryption | Encryption at rest, phase 1: user keys and encrypted note fields |
| 0020_source_links | The Notebook link moves from the Area to the source |
| 0021_content_crypto | Encryption done by the Worker: `note_pages.enc_mode` |
| 0022_agenda_crypto | Encrypted event and exception titles |
| 0023_source_crypto | Encrypted items, source titles, category and scenario names |
| 0024_crypto_state | Persistent state of mandatory encryption |
| 0025_tasks_section_id | Task section names leave the plaintext config and are encrypted |
| 0026_user_region | Region, time zone, week start, date and time format |
| 0027_copy_invites | Links that send an independent copy of a source |
| 0028_source_ownership | Ownership transfer of a source, with acceptance and history |
| 0029_item_assignees | Optional assignee per item in a shared source |
| 0030_agenda_reminders | Email reminder for an event |
| 0031_user_role | Operational role of the account |
| 0032_promote_mod_owner | Grants the internal role to the product owner's account |
| 0033_calendar_birthdays | Birthdays as yearly events with their own identity |
| 0034_agenda_event_assignees | Optional assignee per shared event |
| 0035_google_auth_and_login_risk | Google sign-in and login risk tracking |
| 0036_google_calendar_sync | Google Calendar connection, with an encrypted refresh token |
| 0037_google_calendar_sync_lease | Prevents two simultaneous syncs of the same account |
| 0038_agenda_location_task_link | Event location (encrypted) and linked task list |
| 0039_agenda_events_source_index | Index for reading events by source |
| 0040_agenda_event_time_zone | Time zone of an event; NULL keeps floating wall time |
| 0041_planner_config_crypto | Studies texts leave the plaintext config and are encrypted |
| 0042_note_pages_created_by | Who created a page in a shared notebook |
| 0043_app_waitlist | Waiting list for the mobile app |
| 0044_waitlist_platform_optional | The platform becomes optional in the waiting list |
| 0045_kek_rescue | Second wrap of each content key, so losing the KEK does not lose the content |
| 0046_assistant_billing | Billing subscriptions, webhook events and Assistant mutations |
| 0047_assistant_trial | Assistant trial usage |
| 0048_assistant_preferences | Assistant preferences |
| 0049_theme_claims_backfill | Keeps `firelink` and `cosmos` for accounts that used them before they became paid |
| 0050_finance_subscriptions | Finance: recurring charges |
| 0051_finance_v3 | Finance: accounts, cards, transactions and separate books |
| 0052_signup_verify_code | Six-digit sign-up code |
| 0053_assistant_mutation_hash | Detects reuse of a mutation key without storing its input |
| 0054_finance_sync | Finance sync metadata |
| 0055_task_sync | Tasks sync metadata |
| 0056_task_sync_preferences | Today preferences enter Tasks sync |
| 0057_list_sync | List of the day sync metadata |
| 0058_shopping_sync | Shopping sync metadata |
| 0059_reading_sync | Reading sync metadata |
| 0060_rhythm_sync | Rhythm sync metadata |
| 0061_cycle_sync | Home (cycle) sync metadata |
| 0062_workout_sync | Workout sync metadata |
| 0063_academic_sync | Studies and Timetable sync metadata |
| 0064_note_sync | Note sync metadata |
| 0065_agenda_sync | Calendar sync metadata |
| 0066_writing_sync | Writing sync metadata |
| 0067_organization_sync | Organization sync metadata |
| 0068_product_metrics | Product metric events and the account's preference |
| 0069_assistant_conversations | Private Assistant conversations |
| 0070_rhythm_recognition | Rhythm day recognitions and milestones |
| 0071_reading_tracks | Reading progress per person |
| 0072_reading_track_sync | Sync metadata for reading progress |
| 0073_finance_charge_kind | Distinguishes bills and one-off charges from subscriptions |
| 0074_finance_subscription_payments | Payment history of a charge |
| 0075_assistant_runs | Assistant runs, attachments, sources and budget |
| 0076_linho_premium_claims | Keeps `neutro` for accounts that used it before it became paid |
| 0077_billing_lifecycle | Serializes checkout and account deletion |
| 0078_native_auth | Codes for signing in from the native app |
| 0079_onboarding_metrics | First visit to each onboarding stage |
| 0080_onboarding_actions | Action-based onboarding events |
| 0081_statistics | Statistics coverage and Rhythm schedule history |
| 0082_native_subscriptions | Store purchases verified on the server |
| 0083_google_calendar_native_return | Google Calendar OAuth return to the native app |
| 0084_onboarding_journey_metrics | Third version of the onboarding funnel |
| 0085_account_progress | Onboarding completion and dismissed hints move to the account |
| 0086_statistics_history | Statistics include completions from before 0081 |
| 0087_statistics_rhythm_names | Encrypted snapshots of practice names, which survive removal |
| 0088_reading_library | Independent Reading library |
| 0089_finance_card_statements | Card statement amount and payment by due month |
| 0090_finance_subscription_end | End date of a recurring charge |
| 0091_google_calendar_native_pending | A native connection stays pending until the app claims it |
| 0092_apple_tokens | Encrypted Apple token, used only to revoke access on account deletion |
| 0093_finance_installment_total | Total of an installment purchase |
| 0094_metrics_internal_last_seen | Date of last access and internal account flag |
| 0097_auth_tokens_login_unlock | Code that unlocks password sign-in |
| 0098_auth_tokens_reset_code | Password reset by code |
| 0099_assistant_free_conversations | Monthly Assistant quota on the free plan |
| 0100_push_daily_reminders | Web push subscriptions and daily reminder |
| 0101_notification_mutes | Notifications muted per item |
| 0102_price_country | Pricing country of the account |
| 0103_calendar_subscriptions | Calendars subscribed by iCal link |
| 0104_calendar_feeds | Published calendar feeds |
| 0105_admin_views | Read-only views for operational questions |
| 0106_account_streak | Account streak |
| 0107_streak_freezes | Streak freezes and recovery |
| 0108_account_level | Highest level reached |
| 0109_daily_missions | Daily missions |
| 0110_weekly_cards | Weekly card |
| 0111_friends | Friends and friend invitations |
| 0112_premium_rewards | Rewards for consistency |
| 0113_friend_nudges | Nudges between friends |
| 0114_writing_days | Days on which the person wrote in the Notebook |
| 0115_account_milestones | Streak milestones |
| 0116_today_priorities | Up to three priorities for the day |
| 0117_nudge_push | Preference for receiving nudges by web push |
| 0118_note_images | Private Notebook images, stored in chunks |
| 0119_finance_book_budgets | Monthly budget by category |
| 0120_week_xp | XP of the current week, for the friends' view |
| 0121_duo_weeks | Weekly challenge in pairs |
| 0122_native_subscription_pinned | Pins the subscription row of a store review account |
| 0123_xp_spends | XP exchanged for freezes |
| 0124_streak_covers | Days covered by a planned pause or by support |
| 0125_user_avatar | Chosen avatar |
| 0126_support_tickets | Support tickets and replies |
| 0127_founder_batch | 2027 founder batch: Pix requests, email sends and opt-outs |
| 0128_friend_invite_persistent | Friend invitation link that no longer changes on every tap |
| 0129_share_requests | Request to share a source with a friend |
