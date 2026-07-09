import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachEarthRangerEventFile,
  buildEarthRangerAuthorization,
  buildEarthRangerCaptureEventPayload,
  buildEarthRangerEventPayload,
  createEarthRangerEvent,
  EarthRangerApiError,
} from '../src/earthranger'
import type { CameraConfig, RuntimeConfig, StoredImageRecord } from '../src/types'

describe('EarthRanger client', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('normalizes EarthRanger authorization secrets', () => {
    expect(buildEarthRangerAuthorization('earthranger-token')).toBe('Bearer earthranger-token')
    expect(buildEarthRangerAuthorization('Authorization: Token earthranger-token')).toBe('Token earthranger-token')
    expect(buildEarthRangerAuthorization('"Bearer earthranger-token"')).toBe('Bearer earthranger-token')
  })

  it('builds passthrough camera trap events', () => {
    expect(buildEarthRangerEventPayload(config(), camera(), image())).toEqual({
      event_type: 'wildlife_camera_sighting',
      title: 'Camera trap test: p330-office-01',
      state: 'new',
      priority: 0,
      time: '2026-06-25T07:00:00.000Z',
      location: {
        latitude: 1,
        longitude: 2,
      },
      event_details: {
        camera_id: 'p330-office-01',
        camera_name: 'P330 Office 01',
        camera_model: 'Reolink P330',
        capture_time: '2026-06-25T07:00:00.000Z',
        detection_label: 'person_test',
        confidence: null,
        ai_provider: 'none_passthrough',
        media_type: 'image',
        media_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/image.jpg',
        image_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/image.jpg',
        video_url: null,
        source_media_sha256: 'abc123',
        source_image_sha256: 'abc123',
        source_video_sha256: null,
        source_email_message_id: '<message@example.com>',
        capture_id: null,
        classifier_mode: 'passthrough',
      },
    })
  })

  it('builds passthrough camera trap events for videos', () => {
    expect(buildEarthRangerEventPayload(config(), camera(), video())).toMatchObject({
      event_details: {
        media_type: 'video',
        media_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/video.mp4',
        image_url: null,
        video_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/video.mp4',
        source_media_sha256: 'video123',
        source_image_sha256: null,
        source_video_sha256: 'video123',
      },
    })
  })

  it('builds paired capture events with a photo preview and video review URL', () => {
    expect(buildEarthRangerCaptureEventPayload(config(), camera(), image({ captureId: 'capture-1' }), video({ captureId: 'capture-1' }))).toMatchObject({
      event_details: {
        media_type: 'video',
        media_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/video.mp4',
        image_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/image.jpg',
        video_url: 'https://camera-media.example.com/p330-office-01/2026/06/25/video.mp4',
        source_media_sha256: 'video123',
        source_image_sha256: 'abc123',
        source_video_sha256: 'video123',
        capture_id: 'capture-1',
      },
    })
  })

  it('returns EarthRanger event IDs from create responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { id: 'event-1' } }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createEarthRangerEvent(config(), 'earthranger-token', buildEarthRangerEventPayload(config(), camera(), image()))).resolves.toBe(
      'event-1'
    )
  })

  it('throws typed errors for failed creates', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 503 })))

    await expect(
      createEarthRangerEvent(config(), 'earthranger-token', buildEarthRangerEventPayload(config(), camera(), image()))
    ).rejects.toBeInstanceOf(EarthRangerApiError)
  })

  it('uploads event files as multipart attachments', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    const file = new File([new Uint8Array([1, 2, 3])], 'capture.jpg', { type: 'image/jpeg' })

    await attachEarthRangerEventFile(config(), 'earthranger-token', 'event-1', file)

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe('https://earthranger.example.com/api/v1.0/activity/event/event-1/files/')
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST')
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
      Authorization: 'Bearer earthranger-token',
      Accept: 'application/json',
    })
    expect(fetchMock.mock.calls[0][1]?.body).toBeInstanceOf(FormData)
    expect((fetchMock.mock.calls[0][1]?.body as FormData).get('filecontent.file')).toBeInstanceOf(File)
  })
})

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
    attachmentFilename: 'image.jpg',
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

function video(overrides: Partial<StoredImageRecord> = {}): StoredImageRecord {
  return {
    ...image(),
    id: 'video-1',
    attachmentFilename: 'video.mp4',
    contentType: 'video/mp4',
    rawR2Key: 'home-assistant/p330-office-01/2026/06/25/video.mp4',
    publicR2Key: 'p330-office-01/2026/06/25/video.mp4',
    publicUrl: 'https://camera-media.example.com/p330-office-01/2026/06/25/video.mp4',
    sha256: 'video123',
    ...overrides,
  }
}
