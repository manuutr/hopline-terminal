import { z } from 'zod'
import type { WebContents } from 'electron'
import { WORKSPACE_QUESTION_MAX } from '@shared/workspace-chat'
import { IMAGE_LIMITS } from '@shared/images'
import { handler as h } from '.'
import { AgentImage } from './schemas'
import type { WorkspaceChat } from '../agent/workspace-chat'

/** Images: the same shape and limits as a device question (`AgentRequest.images`); main checks the bytes again. */
export const WorkspaceQuestion = z.strictObject({
  question: z.string().trim().min(1).max(WORKSPACE_QUESTION_MAX),
  images: z.array(AgentImage).min(1).max(IMAGE_LIMITS.perMessage).optional()
})

export function workspaceChatHandlers(create: (wc: WebContents) => WorkspaceChat) {
  const conversations = new WeakMap<WebContents, WorkspaceChat>()
  const chat = (wc: WebContents) => {
    const existing = conversations.get(wc)
    if (existing) return existing
    const conversation = create(wc)
    conversations.set(wc, conversation)
    // Reload and navigation discard the previous renderer's messages and outstanding request.
    const reset = () => conversation.reset()
    wc.on('did-navigate', reset)
    wc.once('destroyed', reset)
    return conversation
  }
  return {
    'workspaceChat:ask': h(WorkspaceQuestion, (req, e) => chat(e.sender).ask(req.question, req.images)),
    'workspaceChat:cancel': h(z.undefined(), (_, e) => conversations.get(e.sender)?.cancel()),
    'workspaceChat:reset': h(z.undefined(), (_, e) => conversations.get(e.sender)?.reset())
  }
}
