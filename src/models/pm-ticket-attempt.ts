import { z } from 'zod'

// One PM ticket creation that is not finished yet, per project key. A run that failed or
// timed out may still have created its ticket, and a ticket cannot be deleted, so the
// attempt is kept (also across restarts) until a submit succeeds with it: a retry carries
// the same `ref` and the time of the FIRST try, which lets the run find that ticket.
export const pmTicketAttemptSchema = z.object({
  id: z.string(), // the project's issue key prefix
  ref: z.string(), // also the id of the daily task the ticket becomes
  firstTryAt: z.string(), // ISO time
  text: z.string(), // the prompt as submitted
  // The ticket, once known: its terminal has not opened yet. Null = outcome unknown.
  created: z
    .object({
      key: z.string(),
      taskId: z.string(),
      projectId: z.string(),
      release: z.string().nullable(),
      title: z.string(),
      slug: z.string()
    })
    .nullable()
})

export type PmTicketAttempt = z.infer<typeof pmTicketAttemptSchema>

// Live collection, persisted into the single crafterm-state.json; pmTicketAttemptRepo
// operates on this array (stable reference).
export const pmTicketAttempts: PmTicketAttempt[] = []

export function setPmTicketAttempts(next: PmTicketAttempt[]): void {
  pmTicketAttempts.length = 0
  pmTicketAttempts.push(...next)
}
