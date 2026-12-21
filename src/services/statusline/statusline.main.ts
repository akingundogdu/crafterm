import { join } from 'path'
import { Channel } from '@services/channels.main'
import { BaseService } from '@services/base.service'
import {
  claudeCtxDir,
  claudeSettingsPath,
  runtimeDir,
  statuslineBinDir
} from '@core/services/paths/paths.service'
import * as statusline from './statusline.service'
import type { StatuslinePaths } from './statusline.service'

// Statusline IPC adapter (statusline:*). Thin: resolves the real paths and maps each
// channel to the pure logic in statusline.service.ts.
export class StatuslineController extends BaseService {
  readonly name = 'statusline'

  private paths(): StatuslinePaths {
    return {
      settingsPath: claudeSettingsPath(),
      binDir: statuslineBinDir(),
      bridgeSource: join(runtimeDir(), 'templates', 'statusline-bridge.sh.tmpl')
    }
  }

  register(): void {
    this.handle(Channel.Statusline.Status, () => statusline.status(this.paths()))
    this.handle(Channel.Statusline.Install, () => statusline.install(this.paths()))
    this.handle(Channel.Statusline.Uninstall, () => statusline.uninstall(this.paths()))
    this.handle(Channel.Statusline.Read, ({ stableIds }) => statusline.readSnapshots(claudeCtxDir(), stableIds))
    this.on(Channel.Statusline.Remove, ({ stableId }) => statusline.removeSnapshot(claudeCtxDir(), stableId))
  }
}
