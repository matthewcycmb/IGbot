import { ready, scope } from './config';
import { db } from './db';

export const inCloud = () => process.env.HUGO_CLOUD === '1';

// Only the dedicated linked bot can be activated. Never let an incomplete
// migration, preview deployment or missing DM flag erase conversation state.
export async function cloudActive() {
  if (
    !inCloud() ||
    !ready() ||
    scope() !== 'bot' ||
    !process.env.HUGO_ACCOUNT_ID ||
    !process.env.BOT_EXCLUDED_USER ||
    !process.env.OPENAI_API_KEY ||
    process.env.IGBOT_DIRECT_MESSAGES !== '1' ||
    process.env.GROUP_DATABASE_URL ||
    process.env.BOT_LOCAL_RELAY ||
    (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production')
  )
    return false;
  return !!(
    await db().query(
      `SELECT 1 FROM organizer o,bot_cloud_control b WHERE b.enabled
      AND o.account_id=$1 AND o.self_id<>$2 AND o.bot_direct_since IS NOT NULL AND NOT o.all_chats`,
      [process.env.HUGO_ACCOUNT_ID, process.env.BOT_EXCLUDED_USER],
    )
  ).rowCount;
}
