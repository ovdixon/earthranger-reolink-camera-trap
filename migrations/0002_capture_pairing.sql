ALTER TABLE camera_images ADD COLUMN capture_id TEXT;
ALTER TABLE camera_images ADD COLUMN media_role TEXT;

CREATE INDEX IF NOT EXISTS idx_camera_images_capture
  ON camera_images(camera_id, capture_id);

CREATE INDEX IF NOT EXISTS idx_camera_images_capture_role
  ON camera_images(camera_id, capture_id, media_role);
