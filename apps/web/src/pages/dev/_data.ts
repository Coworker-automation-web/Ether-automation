import type { OptionItem, ToolItem } from '../../app/components/workspace/types';

export const TOOLS: ToolItem[] = [
  { id: 'write', label: 'Write', icon: 'pen' },
  { id: 'plan', label: 'Create Plan', icon: 'play' },
  { id: 'blueprint', label: 'Build Blueprint', icon: 'grid' },
  { id: 'more', label: 'More' },
];

export const MORE_ITEMS: OptionItem[] = [
  { id: 'summarize', label: 'Summarize', icon: 'list' },
  { id: 'rewrite', label: 'Rewrite', icon: 'pen' },
];

export const AGENTS: OptionItem[] = [
  { id: 'default', label: 'Default Agent', icon: 'sparkle' },
  { id: 'fast', label: 'Fast Agent', icon: 'zap' },
  { id: 'creative', label: 'Creative Agent', icon: 'star' },
  { id: 'research', label: 'Research Agent', icon: 'search' },
];

export const HISTORY = [
  { id: 'h1', title: 'AI Productivity Tips', meta: 'Summarized • 2m ago' },
  { id: 'h2', title: 'Project Ethia – Planning', meta: 'Summarized • 12m ago' },
  { id: 'h3', title: 'Web Design Ideas', meta: 'Summarized • 1h ago' },
  { id: 'h4', title: 'Study Plan – Class 9', meta: 'Summarized • 2h ago' },
  { id: 'h5', title: 'Future City Concept', meta: 'Summarized • 3h ago' },
  { id: 'h6', title: 'Metse App Features', meta: 'Summarized • 1d ago' },
  { id: 'h7', title: 'Fitness Routine', meta: 'Summarized • 1d ago' },
];

export const HISTORY_TABS = [
  { id: 'all', label: 'All' },
  { id: 'recent', label: 'Recent' },
  { id: 'summarized', label: 'Summarized' },
];
