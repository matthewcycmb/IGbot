import type { ReactNode } from 'react';
import { groupWelcome } from '../group-welcome';

export function GroupIntro({ handle, children }: { handle: string; children: ReactNode }) {
  return (
    <main className="board">
      <section className="panel group-intro">
        <h1>Plans for the group chat</h1>
        <p>
          Invite @{handle} to suggest restaurants and remind friends about meetups. You choose which Instagram
          groups can use it.
        </p>
        <figure aria-label="Example group conversation">
          <figcaption>Friday crew · Example</figcaption>
          <p>
            <small>Sam</small>Sushi Friday at 7?
          </p>
          <p>
            <small>Jo</small>I’m down!
          </p>
          <p className="group-reply">
            <small>@{handle} · AI assistant</small>
            sushi friday at 7pm? both of you tap ❤️ and i’ll remind you
          </p>
        </figure>
        {children}
      </section>
    </main>
  );
}

export function KimiNotice() {
  return (
    <p>
      For a quick reply, Hugo may send just your latest question or greeting to Moonshot AI’s Kimi through{' '}
      <a href="https://openrouter.ai/docs/guides/privacy/data-collection" target="_blank" rel="noreferrer">
        OpenRouter
      </a>
      . Earlier messages and account IDs stay out of that request. Moonshot AI may retain the text.
    </p>
  );
}

export function GroupAccess({ handle }: { handle: string }) {
  return (
    <>
      <p>
        Ask everyone first. Hugo sends one introduction when you first approve a group. After approval, @
        {handle} reads new group messages and can reply automatically. Hugo may send OpenAI up to 20 of this
        group’s messages from the past 24 hours and short voice notes for transcription. The operator can see
        booking, shopping and connected app requests. Anyone can send “hugo stop” to turn it off for the whole
        group.
      </p>
      <KimiNotice />
      <details className="signature">
        <summary>Preview Hugo’s first message</summary>
        <p style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{groupWelcome()}</p>
      </details>
    </>
  );
}

export function GroupSteps({ handle, direct }: { handle: string; direct?: boolean }) {
  return (
    <div className="steps">
      <div>
        <b>Connect the dedicated profile</b>
        <p>
          Choose Connect Instagram and sign in as @{handle} on Unipile’s website. Complete any Instagram
          verification there. You’ll return here to choose a group.
        </p>
      </div>
      <div>
        <b>Invite the bot and approve each group</b>
        <GroupAccess handle={handle} />
      </div>
      <div>
        <b>Ask the group assistant</b>
        <p>
          Say “Hugo, any good ramen in Kitsilano?”, type @hugo or swipe to reply to a bot message. If the
          group gets stuck on a question like “what should we eat?”, Hugo can suggest an idea after a pause or
          an “idk”.
        </p>
      </div>
      <div>
        <b>Send a voice note</b>
        <p>Start a group voice note with “hey Hugo”. The bot reads the transcript and replies in text.</p>
      </div>
      {direct && (
        <div>
          <b>Chat privately</b>
          <p>
            DM @{handle} directly. Your reminders stay in that DM. React ❤️ once to confirm your own reminder.
            Send “stop” to turn off replies in that conversation.
          </p>
        </div>
      )}
      <div>
        <b>Pin something important</b>
        <p>
          Reply to a recent message with “/pin” or “/unpin”. Hugo checks the original before changing the pin.
        </p>
      </div>
      <div>
        <b>Make a checklist or prepare an event</b>
        <p>
          Try “Hugo, add a task to bring ice” and “Hugo, show our tasks”. Tasks stay in this chat for 24
          hours. For Google Calendar, say “Hugo, add dinner Friday at 7pm to my calendar”. Review the event
          before saving.
        </p>
      </div>
      <div>
        <b>Get a walking estimate</b>
        <p>
          Try “Hugo, we’re at Hollywood Theatre in Kitsilano. What should we eat?” A nearby public landmark
          helps Hugo estimate walking time. Keep your home address private.
        </p>
      </div>
      <div>
        <b>Prepare a booking or order</b>
        <p>
          Try “@{handle} book us a table at Botanist in Vancouver for 3 on Friday at 7pm”. Reply to any
          follow-up with the missing details. Keep payment and personal information out of chat.
        </p>
        <p>
          When a provider is connected, the operator reviews the quote and approves the total privately.
          Otherwise Hugo shares a link to finish online. Hearts only confirm reminders. Big Way links open the
          selected branch’s waitlist. Joining a queue doesn’t reserve a table.
        </p>
      </div>
      <div>
        <b>Confirm with two hearts</b>
        <p>
          When two friends agree on a meetup, both react ❤️ to the bot’s question. For a direct reminder
          request, the requester and one friend react. Hugo uses Vancouver time and reminds the group 24 hours
          and 2 hours before, skipping times already past.
        </p>
        <p>
          Changed the time? React again on the new question. Participants can send /cancel to call it off.
        </p>
      </div>
    </div>
  );
}
