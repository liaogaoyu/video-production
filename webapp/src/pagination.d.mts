export interface PageSlice<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

export function paginateItems<T>(
  items: readonly T[] | null | undefined,
  page: number,
  pageSize: number,
): PageSlice<T>;

export function findItemPage<T>(
  items: readonly T[] | null | undefined,
  predicate: (item: T, index: number) => boolean,
  pageSize: number,
): number;
