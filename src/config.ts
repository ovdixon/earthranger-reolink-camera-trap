import { normalizeEmailAddress } from './addresses'
import type { CameraConfig, ClassifierMode, ConfigEnv, RuntimeConfig } from './types'

export function loadConfig(env: ConfigEnv): RuntimeConfig {
  const cameras = parseCameras(env.CAMERAS_JSON)
  const allowedSenderEmails = parseEmailList(env.ALLOWED_SENDER_EMAILS_JSON, 'ALLOWED_SENDER_EMAILS_JSON')
  const classifierMode = parseClassifierMode(env.CLASSIFIER_MODE)

  return {
    earthRangerOrigin: trimTrailingSlash(env.EARTHRANGER_ORIGIN),
    earthRangerEventType: env.EARTHRANGER_EVENT_TYPE.trim(),
    classifierMode,
    publicMediaOrigin: trimTrailingSlash(env.PUBLIC_MEDIA_ORIGIN),
    maxEmailBytes: parsePositiveInteger(env.MAX_EMAIL_BYTES, 'MAX_EMAIL_BYTES'),
    maxUploadBytes: parsePositiveInteger(env.MAX_UPLOAD_BYTES, 'MAX_UPLOAD_BYTES'),
    dedupeWindowSeconds: parsePositiveInteger(env.DEDUP_WINDOW_SECONDS, 'DEDUP_WINDOW_SECONDS'),
    allowedSenderEmails: new Set(allowedSenderEmails),
    camerasByEmail: new Map(cameras.map((camera) => [camera.email, camera])),
    camerasByFtpPrefix: new Map(cameras.map((camera) => [camera.ftpPrefix, camera])),
    camerasById: new Map(cameras.map((camera) => [camera.id, camera])),
  }
}

export function parseCameras(value: string): CameraConfig[] {
  const parsed = parseJson(value, 'CAMERAS_JSON')

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('CAMERAS_JSON must be a non-empty array.')
  }

  const cameras = parsed.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`CAMERAS_JSON entry ${index} must be an object.`)
    }

    const id = readNonEmptyString(entry, 'id', index)
    const email = normalizeEmailAddress(readNonEmptyString(entry, 'email', index))
    const name = readNonEmptyString(entry, 'name', index)
    const model = readNonEmptyString(entry, 'model', index)
    const latitude = readFiniteNumber(entry, 'latitude', index)
    const longitude = readFiniteNumber(entry, 'longitude', index)
    const ftpPrefix =
      typeof entry.ftp_prefix === 'string' && entry.ftp_prefix.trim()
        ? normalizeFtpPrefix(entry.ftp_prefix)
        : `ftp-inbox/${id}/`
    const detectionLabel =
      typeof entry.detection_label === 'string' && entry.detection_label.trim()
        ? entry.detection_label.trim()
        : 'person_test'

    return { id, email, ftpPrefix, name, model, latitude, longitude, detectionLabel }
  })

  ensureUnique(cameras.map((camera) => camera.id), 'camera id')
  ensureUnique(cameras.map((camera) => camera.email), 'camera email')
  ensureUnique(cameras.map((camera) => camera.ftpPrefix), 'camera FTP prefix')

  return cameras
}

export function parseClassifierMode(value: string): ClassifierMode {
  const normalized = value.trim().toLowerCase()

  if (normalized === 'passthrough' || normalized === 'animaldetect') {
    return normalized
  }

  throw new Error('CLASSIFIER_MODE must be passthrough or animaldetect.')
}

export function parseEmailList(value: string, name: string) {
  const parsed = parseJson(value, name)

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${name} must be a non-empty array of email addresses.`)
  }

  return parsed.map((entry, index) => {
    if (typeof entry !== 'string' || !entry.trim()) {
      throw new Error(`${name} entry ${index} must be a non-empty string.`)
    }

    return normalizeEmailAddress(entry)
  })
}

export function trimTrailingSlash(value: string) {
  return value.trim().replace(/\/+$/, '')
}

function parseJson(value: string, name: string): unknown {
  try {
    return JSON.parse(value)
  } catch (error) {
    throw new Error(`${name} must be valid JSON: ${errorMessage(error)}`)
  }
}

function readNonEmptyString(record: Record<string, unknown>, key: string, index: number) {
  const value = record[key]

  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`CAMERAS_JSON entry ${index} field "${key}" must be a non-empty string.`)
  }

  return value.trim()
}

function readFiniteNumber(record: Record<string, unknown>, key: string, index: number) {
  const value = record[key]

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`CAMERAS_JSON entry ${index} field "${key}" must be a finite number.`)
  }

  return value
}

function normalizeFtpPrefix(value: string) {
  const trimmed = value.trim().replace(/^\/+/, '').replace(/\/+$/, '')

  if (!trimmed) {
    throw new Error('Camera FTP prefix must not be empty.')
  }

  return `${trimmed}/`
}

function parsePositiveInteger(value: string, name: string) {
  const parsed = Number.parseInt(value, 10)

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer.`)
  }

  return parsed
}

function ensureUnique(values: string[], label: string) {
  const seen = new Set<string>()

  for (const value of values) {
    if (seen.has(value)) {
      throw new Error(`Duplicate ${label}: ${value}`)
    }

    seen.add(value)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
