import { describe, expect, it } from 'vitest'
import { redact, REDACTED, REDACT_RULESET_VERSION } from '../src'

const once = (input: string) => {
  const r = redact(input)
  // Idempotent: a second pass changes nothing and counts nothing.
  expect(redact(r.text)).toEqual({ text: r.text, count: 0 })
  return r
}

describe('1.5: token shapes', () => {
  it('masks GitLab tokens', () => {
    for (const tok of ['glpat-abcdefghij0123456789', 'glpat-AbC_dE-fGhIjKlMnOpQrStUv.01.0w1abc2de', 'gldt-abcdefghij0123456789', 'glrt-abcdefghij0123456789']) {
      expect(once(`git clone https://oauth2@gitlab.example.com/x.git # ${tok}`).text).toContain(`# ${REDACTED}`)
    }
    // A bare prefix or a short word is not a token.
    expect(redact('see glpat-short and xglpat-abcdefghij0123456789').count).toBe(0)
  })

  it('masks Slack webhook URLs and keeps the host', () => {
    // Built at run time so the fixture does not look like a real webhook to secret scanners.
    const hook = ['https://hooks', 'slack', 'com/services/'].join('.')
    const r = once(`curl -X POST ${hook}${['T0', 'B0', 'x'.repeat(24)].join('/')} -d @msg.json`)
    expect(r.text).toBe(`curl -X POST ${hook}${REDACTED} -d @msg.json`)
    expect(r.count).toBe(1)
    expect(once(`"url": "${hook.replace('services', 'workflows')}T01/A02/123/abcDEF456"`).text).not.toContain('abcDEF456')
  })

  it('masks a whole PGP private key block, headers included', () => {
    const block = ['-----BEGIN PGP PRIVATE KEY BLOCK-----', 'Version: GnuPG v2', '', 'lQOYBGVxyzABCDEFGHIJKLMNOP', 'QRSTUVWXYZ0123456789abcdef==', '=AbCd', '-----END PGP PRIVATE KEY BLOCK-----'].join('\n')
    const r = once(`before\n${block}\nafter`)
    expect(r.text).toBe(`before\n-----BEGIN PGP PRIVATE KEY BLOCK----- ${REDACTED} -----END PGP PRIVATE KEY BLOCK-----\nafter`)
    expect(r.count).toBe(1)
  })

  it('masks a PGP private key cut off before its END line', () => {
    const r = once('gpg --export-secret-keys -a\n-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBGVxyzABCDEFGHIJKLMNOP\nQRSTUVWXYZ0123')
    expect(r.text).toBe(`gpg --export-secret-keys -a\n-----BEGIN PGP PRIVATE KEY BLOCK----- ${REDACTED}`)
  })

  it('masks a PGP private key body whose BEGIN line was cut off', () => {
    const r = once('lQOYBGVxyzABCDEFGHIJKLMNOP\nQRSTUVWXYZ0123456789abcdef==\n=AbCd\n-----END PGP PRIVATE KEY BLOCK-----\nafter')
    expect(r.text).toBe(`${REDACTED}\n-----END PGP PRIVATE KEY BLOCK-----\nafter`)
  })

  it('leaves a PGP public key alone', () => {
    const pub = '-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmQENBFVxyzABCDEFGHIJ\n-----END PGP PUBLIC KEY BLOCK-----'
    expect(redact(pub)).toEqual({ text: pub, count: 0 })
  })
})

describe('1.5: redaction edge cases', () => {
  it.each([
    ['enable password my secret phrase', `enable password ${REDACTED}`],
    ['enable secret two words', `enable secret ${REDACTED}`],
    ['R1(config)#enable password with spaces here', `R1(config)#enable password ${REDACTED}`],
    ['enable password level 15 Two Words', `enable password level 15 ${REDACTED}`],
    ['enable password 7 0822455D0A16', `enable password 7 ${REDACTED}`],
    ['enable password 8Ry2YjIyt7RRXU24 encrypted', `enable password ${REDACTED} encrypted`],
    ['enable password Abc def level 15 encrypted', `enable password ${REDACTED} level 15 encrypted`],
    ['enable password ($sha512@5000@aaa) pbkdf2', `enable password ${REDACTED} pbkdf2`]
  ])('enable password with spaces: %j', (input, expected) => {
    const r = once(input)
    expect(r.text).toBe(expected)
    expect(r.count).toBe(1)
  })

  it.each([
    ['set system ntp authentication-key 1 type md5 value Cleartext9', `set system ntp authentication-key 1 type md5 value ${REDACTED}`],
    ['set system ntp authentication-key 1 type sha1 value "Quoted Secret"', `set system ntp authentication-key 1 type sha1 value ${REDACTED}`],
    ['set system ntp authentication-key 2 value Plain', `set system ntp authentication-key 2 value ${REDACTED}`],
    ['set system ntp authentication-key 1 type md5 value "$9$abcdEFGh"', `set system ntp authentication-key 1 type md5 value "${REDACTED}"`],
    ['    authentication-key 1 type md5 value "$9$abcdEFGh"; ## SECRET-DATA', `    authentication-key 1 type md5 value "${REDACTED}"; ## SECRET-DATA`],
    // The IOS form is unchanged.
    ['ntp authentication-key 1 md5 121A0C0411045D5679 7', `ntp authentication-key 1 md5 ${REDACTED} 7`]
  ])('Junos authentication-key … value X: %j', (input, expected) => {
    const r = once(input)
    expect(r.text).toBe(expected)
    expect(r.count).toBe(1)
  })

  it('bumped the ruleset version so stored audit rows are redacted again', () => {
    expect(REDACT_RULESET_VERSION).toBeGreaterThanOrEqual(4)
  })
})

describe('1.5: new rules stay linear on adversarial input', () => {
  const MB = 1024 * 1024
  const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB)
  it.each([
    'enable password ',
    'enable secret a ',
    'authentication-key 1 type md5 ',
    'authentication-key 1 value ',
    'hooks.slack.com/services/',
    'glpat-',
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\n',
    '-----END PGP PRIVATE KEY BLOCK-----\nabc\n'
  ])('1 MB of %j redacts in well under a second', (unit) => {
    for (const text of [fill(unit), fill(unit.replace(/ /g, '\n'))]) {
      const t = performance.now()
      redact(text)
      expect(performance.now() - t).toBeLessThan(400)
    }
  })
})
