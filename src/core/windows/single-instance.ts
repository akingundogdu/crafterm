import { app } from 'electron'
import { env } from '@configs/environment-variables'
import { Events } from '../events/events'

// A second installed app would write the same state files and take over the same terminals. It ends
// here, before it touches any of them, and the first one is told. Dev and E2E runs share the app's
// name, but not its state.
export function keepSingleInstance(onSecond: () => void): void {
  if (!app.isPackaged || env.isE2E()) return
  if (!app.requestSingleInstanceLock()) app.exit(0)
  app.on(Events.App.SecondInstance, onSecond)
}
