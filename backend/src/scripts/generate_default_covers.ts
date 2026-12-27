// Default images for course categories and content types, for every tenant (or one with TENANT_ID=<id>).
//
// Fills only the EMPTY slots: a category without an image, and a content type without one.
// Existing images are left alone, so the script can be re-run safely. Images are original
// JPEGs drawn from SVG (no downloaded artwork), stored like uploads under UPLOAD_DIR.
//
//   npm run covers:defaults        compiled build (run `npm run build` first)
//   npm run covers:defaults:dev    TypeScript source through tsx
import { DatabaseService } from '../services/database.service';
import { DefaultCoverService } from '../services/default-cover.service';

async function main() {
  const rawTenant = process.env.TENANT_ID;
  const tenantId = rawTenant ? Number(rawTenant) : undefined;
  if (tenantId !== undefined && (!Number.isInteger(tenantId) || tenantId <= 0)) {
    throw new Error('TENANT_ID must be a positive integer when set');
  }

  await DatabaseService.initialize();
  try {
    const counts = await DefaultCoverService.generateMissing(tenantId);
    console.log(`Tenants checked: ${counts.tenants}`);
    console.log(`Category images created: ${counts.categories}`);
    console.log(`Content type images created: ${counts.contentTypes}`);
    console.log(`Slots already filled (left alone): ${counts.skipped}`);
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
