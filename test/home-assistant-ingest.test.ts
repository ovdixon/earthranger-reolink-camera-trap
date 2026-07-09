import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import type { CameraTrapEnv } from '../src/types'

describe('Home Assistant ingest endpoint', () => {
  it('accepts authenticated MP4 uploads and queues EarthRanger processing', async () => {
    const db = new FakeImageDb()
    const originalPuts: Array<{ key: string; options: R2PutOptions }> = []
    const publicPuts: Array<{ key: string; options: R2PutOptions }> = []
    const queueMessages: unknown[] = []
    const env = makeEnv({ db, originalPuts, publicPuts, queueMessages })
    const request = new Request(
      'https://camera-worker.example.com/ingest/home-assistant?camera_id=p330-office-01&filename=test-clip.mp4&captured_at=2026-07-02T05:00:00.000Z',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ha-secret',
          'Content-Type': 'video/mp4',
        },
        body: new Uint8Array([1, 2, 3]),
      }
    )

    const response = await worker.fetch(request, env)
    const body = (await response.json()) as { status: string; imageId: string; mediaUrl: string }

    expect(response.status).toBe(202)
    expect(body.status).toBe('queued')
    expect(body.mediaUrl).toMatch(/^https:\/\/camera-media\.example\.com\/p330-office-01\/2026\/07\/02\/.+\.mp4$/)
    expect(db.inserted?.cameraId).toBe('p330-office-01')
    expect(db.inserted?.sourceEmailMessageId).toBe('ha:p330-office-01:2026-07-02T05:00:00.000Z:video:test-clip.mp4')
    expect(db.inserted?.sourceEmailFrom).toBe('home-assistant')
    expect(db.inserted?.attachmentFilename).toBe('test-clip.mp4')
    expect(db.inserted?.contentType).toBe('video/mp4')
    expect(db.inserted?.rawR2Key).toMatch(/^home-assistant\/p330-office-01\/2026\/07\/02\/.+\.mp4$/)
    expect(originalPuts).toHaveLength(1)
    expect(publicPuts).toHaveLength(1)
    expect(readR2ContentType(originalPuts[0].options)).toBe('video/mp4')
    expect(readR2ContentType(publicPuts[0].options)).toBe('video/mp4')
    expect(queueMessages).toEqual([{ imageId: body.imageId, cameraId: 'p330-office-01', captureId: null }])
  })

  it('stores paired photo uploads as waiting_pair and queues the matching video', async () => {
    const db = new FakeImageDb()
    const queueMessages: unknown[] = []
    const env = makeEnv({ db, queueMessages })

    const photoResponse = await worker.fetch(
      new Request('https://camera-worker.example.com/ingest/home-assistant', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ha-secret',
          'Content-Type': 'image/jpeg',
          'X-Camera-Id': 'p330-office-01',
          'X-Filename': 'camera_01_20260702_171500.jpg',
          'X-Captured-At': '2026-07-02T10:15:00.000Z',
          'X-Capture-Id': 'camera_01_20260702_171500',
          'X-Media-Role': 'thumbnail',
        },
        body: new Uint8Array([1, 2, 3]),
      }),
      env
    )
    const photoBody = (await photoResponse.json()) as { status: string; imageId: string; mediaUrl: string }

    expect(photoResponse.status).toBe(202)
    expect(photoBody.status).toBe('waiting_pair')
    expect(db.insertedRecords[0]).toMatchObject({
      status: 'waiting_pair',
      captureId: 'camera_01_20260702_171500',
      mediaRole: 'thumbnail',
      contentType: 'image/jpeg',
    })
    expect(queueMessages).toEqual([])

    const videoResponse = await worker.fetch(
      new Request('https://camera-worker.example.com/ingest/home-assistant', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ha-secret',
          'Content-Type': 'video/mp4',
          'X-Camera-Id': 'p330-office-01',
          'X-Filename': 'camera_01_20260702_171500.mp4',
          'X-Captured-At': '2026-07-02T10:15:00.000Z',
          'X-Capture-Id': 'camera_01_20260702_171500',
          'X-Media-Role': 'video',
        },
        body: new Uint8Array([4, 5, 6]),
      }),
      env
    )
    const videoBody = (await videoResponse.json()) as { status: string; imageId: string; mediaUrl: string }

    expect(videoResponse.status).toBe(202)
    expect(videoBody.status).toBe('queued')
    expect(db.insertedRecords[1]).toMatchObject({
      status: 'queued',
      captureId: 'camera_01_20260702_171500',
      mediaRole: 'video',
      contentType: 'video/mp4',
    })
    expect(queueMessages).toEqual([{ imageId: videoBody.imageId, cameraId: 'p330-office-01', captureId: 'camera_01_20260702_171500' }])
  })

  it('rejects uploads without the Home Assistant secret', async () => {
    const response = await worker.fetch(
      new Request('https://camera-worker.example.com/ingest/home-assistant?camera_id=p330-office-01', {
        method: 'POST',
        headers: { 'Content-Type': 'video/mp4' },
        body: new Uint8Array([1, 2, 3]),
      }),
      makeEnv()
    )

    expect(response.status).toBe(401)
  })
})

