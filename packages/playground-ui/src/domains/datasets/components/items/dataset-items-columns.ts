import { t as studioT } from '@/lib/i18n';
export type DatasetItemsSortKey = 'createdAt';

export interface DatasetItemsColumn {
  name: string;
  label: string;
  size: string;
  sortKey?: DatasetItemsSortKey;
}

export const COLUMNS: DatasetItemsColumn[] = [
  { name: 'id', label: 'ID', size: '7rem' },
  {
    name: 'input',
    get label() {
      return studioT('Input');
    },
    size: 'minmax(10rem,1fr)',
  },
  {
    name: 'groundTruth',
    get label() {
      return studioT('Ground Truth');
    },
    size: 'minmax(10rem,1fr)',
  },
  {
    name: 'trajectory',
    get label() {
      return studioT('Trajectory');
    },
    size: '8rem',
  },
  {
    name: 'date',
    get label() {
      return studioT('Created');
    },
    size: '10rem',
    sortKey: 'createdAt',
  },
];

export const datasetItemsGridColumns = (selectable: boolean) =>
  [selectable ? 'auto' : '', ...COLUMNS.map(column => column.size)].filter(Boolean).join(' ');
