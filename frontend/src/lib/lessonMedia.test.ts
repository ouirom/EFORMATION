import { describe, it, expect } from 'vitest'
import { getLessonMedia, MEDIA_KIND_COLORS, MEDIA_KIND_ORDER } from './lessonMedia'

describe('getLessonMedia', () => {
  it('reads the aggregated content_types of the catalog', () => {
    expect(getLessonMedia({ type: 'document', content_types: 'pdf,image' })).toEqual({
      main: 'pdf',
      others: ['image'],
    })
  })

  it('reads the camelCase contentTypes of the favorites endpoint', () => {
    expect(getLessonMedia({ type: 'video', contentTypes: 'text,docx' })).toEqual({
      main: 'docx',
      others: ['text'],
    })
  })

  it('falls back to the content rows when there is no aggregate', () => {
    expect(getLessonMedia({ type: 'document', contents: [{ type: 'text' }, { type: 'image' }] })).toEqual({
      main: 'image',
      others: ['text'],
    })
  })

  it('prefers the aggregate over the content rows', () => {
    expect(getLessonMedia({ type: 'document', content_types: 'pdf', contents: [{ type: 'image' }] })).toEqual({
      main: 'pdf',
      others: [],
    })
  })

  it('treats video_mp4 and youtube_link as one video kind', () => {
    expect(getLessonMedia({ content_types: 'youtube_link,video_mp4,pdf' })).toEqual({
      main: 'video',
      others: ['pdf'],
    })
    expect(getLessonMedia({ content_types: 'video_mp4,youtube_link' })).toEqual({ main: 'video', others: [] })
  })

  it('orders the kinds video > pdf > docx > image > text, with unique others', () => {
    expect(getLessonMedia({ content_types: 'text,image,docx,pdf,video_mp4,text,pdf' })).toEqual({
      main: 'video',
      others: ['pdf', 'docx', 'image', 'text'],
    })
    expect(MEDIA_KIND_ORDER).toEqual(['video', 'pdf', 'docx', 'image', 'text'])
  })

  it('picks the main kind by priority even when it is not first', () => {
    expect(getLessonMedia({ content_types: 'image,docx' })).toEqual({ main: 'docx', others: ['image'] })
  })

  it('falls back to lesson.type when there are no content rows', () => {
    expect(getLessonMedia({ type: 'video', content_types: null, contents: [] })).toEqual({ main: 'video', others: [] })
    expect(getLessonMedia({ type: 'document', content_types: '' })).toEqual({ main: 'pdf', others: [] })
    expect(getLessonMedia({ type: 'quiz' })).toEqual({ main: 'text', others: [] })
    expect(getLessonMedia({})).toEqual({ main: 'text', others: [] })
  })

  it('ignores unknown content types and falls back when none is recognised', () => {
    expect(getLessonMedia({ type: 'video', content_types: 'link,unknown' })).toEqual({ main: 'video', others: [] })
    expect(getLessonMedia({ type: 'document', content_types: 'pdf,link' })).toEqual({ main: 'pdf', others: [] })
  })

  it('ignores whitespace around the aggregated types', () => {
    expect(getLessonMedia({ content_types: ' image , pdf ' })).toEqual({ main: 'pdf', others: ['image'] })
  })

  it('has a colour for every kind', () => {
    expect(MEDIA_KIND_COLORS).toEqual({
      video: '#1d4ed8',
      pdf: '#b91c1c',
      docx: '#1e3a8a',
      image: '#15803d',
      text: '#475569',
    })
  })
})
