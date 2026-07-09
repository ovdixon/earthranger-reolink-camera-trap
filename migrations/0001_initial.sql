CREATE TABLE IF NOT EXISTS camera_images (
  id TEXT PRIMARY KEY,
  camera_id TEXT NOT NULL,
  source_email_message_id TEXT,
  source_email_from TEXT NOT NULL,
  source_email_to TEXT NOT NULL,
  source_email_subject TEXT,
  source_email_date TEXT NOT NULL,
  attachment_filename TEXT,
  content_type TEXT NOT NULL,
  raw_r2_key TEXT NOT NULL,
  public_r2_key TEXT NOT NULL,
  public_url TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL,
  dedupe_reason TEXT,
  earthranger_event_id TEXT,
  earthranger_payload TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  processed_at TEXT,
  UNIQUE(camera_id, sha256)
);

CREATE INDEX IF NOT EXISTS idx_camera_images_camera_created
  ON camera_images(camera_id, created_at);

CREATE INDEX IF NOT EXISTS idx_camera_images_status
  ON camera_images(status, updated_at);

CREATE INDEX IF NOT EXISTS idx_camera_images_email_message
  ON camera_images(source_email_message_id);
