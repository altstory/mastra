'use client';

import type { ReactNode } from 'react';
import { usePanelClose } from './dataset-item-panel-context';
import { DataPanel } from '@/ds/components/DataPanel';
import { t as studioT } from '@/lib/i18n';

export function DatasetItemPanelHeader({ actions }: { actions?: ReactNode }) {
  const onClose = usePanelClose();
  return (
    <DataPanel.Header>
      <DataPanel.Heading>{studioT('Dataset item')}</DataPanel.Heading>
      <DataPanel.HeaderActions>
        {actions}
        <DataPanel.CloseButton icon="x" onClick={onClose} tooltip={studioT('Close detail panel')} />
      </DataPanel.HeaderActions>
    </DataPanel.Header>
  );
}
