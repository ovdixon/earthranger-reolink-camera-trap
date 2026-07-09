import { afterEach, describe, expect, it, vi } from 'vitest'
import { isProcessImageMessage, processImageMessage, retryDelaySeconds, shouldRetryProcessing } from '../src/processor'
import { EarthRangerApiError } from '../src/earthranger'
import type { CameraConfig, CameraTrapEnv, RuntimeConfig, StoredImageRecord } from '../src/types'

describe('processor helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('validates queue message shape', () => {
    expect(isProcessImageMessage({ imageId: 'image-1', cameraId: 'camera-1' })).toBe(true)
    expect(isProcessImageMessage({ imageId: 'image-1' })).toBe(false)
    expect(isProcessImageMessage(null)).toBe(false)
  })

  it('retries transient EarthRanger failures until max attempts', () => {
    expect(shouldRetryProcessing(new EarthRangerApiError('busy', 503), 1)).toBe(true)
    expect(shouldRetryProcessing(new EarthRangerApiError('bad', 400), 1)).toBe(false)
    expect(shouldRetryProcessing(new Error('network'), 5)).toBe(false)
  })

  it('uses capped exponential retry delays', () => {
    expect(retryDelaySeconds(1)).toBe(60)
    expect(retryDelaySeconds(2)).toBe(120)
    expect(retryDelaySeconds(10)).toBe(900)
  })

  it('creates an event, attaches the original image, and marks the image processed', async () => {
    const db = new FakeImageDb(image())
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: 'event-1' } }), { status: 201 }))
      .mockResolvedValueOnce(new Response('{}', { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await processImageMessage(env(db), config(), { imageId: 'image-1', cameraId: 'p330-office-01' })

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://earthranger.example.com/api/v1.0/activity/events/',
      'https://earthranger.example.com/api/v1.0/activity/event/event-1/files/',
    ])
    expect((fetchMock.mock.calls[1][1]?.body as FormData).get('filecontent.file')).toBeInstanceOf(File)
    expect(db.record.status).toBe('processed')
    expect(db.record.earthRangerEventId).toBe('event-1')
    expect(db.record.errorMessage).toBeNull()
  })

  it('creates one event for a paired capture and attaches only the thumbnail', async () => {
    const captureId = 'camera_01_20260702_171500'
    const thumbnail = image({
      id: 'thumbnail-1',
      status: 'waiting_pair',
      attachmentFilename: 'camera_01_20260702_171500.jpg',
      rawR2Key: 'home-assistant/p330-office-01/2026/07/02/thumbnail.jpg',
      publicR2Key: 'p330-office-01/2026/07/02/thumbnail.jpg',
      publicUrl: 'https://camera-media.example.com/p330-office-01/2026/07/02/thumbnail.jpg',
      sha256: 'thumbnail-sha',
      captureId,
      mediaRole: 'thumbnail',
    })
    const video = image({
      id: 'video-1',
      attachmentFilename: 'camera_01_20260702_171500.mp4',
      contentType: 'video/mp4',
      rawR2Key: 'home-assistant/p330-office-01/2026/07/02/video.mp4',
      publicR2Key: 'p330-office-01/2026/07/02/video.mp4',
      publicUrl: 'https://camera-media.example.com/p330-office-01/2026/07/02/video.mp4',
      sha256: 'video-sha',
      captureId,
      mediaRole: 'video',
    })
    const db = new FakeImageDb([thumbnail, video])
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: 'event-1' } }), { status: 201 }))
      .mockResolvedValueOnce(new Response('{}', { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await processImageMessage(env(db), config(), { imageId: 'video-1', cameraId: 'p330-office-01', captureId })

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://earthranger.example.com/api/v1.0/activity/events/',
      'https://earthranger.example.com/api/v1.0/activity/event/event-1/files/',
    ])

    const eventPayload = JSON.parse(fetchMock.mock.calls[0][1]?.body as string)
    expect(eventPayload.event_details).toMatchObject({
      media_type: 'video',
      image_url: 'https://camera-media.example.com/p330-office-01/2026/07/02/thumbnail.jpg',
      video_url: 'https://camera-media.example.com/p330-office-01/2026/07/02/video.mp4',
      media_url: 'https://camera-media.example.com/p330-office-01/2026/07/02/video.mp4',
      capture_id: captureId,
      source_image_sha256: 'thumbnail-sha',
      source_video_sha256: 'video-sha',
    })

    const attachedFile = (fetchMock.mock.calls[1][1]?.body as FormData).get('filecontent.file') as File
    expect(attachedFile).toBeInstanceOf(File)
    expect(attachedFile.name).toBe('camera_01_20260702_171500.jpg')
    expect(attachedFile.type).toBe('image/jpeg')
    expect(db.records.map((record) => record.status)).toEqual(['processed', 'processed'])
    expect(db.records.map((record) => record.earthRangerEventId)).toEqual(['event-1', 'event-1'])
  })

  it('reuses an existing event ID when retrying attachment after event creation', async () => {
    const db = new FakeImageDb({ ...image(), status: 'failed', earthRangerEventId: 'event-1' })
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await processImageMessage(env(db), config(), { imageId: 'image-1', cameraId: 'p330-office-01' })

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe('https://earthranger.example.com/api/v1.0/activity/event/event-1/files/')
    expect(db.record.status).toBe('processed')
    expect(db.record.earthRangerEventId).toBe('event-1')
  })

  it('recreates the EarthRanger event when a stored event ID was deleted', async () => {
    const db = new FakeImageDb({ ...image(), status: 'failed', earthRangerEventId: 'deleted-event' })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: { code: 404, message: 'Not Found', detail: 'No Event matches the given query.' } }), {
          status: 404,
        })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: 'event-2' } }), { status: 201 }))
      .mockResolvedValueOnce(new Response('{}', { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await processImageMessage(env(db), config(), { imageId: 'image-1', cameraId: 'p330-office-01' })

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://earthranger.example.com/api/v1.0/activity/event/deleted-event/files/',
      'https://earthranger.example.com/api/v1.0/activity/events/',
      'https://earthranger.example.com/api/v1.0/activity/event/event-2/files/',
    ])
    expect(db.record.status).toBe('processed')
    expect(db.record.earthRangerEventId).toBe('event-2')
    expect(db.record.errorMessage).toBeNull()
  })
})

