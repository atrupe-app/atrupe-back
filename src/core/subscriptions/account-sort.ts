/** As ordens das listas de contas do Super Admin. */
export const ACCOUNT_SORT_VALUES = [
  'name',
  'updated_at',
  'created_at',
  'last_access_desc',
  'last_access_asc',
] as const;
export type AccountSort = (typeof ACCOUNT_SORT_VALUES)[number];
