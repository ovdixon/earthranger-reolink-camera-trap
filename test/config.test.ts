import { describe, expect, it } from 'vitest'
import { loadConfig, parseCameras, parseClassifierMode } from '../src/config'

describe('config', () => {
  it('parses and indexes camera config', () => {
    const config = loadConfig({
      EARTHRANGER_ORIGIN: 'https://earthranger.example.com/',
      EARTHRANGER_EVENT_TYPE: 'camera_trap_sighting_rep',
      CLASSIFIER_MODE: 'passthrough',
      PUBLIC_MEDIA_ORIGIN: 'https://camera-media.example.com/',
      MAX_EMAIL_BYTES: '1024',
      MAX_UPLOAD_BYTES: '52428800',
      DEDUP_WINDOW_SECONDS: '60',
      ALLOWED_SENDER_EMAILS_JSON: '["Sender@Example.com"]',
      CAMERAS_JSON:
        '[{"id":"p330-office-01","email":"P330-OFFICE-01@Camera.Example.com","name":"Office","model":"Reolink P330","latitude":1,"longitude":104}]',
    })

    expect(config.earthRangerOrigin).toBe('https://earthranger.example.com')
    expect(config.publicMediaOrigin).toBe('https://camera-media.example.com')
    expect(config.allowedSenderEmails.has('sender@example.com')).toBe(true)
    expect(config.camerasByEmail.get('p330-office-01@camera.example.com')?.detectionLabel).toBe('person_test')
    expect(config.camerasById.get('p330-office-01')?.ftpPrefix).toBe('ftp-inbox/p330-office-01/')
    expect(config.camerasByFtpPrefix.get('ftp-inbox/p330-office-01/')?.id).toBe('p330-office-01')
  })

  it('normalizes explicit camera FTP prefixes', () => {
    const [camera] = parseCameras(
      '[{"id":"a","email":"a@example.com","ftp_prefix":"/site/north-beach/a/","name":"A","model":"M","latitude":1,"longitude":2}]'
    )

    expect(camera.ftpPrefix).toBe('site/north-beach/a/')
  })

  it('rejects duplicate camera emails', () => {
    expect(() =>
      parseCameras(
        '[{"id":"a","email":"x@example.com","name":"A","model":"M","latitude":1,"longitude":2},{"id":"b","email":"x@example.com","name":"B","model":"M","latitude":1,"longitude":2}]'
      )
    ).toThrow(/Duplicate camera email/)
  })

  it('rejects duplicate camera FTP prefixes', () => {
    expect(() =>
      parseCameras(
        '[{"id":"a","email":"a@example.com","ftp_prefix":"ftp-inbox/shared","name":"A","model":"M","latitude":1,"longitude":2},{"id":"b","email":"b@example.com","ftp_prefix":"ftp-inbox/shared/","name":"B","model":"M","latitude":1,"longitude":2}]'
      )
    ).toThrow(/Duplicate camera FTP prefix/)
  })

  it('parses classifier modes conservatively', () => {
    expect(parseClassifierMode('passthrough')).toBe('passthrough')
    expect(parseClassifierMode('animaldetect')).toBe('animaldetect')
    expect(() => parseClassifierMode('humans')).toThrow(/CLASSIFIER_MODE/)
  })
})
