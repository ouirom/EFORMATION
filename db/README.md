# Base de données — création manuelle

La base PostgreSQL n'est **jamais** créée automatiquement (ni par `docker-compose`, ni au
démarrage du backend). À faire une fois, dans cet ordre, avant le premier lancement.

## 1. Créer la base vide
```powershell
psql -U postgres -c "CREATE DATABASE db_eformation;"
```
Avec le conteneur du compose : `docker compose up -d postgres`, puis
`docker compose exec postgres psql -U postgres -c "CREATE DATABASE db_eformation;"`
(la base `db_eformation` existe déjà dans ce cas — passer à l'étape 2).

## 2. Appliquer le schéma de base (migrations jusqu'à 033 incluses)
```powershell
psql -U postgres -d db_eformation -f db/bci_lms_schema_postgres.sql
```
Avec le compose : `docker compose exec -T postgres psql -U postgres -d db_eformation < db/bci_lms_schema_postgres.sql`

## 3. Appliquer les migrations 034 → 050
Renseigner `backend/.env` (`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`), puis :
```powershell
npm install
npm run db:migrate
```
Ces migrations exécutent les `db/migrations/034…050_*.sql` correspondants (idempotents).

## 4. Données initiales
Créer au minimum un tenant et un compte administrateur avec `psql`
(aucun script de seed n'est fourni).

## Vérification
Au démarrage, le backend journalise « Database schema is behind the code — missing
migration(s) » si une migration manque (`backend/src/database/schemaCheck.ts`).

## Évolutions ultérieures
Toute nouvelle migration s'applique à la main : `.sql` de `db/migrations/` via `psql`, ou
`npm run db:migrate` si elle a un équivalent dans `db/knex_migrations/`.
