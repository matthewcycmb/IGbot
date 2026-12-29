// The provider normalizes users to opaque, chat-local IDs. "owner" is the
// connected account. Messages sent by the assistant never enter this stream.
export type Message = {
  id: string;
  senderId: string;
  text: string;
  at: string;
  replyTo?: string;
  // Fingerprint of a voice attachment, independent of the transcript.
  voiceKey?: string;
  // A late answer to an expired form must still stay out of AI context.
  privateForm?: true;
  // Only a validated public URL, never an invitation or session credential.
  browserPage?: string;
  reminderTimePrompt?: true;
  // Added only after a reminder question was actually sent in this DM.
  reminderOffer?: 'calendar' | 'email' | 'both' | 'setup';
};

export type Plan = {
  id: string;
  revision: number;
  title: string;
  location?: string;
  withdrawnStart?: string;
  startsAt: string;
  timeZone: string;
  reminderAt: string | null;
  bot?: boolean;
  appointment?: true;
  appointmentPin?: 'pinned' | 'unavailable';
  pinnedPromptId?: string;
  // A direct request can start with just the requester until a second human joins.
  openInvite?: boolean;
  secondReminderAt?: string | null;
  leadMinutes?: number;
  status:
    | 'suggested'
    | 'deciding'
    | 'rescheduling'
    | 'approving'
    | 'confirming'
    | 'confirmed'
    | 'checking'
    | 'reconfirmed'
    | 'cancelled'
    | 'declined';
  followUp?: 'choice' | 'details' | 'approval' | 'cancelled';
  followUpId?: string;
  followUpAt?: string;
  needs?: 'when' | 'where';
  // Time and message ID of the last proposal. Approval must refer to this version.
  proposedAt?: string;
  proposalId?: string;
  participants: string[];
  yes: string[];
  evidence: string[];
  group?: boolean;
  promptId?: string;
  promptAt?: string;
  receiptId?: string;
  reactionYes?: string[];
  reactionAliases?: Record<string, string>;
  reactionAt?: Record<string, string>;
};

export type Evaluation = {
  history: Message[];
  plans: Plan[];
  timeZone: string;
  now: string;
  backfill: boolean;
  organizer: string;
  promptStyle?: number;
  group: boolean;
  bot?: boolean;
};

export type Outcome = {
  plans: Plan[];
  prompts: { planId: string; text: string }[];
  mute?: boolean;
};
