// Local operator tool. The default invocation makes no requests. The only
// remote write is an explicit, identity-checked subscription for Hugo.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MetaClient, MetaError, metaFields } from '../src/server/meta-client';

const username = 'hugothedog.co';
const callback = 'https://hugo-instagram.vercel.app/api/meta';
const usage = 'Run node --import tsx scripts/meta-setup.ts [--verify | --subscribe].';
type Client = Pick<MetaClient, 'identity' | 'subscriptions' | 'subscribe'>;
type Result = { ok: boolean; message: string };
const failure = (message: string): Result => ({ ok: false, message });

function configurationErrors(env: NodeJS.ProcessEnv) {
  const issues: string[] = [];
  if (env.META_LOGIN !== undefined && env.META_LOGIN !== 'instagram' && env.META_LOGIN !== 'unified')
    issues.push('META_LOGIN');
  if (env.META_DM_MODE !== 'verify' && env.META_DM_MODE !== 'active') issues.push('META_DM_MODE');
  for (const name of ['META_IG_ACCOUNT_ID', 'META_IG_APP_ID']) {
    if (!/^[1-9]\d{0,31}$/.test(env[name] ?? '')) issues.push(name);
  }
  for (const name of ['META_APP_SECRET', 'META_VERIFY_TOKEN']) {
    if (!/^\S{32,}$/.test(env[name] ?? '')) issues.push(name);
  }
  if (!/^[\x21-\x7e]+$/.test(env.META_IG_ACCESS_TOKEN ?? '')) issues.push('META_IG_ACCESS_TOKEN');
  if (env.META_GRAPH_VERSION && !/^v\d+\.\d+$/.test(env.META_GRAPH_VERSION))
    issues.push('META_GRAPH_VERSION');
  if (env.BOT_HANDLE && env.BOT_HANDLE.replace(/^@/, '').toLowerCase() !== username)
    issues.push('BOT_HANDLE');
  if (env.APP_ORIGIN && env.APP_ORIGIN !== new URL(callback).origin) issues.push('APP_ORIGIN');
  return issues;
}

export async function checkMetaSetup(
  args: string[],
  makeClient: () => Client = () => new MetaClient(),
): Promise<Result> {
  const mode = args[0];
  if (args.length > 1 || (mode && mode !== '--verify' && mode !== '--subscribe')) return failure(usage);
  const issues = configurationErrors(process.env);
  if (issues.length) return failure('Missing or invalid settings — ' + issues.join(', ') + '.');
  const { META_APP_SECRET, META_VERIFY_TOKEN, META_IG_ACCESS_TOKEN, META_IG_ACCOUNT_ID } = process.env;
  if (new Set([META_APP_SECRET, META_VERIFY_TOKEN, META_IG_ACCESS_TOKEN]).size !== 3)
    return failure('Use three distinct values for the app secret, verification token and access token.');
  const login = process.env.META_LOGIN === 'unified' ? 'Unified Login' : 'Instagram Login';
  if (!mode)
    return { ok: true, message: `Offline settings check passed for ${login}. Use --verify to check Meta.` };
  try {
    const client = makeClient();
    const identity = await client.identity();
    if (identity.id !== META_IG_ACCOUNT_ID || identity.username.toLowerCase() !== username)
      return failure(
        'Unexpected Instagram account. Check the token and professional user ID for @' + username + '.',
      );

    const existing = await client.subscriptions();
    const missing = metaFields.filter((field) => !existing.includes(field));
    if (missing.length) {
      if (mode !== '--subscribe')
        return failure(
          'Missing account subscriptions — ' + missing.join(', ') + '. Review the app ID and callback first.',
        );
      // Updating subscribed_fields may replace the entire set. Keep every
      // existing field on this app and check the result after the write.
      const requested = [...new Set([...existing, ...missing])];
      if (!(await client.subscribe(requested)))
        return failure('Subscription was not confirmed. Run --verify.');
      const updated = await client.subscriptions();
      if (requested.some((field) => !updated.includes(field)))
        return failure('Subscription readback is incomplete. Check Meta before retrying.');
    }
    return {
      ok: true,
      message: `Verified @${username} and account subscriptions through ${login}. Confirm a real signed DM before activating delivery.`,
    };
  } catch (error) {
    // Provider errors, traces and request URLs can contain credentials.
    if (error instanceof MetaError) {
      if (error.kind === 'auth') return failure('Meta denied access. Check the Instagram token and grants.');
      if (error.kind === 'rate_limit')
        return failure('Meta rate limit reached. Wait for the provider reset.');
      if (error.kind === 'restriction')
        return failure('Resolve the Meta account restriction before proceeding.');
    }
    return failure(
      'Meta verification failed. Check the account, app ID, token, permissions and network. Run --verify before retrying.',
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await checkMetaSetup(process.argv.slice(2));
  console.log(result.message);
  console.log('Instagram webhook URL', callback);
  if (!result.ok) process.exitCode = 1;
}
