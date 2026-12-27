import { describe, it, expect } from 'vitest'
import { courseCoverSources } from './courseCover'

describe('courseCoverSources', () => {
  it('lists the own cover, then the category image, then the file-type image', () => {
    expect(courseCoverSources({ coverFileId: 1, categoryCoverFileId: 2, fileTypeCoverFileId: 3 })).toEqual([1, 2, 3])
  })

  it('accepts the snake_case fields of the API', () => {
    expect(courseCoverSources({ cover_file_id: null, category_cover_file_id: 5, file_type_cover_file_id: 6 })).toEqual([null, 5, 6])
  })

  it('prefers the camelCase value when both are present', () => {
    expect(courseCoverSources({ coverFileId: 9, cover_file_id: 1 })[0]).toBe(9)
  })
})
