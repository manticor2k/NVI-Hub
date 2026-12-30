import { describe, expect, it } from 'vitest'
import { decodeAttachmentDataUrl, sanitizeAttachmentFileName } from './safe'

const base64 = (value: string): string => Buffer.from(value).toString('base64')

describe('decodeAttachmentDataUrl', () => {
  it('decodes an allowed document data URL', () => {
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${base64('docx')}`
    const decoded = decodeAttachmentDataUrl(dataUrl)
    expect(decoded?.mime).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )
    expect(decoded?.buffer.toString('utf8')).toBe('docx')
  })

  it('rejects executable and active formats', () => {
    expect(decodeAttachmentDataUrl(`data:text/html;base64,${base64('<b>x</b>')}`)).toBeNull()
    expect(decodeAttachmentDataUrl(`data:application/javascript;base64,${base64('alert(1)')}`)).toBeNull()
    expect(decodeAttachmentDataUrl(`data:image/svg+xml;base64,${base64('<svg/>')}`)).toBeNull()
  })

  it('rejects non-base64 and oversized payloads', () => {
    expect(decodeAttachmentDataUrl('data:text/plain,hello')).toBeNull()
    const huge = 'A'.repeat(Math.ceil((16 * 1024 * 1024 * 4) / 3) + 8)
    expect(decodeAttachmentDataUrl(`data:application/octet-stream;base64,${huge}`)).toBeNull()
  })
})

describe('sanitizeAttachmentFileName', () => {
  it('removes path separators and control characters', () => {
    expect(sanitizeAttachmentFileName('C:/tmp\\журнал\u0000.docx')).toBe('C__tmp_журнал.docx')
    expect(sanitizeAttachmentFileName('...')).toBe('attachment')
    expect(sanitizeAttachmentFileName('')).toBe('attachment')
  })

  it('limits the suggested name length', () => {
    expect(sanitizeAttachmentFileName('a'.repeat(200)).length).toBe(120)
  })
})
