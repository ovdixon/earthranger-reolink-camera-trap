import type { CameraMediaRole, ImageStatus, NewImageRecord, StoredImageRecord } from './types'

type ImageRow = {
  id: string
  camera_id: string
  source_email_message_id: string | null
  source_email_from: string
  source_email_to: string
  source_email_subject: string | null
  source_email_date: string
  attachment_filename: string | null
  content_type: string
  raw_r2_key: string
  public_r2_key: string
  public_url: string
  sha256: string
  status: ImageStatus
  dedupe_reason: string | null
  capture_id: string | null
  media_role: CameraMediaRole | null
  earthranger_event_id: string | null
  earthranger_payload: string | null
  error_message: string | null
  created_at: string
  updated_at: string
  processed_at: string | null
}

const IMAGE_COLUMNS = `
  id,
  camera_id,
  source_email_message_id,
  source_email_from,
  source_email_to,
  source_email_subject,
  source_email_date,
  attachment_filename,
  content_type,
  raw_r2_key,
  public_r2_key,
  public_url,
  sha256,
  status,
  dedupe_reason,
  capture_id,
  media_role,
  earthranger_event_id,
  earthranger_payload,
  error_message,
  created_at,
  updated_at,
  processed_at
`

export async function findImageByHash(db: D1Database, cameraId: string, sha256: string) {
  const row = await db
    .prepare(`SELECT ${IMAGE_COLUMNS} FROM camera_images WHERE camera_id = ? AND sha256 = ? LIMIT 1`)
    .bind(cameraId, sha256)
    .first<ImageRow>()

  return row ? mapImageRow(row) : null
}

export async function findRecentNonDuplicateImage(db: D1Database, cameraId: string, cutoffIso: string) {
  const row = await db
    .prepare(
      `SELECT ${IMAGE_COLUMNS}
       FROM camera_images
       WHERE camera_id = ?
         AND created_at >= ?
         AND status IN ('queued', 'processing', 'processed')
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .bind(cameraId, cutoffIso)
    .first<ImageRow>()

  return row ? mapImageRow(row) : null
}

export async function getImageById(db: D1Database, imageId: string) {
  const row = await db.prepare(`SELECT ${IMAGE_COLUMNS} FROM camera_images WHERE id = ? LIMIT 1`).bind(imageId).first<ImageRow>()

  return row ? mapImageRow(row) : null
}

export async function getCaptureMedia(db: D1Database, cameraId: string, captureId: string) {
  const result = await db
    .prepare(
      `SELECT ${IMAGE_COLUMNS}
       FROM camera_images
       WHERE camera_id = ?
         AND capture_id = ?
       ORDER BY created_at ASC`
    )
    .bind(cameraId, captureId)
    .all<ImageRow>()

  return (result.results ?? []).map(mapImageRow)
}

export async function insertImageRecord(db: D1Database, record: NewImageRecord) {
  await db
    .prepare(
      `INSERT INTO camera_images (
        id,
        camera_id,
        source_email_message_id,
        source_email_from,
        source_email_to,
        source_email_subject,
        source_email_date,
        attachment_filename,
        content_type,
        raw_r2_key,
        public_r2_key,
        public_url,
        sha256,
        status,
        dedupe_reason,
        capture_id,
        media_role,
        earthranger_event_id,
        earthranger_payload,
        error_message,
        created_at,
        updated_at,
        processed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      record.id,
      record.cameraId,
      record.sourceEmailMessageId,
      record.sourceEmailFrom,
      record.sourceEmailTo,
      record.sourceEmailSubject,
      record.sourceEmailDate,
      record.attachmentFilename,
      record.contentType,
      record.rawR2Key,
      record.publicR2Key,
      record.publicUrl,
      record.sha256,
      record.status,
      record.dedupeReason,
      record.captureId,
      record.mediaRole,
      null,
      null,
      null,
      record.createdAt,
      record.updatedAt,
      null
    )
    .run()
}

export async function updateImageStatus(db: D1Database, imageId: string, status: ImageStatus, errorMessage: string | null) {
  await db
    .prepare(
      `UPDATE camera_images
       SET status = ?, error_message = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(status, errorMessage, new Date().toISOString(), imageId)
    .run()
}

export async function markImageEventCreated(
  db: D1Database,
  imageId: string,
  earthRangerEventId: string,
  earthRangerPayload: string
) {
  await db
    .prepare(
      `UPDATE camera_images
       SET earthranger_event_id = ?,
           earthranger_payload = ?,
           error_message = NULL,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(earthRangerEventId, earthRangerPayload, new Date().toISOString(), imageId)
    .run()
}

export async function markImageProcessed(
  db: D1Database,
  imageId: string,
  earthRangerEventId: string | null,
  earthRangerPayload: string
) {
  const now = new Date().toISOString()

  await db
    .prepare(
      `UPDATE camera_images
       SET status = 'processed',
           earthranger_event_id = ?,
           earthranger_payload = ?,
           error_message = NULL,
           updated_at = ?,
           processed_at = ?
       WHERE id = ?`
    )
    .bind(earthRangerEventId, earthRangerPayload, now, now, imageId)
    .run()
}

export async function markCaptureEventCreated(
  db: D1Database,
  cameraId: string,
  captureId: string,
  earthRangerEventId: string,
  earthRangerPayload: string
) {
  await db
    .prepare(
      `UPDATE camera_images
       SET earthranger_event_id = ?,
           earthranger_payload = ?,
           error_message = NULL,
           updated_at = ?
       WHERE camera_id = ?
         AND capture_id = ?`
    )
    .bind(earthRangerEventId, earthRangerPayload, new Date().toISOString(), cameraId, captureId)
    .run()
}

export async function markCaptureProcessed(
  db: D1Database,
  cameraId: string,
  captureId: string,
  earthRangerEventId: string | null,
  earthRangerPayload: string
) {
  const now = new Date().toISOString()

  await db
    .prepare(
      `UPDATE camera_images
       SET status = 'processed',
           earthranger_event_id = ?,
           earthranger_payload = ?,
           error_message = NULL,
           updated_at = ?,
           processed_at = ?
       WHERE camera_id = ?
         AND capture_id = ?`
    )
    .bind(earthRangerEventId, earthRangerPayload, now, now, cameraId, captureId)
    .run()
}

function mapImageRow(row: ImageRow): StoredImageRecord {
  return {
    id: row.id,
    cameraId: row.camera_id,
    sourceEmailMessageId: row.source_email_message_id,
    sourceEmailFrom: row.source_email_from,
    sourceEmailTo: row.source_email_to,
    sourceEmailSubject: row.source_email_subject,
    sourceEmailDate: row.source_email_date,
    attachmentFilename: row.attachment_filename,
    contentType: row.content_type,
    rawR2Key: row.raw_r2_key,
    publicR2Key: row.public_r2_key,
    publicUrl: row.public_url,
    sha256: row.sha256,
    status: row.status,
    dedupeReason: row.dedupe_reason,
    captureId: row.capture_id,
    mediaRole: row.media_role,
    earthRangerEventId: row.earthranger_event_id,
    earthRangerPayload: row.earthranger_payload,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    processedAt: row.processed_at,
  }
}
