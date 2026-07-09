import { loadConfig } from './config'
import { getImageById, updateImageStatus } from './db'
import { handleCameraEmail } from './email-ingest'
import { readCameraMediaContentType } from './media'
import { isProcessImageMessage, processImageMessage, retryDelaySeconds, shouldRetryProcessing } from './processor'
import { handleR2ObjectCreateMessage, isR2ObjectCreateMessage } from './r2-ingest'
import { ingestUploadedCameraMedia } from './storage'
import type { CameraMediaContentType, CameraMediaRole, CameraTrapEnv, ProcessImageMessage, R2ObjectCreateMessage } from './types'

type CameraTrapQueueMessage = ProcessImageMessage | R2ObjectCreateMessage

export default {
  async fetch(request: Request, env: CameraTrapEnv): Promise<Response> {
    const url = new URL(request.url)

    try {
      if (url.pathname === '/health' && request.method === 'GET') {
        const config = loadConfig(env)
        return jsonResponse({ ok: true, service: 'earthranger-camera-trap', classifierMode: config.classifierMode })
      }

      if (url.pathname === '/admin/reprocess' && request.method === 'POST') {
        return await handleAdminReprocess(request, env)
      }

      if (url.pathname === '/ingest/home-assistant' && request.method === 'POST') {
        return await handleHomeAssistantIngest(request, env)
      }

      return jsonResponse({ error: 'not_found', message: 'Route not found.' }, 404)
    } catch (error) {
      console.error(JSON.stringify({ event: 'fetch_error', message: errorMessage(error) }))
      return jsonResponse({ error: 'internal_error', message: 'Unexpected server error.' }, 500)
    }
  },

  async email(message: ForwardableEmailMessage, env: CameraTrapEnv): Promise<void> {
    const config = loadConfig(env)
    const result = await handleCameraEmail(message, env, config)
    console.log(JSON.stringify({ event: 'camera_email_ingested', ...result, from: message.from, to: message.to }))
  },

  async queue(batch: MessageBatch<CameraTrapQueueMessage>, env: CameraTrapEnv): Promise<void> {
    const config = loadConfig(env)

    for (const message of batch.messages) {
      const body = message.body

      if (!isProcessImageMessage(body) && !isR2ObjectCreateMessage(body)) {
        console.error(JSON.stringify({ event: 'invalid_queue_message', messageId: message.id }))
        message.ack()
        continue
      }

      try {
        if (isProcessImageMessage(body)) {
          await processImageMessage(env, config, body)
        } else {
          await handleR2ObjectCreateMessage(env, config, body)
        }

        message.ack()
      } catch (error) {
        const errorText = errorMessage(error)
        const imageId = isProcessImageMessage(body) ? body.imageId : null

        console.error(
          JSON.stringify({
            event: 'camera_image_processing_error',
            messageId: message.id,
            imageId,
            r2ObjectKey: isR2ObjectCreateMessage(body) ? body.object.key : null,
            attempts: message.attempts,
            message: errorText,
          })
        )

        if (shouldRetryProcessing(error, message.attempts)) {
          if (isProcessImageMessage(body)) {
            await updateImageStatus(env.DB, body.imageId, 'queued', errorText)
          }

          message.retry({ delaySeconds: retryDelaySeconds(message.attempts) })
        } else {
          if (isProcessImageMessage(body)) {
            await updateImageStatus(env.DB, body.imageId, 'failed', errorText)
          }

          message.ack()
        }
      }
    }
  },
} satisfies ExportedHandler<CameraTrapEnv, CameraTrapQueueMessage>

