import { PERSONA_LIMITS, type BuiltinAvatar } from '@shared/persona'
import aira from '../../assets/avatars/aira.svg'
import reviewer from '../../assets/avatars/reviewer.svg'
import teacher from '../../assets/avatars/teacher.svg'
import terse from '../../assets/avatars/terse.svg'
import bgp from '../../assets/avatars/bgp.svg'
import interfaces from '../../assets/avatars/interfaces.svg'
import wireless from '../../assets/avatars/wireless.svg'
import vpn from '../../assets/avatars/vpn.svg'
import capture from '../../assets/avatars/capture.svg'
import mop from '../../assets/avatars/mop.svg'
import rollback from '../../assets/avatars/rollback.svg'
import hardening from '../../assets/avatars/hardening.svg'
import firewall from '../../assets/avatars/firewall.svg'
import docs from '../../assets/avatars/docs.svg'
import handover from '../../assets/avatars/handover.svg'
import translator from '../../assets/avatars/translator.svg'

/**
 * The built-in persona avatars, keyed by id (`builtin:aira`…). Original art made for Netaira; swap
 * a file in assets/avatars to change one. Vite serves them as files or data: URLs, both allowed by
 * the renderer's CSP. They are only ever drawn through <img>, so an SVG never runs as a document.
 */
export const AVATARS: Record<BuiltinAvatar, { src: string; label: string }> = {
  'builtin:aira': { src: aira, label: 'Aira' },
  'builtin:reviewer': { src: reviewer, label: 'Reviewer' },
  'builtin:teacher': { src: teacher, label: 'Teacher' },
  'builtin:terse': { src: terse, label: 'Terminal' },
  'builtin:bgp': { src: bgp, label: 'BGP' },
  'builtin:interfaces': { src: interfaces, label: 'Interfaces' },
  'builtin:wireless': { src: wireless, label: 'Wireless' },
  'builtin:vpn': { src: vpn, label: 'VPN' },
  'builtin:capture': { src: capture, label: 'Capture' },
  'builtin:mop': { src: mop, label: 'MOP' },
  'builtin:rollback': { src: rollback, label: 'Rollback' },
  'builtin:hardening': { src: hardening, label: 'Hardening' },
  'builtin:firewall': { src: firewall, label: 'Firewall' },
  'builtin:docs': { src: docs, label: 'Docs' },
  'builtin:handover': { src: handover, label: 'Handover' },
  'builtin:translator': { src: translator, label: 'Translator' }
}

/** The image for a persona's avatar: a built-in, an uploaded PNG data URL, or Aira's for anything else. */
export function avatarSrc(avatar: string | undefined): string {
  if (avatar && avatar in AVATARS) return AVATARS[avatar as BuiltinAvatar].src
  if (avatar && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(avatar)) return avatar
  return AVATARS['builtin:aira'].src
}

/**
 * An uploaded picture as a square PNG data URL, centre-cropped and drawn at 96 px (then smaller if
 * the PNG would pass the 24 KB cap). Main checks the result again (signature, size, dimensions).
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
