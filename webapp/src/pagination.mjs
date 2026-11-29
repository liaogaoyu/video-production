/** Slice a list into a clamped page window with boundary metadata. */
export function paginateItems(items, page, pageSize) {
  const list = Array.isArray(items) ? items : [];
  const safePageSize = Math.max(1, Math.floor(Number(pageSize) || 1));
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const safePage = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
  const startIndex = (safePage - 1) * safePageSize;
  const endIndex = Math.min(startIndex + safePageSize, total);
  return {
    items: list.slice(startIndex, endIndex),
    page: safePage,
    pageSize: safePageSize,
    total,
    totalPages,
    startIndex,
    endIndex,
  };
}

/** Find the 1-based page number containing the first matching item, or 1 if absent. */
export function findItemPage(items, predicate, pageSize) {
  if (!Array.isArray(items) || typeof predicate !== "function") return 1;
  const index = items.findIndex(predicate);
  if (index < 0) return 1;
  const safePageSize = Math.max(1, Math.floor(Number(pageSize) || 1));
  return Math.floor(index / safePageSize) + 1;
}
