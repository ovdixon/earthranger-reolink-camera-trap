import { findImageByHash, findRecentNonDuplicateImage, insertImageRecord, updateImageStatus } from './db'
import { sha256Hex } from './hash'
import { extensionForContentType, readCameraMediaContentType } from './media'
import { keyDatePath } from './time'
import type {
  CameraConfig,
  CameraTrapEnv,
  IncomingCameraMedia,
  IncomingImage,
  IncomingOriginalImage,
  NewImageRecord,
  RuntimeConfig,
} from './types'

export type IngestImageResult =
  | {
      status: 'queued' | 'waiting_pair'
      imageId: string
      sha256: string
      publicUrl: string
    }
  | {
      status: 'duplicate'
      imageId: string
      sha256: string
      duplicateReason: 'sha256' | 'dedupe_window'
      publicUrl: string
    }

export type IngestOriginalR2ObjectResult =
  | IngestImageResult
  | {
      status: 'ignored'
      reason: 'unknown_camera' | 'unsupported_content_type' | 'empty_object'
      objectKey: string
    }

export async function ingestImage(env: CameraTrapEnv, config: RuntimeConfig, image: IncomingImage): Promise<IngestImageResult> {
  return ingestNewCameraMedia(
    env,
    config,
    {
      camera: image.camera,
      sourceId: image.sourceEmailMessageId,
      sourceFrom: image.sourceEmailFrom,
      sourceTo: image.sourceEmailTo,
      sourceSubject: image.sourceEmailSubject,
      sourceDate: image.sourceEmailDate,
      attachmentFilename: image.attachmentFilename,
      contentType: image.contentType,
      content: image.content,
      captureId: null,
      mediaRole: null,
    },
    'originals'
  )
}

export async function ingestUploadedCameraMedia(
  env: CameraTrapEnv,
  config: RuntimeConfig,
  media: IncomingCameraMedia
): Promise<IngestImageResult> {
  return ingestNewCameraMedia(env, config, media, 'home-assistant')
}

export async function ingestOriginalR2Object(
  env: CameraTrapEnv,
  config: RuntimeConfig,
  objectKey: string,
  eventTime: string | undefined,
  etag: string | undefined
): Promise<IngestOriginalR2ObjectResult> {
  const camera = findCameraForOriginalObjectKey(config, objectKey)

  if (!camera) {
    return {
      status: 'ignored',
      reason: 'unknown_camera',
      objectKey,
    }
  }

  const object = await env.ORIGINAL_IMAGES.get(objectKey)

  if (!object) {
    throw new Error(`Original FTP object not found in R2: ${objectKey}`)
  }

  const contentType = readCameraMediaContentType(objectKey, object.httpMetadata?.contentType ?? null)

  if (!contentType) {
    return {
      status: 'ignored',
      reason: 'unsupported_content_type',
      objectKey,
    }
  }

  const content = new Uint8Array(await object.arrayBuffer())

  if (content.byteLength === 0) {
    return {
      status: 'ignored',
      reason: 'empty_object',
      objectKey,
    }
  }

  return ingestExistingOriginalMedia(env, config, {
    camera,
    sourceId: etag ? `r2:${objectKey}:${etag}` : `r2:${objectKey}`,
    sourceFrom: 'r2-object-upload',
    sourceTo: objectKey,
    sourceSubject: 'R2 object upload',
    sourceDate: parseObjectEventTime(eventTime, new Date()),
    attachmentFilename: filenameFromKey(objectKey),
    contentType,
    content,
    captureId: null,
    mediaRole: null,
    rawR2Key: objectKey,
  })
}

export function findCameraForOriginalObjectKey(config: RuntimeConfig, objectKey: string): CameraConfig | null {
  let matchedCamera: CameraConfig | null = null
  let matchedPrefixLength = -1

  for (const [prefix, camera] of config.camerasByFtpPrefix) {
    if (objectKey.startsWith(prefix) && prefix.length > matchedPrefixLength) {
      matchedCamera = camera
      matchedPrefixLength = prefix.length
    }
  }

  return matchedCamera
}

