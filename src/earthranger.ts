import { cameraMediaKind } from './media'
import type { CameraConfig, EarthRangerEventPayload, RuntimeConfig, StoredImageRecord } from './types'

const EARTHRANGER_EVENTS_PATH = '/api/v1.0/activity/events/'
const EARTHRANGER_EVENT_PATH = '/api/v1.0/activity/event'

export class EarthRangerApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'EarthRangerApiError'
  }
}

export function buildEarthRangerEventPayload(
  config: RuntimeConfig,
  camera: CameraConfig,
  image: StoredImageRecord
): EarthRangerEventPayload {
  const mediaType = cameraMediaKind(image.contentType)

  return {
    event_type: config.earthRangerEventType,
    title: `Camera trap test: ${camera.id}`,
    state: 'new',
    priority: 0,
    time: image.sourceEmailDate,
    location: {
      latitude: camera.latitude,
      longitude: camera.longitude,
    },
    event_details: {
      camera_id: camera.id,
      camera_name: camera.name,
      camera_model: camera.model,
      capture_time: image.sourceEmailDate,
      detection_label: camera.detectionLabel,
      confidence: null,
      ai_provider: 'none_passthrough',
      media_type: mediaType,
      media_url: image.publicUrl,
      image_url: mediaType === 'image' ? image.publicUrl : null,
      video_url: mediaType === 'video' ? image.publicUrl : null,
      source_media_sha256: image.sha256,
      source_image_sha256: mediaType === 'image' ? image.sha256 : null,
      source_video_sha256: mediaType === 'video' ? image.sha256 : null,
      source_email_message_id: image.sourceEmailMessageId,
      capture_id: image.captureId,
      classifier_mode: 'passthrough',
    },
  }
}

export function buildEarthRangerCaptureEventPayload(
  config: RuntimeConfig,
  camera: CameraConfig,
  thumbnail: StoredImageRecord,
  video: StoredImageRecord
): EarthRangerEventPayload {
  return {
    event_type: config.earthRangerEventType,
    title: `Camera trap test: ${camera.id}`,
    state: 'new',
    priority: 0,
    time: video.sourceEmailDate,
    location: {
      latitude: camera.latitude,
      longitude: camera.longitude,
    },
    event_details: {
      camera_id: camera.id,
      camera_name: camera.name,
      camera_model: camera.model,
      capture_time: video.sourceEmailDate,
      detection_label: camera.detectionLabel,
      confidence: null,
      ai_provider: 'none_passthrough',
      media_type: 'video',
      media_url: video.publicUrl,
      image_url: thumbnail.publicUrl,
      video_url: video.publicUrl,
      source_media_sha256: video.sha256,
      source_image_sha256: thumbnail.sha256,
      source_video_sha256: video.sha256,
      source_email_message_id: video.sourceEmailMessageId,
      capture_id: video.captureId ?? thumbnail.captureId,
      classifier_mode: 'passthrough',
    },
  }
}

export async function createEarthRangerEvent(config: RuntimeConfig, token: string, payload: EarthRangerEventPayload) {
  const response = await fetch(`${config.earthRangerOrigin}${EARTHRANGER_EVENTS_PATH}`, {
    method: 'POST',
    headers: {
      Authorization: buildEarthRangerAuthorization(token),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    throw new EarthRangerApiError(
      `EarthRanger event create failed with ${response.status}: ${await safeResponseText(response)}`,
      response.status
    )
  }

  const body: unknown = await response.json().catch(() => null)

  return readEventId(body)
}

export async function attachEarthRangerEventFile(
  config: RuntimeConfig,
  token: string,
  eventId: string,
  file: File
) {
  const formData = new FormData()
  formData.append('filecontent.file', file, file.name)

  const response = await fetch(`${config.earthRangerOrigin}${EARTHRANGER_EVENT_PATH}/${encodeURIComponent(eventId)}/files/`, {
    method: 'POST',
    headers: {
      Authorization: buildEarthRangerAuthorization(token),
      Accept: 'application/json',
    },
    body: formData,
  })

  if (!response.ok) {
    throw new EarthRangerApiError(
      `EarthRanger event attachment failed with ${response.status}: ${await safeResponseText(response)}`,
      response.status
    )
  }
}

export function buildEarthRangerAuthorization(rawToken: string) {
  const authorization = parseEarthRangerAuthorization(rawToken)

  return `${authorization.scheme} ${authorization.credential}`
}

export function parseEarthRangerAuthorization(rawToken: string) {
  const token = normalizeSecretValue(rawToken).replace(/^Authorization:\s*/i, '')
  const headerMatch = token.match(/^(Bearer|Token)\s+(.+)$/i)

  if (headerMatch) {
    return {
      scheme: normalizeAuthScheme(headerMatch[1]),
      credential: headerMatch[2].trim(),
    }
  }

  return {
    scheme: 'Bearer',
    credential: token,
  }
}

function readEventId(body: unknown) {
  if (isRecord(body) && typeof body.id === 'string') {
    return body.id
  }

  if (isRecord(body) && isRecord(body.data) && typeof body.data.id === 'string') {
    return body.data.id
  }

  return null
}

async function safeResponseText(response: Response) {
  return response.text().catch(() => response.statusText)
}

function normalizeSecretValue(value: string) {
  let normalized = value.trim()

  while (
    normalized.length >= 2 &&
    ((normalized.startsWith('"') && normalized.endsWith('"')) ||
      (normalized.startsWith("'") && normalized.endsWith("'")))
  ) {
    normalized = normalized.slice(1, -1).trim()
  }

  return normalized
}

function normalizeAuthScheme(value: string) {
  return value.toLowerCase() === 'token' ? 'Token' : 'Bearer'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
