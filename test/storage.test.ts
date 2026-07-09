import { describe, expect, it } from 'vitest'
import { buildPublicImageUrl, findCameraForOriginalObjectKey, ingestOriginalR2Object } from '../src/storage'
import { keyDatePath, parseEmailDate } from '../src/time'
import type { CameraConfig, CameraTrapEnv, RuntimeConfig } from '../src/types'

describe('storage helpers', () => {
  it('builds encoded public image URLs', () => {
    expect(buildPublicImageUrl('https://camera-media.example.com/', 'camera one/2026/06/25/a b.jpg')).toBe(
      'https://camera-media.example.com/camera%20one/2026/06/25/a%20b.jpg'
    )
  })

  it('normalizes email dates for keys and payloads', () => {
    expect(parseEmailDate('Thu, 25 Jun 2026 15:00:00 +0800', new Date('2026-01-01T00:00:00Z'))).toBe(
      '2026-06-25T07:00:00.000Z'
    )
    expect(keyDatePath('2026-06-25T07:00:00.000Z')).toBe('2026/06/25')
  })

  it('matches R2 FTP object keys to cameras by longest prefix', () => {
    const matched = findCameraForOriginalObjectKey(config(), 'ftp-inbox/p330-office-01/capture.jpg')

    expect(matched?.id).toBe('p330-office-01')
    expect(findCameraForOriginalObjectKey(config(), 'ftp-inbox/other/capture.jpg')).toBeNull()
  })

  it('ingests an existing FTP object from private R2 and queues EarthRanger processing', async () => {
    const db = new FakeImageDb()
    const publicPuts: Array<{ key: string; body: Uint8Array; options: R2PutOptions }> = []
    const queueMessages: unknown[] = []
    const bytes = new Uint8Array([1, 2, 3])

    const env = {
      DB: db as unknown as D1Database,
      ORIGINAL_IMAGES: {
        get: async () => ({
          arrayBuffer: async () => bytes.buffer,
          httpMetadata: { contentType: 'application/octet-stream' },
        }),
      } as unknown as R2Bucket,
      PUBLIC_IMAGES: {
        put: async (key: string, body: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob, options?: R2PutOptions) => {
          publicPuts.push({ key, body: body as Uint8Array, options: options ?? {} })
          return null
        },
      } as unknown as R2Bucket,
      IMAGE_QUEUE: {
        send: async (message: unknown) => {
          queueMessages.push(message)
        },
      } as unknown as Queue,
    } as unknown as CameraTrapEnv

    const result = await ingestOriginalR2Object(
      env,
      config(),
      'ftp-inbox/p330-office-01/01_20260701010101001.jpg',
      '2026-07-01T01:01:02.000Z',
      'etag-1'
    )

    expect(result.status).toBe('queued')
    expect(db.inserted?.cameraId).toBe('p330-office-01')
    expect(db.inserted?.sourceEmailMessageId).toBe('r2:ftp-inbox/p330-office-01/01_20260701010101001.jpg:etag-1')
    expect(db.inserted?.sourceEmailFrom).toBe('r2-object-upload')
    expect(db.inserted?.sourceEmailTo).toBe('ftp-inbox/p330-office-01/01_20260701010101001.jpg')
    expect(db.inserted?.sourceEmailDate).toBe('2026-07-01T01:01:02.000Z')
    expect(db.inserted?.attachmentFilename).toBe('01_20260701010101001.jpg')
    expect(db.inserted?.contentType).toBe('image/jpeg')
    expect(db.inserted?.rawR2Key).toBe('ftp-inbox/p330-office-01/01_20260701010101001.jpg')
    expect(publicPuts).toHaveLength(1)
    expect(publicPuts[0].key).toMatch(/^p330-office-01\/2026\/07\/01\/.+\.jpg$/)
    expect(queueMessages).toEqual([{ imageId: db.inserted?.id, cameraId: 'p330-office-01', captureId: null }])
  })
})

class FakeImageDb {
  inserted: InsertedImageRecord | null = null

  prepare(sql: string) {
    return new FakeStatement(sql, this)
  }
}

class FakeStatement {
  private values: unknown[] = []

  constructor(
    private readonly sql: string,
    private readonly db: FakeImageDb
  ) {}

  bind(...values: unknown[]) {
    this.values = values
    return this
  }

  async first() {
    return null
  }

  async run() {
    if (this.sql.includes('INSERT INTO camera_images')) {
      this.db.inserted = {
        id: this.values[0] as string,
        cameraId: this.values[1] as string,
        sourceEmailMessageId: this.values[2] as string | null,
        sourceEmailFrom: this.values[3] as string,
        sourceEmailTo: this.values[4] as string,
        sourceEmailSubject: this.values[5] as string | null,
        sourceEmailDate: this.values[6] as string,
        attachmentFilename: this.values[7] as string | null,
        contentType: this.values[8] as string,
        rawR2Key: this.values[9] as string,
        publicR2Key: this.values[10] as string,
        publicUrl: this.values[11] as string,
        sha256: this.values[12] as string,
        status: this.values[13] as string,
        dedupeReason: this.values[14] as string | null,
      }
    }

    return {}
  }
}

type InsertedImageRecord = {
  id: string
  cameraId: string
  sourceEmailMessageId: string | null
  sourceEmailFrom: string
  sourceEmailTo: string
  sourceEmailSubject: string | null
  sourceEmailDate: string
  attachmentFilename: string | null
  contentType: string
  rawR2Key: string
  publicR2Key: string
  publicUrl: string
  sha256: string
  status: string
  dedupeReason: string | null
}

function config(): RuntimeConfig {
  const cameraConfig = camera()

  return {
    earthRangerOrigin: 'https://earthranger.example.com',
    earthRangerEventType: 'wildlife_camera_sighting',
    classifierMode: 'passthrough',
    publicMediaOrigin: 'https://camera-media.example.com',
    maxEmailBytes: 1024,
    maxUploadBytes: 52428800,
    dedupeWindowSeconds: 60,
    allowedSenderEmails: new Set(['sender@example.com']),
    camerasByEmail: new Map([[cameraConfig.email, cameraConfig]]),
    camerasByFtpPrefix: new Map([[cameraConfig.ftpPrefix, cameraConfig]]),
    camerasById: new Map([[cameraConfig.id, cameraConfig]]),
  }
}

function camera(): CameraConfig {
  return {
    id: 'p330-office-01',
    email: 'p330-office-01@camera.example.com',
    ftpPrefix: 'ftp-inbox/p330-office-01/',
    name: 'P330 Office 01',
    model: 'Reolink P330',
    latitude: 1,
    longitude: 2,
    detectionLabel: 'person_test',
  }
}
