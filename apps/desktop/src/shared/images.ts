/**
 * Images in the assistant chat (paste, drop or "Attach image"): the limits both sides apply, and
 * the one-line notice shown wherever an image is attached. Pure: no Node or DOM APIs.
 *
 * The renderer decodes, downscales and re-encodes every image before it is attached (which also
 * drops EXIF and location metadata); main checks the bytes again (llm/images.ts) and refuses
 * anything else.
 */

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number]

/** One image as the renderer sends it with a question (`AgentRequest.images`). */
export interface AgentImage {
  mediaType: ImageMediaType
  /** Base64, no `data:` prefix. */
  data: string
}

export const IMAGE_LIMITS = {
  /** Images per message. */
  perMessage: 4,
  /** The long side after downscaling (Anthropic's standard-tier size, which every vision provider reads well). */
  maxSide: 1568,
  /** Bytes per image after re-encoding. */
  maxBytes: 2 * 1024 * 1024,
  /** Images kept in one conversation's history; older ones become a text placeholder. */
  history: 8
} as const

/** Base64 characters for IMAGE_LIMITS.maxBytes (4 per 3 bytes, padded). */
export const MAX_IMAGE_BASE64 = Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4

/** Shown under the image chips: images bypass the masking text gets. */
export const IMAGE_NOTICE = "Images are sent as they are: text in them (hostnames, IPs, config) isn't masked."

/** The refusal when the model can't read images (main says it before anything is sent; the composer says it before send). */
export const noVisionMessage = (model: string): string => `${model || 'This model'} can't read images. Pick a model that can, or remove the image.`

/** The refusal when earlier images are still in the conversation and the model (switched since) can't read them. */
export const historyNoVisionMessage = (model: string): string => `This conversation has images, and ${model} can't read them. Pick a model that can, or start a new conversation.`

export const IMAGES_POLICY_OFF = 'Image attachments are turned off by your team policy.'

/**
 * Tokens an image is counted as for budgets and context fitting, never its base64 length.
 * Anthropic's current rule: one token per 28×28 px patch (ceil(w/28)×ceil(h/28)), capped at the
 * high-resolution tier's 4,784. At the 1,568 px limit that is at most 3,136, more than the other
 * providers charge for the same image, so the estimate errs on the large side for all of them.
 */
export function imageTokens(width: number, height: number): number {
  const w = Math.max(1, Math.floor(width) || 1)
  const h = Math.max(1, Math.floor(height) || 1)
  return Math.min(4784, Math.ceil(w / 28) * Math.ceil(h / 28))
}

/** The text an image is replaced with once it falls out of the kept history. */
export const removedImageText = (width: number, height: number): string => `[image removed from history: ${width}x${height}]`
