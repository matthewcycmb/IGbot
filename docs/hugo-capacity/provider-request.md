# Draft for Unipile support

**Subject** — Supported Instagram group reply volume for Hugo

Hi Unipile team,

Hugo answers questions and sends requested reminders inside existing Instagram group chats. Private DMs use Meta’s official API. We want to confirm the supported use case and throughput before expanding the group rollout.

Our Instagram settings currently show 50 requests per minute and 3,000 per day for each method. We reserve at least 10% of the send capacity for reminders. We stop automation on provider warnings or restrictions.

Could you confirm the following for our account?

- Does Unipile support this use case, including reminders in existing group chats? What authorization is required?
- Are there shared quotas across account checks, chat reads, history, typing and replies beyond the limits shown in the dashboard?
- What sustained and burst volumes are supported for a single account? How should we test a burst safely without sending messages to real users?
- Which plan and approval process would cover the supported traffic after our trial? Would the existing connection and webhooks carry over?

Our long-term target is 10,000 simultaneous users across private and group conversations. We want to set the group rollout size based on the capacity you can support.

Thanks,
Matthew
