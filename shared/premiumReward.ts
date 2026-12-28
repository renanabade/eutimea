// shared/premiumReward.ts: PREMIUM DAYS AS A REWARD (ARCHITECTURE.md §13), in the style of the
// "reverse trial" and Microsoft Rewards: the person tries the paid tier through consistency. Pure core.
//
// The whole rule (2026-11-03 product decision):
//
//   • Every 4 completed weekly cards, one reward.
//   • Free users get 7 days of Premium; those who already have Premium get 2 freezes.
//   • At most one reward every 90 days. Nothing is sold, and at the end of the 7 days nothing is lost:
//     only the Premium preview becomes limited again.
//   • The measurement (who subscribed within 30 days after) comes from premium_rewards.

/**
 * Turned off at the launch of the redesign (2026-11-10 product decision): expiring Premium is
 *  felt as a loss and is too close to the reverse trial. With the flag off, the reward for the
 *  4 cards is freezes for everyone. Whoever already earned Premium days keeps them until they
 *  expire; the table and the rule stay, to reassess with 30 days of production.
 */
export const PREMIUM_DAYS_REWARD_ENABLED = false;

export const CARDS_PER_REWARD = 4;
export const REWARD_PREMIUM_DAYS = 7;
export const REWARD_FREEZES = 2;
export const REWARD_COOLDOWN_DAYS = 90;

function shiftDay(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export interface RewardState {
  /** Completed weekly cards, in total. */
  cards: number;
  /** Rewards already given (of any type) and the day of the last one. */
  rewards: number;
  lastRewardOn: string | null;
  today: string;
}

/** Cards still missing for the next reward (0 = the cards already unlock it). */
export function cardsToNextReward(state: RewardState): number {
  return Math.max(0, (state.rewards + 1) * CARDS_PER_REWARD - state.cards);
}

/** Day from which the next reward can be given (null = no wait). */
export function rewardCooldownUntil(state: RewardState): string | null {
  if (!state.lastRewardOn) return null;
  const until = shiftDay(state.lastRewardOn, REWARD_COOLDOWN_DAYS);
  return until > state.today ? until : null;
}

export function rewardDue(state: RewardState): boolean {
  return cardsToNextReward(state) === 0 && rewardCooldownUntil(state) === null;
}

/** Last day (inclusive) of the Premium days granted today. */
export function premiumRewardUntil(today: string): string {
  return shiftDay(today, REWARD_PREMIUM_DAYS - 1);
}
