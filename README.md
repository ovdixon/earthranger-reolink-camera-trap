# EarthRanger Reolink Camera Trap

Reolink P330 camera-trap pipeline for paired Home Assistant photo and video captures:

```text
Home Assistant person/motion trigger
  -> camera.snapshot temporary JPEG
  -> camera.record temporary MP4 clip
  -> authenticated Worker upload with shared capture_id
  -> Cloudflare R2 originals/public buckets
  -> Queue
  -> EarthRanger passthrough test event + JPEG attachment + video_url field
  -> delete temporary Home Assistant staging files
```

AnimalDetect is intentionally not called in this MVP. A paired JPEG + MP4 capture creates one `wildlife_camera_sighting` event with `detection_label: person_test`. The JPEG is attached to EarthRanger. The MP4 is stored in R2 and linked through event details.

Home Assistant is only used as the local camera bridge. Media should not be retained on the Home Assistant device; files are staged briefly in `/media/camera-traps`, uploaded immediately, and removed by cleanup actions.

## Cloudflare

Create the initial Cloudflare resources before deploying:

- Worker: `earthranger-reolink-camera-trap`
- R2 originals bucket: `earthranger-camera-trap-originals`
- R2 public bucket: `earthranger-camera-trap-public`
- Queue: `earthranger-camera-trap-images`
- D1 database: `earthranger-camera-traps`

Required secrets:

```bash
npx wrangler secret put EARTHRANGER_API_TOKEN
npx wrangler secret put ADMIN_TRIGGER_SECRET
npx wrangler secret put HA_INGEST_SECRET
```

Configure `wrangler.jsonc`:

- `PUBLIC_MEDIA_ORIGIN`: custom domain attached to the public R2 bucket.
- `CAMERAS_JSON`: one entry per camera. `ftp_prefix` can remain for the legacy R2-object path but is not used by the Home Assistant upload path.
- `MAX_UPLOAD_BYTES`: maximum direct Home Assistant upload size. Current default: 50 MB.

Do not commit private deployment values such as exact camera coordinates, production EarthRanger origins, or real secrets. This repo ignores `.env`, `.dev.vars`, and `.local/` for local-only deployment copies.

## EarthRanger Event Fields

Add visible fields to the `wildlife_camera_sighting` event type with these exact keys:

- `image_url`
- `video_url`
- `media_url`
- `capture_id`

Use `video_url` as the main review link for MP4 playback. Existing details such as hashes and classifier metadata are still sent even if they are not visible in the EarthRanger UI.

## Home Assistant Photo + Video Test

First confirm Home Assistant can record a local MP4. Use `/media` for staging because Home Assistant allows camera recordings there by default:

```yaml
action: camera.record
target:
  entity_id: camera.YOUR_CAMERA_ENTITY
data:
  filename: /media/camera-traps/camera_01_test.mp4
  duration: 10
```

Home Assistant's `camera.record` action writes to a file path first. The upload action reads that staged MP4, then the automation calls a separate cleanup action. Keep these as separate `shell_command` actions because Home Assistant does not allow shell helpers such as `;`, `&&`, or pipes when templating shell commands.

```yaml
shell_command:
  prepare_camera_trap_staging: "mkdir -p /media/camera-traps"
  list_camera_trap_staging: "ls -la /media/camera-traps"
  check_camera_trap_video: 'wc -c "/media/camera-traps/{{ filename }}"'
  upload_camera_trap_photo: >
    curl -fsS -X POST
    -H "Authorization: Bearer <HA_INGEST_SECRET>"
    -H "Content-Type: image/jpeg"
    -H "X-Camera-Id: {{ camera_id }}"
    -H "X-Filename: {{ filename }}"
    -H "X-Captured-At: {{ captured_at }}"
    -H "X-Capture-Id: {{ capture_id }}"
    -H "X-Media-Role: thumbnail"
    --data-binary "@/media/camera-traps/{{ filename }}"
    "https://<your-worker>.workers.dev/ingest/home-assistant"
  upload_camera_trap_video: >
    curl -fsS -X POST
    -H "Authorization: Bearer <HA_INGEST_SECRET>"
    -H "Content-Type: video/mp4"
    -H "X-Camera-Id: {{ camera_id }}"
    -H "X-Filename: {{ filename }}"
    -H "X-Captured-At: {{ captured_at }}"
    -H "X-Capture-Id: {{ capture_id }}"
    -H "X-Media-Role: video"
    --data-binary "@/media/camera-traps/{{ filename }}"
    "https://<your-worker>.workers.dev/ingest/home-assistant"
  delete_camera_trap_file: 'rm -f "/media/camera-traps/{{ filename }}"'
```

Example automation shape:

```yaml
alias: Camera trap photo and video upload - Camera 01
mode: single
trigger:
  - platform: state
    entity_id: binary_sensor.camera_01_camera_motion
    to: "on"
action:
  - action: shell_command.prepare_camera_trap_staging
  - variables:
      capture_id: "camera_01_{{ now().strftime('%Y%m%d_%H%M%S') }}"
      photo_filename: "{{ capture_id }}.jpg"
      video_filename: "{{ capture_id }}.mp4"
      captured_at: "{{ now().isoformat() }}"
  - action: camera.snapshot
    target:
      entity_id: camera.camera_01_camera_fluent
    data:
      filename: "/media/camera-traps/{{ photo_filename }}"
  - action: shell_command.upload_camera_trap_photo
    data:
      camera_id: camera-01
      filename: "{{ photo_filename }}"
      capture_id: "{{ capture_id }}"
      captured_at: "{{ captured_at }}"
  - action: camera.record
    target:
      entity_id: camera.camera_01_camera_fluent
    data:
      filename: "/media/camera-traps/{{ video_filename }}"
      duration: 10
  - delay: "00:00:02"
  - action: shell_command.upload_camera_trap_video
    data:
      camera_id: camera-01
      filename: "{{ video_filename }}"
      capture_id: "{{ capture_id }}"
      captured_at: "{{ captured_at }}"
  - action: shell_command.delete_camera_trap_file
    data:
      filename: "{{ photo_filename }}"
  - action: shell_command.delete_camera_trap_file
    data:
      filename: "{{ video_filename }}"
```

For debugging, run `shell_command.list_camera_trap_staging` and `shell_command.check_camera_trap_video` before upload. During testing, leave cleanup as a separate final action so a failed upload does not erase the clip before inspection.

Manual paired upload test:

```yaml
action: shell_command.upload_camera_trap_photo
data:
  camera_id: camera-01
  filename: camera_01_test.jpg
  capture_id: camera_01_test
  captured_at: "2026-07-02T17:04:00+07:00"
```

```yaml
action: shell_command.upload_camera_trap_video
data:
  camera_id: camera-01
  filename: camera_01_test.mp4
  capture_id: camera_01_test
  captured_at: "2026-07-02T17:04:00+07:00"
```

## Local Commands

```bash
npm run test
npm run typecheck
npm run dev
npm run deploy
```

Reprocess one image:

```bash
curl -X POST "https://<worker>/admin/reprocess" \
  -H "Authorization: Bearer $ADMIN_TRIGGER_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"imageId":"<image-id>"}'
```
