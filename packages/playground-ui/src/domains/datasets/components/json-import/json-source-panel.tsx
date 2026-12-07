import type { JSONImportValidation } from '../../utils/json-validation';
import { Dropzone } from './dropzone';
import { FileCard } from './file-card';
import { CodeEditor } from '@/ds/components/CodeEditor';
import { Tab, TabContent, TabList, Tabs } from '@/ds/components/Tabs';
import { t as studioT, useLocale } from '@/lib/i18n';

export type JSONSourceTab = 'upload' | 'paste';

export interface JSONSourceFile {
  name: string;
  size: number;
}

export interface JSONSourcePanelProps {
  tab: JSONSourceTab;
  onTabChange: (tab: JSONSourceTab) => void;
  file: JSONSourceFile | null;
  onFileSelect: (file: File) => void;
  onReplace: () => void;
  pastedText: string;
  onPastedTextChange: (text: string) => void;
  validation: JSONImportValidation;
  /** While the dialog imports, the source can no longer change. */
  disabled: boolean;
}

const PASTE_PLACEHOLDER = `[
  { "input": "…", "groundTruth": "…" }
]`;

const tabContentClassName = 'flex min-h-0 flex-1 flex-col py-0';

export function JSONSourcePanel({
  tab,
  onTabChange,
  file,
  onFileSelect,
  onReplace,
  pastedText,
  onPastedTextChange,
  validation,
  disabled,
}: JSONSourcePanelProps) {
  useLocale();
  return (
    <Tabs value={tab} defaultTab="upload" onValueChange={onTabChange} className="flex h-full flex-col gap-3">
      <TabList variant="pill">
        <Tab value="upload">{studioT('Upload file')}</Tab>
        <Tab value="paste">{studioT('Paste JSON')}</Tab>
      </TabList>

      <TabContent value="upload" className={tabContentClassName}>
        {file ? (
          <FileCard file={file} validation={validation} onReplace={onReplace} disabled={disabled} />
        ) : (
          <Dropzone onFileSelect={onFileSelect} disabled={disabled} />
        )}
      </TabContent>

      <TabContent value="paste" className={tabContentClassName}>
        <CodeEditor
          aria-label={studioT('JSON items')}
          language="json"
          lineNumbers={false}
          showCopyButton={false}
          placeholder={PASTE_PLACEHOLDER}
          value={pastedText}
          onChange={onPastedTextChange}
          editable={!disabled}
          className="min-h-50 flex-1"
        />
      </TabContent>
    </Tabs>
  );
}
