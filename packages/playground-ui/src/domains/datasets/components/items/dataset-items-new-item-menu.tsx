import { t as studioT } from '@/lib/i18n';
('use client');

import { Button, CreateButton } from '@/ds/components/Button';
import { ButtonsGroup } from '@/ds/components/ButtonsGroup';
import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { IconArrowOutOfBox } from '@/ds/icons/central/IconArrowOutOfBox';
import { IconChevronDownMedium } from '@/ds/icons/central/IconChevronDownMedium';
import { IconFileText } from '@/ds/icons/central/IconFileText';

export interface DatasetItemsAddActions {
  onAdd: () => void;
  onImportCsv: () => void;
  onImportJson: () => void;
}

/** "New item", with the CSV and JSON imports in its menu. Pressing C adds an item. */
export function DatasetItemsNewItemMenu({ onAdd, onImportCsv, onImportJson }: DatasetItemsAddActions) {
  return (
    <ButtonsGroup>
      <CreateButton onClick={onAdd} tooltip={studioT('Add an item')}>
        {studioT('New item')}
      </CreateButton>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <Button size="icon-md" aria-label={studioT('Dataset actions menu')}>
            <IconChevronDownMedium />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Item onSelect={onImportCsv}>
            <IconArrowOutOfBox />
            {studioT('Import CSV')}
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={onImportJson}>
            <IconFileText />
            {studioT('Import JSON')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu>
    </ButtonsGroup>
  );
}
