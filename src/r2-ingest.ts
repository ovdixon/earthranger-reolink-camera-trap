import { ingestOriginalR2Object } from './storage'
import type { CameraTrapEnv, R2ObjectCreateMessage, RuntimeConfig } from './types'

export async function handleR2ObjectCreateMessage(
  env: CameraTrapEnv,
  config: RuntimeConfig,
  event: R2ObjectCreateMessage
) {
  const result = await ingestOriginalR2Object(env, config, event.object.key, event.eventTime, event.object.eTag)

  console.log(
    JSON.stringify({
      event: 'camera_ftp_object_ingested',
      bucket: event.bucket,
      objectKey: event.object.key,
      action: event.action,
      result,
    })
  )
}

export function isR2ObjectCreateMessage(value: unknown): value is R2ObjectCreateMessage {
  if (!isRecord(value) || !isRecord(value.object)) {
    return false
  }

  return typeof value.bucket === 'string' && typeof value.object.key === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
