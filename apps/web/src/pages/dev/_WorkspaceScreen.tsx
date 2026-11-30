import { useState } from 'react';
import { AppShell } from '../../app/components/AppShell';
import { Badge } from '../../app/components/Badge';
import { HistoryItemView } from '../../app/components/history/HistoryItemView';
import { HistoryShell } from '../../app/components/history/HistoryShell';
import { HistoryTabs } from '../../app/components/history/HistoryTabs';
import { HistoryViewAll } from '../../app/components/history/HistoryViewAll';
import { Icon } from '../../app/components/Icon';
import type { SidebarNavItem } from '../../app/components/Sidebar';
import { BottomBar } from '../../app/components/workspace/BottomBar';
import { ToolPills } from '../../app/components/workspace/ToolPills';
import { WorkspaceHeader } from '../../app/components/workspace/WorkspaceHeader';
import canvas from '../../app/components/Canvas.module.css';
import layout from '../../app/components/WorkspaceLayout.module.css';
import { AGENTS, HISTORY, HISTORY_TABS, MORE_ITEMS, TOOLS } from './_data';

const NAV: SidebarNavItem[] = [
  { label: 'Workspace', href: '#', icon: 'home', current: true },
  { label: 'History', href: '#', icon: 'clock' },
  { label: 'Library', href: '#', icon: 'folder' },
  { label: 'Agents', href: '#', icon: 'agents' },
  { label: 'Settings', href: '#', icon: 'settings' },
];

const noop = (): void => undefined;

/** Dev-only: the workspace page composed from the presentational components, for comparison with the prototype. */
export default function WorkspaceScreen() {
  const [tool, setTool] = useState('write');
  const [agent, setAgent] = useState('default');
  const [web, setWeb] = useState(true);
  const [status, setStatus] = useState<'idle' | 'running'>('idle');
  const [tab, setTab] = useState('all');
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <AppShell
      homeHref="/"
      navItems={NAV}
      footer={{ titleLines: ['Build. Plan. Create.'], caption: 'With Ether.' }}
      topbar={{ initials: 'V' }}
    >
      <div className={layout.layout}>
        <section className={layout.card} aria-label="Workspace">
          <WorkspaceHeader
            badge={<Badge label="Powered by API Key 1" icon="zap" iconStrokeWidth={2.5} />}
            title="What would you like to create?"
            subtitle="Draft, generate, plan — all in one workspace."
          />
          <ToolPills
            tools={TOOLS}
            value={tool}
            onChange={setTool}
            moreItems={MORE_ITEMS}
            onMoreSelect={noop}
          />
          <div className={canvas.box}>
            <div className={canvas.emptyState}>
              <Icon name="sparkle" className={canvas.star} />
              <div className={canvas.hint}>Start typing or choose a tool above...</div>
            </div>
          </div>
          <BottomBar
            onFiles={noop}
            agent={{ value: agent, options: AGENTS, onChange: setAgent }}
            web={{ enabled: web, onToggle: setWeb }}
            generate={{
              status,
              onClick: () => setStatus('running'),
              onCancel: () => setStatus('idle'),
            }}
          />
        </section>

        <HistoryShell
          title="Active History"
          badge={<Badge label="Powered by API Key 2" dotColor="green" icon="sparkle" />}
          tabs={<HistoryTabs tabs={HISTORY_TABS} value={tab} onChange={setTab} />}
          list={HISTORY.map((item) => (
            <HistoryItemView
              key={item.id}
              title={item.title}
              meta={item.meta}
              selected={selected === item.id}
              onSelect={() => setSelected(item.id)}
            />
          ))}
          footer={<HistoryViewAll onClick={noop} />}
        />
      </div>
    </AppShell>
  );
}
