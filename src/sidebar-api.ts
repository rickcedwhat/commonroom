interface Entry {
  id: string;
  createdAt: string;
}

interface ProjectEvent extends Entry {
  projectId: string;
  actor: string;
}

export interface Edit extends ProjectEvent {
  kind: 'edit';
  path: string;
  source: 'ui' | 'agent' | 'external';
  changeType?: 'edit' | 'create' | 'delete' | 'directory' | 'rename' | 'restore';
  entryType?: 'directory' | 'file';
  sessionId?: string | null;
  beforeHash: string | null;
  afterHash: string | null;
  startLine?: number;
  endLine?: number;
  count?: number;
  updatedAt?: string;
  observedAs?: string;
}

interface Review extends ProjectEvent {
  kind: 'review';
  eventIds?: string[];
  path?: string;
}

export type ActivityEvent = Edit | Review
  | (ProjectEvent & { kind: 'thread' | 'reply'; threadId: string; path: string; startLine?: number; messageDeleted?: boolean })
  | (ProjectEvent & { kind: 'context'; action?: 'create' | 'edit' | 'archive' | 'supersede' });

export interface Summary extends ProjectEvent {
  title: string;
  description: string;
  eventIds: string[];
  paths: string[];
  events: Edit[];
}

interface AuthoredText extends Entry {
  author: string;
  text: string;
  chatId?: string | null;
}

export interface Thread {
  revision: string;
  openingDeleted?: boolean;
  id: string;
  projectId: string;
  path: string;
  createdAt: string;
  status: 'open' | 'resolved';
  resolvedAt?: string;
  anchor: {
    kind: 'line' | 'range' | 'symbol';
    line: number;
    endLine?: number;
    symbol?: string | null;
    revision?: string;
    snippet?: string;
    uncertain?: boolean;
  };
  messages: (AuthoredText & { source?: 'ui' | 'agent'; requestReply?: boolean })[];
}

export interface AgentSession {
  key: string;
  agent: string;
  summary: string;
  startedAt: string;
  lastReport: string;
  stale: boolean;
  pathsUnavailable: boolean;
  intent: string | null;
  files: { path: string; at: string }[];
}

export interface ContextNote extends AuthoredText {
  title: string;
  revision: string;
  status: 'active' | 'archived' | 'superseded';
  editedBy?: string;
  editedAt?: string;
  closedBy?: string;
  closedAt?: string;
  supersedes?: string;
  replacedBy?: string;
  history?: ContextNote[];
}

export interface SidebarResponses {
  threads: { threads: Thread[] };
  events: { events: ActivityEvent[]; summaries: Summary[]; sessions: AgentSession[] };
  review: {
    checkpoint: Review | null;
    pending: Edit[];
    summaries: Pick<Summary, 'id' | 'title' | 'description' | 'eventIds'>[];
    pendingCount: number;
    counts: Record<string, { added: number; removed: number }>;
  };
  context: { notes: ContextNote[]; historyRevision: string };
}

// Keep the existing transport and error handling. Only the workspace owns polling.
export async function readSidebar(project: string, request: (url: string) => Promise<unknown>): Promise<SidebarResponses> {
  const query = '?project=' + encodeURIComponent(project);
  function get<K extends keyof SidebarResponses>(route: K) {
    return request('/api/' + route + query) as Promise<SidebarResponses[K]>;
  }
  const [threads, events, review, context] = await Promise.all([
    get('threads'), get('events'), get('review'), get('context'),
  ]);
  return { threads, events, review, context };
}
