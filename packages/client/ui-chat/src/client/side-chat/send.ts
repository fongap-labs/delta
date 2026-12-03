import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'

/** Sends plain text through the session's ordinary submission and prompt lifecycle.
 * @param session - Session receiving the side-chat text.
 * @param text - plain text to submit.
 */
export async function submitSideChatText(session: SessionFace, text: string): Promise<void> {
  const submission = session.beginSubmission({ mode: 'queue', text, attachments: [] })
  try {
    const result = await session.prompt([{ type: 'text', text }], 'queue', undefined, submission.requestId)
    if (!result.ok) throw new Error('Session refused the prompt')
  } catch (error) {
    submission.abandon()
    throw error
  }
}
