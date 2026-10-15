import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/asyncHandler';
import { BadRequestError } from '../middleware/error.middleware';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import {
  ExternalParticipantService,
  ExternalScope,
  ExternalTab,
  EXTERNAL_TABS,
  externalScopeFor,
} from '../services/external-participant.service';
import { ExternalEntityService } from '../services/external-entity.service';
import { ExternalReferentService, requireAdminScope } from '../services/external-referent.service';

/**
 * Administration > Intervenants externes (/api/v1/externals): external
 * participants' access requests, invitations, end of access. Who may use it,
 * and on which externals, is decided by externalScopeFor: admins (everything)
 * and internal referents (only the partner entities they are referent of).
 */
const router = Router();

interface ExternalRequest extends AuthRequest {
  externalScope?: ExternalScope;
}

const validate = (req: any) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    throw BadRequestError('Validation error', 'VALIDATION_ERROR', errors.array());
  }
};

router.use(authenticate, (req: ExternalRequest, _res, next) => {
  externalScopeFor(req.user)
    .then((scope) => {
      req.externalScope = scope;
      next();
    })
    .catch(next);
});

const scope = (req: ExternalRequest) => req.externalScope!;
const actor = (req: ExternalRequest) => req.user!.id;
const idParam = (req: ExternalRequest) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) throw BadRequestError('Invalid id');
  return id;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ids = body('ids').isArray({ min: 1, max: 200 }).custom((list: unknown[]) => list.every((v) => Number.isInteger(Number(v)) && Number(v) > 0));
const optionalDate = (field: string) => body(field).optional({ nullable: true }).custom((v) => v === null || v === '' || DATE.test(String(v)));
const endChoice = [optionalDate('date'), body('days').optional({ nullable: true }).isInt({ min: 1, max: 3650 })];

/**
 * @route GET /api/v1/externals?tab=pending|invited|active|inactive&search=&entityId=<id>|none
 * @desc One tab of the page, with the count of every tab and the partner entities (filter).
 */
router.get(
  '/',
  asyncHandler(async (req: ExternalRequest, res) => {
    const tab = (String(req.query.tab || 'pending') as ExternalTab);
    if (!(tab in EXTERNAL_TABS)) throw BadRequestError('Unknown tab');
    const { page, limit } = parsePagination(req, { defaultLimit: 20, maxLimit: 100 });
    const rawEntity = typeof req.query.entityId === 'string' ? req.query.entityId : '';
    const entityId = rawEntity === 'none' ? 'none' : /^\d+$/.test(rawEntity) ? Number(rawEntity) : undefined;
    const [result, access] = await Promise.all([
      ExternalParticipantService.list(scope(req), {
        tab,
        page,
        limit,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        entityId,
      }),
      ExternalParticipantService.access(scope(req)),
    ]);
    res.json({
      success: true,
      data: result.data,
      meta: { ...buildPaginationMeta(result.total, page, limit), counts: result.counts, entities: result.entities, access },
    });
  })
);

/** @route GET /api/v1/externals/stats -- the page header (counts, entities, completions this month), within the scope. */
router.get(
  '/stats',
  asyncHandler(async (req: ExternalRequest, res) => {
    res.json({ success: true, data: await ExternalParticipantService.stats(scope(req)) });
  })
);

/** @route GET /api/v1/externals/referent-candidates?search= -- staff who can be named referent (admins only). */
router.get(
  '/referent-candidates',
  asyncHandler(async (req: ExternalRequest, res) => {
    requireAdminScope(scope(req), 'the choice of a referent');
    const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 100) : undefined;
    res.json({ success: true, data: await ExternalReferentService.candidates(scope(req).tenantId, search) });
  })
);

router.get(
  '/:id(\\d+)',
  asyncHandler(async (req: ExternalRequest, res) => {
    res.json({ success: true, data: await ExternalParticipantService.get(scope(req), idParam(req)) });
  })
);

/**
 * @route POST /api/v1/externals/approve { ids, accessEndDate?, entityId?, createProposedEntity? }
 * @desc entityId links every approved request to that entity; createProposedEntity
 * creates (or reuses) the entity each requester proposed. Requests left without an
 * entity are returned in `needsEntity`.
 */
router.post(
  '/approve',
  [
    ids,
    optionalDate('accessEndDate'),
    body('entityId').optional({ nullable: true }).isInt({ min: 1 }),
    body('createProposedEntity').optional().isBoolean(),
  ],
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    const result = await ExternalParticipantService.approve(
      scope(req),
      actor(req),
      req.body.ids.map(Number),
      req.body.accessEndDate || null,
      { entityId: req.body.entityId ? Number(req.body.entityId) : null, createProposed: req.body.createProposedEntity === true }
    );
    res.json({ success: true, data: result });
  })
);

/** @route POST /api/v1/externals/reject { ids, reason } */
router.post(
  '/reject',
  [ids, body('reason').isString().trim().isLength({ min: 3, max: 1000 })],
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    const result = await ExternalParticipantService.reject(scope(req), actor(req), req.body.ids.map(Number), req.body.reason);
    res.json({ success: true, data: result });
  })
);

/** @route POST /api/v1/externals/invite */
router.post(
  '/invite',
  [
    body('firstName').isString().trim().notEmpty().isLength({ max: 100 }),
    body('lastName').isString().trim().notEmpty().isLength({ max: 100 }),
    body('email').isEmail().normalizeEmail(),
    // Invitations always name the partner entity (an active one).
    body('entityId').isInt({ min: 1 }).toInt(),
    body('jobTitle').optional({ nullable: true, checkFalsy: true }).isString().trim().isLength({ max: 150 }),
    body('phone').optional({ nullable: true, checkFalsy: true }).trim().matches(/^[+0-9 ().-]{6,30}$/),
    optionalDate('accessEndDate'),
  ],
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    const data = await ExternalParticipantService.invite(scope(req), actor(req), req.body);
    res.status(201).json({ success: true, data });
  })
);

