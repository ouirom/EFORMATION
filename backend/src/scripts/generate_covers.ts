// Backfill of lesson and course cover images, for every tenant (or one with TENANT_ID=<id>).
//
// Lessons without a cover get one from their content: an image, else a generated preview
// (a frame of an uploaded video, else page 1 of a PDF). Needs ffmpeg and pdftoppm (poppler-utils)
// on the machine; without them the preview step is skipped and the count stays at 0.
//
//   npm run covers:generate        compiled build (run `npm run build` first; this is what the Docker image uses)
//   npm run covers:generate:dev    TypeScript source through tsx
import { DatabaseService } from '../services/database.service';
import { CoverService } from '../services/cover.service';

async function main() {
  const rawTenant = process.env.TENANT_ID;
  const tenantId = rawTenant ? Number(rawTenant) : undefined;
  if (tenantId !== undefined && (!Number.isInteger(tenantId) || tenantId <= 0)) {
    throw new Error('TENANT_ID must be a positive integer when set');
  }

  await DatabaseService.initialize();
  try {
    const counts = await CoverService.backfillAll(tenantId);
    console.log(`Covers generated from a video or PDF: ${counts.previews}`);
    console.log(`Lessons checked: ${counts.lessons}, courses checked: ${counts.courses}`);
  } finally {
    await DatabaseService.close();
  }
}

main()
  .then(() => console.log('Done.'))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
