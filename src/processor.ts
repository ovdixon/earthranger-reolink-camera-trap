import {
  getCaptureMedia,
  getImageById,
  markCaptureEventCreated,
  markCaptureProcessed,
  markImageEventCreated,
  markImageProcessed,
  updateImageStatus,
} from './db'
import {
  attachEarthRangerEventFile,
  buildEarthRangerCaptureEventPayload,
  buildEarthRangerEventPayload,
  createEarthRangerEvent,
  EarthRangerApiError,
} from './earthranger'
import { extensionForContentType } from './media'
import type { CameraConfig, CameraTrapEnv, ProcessImageMessage, RuntimeConfig, StoredImageRecord } from './types'

export const MAX_QUEUE_ATTEMPTS = 5

export async function processImageMessage(env: CameraTrapEnv, config: RuntimeConfig, message: ProcessImageMessage) {
  const image = await getImageById(env.DB, message.imageId)

  if (!image) {
    console.error(JSON.stringify({ event: 'camera_image_missing', imageId: message.imageId }))
    return
  }

  if (image.status === 'processed' || image.status === 'duplicate' || image.status === 'waiting_pair') {
    console.log(JSON.stringify({ event: 'camera_image_skip_status', imageId: image.id, status: image.status }))
    return
  }

  const camera = config.camerasById.get(image.cameraId)

  if (!camera) {
    await updateImageStatus(env.DB, image.id, 'failed', `Unknown camera id: ${image.cameraId}`)
    return
  }

  if (config.classifierMode !== 'passthrough') {
    await updateImageStatus(env.DB, image.id, 'failed', `Unsupported classifier mode for MVP: ${config.classifierMode}`)
    return
  }

  if (image.captureId && image.mediaRole === 'video') {
    await processCaptureVideo(env, config, camera, image)
    return
  }

  await updateImageStatus(env.DB, image.id, 'processing', null)

  const payload = buildEarthRangerEventPayload(config, camera, image)
  let earthRangerEventId = image.earthRangerEventId ?? null

  if (!earthRangerEventId) {
    earthRangerEventId = await createEarthRangerEvent(config, env.EARTHRANGER_API_TOKEN, payload)
  }

  if (!earthRangerEventId) {
    throw new EarthRangerApiError('EarthRanger event create did not return an event ID', 502)
  }

  if (!image.earthRangerEventId) {
    await markImageEventCreated(env.DB, image.id, earthRangerEventId, JSON.stringify(payload))
  }

  const imageFile = await loadOriginalImageFile(env.ORIGINAL_IMAGES, image)

  try {
    await attachEarthRangerEventFile(config, env.EARTHRANGER_API_TOKEN, earthRangerEventId, imageFile)
  } catch (error) {
    if (!(image.earthRangerEventId && error instanceof EarthRangerApiError && error.status === 404)) {
      throw error
    }

    console.warn(
      JSON.stringify({
        event: 'camera_image_stale_earthranger_event',
        imageId: image.id,
        staleEarthRangerEventId: image.earthRangerEventId,
      })
    )

    earthRangerEventId = await createEarthRangerEvent(config, env.EARTHRANGER_API_TOKEN, payload)

    if (!earthRangerEventId) {
      throw new EarthRangerApiError('EarthRanger event recreate did not return an event ID', 502)
    }

    await markImageEventCreated(env.DB, image.id, earthRangerEventId, JSON.stringify(payload))
    await attachEarthRangerEventFile(config, env.EARTHRANGER_API_TOKEN, earthRangerEventId, imageFile)
  }

  await markImageProcessed(env.DB, image.id, earthRangerEventId, JSON.stringify(payload))
}

async function processCaptureVideo(
  env: CameraTrapEnv,
  config: RuntimeConfig,
  camera: CameraConfig,
  video: StoredImageRecord
) {
  const captureId = video.captureId

  if (!captureId) {
    throw new Error(`Capture video ${video.id} is missing capture_id`)
  }

  const captureMedia = await getCaptureMedia(env.DB, video.cameraId, captureId)
  const thumbnail = captureMedia.find((media) => media.mediaRole === 'thumbnail' && media.contentType.startsWith('image/'))

  if (!thumbnail) {
    throw new Error(`Capture thumbnail not found for camera ${video.cameraId} capture ${captureId}`)
  }

  await updateImageStatus(env.DB, video.id, 'processing', null)

  const payload = buildEarthRangerCaptureEventPayload(config, camera, thumbnail, video)
  let earthRangerEventId = video.earthRangerEventId ?? thumbnail.earthRangerEventId ?? null

  if (!earthRangerEventId) {
    earthRangerEventId = await createEarthRangerEvent(config, env.EARTHRANGER_API_TOKEN, payload)
  }

  if (!earthRangerEventId) {
    throw new EarthRangerApiError('EarthRanger paired event create did not return an event ID', 502)
  }

  if (!video.earthRangerEventId || !thumbnail.earthRangerEventId) {
    await markCaptureEventCreated(env.DB, video.cameraId, captureId, earthRangerEventId, JSON.stringify(payload))
  }

  const thumbnailFile = await loadOriginalImageFile(env.ORIGINAL_IMAGES, thumbnail)

  try {
    await attachEarthRangerEventFile(config, env.EARTHRANGER_API_TOKEN, earthRangerEventId, thumbnailFile)
  } catch (error) {
    if (!((video.earthRangerEventId || thumbnail.earthRangerEventId) && error instanceof EarthRangerApiError && error.status === 404)) {
      throw error
    }

    console.warn(
      JSON.stringify({
        event: 'camera_capture_stale_earthranger_event',
        captureId,
        staleEarthRangerEventId: earthRangerEventId,
      })
    )

    earthRangerEventId = await createEarthRangerEvent(config, env.EARTHRANGER_API_TOKEN, payload)

    if (!earthRangerEventId) {
      throw new EarthRangerApiError('EarthRanger paired event recreate did not return an event ID', 502)
    }

    await markCaptureEventCreated(env.DB, video.cameraId, captureId, earthRangerEventId, JSON.stringify(payload))
    await attachEarthRangerEventFile(config, env.EARTHRANGER_API_TOKEN, earthRangerEventId, thumbnailFile)
  }

  await markCaptureProcessed(env.DB, video.cameraId, captureId, earthRangerEventId, JSON.stringify(payload))
}

export function isProcessImageMessage(value: unknown): value is ProcessImageMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).imageId === 'string' &&
    typeof (value as Record<string, unknown>).cameraId === 'string'
  )
}

export function shouldRetryProcessing(error: unknown, attempts: number) {
  if (attempts >= MAX_QUEUE_ATTEMPTS) {
    return false
  }

  if (error instanceof EarthRangerApiError) {
    return error.status === 429 || error.status >= 500
  }

  return true
}

export function retryDelaySeconds(attempts: number) {
  return Math.min(60 * 2 ** Math.max(0, attempts - 1), 900)
}

async function loadOriginalImageFile(bucket: R2Bucket, image: StoredImageRecord) {
  const object = await bucket.get(image.rawR2Key)

  if (!object) {
    throw new Error(`Original media not found in R2: ${image.rawR2Key}`)
  }

  const filename = image.attachmentFilename || `${image.id}.${extensionForContentType(image.contentType)}`
  const contentType = image.contentType || object.httpMetadata?.contentType || 'application/octet-stream'

  return new File([await object.arrayBuffer()], filename, { type: contentType })
}