router.post(
  '/:id(\\d+)/resend-invitation',
  asyncHandler(async (req: ExternalRequest, res) => {
    await ExternalParticipantService.resendInvitation(scope(req), actor(req), idParam(req));
    res.json({ success: true });
  })
);

router.delete(
  '/:id(\\d+)/invitation',
  asyncHandler(async (req: ExternalRequest, res) => {
    await ExternalParticipantService.cancelInvitation(scope(req), actor(req), idParam(req));
    res.json({ success: true });
  })
);

/** @route PUT /api/v1/externals/:id { displayName?, entityId?, jobTitle?, phone?, accessEndDate? (null = no limit) } */
router.put(
  '/:id(\\d+)',
  [
    body('displayName').optional().isString().trim().notEmpty().isLength({ max: 200 }),
    body('entityId').optional().isInt({ min: 1 }).toInt(),
    body('jobTitle').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('phone').optional({ nullable: true, checkFalsy: true }).trim().matches(/^[+0-9 ().-]{6,30}$/),
    optionalDate('accessEndDate'),
  ],
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    const input = { ...req.body };
    if (input.accessEndDate === '') input.accessEndDate = null;
    res.json({ success: true, data: await ExternalParticipantService.update(scope(req), actor(req), idParam(req), input) });
  })
);

/** @route POST /api/v1/externals/:id/extend { days } | { date } */
router.post(
  '/:id(\\d+)/extend',
  endChoice,
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    res.json({ success: true, data: await ExternalParticipantService.extend(scope(req), actor(req), idParam(req), req.body) });
  })
);

/** @route POST /api/v1/externals/:id/reactivate { days } | { date } */
router.post(
  '/:id(\\d+)/reactivate',
  endChoice,
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    res.json({ success: true, data: await ExternalParticipantService.reactivate(scope(req), actor(req), idParam(req), req.body) });
  })
);

router.post(
  '/:id(\\d+)/deactivate',
  asyncHandler(async (req: ExternalRequest, res) => {
    await ExternalParticipantService.deactivate(scope(req), actor(req), idParam(req));
    res.json({ success: true });
  })
);

router.post(
  '/:id(\\d+)/force-logout',
  asyncHandler(async (req: ExternalRequest, res) => {
    const closedSessions = await ExternalParticipantService.forceLogout(scope(req), actor(req), idParam(req));
    res.json({ success: true, data: { closedSessions } });
  })
);

// ==================== PARTNER ENTITIES (Entités partenaires) ====================

const entityFields = [
  body('type').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  body('contactName').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
  body('contactEmail').optional({ nullable: true, checkFalsy: true }).isEmail(),
  body('contactPhone').optional({ nullable: true, checkFalsy: true }).trim().matches(/^[+0-9 ().-]{6,30}$/),
  body('contractReference').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  body('notes').optional({ nullable: true }).isString().isLength({ max: 4000 }),
  // Internal referent: an eligible staff member's id, or null for none.
  body('referentUserId').optional({ nullable: true }).custom((v) => v === null || v === '' || (Number.isInteger(Number(v)) && Number(v) > 0)),
];

/** @route GET /api/v1/externals/entities?search=&status=active|inactive|all -- with the externals' counts. */
router.get(
  '/entities',
  asyncHandler(async (req: ExternalRequest, res) => {
    const status = ['active', 'inactive', 'all'].includes(String(req.query.status)) ? (String(req.query.status) as any) : 'all';
    const data = await ExternalEntityService.list(scope(req), {
      status,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    res.json({ success: true, data });
  })
);

/** @route POST /api/v1/externals/entities */
router.post(
  '/entities',
  [body('name').isString().trim().notEmpty().isLength({ max: 200 }), ...entityFields],
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    res.status(201).json({ success: true, data: await ExternalEntityService.create(scope(req), actor(req), req.body) });
  })
);

/** @route GET /api/v1/externals/entities/:id -- the entity, its externals (progress) and their certificates. */
router.get(
  '/entities/:id(\\d+)',
  asyncHandler(async (req: ExternalRequest, res) => {
    res.json({ success: true, data: await ExternalEntityService.get(scope(req), idParam(req)) });
  })
);

/** @route PUT /api/v1/externals/entities/:id */
router.put(
  '/entities/:id(\\d+)',
  [body('name').optional().isString().trim().notEmpty().isLength({ max: 200 }), ...entityFields],
  asyncHandler(async (req: ExternalRequest, res) => {
    validate(req);
    res.json({ success: true, data: await ExternalEntityService.update(scope(req), actor(req), idParam(req), req.body) });
  })
);

/** @route POST /api/v1/externals/entities/:id/deactivate -- also deactivates its externals (sessions closed). */
router.post(
  '/entities/:id(\\d+)/deactivate',
  asyncHandler(async (req: ExternalRequest, res) => {
    res.json({ success: true, data: await ExternalEntityService.deactivate(scope(req), actor(req), idParam(req)) });
  })
);

/** @route POST /api/v1/externals/entities/:id/reactivate -- the entity only, not its people. */
router.post(
  '/entities/:id(\\d+)/reactivate',
  asyncHandler(async (req: ExternalRequest, res) => {
    res.json({ success: true, data: await ExternalEntityService.reactivate(scope(req), actor(req), idParam(req)) });
  })
);

router.post(
  '/:id(\\d+)/reset-password',
  asyncHandler(async (req: ExternalRequest, res) => {
    await ExternalParticipantService.sendPasswordReset(scope(req), actor(req), idParam(req));
    res.json({ success: true });
  })
);

export default router;
