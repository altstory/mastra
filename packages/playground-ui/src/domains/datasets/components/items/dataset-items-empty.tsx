import { t as studioT } from '@/lib/i18n';
import type { DatasetItemsAddActions } from './dataset-items-new-item-menu';
import { Button, CreateButton } from '@/ds/components/Button';
import { EmptyState } from '@/ds/components/EmptyState';
import { IconArrowOutOfBox } from '@/ds/icons/central/IconArrowOutOfBox';
import { IconFileText } from '@/ds/icons/central/IconFileText';
import { IconSquareArrowTopRight } from '@/ds/icons/central/IconSquareArrowTopRight';

/** The list's place on a dataset without items: add one, or import some. */
export function DatasetItemsEmpty({ onAdd, onImportCsv, onImportJson }: DatasetItemsAddActions) {
  return (
    <EmptyState
      titleSlot={studioT('No items yet')}
      descriptionSlot={
        <>
          {studioT('Add items to this dataset to use them')}
          <br />
          {studioT('in experiment runs.')}
        </>
      }
      actionSlot={
        <div className="flex flex-col items-center gap-2">
          <div className="flex items-center gap-2">
            <CreateButton variant="primary" onClick={onAdd} tooltip={studioT('Add an item')}>
              {studioT('New item')}
            </CreateButton>
            <Button onClick={onImportCsv} icon={<IconArrowOutOfBox />}>
              {studioT('Import CSV')}
            </Button>
            <Button onClick={onImportJson} icon={<IconFileText />}>
              {studioT('Import JSON')}
            </Button>
          </div>
          <Button
            variant="ghost"
            render={<a href="https://mastra.ai/docs/evals/datasets" target="_blank" rel="noopener noreferrer" />}
            icon={<IconSquareArrowTopRight />}
          >
            {studioT('Datasets documentation')}
          </Button>
        </div>
      }
      variant="fill"
    />
  );
}