async function ingestNewCameraMedia(
  env: CameraTrapEnv,
  config: RuntimeConfig,
  media: IncomingCameraMedia,
  originalKeyPrefix: string
): Promise<IngestImageResult> {
  const sha256 = await sha256Hex(media.content)
  const existing = await findImageByHash(env.DB, media.camera.id, sha256)

  if (existing) {
    return {
      status: 'duplicate',
      imageId: existing.id,
      sha256,
      duplicateReason: 'sha256',
      publicUrl: existing.publicUrl,
    }
  }

  const nowIso = new Date().toISOString()
  const cutoffIso = new Date(Date.now() - config.dedupeWindowSeconds * 1000).toISOString()
  const recent = media.captureId ? null : await findRecentNonDuplicateImage(env.DB, media.camera.id, cutoffIso)
  const imageId = crypto.randomUUID()
  const extension = extensionForContentType(media.contentType)
  const datePath = keyDatePath(media.sourceDate)
  const rawR2Key = `${originalKeyPrefix}/${media.camera.id}/${datePath}/${imageId}.${extension}`
  const publicR2Key = `${media.camera.id}/${datePath}/${imageId}.${extension}`
  const publicUrl = buildPublicImageUrl(config.publicMediaOrigin, publicR2Key)
  const status = media.captureId && media.mediaRole === 'thumbnail' ? 'waiting_pair' : recent ? 'duplicate' : 'queued'
  const dedupeReason = recent ? 'dedupe_window' : null

  await putOriginalAndPublicMediaObjects(env, media, rawR2Key, publicR2Key, sha256)

  const record: NewImageRecord = {
    id: imageId,
    cameraId: media.camera.id,
    sourceEmailMessageId: media.sourceId,
    sourceEmailFrom: media.sourceFrom,
    sourceEmailTo: media.sourceTo,
    sourceEmailSubject: media.sourceSubject,
    sourceEmailDate: media.sourceDate,
    attachmentFilename: media.attachmentFilename,
    contentType: media.contentType,
    rawR2Key,
    publicR2Key,
    publicUrl,
    sha256,
    status,
    dedupeReason,
    captureId: media.captureId,
    mediaRole: media.mediaRole,
    createdAt: nowIso,
    updatedAt: nowIso,
  }

  await insertImageRecord(env.DB, record)

  if (recent) {
    return {
      status: 'duplicate',
      imageId,
      sha256,
      duplicateReason: 'dedupe_window',
      publicUrl,
    }
  }

  if (status === 'waiting_pair') {
    return {
      status,
      imageId,
      sha256,
      publicUrl,
    }
  }

  try {
    await env.IMAGE_QUEUE.send({ imageId, cameraId: media.camera.id, captureId: media.captureId }, { contentType: 'json' })
  } catch (error) {
    await updateImageStatus(env.DB, imageId, 'failed', errorMessage(error))
    throw error
  }

  return {
    status: 'queued',
    imageId,
    sha256,
    publicUrl,
  }
}

