import { useState } from 'react';
import { SearchPanel } from '../../../src/renderer/features/cc-agent/workdir-browse/search/SearchPanel';
import { useProjectSearch } from '../../../src/renderer/features/cc-agent/workdir-browse/search/hooks/useProjectSearch';
import { AppFrame, mountPage, subscription } from '../../ui-page/harness';

function HostSearchFixture() {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const search = useProjectSearch({
    sessionId: 'task-example', workdir: '/project', query, caseSensitive, maxMatches: 100,
  });
  return (
    <div className="h-full min-h-0" data-ui-page-subject>
      <SearchPanel {...search} query={query} onQueryChange={setQuery}
        caseSensitive={caseSensitive} onCaseSensitiveChange={setCaseSensitive}
        maxMatches={100} onOpenMatch={() => {}} />
    </div>
  );
}

mountPage({
  host: (context) => ({
    search: {
      onEvent: subscription('project-search'),
      cancel: async () => ({ ok: true }),
      start: async (input: { clientSearchId: string }) => {
        if (context.case === 'old-host') return { ok: false, code: 'UNSUPPORTED_CAPABILITY' };
        return {
          ok: true,
          searchId: input.clientSearchId,
          replay: [
            { type: 'match', searchId: input.clientSearchId, relPath: 'src/index.ts', lineNumber: 2,
              lineText: 'const needle = true;', submatches: [{ start: 6, end: 12 }] },
            { type: 'end', searchId: input.clientSearchId, totalMatches: 1, totalFiles: 1, truncated: false },
          ],
        };
      },
    },
  }),
  render: () => <AppFrame header={false}><HostSearchFixture /></AppFrame>,
});
