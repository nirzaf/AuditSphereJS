/**
 * Only an active contact inside its effective window receives a document, accepts one or signs in to the portal,
 * as the source routing requires (source ContactIsEffectiveAt).
 */
export function effectiveContact(at: Date) {
  return {
    isActive: true,
    AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: at } }] }, { OR: [{ validTo: null }, { validTo: { gte: at } }] }],
  };
}
