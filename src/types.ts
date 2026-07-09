export type ClassifierMode = 'passthrough' | 'animaldetect'

export type CameraConfig = {
  id: string
  email: string
  ftpPrefix: string
  name: string
  model: string
  latitude: number
  longitude: number
  detectionLabel: string
}

export type ConfigEnv = {
  EARTHRANGER_ORIGIN: string
  EARTHRANGER_EVENT_TYPE: string
  CLASSIFIER_MODE: string
  PUBLIC_MEDIA_ORIGIN: string
  MAX_EMAIL_BYTES: string
  MAX_UPLOAD_BYTES: string
  DEDUP_WINDOW_SECONDS: string
  ALLOWED_SENDER_EMAILS_JSON: string
  CAMERAS_JSON: string
}

export type SecretEnv = {
  EARTHRANGER_API_TOKEN: string
  ADMIN_TRIGGER_SECRET: string
  HA_INGEST_SECRET: string
}

export type RuntimeConfig = {
  earthRangerOrigin: string
  earthRangerEventType: string
  classifierMode: ClassifierMode
  publicMediaOrigin: string
  maxEmailBytes: number
  maxUploadBytes: number
  dedupeWindowSeconds: number
  allowedSenderEmails: Set<string>
  camerasByEmail: Map<string, CameraConfig>
  camerasByFtpPrefix: Map<string, CameraConfig>
  camerasById: Map<string, CameraConfig>
}

export type CameraTrapEnv = Env & SecretEnv

export type ImageStatus = 'waiting_pair' | 'queued' | 'processing' | 'processed' | 'duplicate' | 'failed'

export type CameraMediaContentType = 'image/jpeg' | 'image/png' | 'video/mp4'

export type CameraMediaKind = 'image' | 'video'

export type CameraMediaRole = 'thumbnail' | 'video'

export type IncomingCameraMedia = {
  camera: CameraConfig
  sourceId: string | null
  sourceFrom: string
  sourceTo: string
  sourceSubject: string | null
  sourceDate: string
  attachmentFilename: string | null
  contentType: CameraMediaContentType
  content: Uint8Array
  captureId: string | null
  mediaRole: CameraMediaRole | null
}

export type IncomingImage = {
  camera: CameraConfig
  sourceEmailMessageId: string | null
  sourceEmailFrom: string
  sourceEmailTo: string
  sourceEmailSubject: string | null
  sourceEmailDate: string
  attachmentFilename: string | null
  contentType: 'image/jpeg' | 'image/png'
  content: Uint8Array
}

export type IncomingOriginalImage = IncomingCameraMedia & {
  rawR2Key: string
}

export type StoredImageRecord = {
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
  status: ImageStatus
  dedupeReason: string | null
  captureId: string | null
  mediaRole: CameraMediaRole | null
  earthRangerEventId: string | null
  earthRangerPayload: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  processedAt: string | null
}

export type NewImageRecord = Omit<
  StoredImageRecord,
  'earthRangerEventId' | 'earthRangerPayload' | 'errorMessage' | 'processedAt'
> & {
  earthRangerEventId?: null
  earthRangerPayload?: null
  errorMessage?: null
  processedAt?: null
}

export type ProcessImageMessage = {
  imageId: string
  cameraId: string
  captureId?: string | null
}

export type R2ObjectCreateMessage = {
  bucket: string
  eventTime?: string
  object: {
    key: string
    size?: number
    eTag?: string
  }
  action?: string
}

export type EarthRangerEventPayload = {
  event_type: string
  title: string
  state: 'new'
  priority: 0
  time: string
  location: {
    latitude: number
    longitude: number
  }
  event_details: {
    camera_id: string
    camera_name: string
    camera_model: string
    capture_time: string
    detection_label: string
    confidence: null
    ai_provider: 'none_passthrough'
    media_type: CameraMediaKind
    media_url: string
    image_url: string | null
    video_url: string | null
    source_media_sha256: string
    source_image_sha256: string | null
    source_video_sha256: string | null
    source_email_message_id: string | null
    capture_id: string | null
    classifier_mode: 'passthrough'
  }
}
