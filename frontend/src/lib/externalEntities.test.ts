import { describe, expect, it } from 'vitest'
import {
  approvalEntityNeeds,
  deactivationImpact,
  filterEntities,
  findEntityByName,
  normalizeForSearch,
  registrationEntityPayload,
} from './externalEntities'

const ENTITIES = [
  { id: 1, name: 'Société Générale Conseil' },
  { id: 2, name: 'Cabinet Conseil Demo' },
  { id: 3, name: 'Partenaires Formation SARL' },
]

describe('normalizeForSearch', () => {
  it('ignores case, accents and extra spaces', () => {
    expect(normalizeForSearch('  Société   GÉNÉRALE ')).toBe('societe generale')
  })
})

describe('filterEntities', () => {
  it('finds entities without accents and puts names starting with the search first', () => {
    expect(filterEntities(ENTITIES, 'societe').map((e) => e.id)).toEqual([1])
    expect(filterEntities(ENTITIES, 'conseil').map((e) => e.id)).toEqual([2, 1])
    expect(filterEntities(ENTITIES, 'cab').map((e) => e.id)).toEqual([2])
  })

  it('lists everything alphabetically without a search, and does not mutate the input', () => {
    const copy = [...ENTITIES]
    expect(filterEntities(ENTITIES, '').map((e) => e.id)).toEqual([2, 3, 1])
    expect(ENTITIES).toEqual(copy)
  })
})

describe('findEntityByName', () => {
  it('matches a typed name ignoring case and accents', () => {
    expect(findEntityByName(ENTITIES, 'cabinet conseil DEMO')?.id).toBe(2)
    expect(findEntityByName(ENTITIES, 'Societe Generale Conseil')?.id).toBe(1)
    expect(findEntityByName(ENTITIES, 'Nouveau')).toBeUndefined()
    expect(findEntityByName(ENTITIES, '  ')).toBeUndefined()
  })
})

describe('registrationEntityPayload', () => {
  it('sends the entity picked in the list', () => {
    expect(registrationEntityPayload({ mode: 'list', entityId: 2 }, true)).toEqual({ entityId: 2 })
    expect(registrationEntityPayload({ mode: 'list', entityId: null }, true)).toBeNull()
  })

  it('sends a proposed name only when proposals are allowed', () => {
    expect(registrationEntityPayload({ mode: 'proposal', name: '  Nouveau   Cabinet ' }, true)).toEqual({ proposedEntity: 'Nouveau Cabinet' })
    expect(registrationEntityPayload({ mode: 'proposal', name: 'Nouveau' }, false)).toBeNull()
    expect(registrationEntityPayload({ mode: 'proposal', name: '   ' }, true)).toBeNull()
  })
})

describe('approvalEntityNeeds', () => {
  it('collects distinct proposals and requests without entity', () => {
    const needs = approvalEntityNeeds([
      { id: 1, entityId: 2, entityStatus: 'active', entityProposal: null },
      { id: 2, entityId: null, entityProposal: 'Nouveau Cabinet' },
      { id: 3, entityId: null, entityProposal: 'nouveau cabinet' },
      { id: 4, entityId: null, entityProposal: null },
      { id: 5, entityId: 9, entityStatus: 'inactive', entityProposal: null },
    ])
    expect(needs).toEqual({ linked: 1, proposals: ['Nouveau Cabinet'], withoutEntity: 2, needsChoice: true })
  })

  it('needs no choice when every request already has an active entity', () => {
    expect(approvalEntityNeeds([{ id: 1, entityId: 2, entityStatus: 'active', entityProposal: null }]).needsChoice).toBe(false)
  })
})

describe('deactivationImpact', () => {
  it('counts the externals the deactivation turns off', () => {
    expect(deactivationImpact({ active: 2, invited: 1, pending: 1, expired: 4, deactivated: 3, total: 11 })).toBe(4)
    expect(deactivationImpact(undefined)).toBe(0)
  })
})
