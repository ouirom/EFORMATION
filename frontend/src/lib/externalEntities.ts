/**
 * Partner entities (« Entités partenaires ») of the external participants:
 * the registration list, the approval of a request and the deactivation prompt.
 */

export interface EntityOption {
  id: number
  name: string
}

/** Lowercase without accents, for a forgiving search (« societe » finds « Société »). */
export function normalizeForSearch(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** The entities matching a search, names starting with it first, then alphabetical. */
export function filterEntities<T extends EntityOption>(entities: T[], query: string): T[] {
  const q = normalizeForSearch(query)
  const list = q ? entities.filter((e) => normalizeForSearch(e.name).includes(q)) : [...entities]
  return list.sort((a, b) => {
    const aStarts = q && normalizeForSearch(a.name).startsWith(q) ? 0 : 1
    const bStarts = q && normalizeForSearch(b.name).startsWith(q) ? 0 : 1
    return aStarts - bStarts || a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' })
  })
}

/** An entity of the list whose name is the typed one (case/accents ignored), if any. */
export function findEntityByName<T extends EntityOption>(entities: T[], name: string): T | undefined {
  const q = normalizeForSearch(name)
  return q ? entities.find((e) => normalizeForSearch(e.name) === q) : undefined
}

export type EntityChoice = { mode: 'list'; entityId: number | null } | { mode: 'proposal'; name: string }

/**
 * What /auth/register/external receives for the entity, or null when the choice
 * is incomplete (nothing picked, empty name, or proposals not allowed).
 */
export function registrationEntityPayload(
  choice: EntityChoice,
  allowProposal: boolean
): { entityId: number } | { proposedEntity: string } | null {
  if (choice.mode === 'list') return choice.entityId ? { entityId: choice.entityId } : null
  const name = choice.name.trim().replace(/\s+/g, ' ')
  if (!name || !allowProposal) return null
  return { proposedEntity: name }
}

/** A pending request as the approval dialog sees it. */
export interface PendingRequest {
  id: number
  entityId: number | null
  entityStatus?: string | null
  entityProposal: string | null
}

/**
 * What approving these requests needs: the proposed entity names to create
 * (distinct, case-insensitive), and how many requests have neither an
 * (active) entity nor a proposal -- they can only be approved by linking an
 * existing entity.
 */
export function approvalEntityNeeds(requests: PendingRequest[]) {
  const proposals = new Map<string, string>()
  let withoutEntity = 0
  let linked = 0
  for (const r of requests) {
    if (r.entityId && (r.entityStatus ?? 'active') === 'active') {
      linked++
    } else if (!r.entityId && r.entityProposal?.trim()) {
      const key = normalizeForSearch(r.entityProposal)
      if (!proposals.has(key)) proposals.set(key, r.entityProposal.trim())
    } else {
      withoutEntity++
    }
  }
  return {
    linked,
    proposals: [...proposals.values()],
    withoutEntity,
    /** Some request can't be approved as is: the dialog must offer an entity choice. */
    needsChoice: proposals.size > 0 || withoutEntity > 0,
  }
}

export interface EntityCounts {
  active: number
  pending: number
  invited: number
  expired: number
  deactivated: number
  total: number
}

/** How many externals deactivating the entity turns off (active, invited, pending). */
export function deactivationImpact(counts: Partial<EntityCounts> | undefined): number {
  if (!counts) return 0
  return (counts.active ?? 0) + (counts.invited ?? 0) + (counts.pending ?? 0)
}