class FakeImageDb {
  insertedRecords: InsertedImageRecord[] = []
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
      const inserted = {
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
        captureId: this.values[15] as string | null,
        mediaRole: this.values[16] as string | null,
      }
      this.db.inserted = inserted
      this.db.insertedRecords.push(inserted)
    }

    return {}
  }
}

type MakeEnvOptions = {
  db?: FakeImageDb
  originalPuts?: Array<{ key: string; options: R2PutOptions }>
  publicPuts?: Array<{ key: string; options: R2PutOptions }>
  queueMessages?: unknown[]
}

function makeEnv(options: MakeEnvOptions = {}): CameraTrapEnv {
  const db = options.db ?? new FakeImageDb()
  const originalPuts = options.originalPuts ?? []
  const publicPuts = options.publicPuts ?? []
  const queueMessages = options.queueMessages ?? []

  return {
    DB: db as unknown as D1Database,
    ORIGINAL_IMAGES: {
      put: async (key: string, _body: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob, opts?: R2PutOptions) => {
        originalPuts.push({ key, options: opts ?? {} })
        return null
      },
    } as unknown as R2Bucket,
    PUBLIC_IMAGES: {
      put: async (key: string, _body: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob, opts?: R2PutOptions) => {
        publicPuts.push({ key, options: opts ?? {} })
        return null
      },
    } as unknown as R2Bucket,
    IMAGE_QUEUE: {
      send: async (message: unknown) => {
        queueMessages.push(message)
      },
    } as unknown as Queue,
    EARTHRANGER_ORIGIN: 'https://earthranger.example.com',
    EARTHRANGER_EVENT_TYPE: 'wildlife_camera_sighting',
    CLASSIFIER_MODE: 'passthrough',
    PUBLIC_MEDIA_ORIGIN: 'https://camera-media.example.com',
    MAX_EMAIL_BYTES: '1024',
    MAX_UPLOAD_BYTES: '52428800',
    DEDUP_WINDOW_SECONDS: '60',
    ALLOWED_SENDER_EMAILS_JSON: '["sender@example.com"]',
    CAMERAS_JSON:
      '[{"id":"p330-office-01","email":"p330-office-01@camera.example.com","ftp_prefix":"ftp-inbox/p330-office-01/","name":"P330 Office 01","model":"Reolink P330","latitude":1,"longitude":2,"detection_label":"person_test"}]',
    EARTHRANGER_API_TOKEN: 'earthranger-token',
    ADMIN_TRIGGER_SECRET: 'admin-secret',
    HA_INGEST_SECRET: 'ha-secret',
  } as unknown as CameraTrapEnv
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
  captureId: string | null
  mediaRole: string | null
}

function readR2ContentType(options: R2PutOptions) {
  const metadata = options.httpMetadata

  return metadata instanceof Headers ? metadata.get('content-type') : metadata?.contentType
}
