// shared/limits.ts: sane creation limits (guard against database bloat and bug loops).
// Generous for a personal organizer; low enough to prevent abuse or a looping bug.
// Product backlog §1: "limits on creating categories, items inside something, etc."

export const LIMITS = {
  categories: 80, // areas + subareas per user
  sources: 200, // sources per user
  itemsPerSource: 500, // items inside a source
  notePages: 500, // Writing folders + pages per user
  agendaEvents: 1000, // calendar series/events per user (recurrence does not write N rows)
  calendarSubscriptionsFree: 3, // calendars subscribed by iCal link without premium (#75)
  calendarSubscriptionsPremium: 20, // with premium
  subscriptionEvents: 2000, // events per subscription, apart from own agendaEvents
  agendaExceptions: 4000, // exceptions per user (~4 per event at the cap; "this day" is rare)
  suggestionsPerDay: 30, // suggestions per user in 24h: anti-flood cap, generous for real use
  supportTicketsPerDay: 10, // support tickets per account in 24h
  supportRepliesPerDay: 30, // replies on tickets per account in 24h
  membersPerSource: 10, // guests on a shared source (household/group/party; not a social network)
  liveInvitesPerUser: 50, // live invite links a user can keep (anti link spam)
  scenarios: 12, // EXTRA routines beyond Routine 1 (routine profiles: home/travel/etc.)
  financeSubscriptions: 200, // recurring subscriptions per account: roomy for real use, anti-abuse cap
  financeBooks: 12, // separate Finance books (Personal, Business, Travel…), same spirit as `scenarios`
  financeAccounts: 40, // accounts + cards inside ONE book; nobody has 40, and 40 is already absurd
  financeTransactions: 20000, // transactions per account: years of real use, anti-loop cap
} as const;

// Maximum size of a suggestion text (chars). Generous for venting, short enough to
// block pasting a book or abusing the field.
export const SUGGESTION_MAX_LENGTH = 2000;

export const SUPPORT_SUBJECT_MIN = 3;
export const SUPPORT_SUBJECT_MAX = 140;
export const SUPPORT_MESSAGE_MIN = 10;
export const SUPPORT_MESSAGE_MAX = 4000;

// Shopping list: sane caps on price and quantity per item (guard against field overflow/abuse).
// Generous for any real market purchase; low enough to block absurd values.
export const SHOPPING_MAX_PRICE = 1_000_000; // per unit, in the user's currency (BRL by default)
export const SHOPPING_MAX_QTY = 9999; // units of the same item

export type LimitKind =
  | "categories"
  | "sources"
  | "items"
  | "notePages"
  | "agendaEvents"
  | "agendaExceptions"
  | "suggestions"
  | "supportTickets"
  | "members"
  | "invites";
