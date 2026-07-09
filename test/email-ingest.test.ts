import { describe, expect, it } from 'vitest'
import { normalizeEmailAddress } from '../src/addresses'
import { findImageAttachments } from '../src/email-ingest'

describe('email ingest helpers', () => {
  it('normalizes envelope and header-style addresses', () => {
    expect(normalizeEmailAddress('Sender@Example.com')).toBe('sender@example.com')
    expect(normalizeEmailAddress('Reolink Camera <Sender@Example.com>')).toBe('sender@example.com')
  })

  it('keeps only jpeg and png attachments', () => {
    const jpg = new Uint8Array([1, 2, 3])
    const png = new Uint8Array([4, 5, 6])
    const mp4 = new Uint8Array([7, 8, 9])
    const attachments = findImageAttachments([
      { filename: 'a.jpg', mimeType: 'image/jpeg', disposition: 'attachment', content: jpg },
      { filename: 'b.png', mimeType: 'image/png', disposition: 'attachment', content: png },
      { filename: 'c.mp4', mimeType: 'video/mp4', disposition: 'attachment', content: mp4 },
    ])

    expect(attachments).toEqual([
      { filename: 'a.jpg', contentType: 'image/jpeg', content: jpg },
      { filename: 'b.png', contentType: 'image/png', content: png },
    ])
  })
})
