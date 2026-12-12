-- 051_cover_images.sql
-- Cover images for courses and lessons, quiz cover images, and question images.
-- Each column points at a file_assets row (the same store used for other uploads).
--
--   courses.cover_file_id     -- course cover image
--   lessons.cover_file_id     -- lesson cover image
--   quizzes.cover_file_id     -- quiz cover image
--   questions.image_file_id   -- image attached to a question
--
-- All nullable: NULL = no image. ON DELETE SET NULL: removing a file asset
-- clears the reference instead of blocking the delete or dropping the row.
-- Partial indexes cover only the rows that actually have an image.
-- Idempotent: safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'courses' AND column_name = 'cover_file_id') THEN
    ALTER TABLE courses ADD COLUMN cover_file_id BIGINT NULL REFERENCES file_assets(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'courses' AND indexname = 'idx_courses_cover_file') THEN
    CREATE INDEX idx_courses_cover_file ON courses (cover_file_id) WHERE cover_file_id IS NOT NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'lessons' AND column_name = 'cover_file_id') THEN
    ALTER TABLE lessons ADD COLUMN cover_file_id BIGINT NULL REFERENCES file_assets(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'lessons' AND indexname = 'idx_lessons_cover_file') THEN
    CREATE INDEX idx_lessons_cover_file ON lessons (cover_file_id) WHERE cover_file_id IS NOT NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'quizzes' AND column_name = 'cover_file_id') THEN
    ALTER TABLE quizzes ADD COLUMN cover_file_id BIGINT NULL REFERENCES file_assets(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'quizzes' AND indexname = 'idx_quizzes_cover_file') THEN
    CREATE INDEX idx_quizzes_cover_file ON quizzes (cover_file_id) WHERE cover_file_id IS NOT NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'questions' AND column_name = 'image_file_id') THEN
    ALTER TABLE questions ADD COLUMN image_file_id BIGINT NULL REFERENCES file_assets(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'questions' AND indexname = 'idx_questions_image_file') THEN
    CREATE INDEX idx_questions_image_file ON questions (image_file_id) WHERE image_file_id IS NOT NULL;
  END IF;
END $$;
