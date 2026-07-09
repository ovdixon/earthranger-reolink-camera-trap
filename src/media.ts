import type { CameraMediaContentType, CameraMediaKind } from './types'

export function readCameraMediaContentType(objectKeyOrFilename: string, headerValue: string | null): CameraMediaContentType | null {
  const normalizedHeader = headerValue?.split(';', 1)[0]?.trim().toLowerCase() ?? ''

  if (normalizedHeader === 'image/jpeg' || normalizedHeader === 'image/jpg') {
    return 'image/jpeg'
  }

  if (normalizedHeader === 'image/png') {
    return 'image/png'
  }

  if (normalizedHeader === 'video/mp4' || normalizedHeader === 'application/mp4') {
    return 'video/mp4'
  }

  const normalizedKey = objectKeyOrFilename.toLowerCase()

  if (normalizedKey.endsWith('.jpg') || normalizedKey.endsWith('.jpeg')) {
    return 'image/jpeg'
  }

  if (normalizedKey.endsWith('.png')) {
    return 'image/png'
  }

  if (normalizedKey.endsWith('.mp4') || normalizedKey.endsWith('.m4v')) {
    return 'video/mp4'
  }

  return null
}

export function cameraMediaKind(contentType: string): CameraMediaKind {
  return contentType.startsWith('video/') ? 'video' : 'image'
}

export function extensionForContentType(contentType: string) {
  if (contentType === 'image/png') {
    return 'png'
  }

  if (contentType === 'video/mp4') {
    return 'mp4'
  }

  return 'jpg'
}
