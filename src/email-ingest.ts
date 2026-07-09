import PostalMime from 'postal-mime'
import { normalizeEmailAddress } from './addresses'
import { ingestImage } from './storage'
import { parseEmailDate } from './time'
import type { CameraTrapEnv, IncomingImage, RuntimeConfig } from './types'

type ParsedEmail = Awaited<ReturnType<typeof PostalMime.parse>>
type ParsedAttachment = ParsedEmail['attachments'][number]

export type EmailIngestResult = {
  acceptedImages: number
  duplicateImages: number
  ignoredAttachments: number
}

export async function handleCameraEmail(
  message: ForwardableEmailMessage,
  env: CameraTrapEnv,
  config: RuntimeConfig
): Promise<EmailIngestResult> {
  const sourceEmailFrom = normalizeEmailAddress(message.from)
  const sourceEmailTo = normalizeEmailAddress(message.to)
  const camera = config.camerasByEmail.get(sourceEmailTo)

  if (!camera) {
    message.setReject('Unknown camera trap recipient.')
    return { acceptedImages: 0, duplicateImages: 0, ignoredAttachments: 0 }
  }

  if (!config.allowedSenderEmails.has(sourceEmailFrom)) {
    message.setReject('Unknown camera trap sender.')
    return { acceptedImages: 0, duplicateImages: 0, ignoredAttachments: 0 }
  }

  if (message.rawSize > config.maxEmailBytes) {
    message.setReject('Camera trap email is too large.')
    return { acceptedImages: 0, duplicateImages: 0, ignoredAttachments: 0 }
  }

  const raw = await new Response(message.raw).arrayBuffer()
  const parsed = await PostalMime.parse(raw)
  const sourceEmailDate = parseEmailDate(message.headers.get('date'), new Date())
  const imageAttachments = findImageAttachments(parsed.attachments)
  let acceptedImages = 0
  let duplicateImages = 0

  for (const attachment of imageAttachments) {
    const incomingImage: IncomingImage = {
      camera,
      sourceEmailMessageId: message.headers.get('message-id') ?? parsed.messageId ?? null,
      sourceEmailFrom,
      sourceEmailTo,
      sourceEmailSubject: parsed.subject || message.headers.get('subject'),
      sourceEmailDate,
      attachmentFilename: attachment.filename,
      contentType: attachment.contentType,
      content: attachment.content,
    }
    const result = await ingestImage(env, config, incomingImage)

    if (result.status === 'queued') {
      acceptedImages += 1
    } else {
      duplicateImages += 1
    }
  }

  return {
    acceptedImages,
    duplicateImages,
    ignoredAttachments: parsed.attachments.length - imageAttachments.length,
  }
}

export type ImageAttachment = {
  filename: string | null
  contentType: IncomingImage['contentType']
  content: Uint8Array
}

export function findImageAttachments(attachments: ParsedAttachment[]): ImageAttachment[] {
  const images: ImageAttachment[] = []

  for (const attachment of attachments) {
    const contentType = readImageContentType(attachment)
    const content = readAttachmentContent(attachment)

    if (!contentType || !content || content.byteLength === 0) {
      continue
    }

    images.push({
      filename: readAttachmentFilename(attachment),
      contentType,
      content,
    })
  }

  return images
}

function readImageContentType(attachment: ParsedAttachment): IncomingImage['contentType'] | null {
  const value = typeof attachment.mimeType === 'string' ? attachment.mimeType.toLowerCase() : ''

  if (value === 'image/jpeg' || value === 'image/jpg') {
    return 'image/jpeg'
  }

  if (value === 'image/png') {
    return 'image/png'
  }

  return null
}

function readAttachmentContent(attachment: ParsedAttachment) {
  const content = attachment.content

  if (content instanceof Uint8Array) {
    return content
  }

  if (content instanceof ArrayBuffer) {
    return new Uint8Array(content)
  }

  return null
}

function readAttachmentFilename(attachment: ParsedAttachment) {
  return typeof attachment.filename === 'string' && attachment.filename.trim() ? attachment.filename.trim() : null
}
