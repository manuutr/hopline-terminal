import { PERSONA_LIMITS, RETIRED_AVATARS, type BuiltinAvatar } from '@shared/persona'
import aira from '../../assets/avatars/aira.webp'
import reviewer from '../../assets/avatars/reviewer.webp'
import teacher from '../../assets/avatars/teacher.webp'
import terse from '../../assets/avatars/terse.webp'
import bgp from '../../assets/avatars/bgp.webp'
import wireless from '../../assets/avatars/wireless.webp'
import mop from '../../assets/avatars/mop.webp'
import rollback from '../../assets/avatars/rollback.webp'
import firewall from '../../assets/avatars/firewall.webp'
import handover from '../../assets/avatars/handover.webp'

/**
 * The built-in persona avatars, keyed by id (`builtin:aira`…): the mascot family, one illustrated
 * animal per job (ten since 1.8.1), original art made for Netaira (docs/design/VISUAL-DIRECTION.md, "Mascots"). Each
 * is a 256 px WebP tile with a pastel ground and 22% rounded corners, transparent outside them;
 * PersonaAvatar clips to the same shape. They are bigger than Vite's inline limit, so the build
 * emits them as hashed files under the renderer's own origin ('self' in the CSP's img-src).
 */
export const AVATARS: Record<BuiltinAvatar, { src: string; label: string }> = {
  'builtin:aira': { src: aira, label: 'Aira' },
  'builtin:reviewer': { src: reviewer, label: 'Reviewer' },
  'builtin:teacher': { src: teacher, label: 'Teacher' },
  'builtin:terse': { src: terse, label: 'Terminal' },
  'builtin:bgp': { src: bgp, label: 'BGP' },
  'builtin:wireless': { src: wireless, label: 'Wireless' },
  'builtin:mop': { src: mop, label: 'MOP' },
  'builtin:rollback': { src: rollback, label: 'Rollback' },
  'builtin:firewall': { src: firewall, label: 'Firewall' },
  'builtin:handover': { src: handover, label: 'Handover' },
}

/** The image for a persona's avatar: a built-in, an uploaded PNG data URL, or Aira's for anything else. */
export function avatarSrc(avatar: string | undefined): string {
  if (avatar && avatar in RETIRED_AVATARS) return AVATARS[RETIRED_AVATARS[avatar]!].src
  if (avatar && avatar in AVATARS) return AVATARS[avatar as BuiltinAvatar].src
  if (avatar && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(avatar)) return avatar
  return AVATARS['builtin:aira'].src
}

/**
 * An uploaded picture as a square PNG data URL, centre-cropped and drawn at 96 px (then smaller if
 * the PNG would pass the 24 KB cap). Main checks the result again (signature, size, dimensions).
 * The crop stays a full square, not pre-rounded: PersonaAvatar rounds every avatar the same way when
 * it draws it, so an upload matches the mascot tiles at every size, and the stored PNG has no
 * transparent corners to fight a later shape change.
 */
export async function downscaleAvatar(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const sx = (bitmap.width - side) / 2
    const sy = (bitmap.height - side) / 2
    for (const px of [PERSONA_LIMITS.avatarPx, 80, 64, 48]) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = px
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('This picture cannot be read.')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, px, px)
      const url = canvas.toDataURL('image/png')
      const bytes = Math.floor(((url.length - url.indexOf(',') - 1) * 3) / 4)
      if (bytes <= PERSONA_LIMITS.avatarBytes) return url
    }
    throw new Error('This picture is too detailed for an avatar. Try a simpler image.')
  } finally {
    bitmap.close()
  }
}
