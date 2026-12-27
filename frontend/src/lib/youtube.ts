/** Video id of a YouTube link (watch, youtu.be, embed or shorts), else null. */
export function youtubeVideoId(url?: string | null): string | null {
  const match = url?.match(/(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/)
  return match ? match[1] : null
}

/** Public thumbnail of a YouTube link, or null when the link is not a YouTube video. */
export function youtubeThumbnailUrl(url?: string | null): string | null {
  const id = youtubeVideoId(url)
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null
}
