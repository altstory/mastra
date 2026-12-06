import { t as studioT } from '@/lib/i18n';
/** The comparison's place until the URL names two versions. */
export function DatasetVersionsPickTwo() {
  return (
    <div className="grid h-full min-w-min content-start items-start overflow-auto">
      <div className="py-5 text-center text-muted-foreground">
        <p>{studioT('Select at least two versions to compare.')}</p>
      </div>
    </div>
  );
}
