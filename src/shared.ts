import type { Plan } from './planner';
export type ActionCard = {
  id: string;
  kind: 'restaurant' | 'flight' | 'stay' | 'purchase' | 'calendar' | 'email' | 'task' | 'catalog' | 'browser';
  chat: string;
  request: string;
  url: string;
  canQuote: boolean;
  channel?: 'venue-email' | 'phone';
  watching?: boolean;
  resolution?: string;
  operatorVerified?: boolean;
  state: 'ready' | 'quoted' | 'submitting' | 'pending' | 'unknown' | 'confirmed' | 'failed';
  quote?: {
    provider?: 'opentable' | 'venue-email' | 'phone';
    summary: string;
    terms: string;
    total: string;
    currency: string;
    expiresAt: string;
    test?: boolean;
  };
  approval?: string;
  reference?: string;
};
export type PlanCard = Pick<
  Plan,
  | 'id'
  | 'title'
  | 'location'
  | 'needs'
  | 'startsAt'
  | 'timeZone'
  | 'status'
  | 'reminderAt'
  | 'secondReminderAt'
  | 'openInvite'
> & {
  chatId: string;
  chat: string;
  count: number;
  total: number;
  failure: string | null;
  copyText: string | null;
};
export type MetaStatus = {
  route: 'unipile' | 'meta';
  mode: 'off' | 'verify' | 'active';
  configured: boolean;
  verifiedAt?: string;
  checkedAt?: string;
  issue?:
    | 'auth'
    | 'configuration'
    | 'identity'
    | 'webhook'
    | 'subscriptions'
    | 'existing_chats'
    | 'restriction'
    | 'rate_limit'
    | 'unavailable';
};
export type SetupState = {
  botHandle?: string;
  directMessages?: boolean;
  ready: boolean;
  signedIn: boolean;
  ai: boolean;
  inboxDefault?: boolean;
  linking?: boolean;
  pendingApprovalUntil?: string;
  profile?: {
    meta?: MetaStatus;
    enforcement?: { incident: string; reason: string; detectedAt: string };
    endpoints?: Array<{
      route: string;
      minute: number;
      day: number;
      failures: number;
      throttled: number;
      cached: number;
      held: number;
      reminders: number;
      allowance: number | null;
      remaining: number | null;
      resetAt: string | null;
      checkedAt: string | null;
    }>;
    historyRetryAt?: string;
    historyUsage?: { allowance: number; remaining: number; resetAt: string; checkedAt: string };
    monitor?: {
      support?: { reference: string; title: string; at: string; group: boolean; paused: boolean }[] | null;
      reports?: { reference: string; channel: string; title: string; action: string; at: string }[] | null;
      deliveries: { sent: number; failed: number; overdue: number } | null;
      replyP95Ms: number | null;
      unavailable: boolean;
      lowHistory: boolean;
      highSpend: boolean;
      incompleteSpend: boolean;
      highFailureRate: boolean;
      slowReplies: boolean;
    };
    missedReplies?: number;
    actions?: ActionCard[];
    usage?: { model: string; calls: number; usd: number; searches: number; unpriced: number };
    tools?: {
      web?: boolean;
      desktop?: boolean;
      catalog?: string[];
      email: boolean;
      calendar: boolean;
      task: boolean;
      table: boolean;
      venueEmail?: boolean;
      venuePhone?: boolean;
    };
    account: string;
    name: string;
    promptStyle?: number;
    timezone: string;
    active: boolean;
    interrupted?: boolean;
    paused: boolean;
    worker: boolean;
    calendar: string | null;
    googleFeed?: string | null;
    google?: { configured: boolean; connected: boolean; error: boolean };
    all: boolean;
    excludedCount?: number;
    allowGroups: boolean;
    allowAll: boolean;
    chats: {
      id: string;
      name: string;
      group: boolean;
      muted: boolean;
      syncFailed: boolean;
      stopped?: boolean;
    }[];
    plans: PlanCard[];
  };
};
