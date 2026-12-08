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

// The open panel fills the space under the tabs; this column hands it to the dropzone or the editor.
const panelColumnClassName = 'flex min-h-0 flex-col';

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
    <Tabs value={tab} defaultTab="upload" onValueChange={onTabChange} layout="fill" className="h-full">
      <TabList variant="pill">
        <Tab value="upload">{studioT('Upload file')}</Tab>
        <Tab value="paste">{studioT('Paste JSON')}</Tab>
      </TabList>

      <TabContent value="upload">
        <div className={panelColumnClassName}>
          {file ? (
            <FileCard file={file} validation={validation} onReplace={onReplace} disabled={disabled} />
          ) : (
            <Dropzone onFileSelect={onFileSelect} disabled={disabled} />
          )}
        </div>
      </TabContent>

      <TabContent value="paste">
        <div className={panelColumnClassName}>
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
        </div>
      </TabContent>
    </Tabs>
  );
}
