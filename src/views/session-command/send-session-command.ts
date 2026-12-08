import { panes, settings } from '@views/state/spine'
import { terminalService } from '@services'
import { paneStatus } from '@views/pane/pane'
import { promptConfirm } from '@views/components/dialog/confirm'
import { idleClaudePaneIds, sessionCommandInput, type SessionCandidate } from './session-command'

// Sends the configured session command to every loaded Claude pane that is idle right
// now (not working, not waiting on a question). Unloaded tabs have no panes, so they
// are never targeted.
export async function sendSessionCommand(): Promise<void> {
  const { title, command } = settings.sessionCommand
  const candidates: SessionCandidate[] = []
  for (const [id, pane] of panes) {
    candidates.push({
      id,
      isClaude: pane.claude === true,
      isWorking: paneStatus(pane) === 'running' || pane.claudeStatus === 'in-progress',
      claudeStatus: pane.claudeStatus
    })
  }
  const ids = idleClaudePaneIds(candidates)
  if (!ids.length) {
    await promptConfirm({ title, message: 'No idle Claude sessions to send it to.', confirmText: 'OK' })
    return
  }
  const count = ids.length
  const ok = await promptConfirm({
    title,
    message: `Send "${command}" to ${count} Claude ${count === 1 ? 'session' : 'sessions'}?`,
    confirmText: 'Send'
  })
  if (!ok) return
  for (const id of ids) terminalService.input(id, sessionCommandInput(command))
}
