// The coordinator binds an exact list of source pages to an owner dispatch.
// Coverage, rather than the number of reads, determines the current page.
function sameList(left, right) {
  return Array.isArray(left) && left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function currentPage(job, scope) {
  const covered = new Set(job.coveredUnits);
  const index = scope.pages.findIndex(page => page.some(id => !covered.has(id)));
  return index === -1 ? scope.pages.length : index;
}

export function checkContinuousOwnerPageRead(job, args) {
  const scope = job.dispatch?.owner?.pageScope;
  if (!scope) return;
  if (scope.denyBulkArtifacts?.includes(args.artifact) &&
    args.metadataOnly !== true && args.pointer === undefined && !args.pointers?.length) {
    throw new Error('Use the sealed source page or bounded JSON pointers for supporting evidence.');
  }
  if (args.artifact !== scope.artifact) return;
  const index = currentPage(job, scope);
  const pointers = args.pointers ?? [args.pointer];
  const allowed = new Set(['/arrayLengths', '/vocabulary']);
  if (args.metadataOnly === true) allowed.add('/pages');
  if (index < scope.pages.length) allowed.add('/pages/' + index);
  if (!pointers.every(pointer => allowed.has(pointer))) {
    throw new Error('Read the active source page only. Save its bilingual coverage before reading the next page.');
  }
}

export function checkContinuousOwnerPageCoverage(job, unitIds) {
  const scope = job.dispatch?.owner?.pageScope;
  if (!scope) return;
  const index = currentPage(job, scope);
  if (index >= scope.pages.length || !sameList(unitIds, scope.pages[index])) {
    throw new Error('Record the exact source unit IDs of the active page in order.');
  }
}
