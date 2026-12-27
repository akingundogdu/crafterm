import type { SlackFailureReason, SlackSettingsError } from '@services/slack/slack.types'

const failures: Record<SlackFailureReason, string> = {
  not_configured: 'Set the bot token, the channel ID and your member ID in Settings → Slack first.',
  invalid_auth: 'Slack rejected the bot token. Set a new one in Settings → Slack.',
  missing_scope:
    'The bot is missing a Slack permission. It needs chat:write, and channels:history (or groups:history for a private channel).',
  not_in_channel: 'The bot is not in the channel. Invite it there first.',
  channel_not_found: 'Slack does not know this channel, or the bot is not in it.',
  channel_archived: 'The channel is archived.',
  restricted: 'The bot may not post in this channel.',
  thread_not_found: 'The Slack thread was deleted, so the session was disconnected.',
  rate_limited: 'Slack asks for fewer requests. Crafterm waits and tries again.',
  network: 'Slack cannot be reached. Crafterm keeps trying.',
  slack_error: 'Slack answered with an error. The app log has its code.',
  no_claude: 'Claude is not running in this terminal.',
  no_session: 'Crafterm does not know the Claude session of this terminal. Restart Claude here and try again.',
  no_transcript: 'This Claude session has no messages yet. Send a first prompt and try again.',
  nested_session:
    'Another Claude was started by a command in this terminal, so Crafterm cannot tell the sessions apart. Run /compact or restart Claude here, then try again.',
  transcript_gone: 'The log of the Claude session was deleted, so the session was disconnected from Slack.',
  storage: 'Crafterm could not save its Slack state. Nothing is sent until that works.'
}

const settingsErrors: Record<SlackSettingsError, string> = {
  invalid_token: 'This is not a bot token. It starts with xoxb-.',
  invalid_channel: 'This is not a channel ID. It starts with C or G, for example C0123456789.',
  invalid_owner: 'This is not a member ID. It starts with U or W, for example U0123456789.',
  not_stored: 'The settings could not be saved.',
  no_token: 'Set the bot token first.',
  permission_socket: 'Crafterm could not open its socket for permission requests. Is another Crafterm running?',
  claude_settings_broken:
    'Crafterm could not read ~/.claude/settings.json as valid settings, so it left the file as it is. Permission prompts are answered on the Mac only. Correct the file and try again.',
  claude_settings_failed: 'Crafterm could not change ~/.claude/settings.json. Permission prompts are answered on the Mac only.'
}

export const Slack = {
  group: 'Slack',
  connect: 'Connect to Slack',
  connectSetup: 'Connect to Slack (set up in Settings → Slack)',
  disconnect: 'Disconnect from Slack',
  notConnectedTitle: 'Slack connection',
  gotIt: 'OK',
  confirmTitle: 'Connect this session to Slack?',
  confirmMessage: (session: string, channelId: string) =>
    `From now on, what Claude writes in "${session}" is posted to the Slack channel ${channelId}, where its members can read it. Your replies in the thread go to Claude as prompts.`,
  chip: 'Slack',
  chipTitle: 'Connected to a Slack thread: what Claude writes here is posted there',
  chipPaused: 'Slack paused',
  chipPausedTitle: 'The Slack thread goes on when this Claude session is open again',
  failures,
  settings: {
    heading: 'Slack',
    description:
      'Connects a Claude session to a thread in a Slack channel. Start it from the menu of a Claude terminal.',
    token: 'Bot token',
    tokenSet: 'Set. Enter a new one to replace it.',
    tokenNotSet: 'Not set',
    channelId: 'Channel ID',
    ownerId: 'Your Slack member ID',
    ownerHint: 'Only replies from this member reach Claude.',
    permissions: 'Answer permission prompts from Slack',
    permissionsWarning: 'Anyone who can post as you in Slack can then let Claude run commands on this Mac.',
    permissionsHint:
      'Adds a hook to ~/.claude/settings.json. A Claude session that is already running may need a restart to use it.',
    permissionsOn: 'Permission prompts of connected sessions can be answered in their thread.',
    permissionsOff: 'Permission prompts are answered on the Mac only.',
    jobs: 'Start sessions from Slack',
    jobsWarning:
      'Whoever can write as the bot can then start Claude on this Mac, with a message about Crafterm that you wrote to the bot shortly before. Only turn this on when you trust the server of the bot, and check a merge question on the Mac or in GitHub when in doubt.',
    jobsOn: 'Jobs that you give @pianopal start a session here.',
    jobsOff: 'Jobs from Slack start no session here.',
    save: 'Save',
    saved: 'Saved.',
    remove: 'Remove token',
    removed: 'The token was removed.',
    removeTitle: 'Remove the Slack bot token?',
    removeMessage: 'Every connected session is disconnected from Slack. To connect again you need to enter the token again.',
    test: 'Test connection',
    testing: 'Testing…',
    testOk: 'The bot can sign in and read the channel.',
    failed: 'Crafterm did not answer. Try again.',
    errors: settingsErrors
  }
} as const
