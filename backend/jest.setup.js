// Jest setup: pin the (PostgreSQL) database name so tests never follow a developer's local backend/.env.
process.env.DB_NAME = 'db_eformation';
