-- 049_external_catalogue.sql
-- Reserved catalogue for external participants (role 'externe').
--
--   courses.visible_to_externals  -- false (default): the course is hidden from externals,
--                                    unless they are already enrolled in it or it is assigned
--                                    to them (directly, to their role, or to their partner
--                                    entity). Every existing course starts hidden.
--   course_assignments.assignment_type gains 'external_entity': target_id = external_entities.id,
--                                    i.e. every active external of that entity, including the
--                                    ones who join it later.
-- Idempotent: safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'courses' AND column_name = 'visible_to_externals') THEN
    ALTER TABLE courses ADD COLUMN visible_to_externals BOOLEAN NOT NULL DEFAULT FALSE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'course_assignments_assignment_type_check' AND pg_get_constraintdef(oid) LIKE '%external_entity%'
  ) THEN
    ALTER TABLE course_assignments DROP CONSTRAINT IF EXISTS course_assignments_assignment_type_check;
    ALTER TABLE course_assignments ADD CONSTRAINT course_assignments_assignment_type_check
      CHECK (assignment_type IN ('role', 'service', 'direction', 'subsidiary', 'enterprise', 'user', 'team', 'external_entity'));
  END IF;
END $$;
