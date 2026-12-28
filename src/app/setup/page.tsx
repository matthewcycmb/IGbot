import Link from 'next/link';
import { connection } from 'next/server';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { botHandle } from '../../server/config';
import { Logo } from '../hero';
import { GroupSteps } from '../group-pilot';

export default async function Setup() {
  await connection();
  const handle = botHandle();
  return (
    <div className="canvas">
      <header>
        <Logo bot={!!handle} />
        <Link href="/" className="back">
          <ArrowLeft size={16} /> Back
        </Link>
      </header>
      <main className="board">
        <div className="panel setup">
          <div className="symbol">
            <ShieldCheck />
          </div>
          <h1>Set up the private pilot</h1>
          {handle ? (
            <>
              <p>
                Create a dedicated profile in Instagram. Set the pilot handle to match the registered account.
                The current setting is <b>@{handle}</b>.
              </p>
              <p>
                Verify Instagram’s permission for automated group access and AI processing first. Follow the
                project README to configure a separate database, OpenAI, the signed Unipile webhook and the
                worker. Test delivery with one consenting group.
              </p>
              <GroupSteps handle={handle} />
            </>
          ) : (
            <>
              <p>Your chats stay in the Instagram app. Only the organizer needs to connect.</p>
              <div className="steps">
                <div>
                  <b>Verify account access</b>
                  <p>
                    Confirm your agreement covers personal DMs, group chats, automatic sending and any AI
                    processing. Tell participants how to opt out by sending “stop”.
                  </p>
                </div>
                <div>
                  <b>Connect the server</b>
                  <p>
                    Configure the HTTPS address, Unipile v2 API key and signed webhook on the server. Start
                    the database and worker using the project README. Keep keys off this page.
                  </p>
                </div>
                <div>
                  <b>Choose where to approve</b>
                  <p>
                    On a computer, use UniLogin in Chrome, Edge or Firefox. You can start on your phone and
                    enter the code on your computer. Firefox for Android is experimental.
                  </p>
                  <p>
                    On iPhone or iPad, approval in Safari requires a signed, private IGbot Approval build for
                    iOS or iPadOS 17 or later. This prototype is experimental and unavailable to the public.
                    Review UniLogin’s permissions before enabling it in Safari settings.
                  </p>
                </div>
                <div>
                  <b>Open your private pilot link</b>
                  <p>
                    Sign in only at Instagram.com in the browser you’ll use for approval. Open your invite and
                    choose Connect Instagram. Keep the page open.
                  </p>
                  <p>
                    In Safari, tap Copy code and open UniLogin from the page menu. On a computer, open the
                    UniLogin extension. Choose Link a profile, enter the code and check the Instagram username
                    before approving. Approval gives Unipile account access. IG bot never asks for your
                    password.
                  </p>
                </div>
                <div>
                  <b>Return to Instagram</b>
                  <p>
                    Return to the original tab and wait for verification. Choose Open Instagram DMs. All
                    eligible chats start enabled. Use Conversations to turn individual chats off.
                  </p>
                </div>
              </div>
            </>
          )}
          <Link href="/" className="primary full">
            {handle ? 'Return to Hugo' : 'Return to IG bot'}
          </Link>
        </div>
      </main>
    </div>
  );
}
