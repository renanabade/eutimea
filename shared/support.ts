// shared/support.ts — contratos compartilhados da central de suporte (frontend + Worker).

import { z } from "zod";
import { SUPPORT_MESSAGE_MAX, SUPPORT_MESSAGE_MIN, SUPPORT_SUBJECT_MAX, SUPPORT_SUBJECT_MIN } from "./limits";

export const SUPPORT_CATEGORIES = ["bug", "account", "billing", "feature", "other"] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

export const SUPPORT_STATUSES = ["open", "in_progress", "waiting_user", "resolved", "closed"] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export type SupportAuthorRole = "user" | "support";

export interface SupportTicketSummary {
  id: string;
  protocol: string;
  category: SupportCategory;
  subject: string;
  status: SupportStatus;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  message_count: number;
  last_author_role: SupportAuthorRole | null;
}

export interface SupportTicketMessage {
  id: string;
  ticket_id: string;
  author_role: SupportAuthorRole;
  body: string;
  created_at: string;
}

export interface SupportTicketDetail {
  id: string;
  protocol: string;
  category: SupportCategory;
  subject: string;
  status: SupportStatus;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface ModSupportTicketSummary extends SupportTicketSummary {
  user_id: string | null;
  contact_email: string | null;
  contact_name: string | null;
  user_display_name: string | null;
  user_locale: string | null;
}

export interface ModSupportTicketDetail extends ModSupportTicketSummary {
  app_context: string | null;
}

export interface ModSupportTicketCounts {
  open: number;
  in_progress: number;
  waiting_user: number;
  resolved: number;
  closed: number;
  all: number;
}

const subjectSchema = z.string().trim().min(SUPPORT_SUBJECT_MIN).max(SUPPORT_SUBJECT_MAX);

const messageSchema = z.string().trim().min(SUPPORT_MESSAGE_MIN).max(SUPPORT_MESSAGE_MAX);

export const supportCategorySchema = z.enum(SUPPORT_CATEGORIES);
export const supportStatusSchema = z.enum(SUPPORT_STATUSES);

export const createSupportTicketSchema = z.object({
  category: supportCategorySchema,
  subject: subjectSchema,
  message: messageSchema,
  app_context: z.string().trim().max(1000).optional(),
});

export const createPublicSupportTicketSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().max(80).optional(),
  category: supportCategorySchema,
  subject: subjectSchema,
  message: messageSchema,
  locale: z.string().trim().max(16).optional(),
  turnstile_token: z.string().max(4096).optional(),
});

export const replySupportTicketSchema = z.object({
  body: z.string().trim().min(1).max(SUPPORT_MESSAGE_MAX),
});

export const modReplySupportTicketSchema = z.object({
  body: z.string().trim().min(1).max(SUPPORT_MESSAGE_MAX),
  status: supportStatusSchema.optional(),
  notify_email: z.boolean().optional(),
});

export const modUpdateTicketStatusSchema = z.object({
  status: supportStatusSchema,
});
