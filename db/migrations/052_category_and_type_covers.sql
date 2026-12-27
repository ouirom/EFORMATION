-- 052_category_and_type_covers.sql
-- Default cover images managed from Administration > Catégories:
--
--   categories.cover_file_id        -- image of a course category (per tenant)
--   file_type_covers                -- image of a content type (pdf, docx, image,
--                                      video_mp4, youtube_link, text), per tenant
--
-- Both point at a file_assets row, like the other cover columns (051). ON DELETE SET NULL:
-- deleting the image file clears the reference instead of blocking the delete, and the
-- lesson/course cover fallback simply moves on to the next image.
-- Additive only: no existing row is changed. Idempotent: safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'categories' AND column_name = 'cover_file_id') THEN
    ALTER TABLE categories ADD COLUMN cover_file_id BIGINT NULL REFERENCES file_assets(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'categories' AND indexname = 'idx_categories_cover_file') THEN
    CREATE INDEX idx_categories_cover_file ON categories (cover_file_id) WHERE cover_file_id IS NOT NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS file_type_covers (
  tenant_id      BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  content_type   VARCHAR(20) NOT NULL CHECK (content_type IN ('pdf', 'docx', 'image', 'video_mp4', 'youtube_link', 'text')),
  cover_file_id  BIGINT NULL REFERENCES file_assets(id) ON DELETE SET NULL,
  updated_at     TIMESTAMP NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
  PRIMARY KEY (tenant_id, content_type)
);
