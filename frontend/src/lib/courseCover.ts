/**
 * Images of a course, in the order they are tried (see CoverChain):
 * its own cover, the default image of its category, the default image of the file type of its
 * first lesson (migration 052). Accepts the camelCase and snake_case fields the API returns.
 */
export interface CourseCoverFields {
  coverFileId?: number | null
  cover_file_id?: number | null
  categoryCoverFileId?: number | null
  category_cover_file_id?: number | null
  fileTypeCoverFileId?: number | null
  file_type_cover_file_id?: number | null
}

export function courseCoverSources(course: CourseCoverFields): (number | null | undefined)[] {
  return [
    course.coverFileId ?? course.cover_file_id,
    course.categoryCoverFileId ?? course.category_cover_file_id,
    course.fileTypeCoverFileId ?? course.file_type_cover_file_id,
  ]
}
