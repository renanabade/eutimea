// worker/writing/days.ts — o dia de escrita do Caderno (migration 0114, ARCHITECTURE.md §13).
// Escrever é mexer no corpo de uma página; renomear, mover e cifrar não contam. O crédito é
// gravado DEPOIS da escrita aceita, e uma falha nele nunca impede salvar a página.
import { localDay } from "../lib/accountStreak";

export function writesBody(data: { body?: string; body_enc?: string | null }): boolean {
  return (data.body !== undefined && data.body !== "") || (data.body_enc !== undefined && data.body_enc !== null);
}

export async function creditWritingDay(db: D1Database, writerId: string, now = new Date()): Promise<void> {
  try {
    const user = await db
      .prepare("SELECT time_zone FROM users WHERE id = ?1")
      .bind(writerId)
      .first<{ time_zone: string | null }>();
    await db
      .prepare("INSERT OR IGNORE INTO writing_days(user_id,local_date) VALUES (?1,?2)")
      .bind(writerId, localDay(now, user?.time_zone ?? null))
      .run();
  } catch (error) {
    console.warn("writing_day_credit_failed", error instanceof Error ? error.message : "unknown");
  }
}