async function ingestExistingOriginalMedia(
  env: CameraTrapEnv,
  config: RuntimeConfig,
  media: IncomingOriginalImage
): Promise<IngestImageResult> {
  const sha256 = await sha256Hex(media.content)
  const existing = await findImageByHash(env.DB, media.camera.id, sha256)

  if (existing) {
    return {
      status: 'duplicate',
      imageId: existing.id,
      sha256,
      duplicateReason: 'sha256',
      publicUrl: existing.publicUrl,
    }
  }

  const nowIso = new Date().toISOString()
  const cutoffIso = new Date(Date.now() - config.dedupeWindowSeconds * 1000).toISOString()
  const recent = media.captureId ? null : await findRecentNonDuplicateImage(env.DB, media.camera.id, cutoffIso)
  const imageId = crypto.randomUUID()
  const extension = extensionForContentType(media.contentType)
  const datePath = keyDatePath(media.sourceDate)
  const publicR2Key = `${media.camera.id}/${datePath}/${imageId}.${extension}`
  const publicUrl = buildPublicImageUrl(config.publicMediaOrigin, publicR2Key)
  const status = media.captureId && media.mediaRole === 'thumbnail' ? 'waiting_pair' : recent ? 'duplicate' : 'queued'
  const dedupeReason = recent ? 'dedupe_window' : null

  await putPublicMediaObject(env, media, publicR2Key, sha256)

  const record: NewImageRecord = {
    id: imageId,
    cameraId: media.camera.id,
    sourceEmailMessageId: media.sourceId,
    sourceEmailFrom: media.sourceFrom,
    sourceEmailTo: media.sourceTo,
    sourceEmailSubject: media.sourceSubject,
    sourceEmailDate: media.sourceDate,
    attachmentFilename: media.attachmentFilename,
    contentType: media.contentType,
    rawR2Key: media.rawR2Key,
    publicR2Key,
    publicUrl,
    sha256,
    status,
    dedupeReason,
    captureId: media.captureId,
    mediaRole: media.mediaRole,
    createdAt: nowIso,
    updatedAt: nowIso,
  }

  await insertImageRecord(env.DB, record)

  if (recent) {
    return {
      status: 'duplicate',
      imageId,
      sha256,
      duplicateReason: 'dedupe_window',
      publicUrl,
    }
  }

  if (status === 'waiting_pair') {
    return {
      status,
      imageId,
      sha256,
      publicUrl,
    }
  }

  try {
    await env.IMAGE_QUEUE.send({ imageId, cameraId: media.camera.id, captureId: media.captureId }, { contentType: 'json' })
  } catch (error) {
    await updateImageStatus(env.DB, imageId, 'failed', errorMessage(error))
    throw error
  }

  return {
    status: 'queued',
    imageId,
    sha256,
    publicUrl,
  }
}

export function buildPublicImageUrl(publicMediaOrigin: string, key: string) {
  const encodedPath = key.split('/').map(encodeURIComponent).join('/')

  return `${publicMediaOrigin.replace(/\/+$/, '')}/${encodedPath}`
}

async function putOriginalAndPublicMediaObjects(
  env: CameraTrapEnv,
  media: IncomingCameraMedia,
  rawR2Key: string,
  publicR2Key: string,
  sha256: string
) {
  const options = {
    httpMetadata: {
      contentType: media.contentType,
    },
    customMetadata: {
      cameraId: media.camera.id,
      sha256,
      sourceId: media.sourceId ?? '',
      sourceFrom: media.sourceFrom,
      sourceDate: media.sourceDate,
      captureId: media.captureId ?? '',
      mediaRole: media.mediaRole ?? '',
    },
  }

  await env.ORIGINAL_IMAGES.put(rawR2Key, media.content, options)
  await env.PUBLIC_IMAGES.put(publicR2Key, media.content, options)
}

async function putPublicMediaObject(
  env: CameraTrapEnv,
  media: IncomingOriginalImage,
  publicR2Key: string,
  sha256: string
) {
  await env.PUBLIC_IMAGES.put(publicR2Key, media.content, {
    httpMetadata: {
      contentType: media.contentType,
    },
    customMetadata: {
      cameraId: media.camera.id,
      sha256,
      sourceObjectKey: media.rawR2Key,
      sourceObjectEventTime: media.sourceDate,
      captureId: media.captureId ?? '',
      mediaRole: media.mediaRole ?? '',
    },
  })
}

function parseObjectEventTime(value: string | undefined, now: Date) {
  if (!value) {
    return now.toISOString()
  }

  const parsed = Date.parse(value)

  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : now.toISOString()
}

function filenameFromKey(objectKey: string) {
  const segments = objectKey.split('/').filter(Boolean)
  const filename = segments.at(-1)

  return filename || null
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