class FakeImageDb {
  readonly records: StoredImageRecord[]

  constructor(recordOrRecords: StoredImageRecord | StoredImageRecord[]) {
    this.records = Array.isArray(recordOrRecords) ? recordOrRecords : [recordOrRecords]
  }

  get record() {
    return this.records[0]
  }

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

  async first<T>() {
    if (this.sql.includes('SELECT')) {
      const record = this.db.records.find((candidate) => candidate.id === this.values[0])

      return record ? (rowFromImage(record) as T) : null
    }

    return null
  }

  async all<T>() {
    if (this.sql.includes('SELECT')) {
      const rows = this.db.records
        .filter((record) => record.cameraId === this.values[0] && record.captureId === this.values[1])
        .map((record) => rowFromImage(record) as T)

      return { results: rows }
    }

    return { results: [] }
  }

  async run() {
    if (this.sql.includes("SET status = 'processed'") && this.sql.includes('WHERE camera_id = ?')) {
      for (const record of this.captureRecords(this.values[4] as string, this.values[5] as string)) {
        record.status = 'processed'
        record.earthRangerEventId = this.values[0] as string
        record.earthRangerPayload = this.values[1] as string
        record.errorMessage = null
        record.updatedAt = this.values[2] as string
        record.processedAt = this.values[3] as string
      }

      return {}
    }

    if (this.sql.includes("SET status = 'processed'")) {
      const record = this.recordById(this.values[4] as string)

      if (record) {
        record.status = 'processed'
        record.earthRangerEventId = this.values[0] as string
        record.earthRangerPayload = this.values[1] as string
        record.errorMessage = null
        record.updatedAt = this.values[2] as string
        record.processedAt = this.values[3] as string
      }

      return {}
    }

    if (this.sql.includes('SET earthranger_event_id = ?') && this.sql.includes('WHERE camera_id = ?')) {
      for (const record of this.captureRecords(this.values[3] as string, this.values[4] as string)) {
        record.earthRangerEventId = this.values[0] as string
        record.earthRangerPayload = this.values[1] as string
        record.errorMessage = null
        record.updatedAt = this.values[2] as string
      }

      return {}
    }

    if (this.sql.includes('SET earthranger_event_id = ?')) {
      const record = this.recordById(this.values[3] as string)

      if (record) {
        record.earthRangerEventId = this.values[0] as string
        record.earthRangerPayload = this.values[1] as string
        record.errorMessage = null
        record.updatedAt = this.values[2] as string
      }

      return {}
    }

    if (this.sql.includes('SET status = ?')) {
      const record = this.recordById(this.values[3] as string)

      if (record) {
        record.status = this.values[0] as StoredImageRecord['status']
        record.errorMessage = this.values[1] as string | null
        record.updatedAt = this.values[2] as string
      }

      return {}
    }

    return {}
  }

  private recordById(id: string) {
    return this.db.records.find((record) => record.id === id)
  }

