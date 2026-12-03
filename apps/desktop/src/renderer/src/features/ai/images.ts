import { IMAGE_LIMITS, IMAGES_POLICY_OFF, noVisionMessage, type AgentImage, type ImageMediaType } from '@shared/images'
import { isAccount, modelFor } from '@shared/providers'
import type { AiHealth, Settings } from '@shared/types'
import { useTrust } from '../trust/store'
import { useDrafts } from './drafts'

/**
 * Images attached to a question (paste, drop or "Attach image"). Each is decoded, downscaled so
 * its long side is at most 1,568 px, and re-encoded here: as PNG (crisp text in screenshots), or
 * as JPEG when that is clearly smaller (photos). Re-encoding drops EXIF and location metadata.
 * Main checks the result again (llm/images.ts). Only data: URLs are drawn: the CSP has no blob:.
 */

export interface DraftImage {
  id: string
  mediaType: ImageMediaType
  /** Base64, no prefix: what is sent. */
  data: string
  width: number
  height: number
  /** A small JPEG data: URL for the chip and the transcript. */
  thumb: string
}

/** Larger files are not decoded at all (a 40 MB screenshot is not one anyone means to send). */
const MAX_SOURCE_BYTES = 40 * 1024 * 1024
const THUMB_PX = 160

const toDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('This image cannot be read.'))
    r.readAsDataURL(blob)
  })

function canvasBlob(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('This image cannot be encoded.'))), type, quality))
}

function draw(bitmap: ImageBitmap, width: number, height: number, background?: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This image cannot be read.')
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, width, height)
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, width, height)
  return canvas
}

export const isImageFile = (f: { type: string }): boolean => /^image\//.test(f.type)

/** One file as an attachable image, or an error with a message for the user. */
export async function prepareImage(file: Blob): Promise<DraftImage> {
  if (!isImageFile(file)) throw new Error('Only images can be attached here.')
  if (file.size > MAX_SOURCE_BYTES) throw new Error('This image is larger than 40 MB.')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('This image cannot be read.')
  }
  try {
    let scale = Math.min(1, IMAGE_LIMITS.maxSide / Math.max(bitmap.width, bitmap.height))
    for (let attempt = 0; attempt < 4; attempt++, scale *= 0.75) {
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const pngBlob = await canvasBlob(draw(bitmap, width, height), 'image/png')
      // JPEG has no transparency: drawn on white.
      const jpg = await canvasBlob(draw(bitmap, width, height, '#ffffff'), 'image/jpeg', 0.88)
      // PNG keeps text sharp; JPEG only when it is much smaller (a photo) or PNG is over the limit.
      const blob = pngBlob.size <= IMAGE_LIMITS.maxBytes && (file.type !== 'image/jpeg' || pngBlob.size <= jpg.size) && pngBlob.size <= jpg.size * 3 ? pngBlob : jpg
      if (blob.size > IMAGE_LIMITS.maxBytes) continue
      const url = await toDataUrl(blob)
      const thumbScale = Math.min(1, THUMB_PX / Math.max(width, height))
      const thumb = draw(bitmap, Math.max(1, Math.round(width * thumbScale)), Math.max(1, Math.round(height * thumbScale)), '#ffffff').toDataURL('image/jpeg', 0.8)
      return { id: crypto.randomUUID(), mediaType: blob === pngBlob ? 'image/png' : 'image/jpeg', data: url.slice(url.indexOf(',') + 1), width, height, thumb }
    }
    throw new Error('This image is too large to send, even scaled down.')
  } finally {
    bitmap.close()
  }
}

/** What main receives for a draft image. */
export const wireImage = (i: DraftImage): AgentImage => ({ mediaType: i.mediaType, data: i.data })

/**
 * Add image files to a draft (a tab's, or WORKSPACE_DRAFT): the team policy first, then at most IMAGE_LIMITS.perMessage
 * images. A problem shows under the composer (`imageNote`); nothing is dropped without saying so.
 */
export async function attachImages(draftKey: string, files: readonly File[]): Promise<void> {
  const drafts = useDrafts.getState()
  const note = (imageNote: string | undefined) => useDrafts.getState().edit(draftKey, { imageNote })
  const images = files.filter(isImageFile)
  if (!images.length) return
  if (useTrust.getState().policy.locks.assistantImagesDisabled) return note(IMAGES_POLICY_OFF)
  const have = drafts.byTab[draftKey]?.images?.length ?? 0
  const room = Math.max(0, IMAGE_LIMITS.perMessage - have)
  const take = images.slice(0, room)
  let problem = images.length > room ? `At most ${IMAGE_LIMITS.perMessage} images per message: ${images.length - room === 1 ? 'one was' : `${images.length - room} were`} not attached.` : undefined
  const ready: DraftImage[] = []
  for (const f of take) {
    try {
      ready.push(await prepareImage(f))
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    }
  }
  const current = useDrafts.getState().byTab[draftKey]?.images ?? []
  useDrafts.getState().edit(draftKey, { images: [...current, ...ready].slice(0, IMAGE_LIMITS.perMessage), imageNote: problem })
}

/**
 * Whether the selected model reads images, when the window can tell: false for the account
 * clients, and for an Ollama model whose health check did not list "vision"; null when unknown
 * (main decides, and refuses before sending).
 */
export function visionOf(settings: Settings, health: AiHealth | null): boolean | null {
  if (isAccount(settings.aiProvider)) return false
  if (settings.aiProvider === 'ollama') {
    if (!health || !health.ok || health.provider !== 'ollama' || health.model !== settings.ollamaModel) return null
    return health.vision === true
  }
  return true
}

/** The composer's refusal before send, or null. */
export function visionBlock(settings: Settings | null, health: AiHealth | null): string | null {
  if (!settings) return null
  return visionOf(settings, health) === false ? noVisionMessage(modelFor(settings.aiProvider, settings)) : null
}
