import { benchmark } from './benchmark';
import { invitations } from './invitations';
import { venues } from './venues';
import { revisions } from './revisions';
import { safeguards } from './safeguards';

export const scenarios = [...invitations, ...venues, ...revisions, ...safeguards, ...benchmark];