async function handleHomeAssistantIngest(request: Request, env: CameraTrapEnv) {
  if (!(await hasValidBearerSecret(request, env.HA_INGEST_SECRET))) {
    return jsonResponse({ error: 'unauthorized', message: 'Invalid Home Assistant ingest secret.' }, 401)
  }

  const config = loadConfig(env)
  const url = new URL(request.url)
  const cameraId = readFirstNonEmpty(url.searchParams.get('camera_id'), request.headers.get('X-Camera-Id'))
  const camera = cameraId ? config.camerasById.get(cameraId) : null

  if (!cameraId || !camera) {
    return jsonResponse({ error: 'invalid_request', message: 'camera_id must match a configured camera.' }, 400)
  }

  const filename = sanitizeFilename(readFirstNonEmpty(url.searchParams.get('filename'), request.headers.get('X-Filename')))
  const contentType = readCameraMediaContentType(filename ?? '', request.headers.get('Content-Type'))

  if (!contentType) {
    return jsonResponse({ error: 'unsupported_media_type', message: 'Upload must be JPEG, PNG, or MP4.' }, 415)
  }

  const contentLength = readContentLength(request.headers.get('Content-Length'))

  if (contentLength !== null && contentLength > config.maxUploadBytes) {
    return jsonResponse({ error: 'payload_too_large', message: 'Upload exceeds MAX_UPLOAD_BYTES.' }, 413)
  }

  const content = new Uint8Array(await request.arrayBuffer())

  if (content.byteLength === 0) {
    return jsonResponse({ error: 'invalid_request', message: 'Upload body is empty.' }, 400)
  }

  if (content.byteLength > config.maxUploadBytes) {
    return jsonResponse({ error: 'payload_too_large', message: 'Upload exceeds MAX_UPLOAD_BYTES.' }, 413)
  }

  const capturedAt = parseOptionalIsoDate(
    readFirstNonEmpty(url.searchParams.get('captured_at'), request.headers.get('X-Captured-At')),
    new Date()
  )
  const captureId = sanitizeCaptureId(readFirstNonEmpty(url.searchParams.get('capture_id'), request.headers.get('X-Capture-Id')))
  const rawMediaRole = readFirstNonEmpty(url.searchParams.get('media_role'), request.headers.get('X-Media-Role'))
  const mediaRole = readMediaRole(rawMediaRole, contentType)

  if (rawMediaRole && !mediaRole) {
    return jsonResponse({ error: 'invalid_request', message: 'X-Media-Role must be thumbnail or video.' }, 400)
  }
  const sourceId = `ha:${camera.id}:${captureId ?? capturedAt}:${mediaRole ?? 'media'}:${filename ?? crypto.randomUUID()}`
  const result = await ingestUploadedCameraMedia(env, config, {
    camera,
    sourceId,
    sourceFrom: 'home-assistant',
    sourceTo: camera.id,
    sourceSubject: 'Home Assistant camera upload',
    sourceDate: capturedAt,
    attachmentFilename: filename,
    contentType,
    content,
    captureId,
    mediaRole,
  })

  console.log(
    JSON.stringify({
      event: 'home_assistant_media_ingested',
      cameraId: camera.id,
      filename,
      contentType,
      captureId,
      mediaRole,
      uploadBytes: content.byteLength,
      resultStatus: result.status,
      imageId: result.imageId,
    })
  )

  return jsonResponse(
    {
      ok: true,
      cameraId: camera.id,
      status: result.status,
      imageId: result.imageId,
      sha256: result.sha256,
      mediaUrl: result.publicUrl,
    },
    result.status === 'queued' || result.status === 'waiting_pair' ? 202 : 200
  )
}

async function handleAdminReprocess(request: Request, env: CameraTrapEnv) {
  if (!(await hasValidBearerSecret(request, env.ADMIN_TRIGGER_SECRET))) {
    return jsonResponse({ error: 'unauthorized', message: 'Invalid admin trigger secret.' }, 401)
  }

  const body = await readJsonBody(request)
  const imageId = typeof body.imageId === 'string' ? body.imageId : null

  if (!imageId) {
    return jsonResponse({ error: 'invalid_request', message: 'imageId is required.' }, 400)
  }

  const image = await getImageById(env.DB, imageId)

  if (!image) {
    return jsonResponse({ error: 'not_found', message: 'Image not found.' }, 404)
  }

  await updateImageStatus(env.DB, image.id, 'queued', null)
  await env.IMAGE_QUEUE.send({ imageId: image.id, cameraId: image.cameraId }, { contentType: 'json' })

  return jsonResponse({ ok: true, imageId: image.id, status: 'queued' }, 202)
}

async function hasValidBearerSecret(request: Request, expected: string | undefined) {
  const header = request.headers.get('Authorization')
  const prefix = 'Bearer '

  if (!expected || !header?.startsWith(prefix)) {
    return false
  }

  return constantTimeEqual(header.slice(prefix.length), expected)
}

async function constantTimeEqual(actual: string, expected: string) {
  const actualBytes = new TextEncoder().encode(actual)
  const expectedBytes = new TextEncoder().encode(expected)
  const maxLength = Math.max(actualBytes.byteLength, expectedBytes.byteLength)
  const paddedActual = new Uint8Array(maxLength)
  const paddedExpected = new Uint8Array(maxLength)

  paddedActual.set(actualBytes)
  paddedExpected.set(expectedBytes)

  const actualDigest = await crypto.subtle.digest('SHA-256', paddedActual)
  const expectedDigest = await crypto.subtle.digest('SHA-256', paddedExpected)
  const actualView = new Uint8Array(actualDigest)
  const expectedView = new Uint8Array(expectedDigest)
  let diff = actualBytes.byteLength ^ expectedBytes.byteLength

  for (let index = 0; index < actualView.byteLength; index += 1) {
    diff |= actualView[index] ^ expectedView[index]
  }

  return diff === 0
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const payload: unknown = await request.json().catch(() => ({}))

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {}
  }

  return payload as Record<string, unknown>
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
    },
  })
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function readFirstNonEmpty(...values: Array<string | null>) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }

  return null
}

function sanitizeFilename(value: string | null) {
  if (!value) {
    return null
  }

  const filename = value.split(/[\\/]/).filter(Boolean).at(-1)?.trim()

  if (!filename) {
    return null
  }

  return filename.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 160)
}

function sanitizeCaptureId(value: string | null) {
  if (!value) {
    return null
  }

  const normalized = value.trim().replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 160)

  return normalized || null
}

function readMediaRole(value: string | null, contentType: CameraMediaContentType): CameraMediaRole | null {
  if (!value) {
    return contentType === 'video/mp4' ? 'video' : 'thumbnail'
  }

  const normalized = value.trim().toLowerCase()

  if (normalized === 'thumbnail' || normalized === 'video') {
    return normalized
  }

  return null
}

function readContentLength(value: string | null) {
  if (!value) {
    return null
  }

  const parsed = Number.parseInt(value, 10)

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function parseOptionalIsoDate(value: string | null, now: Date) {
  if (!value) {
    return now.toISOString()
  }

  const parsed = Date.parse(value)

  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : now.toISOString()
}
