// Use the same exact chapter evidence for preflight and product projection.
export function scopedProductOverrideErrors(id, members, override) {
  const errors = [];
  if (override.preferredDescription && !members.some(member => member.descriptorSuggestion === override.preferredDescription)) {
    errors.push(`Preferred description for ${id} lacks scoped source support`);
  }
  if (override.preferredName && !members.some(member => member.claims.some(claim =>
    claim.predicate === 'name' && ['en', 'zh', 'pinyin'].every(key =>
      !override.preferredName[key] || claim.value?.[key] === override.preferredName[key])))) {
    errors.push(`Preferred name for ${id} lacks scoped source support`);
  }
  return errors;
}