  private captureRecords(cameraId: string, captureId: string) {
    return this.db.records.filter((record) => record.cameraId === cameraId && record.captureId === captureId)
  }
}

function env(db: FakeImageDb): CameraTrapEnv {
  return {
    DB: db as unknown as D1Database,
    ORIGINAL_IMAGES: {
      get: async (key: string) => ({
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        httpMetadata: { contentType: key.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg' },
      }),
    } as unknown as R2Bucket,
    PUBLIC_IMAGES: {} as R2Bucket,
    IMAGE_QUEUE: {} as Queue,
    EARTHRANGER_ORIGIN: 'https://earthranger.example.com',
    EARTHRANGER_EVENT_TYPE: 'wildlife_camera_sighting',
    CLASSIFIER_MODE: 'passthrough',
    PUBLIC_MEDIA_ORIGIN: 'https://camera-media.example.com',
    MAX_EMAIL_BYTES: '1024',
    MAX_UPLOAD_BYTES: '52428800',
    DEDUP_WINDOW_SECONDS: '60',
    ALLOWED_SENDER_EMAILS_JSON: '["sender@example.com"]',
    CAMERAS_JSON: '[]',
    EARTHRANGER_API_TOKEN: 'earthranger-token',
    ADMIN_TRIGGER_SECRET: 'admin-secret',
    HA_INGEST_SECRET: 'ha-secret',
  } as unknown as CameraTrapEnv
}

function config(): RuntimeConfig {
  return {
    earthRangerOrigin: 'https://earthranger.example.com',
    earthRangerEventType: 'wildlife_camera_sighting',
    classifierMode: 'passthrough',
    publicMediaOrigin: 'https://camera-media.example.com',
    maxEmailBytes: 1024,
    maxUploadBytes: 52428800,
    dedupeWindowSeconds: 60,
    allowedSenderEmails: new Set(['sender@example.com']),
    camerasByEmail: new Map([['p330-office-01@camera.example.com', camera()]]),
    camerasByFtpPrefix: new Map([['ftp-inbox/p330-office-01/', camera()]]),
    camerasById: new Map([['p330-office-01', camera()]]),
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

function image(overrides: Partial<StoredImageRecord> = {}): StoredImageRecord {
  return {
    id: 'image-1',
    cameraId: 'p330-office-01',
    sourceEmailMessageId: '<message@example.com>',
    sourceEmailFrom: 'sender@example.com',
    sourceEmailTo: 'p330-office-01@camera.example.com',
    sourceEmailSubject: 'Motion alert',
    sourceEmailDate: '2026-06-25T07:00:00.000Z',
    attachmentFilename: 'capture.jpg',
    contentType: 'image/jpeg',
    rawR2Key: 'originals/p330-office-01/2026/06/25/image.jpg',
    publicR2Key: 'p330-office-01/2026/06/25/image.jpg',
    publicUrl: 'https://camera-media.example.com/p330-office-01/2026/06/25/image.jpg',
    sha256: 'abc123',
    status: 'queued',
    dedupeReason: null,
    captureId: null,
    mediaRole: null,
    earthRangerEventId: null,
    earthRangerPayload: null,
    errorMessage: null,
    createdAt: '2026-06-25T07:00:01.000Z',
    updatedAt: '2026-06-25T07:00:01.000Z',
    processedAt: null,
    ...overrides,
  }
}

function rowFromImage(imageRecord: StoredImageRecord) {
  return {
    id: imageRecord.id,
    camera_id: imageRecord.cameraId,
    source_email_message_id: imageRecord.sourceEmailMessageId,
    source_email_from: imageRecord.sourceEmailFrom,
    source_email_to: imageRecord.sourceEmailTo,
    source_email_subject: imageRecord.sourceEmailSubject,
    source_email_date: imageRecord.sourceEmailDate,
    attachment_filename: imageRecord.attachmentFilename,
    content_type: imageRecord.contentType,
    raw_r2_key: imageRecord.rawR2Key,
    public_r2_key: imageRecord.publicR2Key,
    public_url: imageRecord.publicUrl,
    sha256: imageRecord.sha256,
    status: imageRecord.status,
    dedupe_reason: imageRecord.dedupeReason,
    capture_id: imageRecord.captureId,
    media_role: imageRecord.mediaRole,
    earthranger_event_id: imageRecord.earthRangerEventId,
    earthranger_payload: imageRecord.earthRangerPayload,
    error_message: imageRecord.errorMessage,
    created_at: imageRecord.createdAt,
    updated_at: imageRecord.updatedAt,
    processed_at: imageRecord.processedAt,
  }
}
