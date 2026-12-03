import type { AiraState } from './aira-state'

/**
 * The mascots as two layers (scripts/mascot-cutout.py): a still plate (the tile's ground, with the
 * character's area filled in) and the character cut out over it. The character moves on its own
 * (styles/aira.css, `.aira-rig`); the plate never does, so a breath or a lean reads as the animal
 * moving, not the sticker. An uploaded picture has no layers and stays a flat tile.
 */
const avatarFiles = import.meta.glob<string>('../../assets/avatars/layers/*.webp', { eager: true, import: 'default' })
const airaFiles = import.meta.glob<string>('../../assets/aira/layers/*.webp', { eager: true, import: 'default' })

const pick = (files: Record<string, string>, name: string): string | undefined =>
  Object.entries(files).find(([path]) => path.endsWith('/' + name + '.webp'))?.[1]

export interface Layers {
  plate: string
  fg: string
}

/** A built-in avatar's layers (`builtin:bgp` → bgp-plate, bgp-fg), or undefined (an upload). */
export function avatarLayers(avatar: string | undefined): Layers | undefined {
  const id = avatar?.startsWith('builtin:') ? avatar.slice('builtin:'.length) : undefined
  if (!id) return undefined
  const plate = pick(avatarFiles, id + '-plate')
  const fg = pick(avatarFiles, id + '-fg')
  return plate && fg ? { plate, fg } : undefined
}

/** Aira's nine poses share one ground: one plate, a character layer per pose, and her blink. */
export const AIRA_PLATE = pick(airaFiles, 'idle-plate')!
export const AIRA_POSE_LAYERS: Record<AiraState | 'blink', string> = {
  idle: pick(airaFiles, 'idle-fg')!,
  blink: pick(airaFiles, 'blink-fg')!,
  listening: pick(airaFiles, 'listening-fg')!,
  thinking: pick(airaFiles, 'thinking-fg')!,
  working: pick(airaFiles, 'working-fg')!,
  success: pick(airaFiles, 'success-fg')!,
  warning: pick(airaFiles, 'warning-fg')!,
  error: pick(airaFiles, 'error-fg')!,
  readonly: pick(airaFiles, 'readonly-fg')!
}
