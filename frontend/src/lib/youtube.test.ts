import { describe, expect, it } from 'vitest'
import { youtubeThumbnailUrl, youtubeVideoId } from './youtube'

describe('youtube', () => {
  it('reads the video id from the usual link formats', () => {
    for (const url of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/watch?list=abc&v=dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ?t=3',
      'https://www.youtube.com/embed/dQw4w9WgXcQ',
      'https://youtube.com/shorts/dQw4w9WgXcQ',
    ]) {
      expect(youtubeVideoId(url)).toBe('dQw4w9WgXcQ')
    }
  })

  it('has no thumbnail for other links', () => {
    expect(youtubeThumbnailUrl('https://vimeo.com/123')).toBeNull()
    expect(youtubeThumbnailUrl(undefined)).toBeNull()
  })
})
