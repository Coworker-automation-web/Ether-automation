import { useState } from 'react';
import { Badge } from '../../app/components/Badge';
import { HistoryItemView } from '../../app/components/history/HistoryItemView';
import { HistoryShell } from '../../app/components/history/HistoryShell';
import { HistoryTabs } from '../../app/components/history/HistoryTabs';
import { HistoryViewAll } from '../../app/components/history/HistoryViewAll';
import { AgentMenu } from '../../app/components/workspace/AgentMenu';
import { BottomBar } from '../../app/components/workspace/BottomBar';
import { GenerateButton } from '../../app/components/workspace/GenerateButton';
import { ToolPills } from '../../app/components/workspace/ToolPills';
import { WebToggle } from '../../app/components/workspace/WebToggle';
import { WorkspaceHeader } from '../../app/components/workspace/WorkspaceHeader';
import styles from './_Gallery.module.css';
import { AGENTS, HISTORY, HISTORY_TABS, MORE_ITEMS, TOOLS } from './_data';
import { Caption, Section } from './_Section';

const noop = (): void => undefined;

/** Dev-only: every workspace/history component in each of its states. State here only drives the demos. */
export function WorkspaceSections() {
  const [tool, setTool] = useState('write');
  const [more, setMore] = useState('none');
  const [agent, setAgent] = useState('default');
  const [web, setWeb] = useState(true);
  const [status, setStatus] = useState<'idle' | 'running'>('idle');
  const [files, setFiles] = useState<string[]>([]);
  const [tab, setTab] = useState('all');
  const [selected, setSelected] = useState<string | null>('h2');

  return (
    <>
      <Section title="Workspace header">
        <WorkspaceHeader
          headingLevel={3}
          badge={<Badge label="Powered by API Key 1" icon="zap" iconStrokeWidth={2.5} />}
          title="What would you like to create?"
          subtitle="Draft, generate, plan — all in one workspace."
        />
        <WorkspaceHeader headingLevel={3} title="Title only" />
      </Section>

      <Section title="Tool pills">
        <Caption>Interactive (selected: {tool}; last “More” choice: {more})</Caption>
        <ToolPills
          tools={TOOLS}
          value={tool}
          onChange={setTool}
          moreItems={MORE_ITEMS}
          onMoreSelect={setMore}
        />
        <Caption>Blueprint selected</Caption>
        <ToolPills tools={TOOLS} value="blueprint" onChange={noop} moreItems={MORE_ITEMS} />
        <Caption>“More” menu without items</Caption>
        <ToolPills tools={TOOLS} value="plan" onChange={noop} />
      </Section>

      <Section title="Agent menu">
        <div className={styles.row}>
          <AgentMenu value={agent} options={AGENTS} onChange={setAgent} />
          {AGENTS.slice(1).map((a) => (
            <AgentMenu key={a.id} value={a.id} options={AGENTS} onChange={noop} />
          ))}
        </div>
      </Section>

      <Section title="Web toggle">
        <div className={styles.row}>
          <WebToggle enabled={web} onToggle={setWeb} />
          <WebToggle enabled={false} onToggle={noop} />
          <WebToggle
            enabled={false}
            onToggle={noop}
            disabled
            disabledReason="Web access is turned off for this workspace."
          />
          <WebToggle
            enabled
            onToggle={noop}
            disabled
            disabledReason="Web access is required by this agent."
          />
          <WebToggle enabled={false} onToggle={noop} disabled />
        </div>
      </Section>

      <Section title="Generate button">
        <div className={styles.row}>
          <GenerateButton
            status={status}
            onClick={() => setStatus('running')}
            onCancel={() => setStatus('idle')}
          />
          <GenerateButton status="idle" onClick={noop} onCancel={noop} />
          <GenerateButton status="running" onClick={noop} onCancel={noop} />
          <GenerateButton status="idle" onClick={noop} onCancel={noop} disabled />
        </div>
      </Section>

      <Section title="Bottom bar">
        <Caption>Interactive. Attached: {files.length ? files.join(', ') : 'none'}</Caption>
        <BottomBar
          onFiles={(list) => setFiles(list.map((f) => f.name))}
          agent={{ value: agent, options: AGENTS, onChange: setAgent }}
          web={{ enabled: web, onToggle: setWeb }}
          generate={{
            status,
            onClick: () => setStatus('running'),
            onCancel: () => setStatus('idle'),
          }}
        />
        <Caption>Running, web disabled, attach disabled</Caption>
        <BottomBar
          onFiles={noop}
          attachDisabled
          agent={{ value: 'research', options: AGENTS, onChange: noop }}
          web={{
            enabled: false,
            onToggle: noop,
            disabled: true,
            disabledReason: 'Web access is turned off for this workspace.',
          }}
          generate={{ status: 'running', onClick: noop, onCancel: noop }}
        />
      </Section>

      <Section title="History item">
        <div className={`${styles.stack} ${styles.narrow}`}>
          <HistoryItemView title="AI Productivity Tips" meta="Summarized • 2m ago" onSelect={noop} />
          <HistoryItemView title="Project Ethia – Planning" meta="Summarized • 12m ago" selected onSelect={noop} />
          <HistoryItemView
            title="A very long title that has to be truncated with an ellipsis"
            meta="Summarized • 1d ago"
            onSelect={noop}
          />
        </div>
      </Section>

      <Section title="History shell">
        <Caption>Column on desktop; below 768px a “History” button opens it as a bottom sheet.</Caption>
        <HistoryShell
          title="Active History"
          badge={<Badge label="Powered by API Key 2" dotColor="green" icon="sparkle" />}
          tabs={<HistoryTabs tabs={HISTORY_TABS} value={tab} onChange={setTab} />}
          list={HISTORY.slice(0, tab === 'all' ? 7 : 3).map((item) => (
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
      </Section>
    </>
  );
}
