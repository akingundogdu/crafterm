// Single source of truth for the entire IPC surface. PURE: no electron, no DOM —
// safe to import from both the main and renderer bundles. The process-specific
// typed wrappers live in channels.main.ts (handle/on/emit) and channels.client.ts
// (call/send/listen); both derive their param + return types from this registry,
// so a channel typo or a main↔client type drift fails at compile time.
//
// Channel-string format stays Electron-conventional ('<domain>:<verb>'), but the
// literal lives in ONE place — the `Channel` namespace below. Call sites reference
// `Channel.Domain.Verb` (never a raw string); the registry is keyed by the same
// const, so the wire string is declared exactly once. The req/res type definitions
// are imported from each domain's *.types.ts — central wiring, dispersed types.
import type {
  PtyCreateOptions,
  ProcStartOptions,
  PtyDataEvent,
  ProcExitEvent,
  PopoutBounds
} from './pty/pty.types'
import type { PaneInfo } from './pane/pane.types'
import type { DirListing } from './dir/dir.types'
import type { GitStash, GitFileStatus, WorktreeListing, WorktreeState } from './git/git.types'
import type {
  DirEntry,
  FsEntryListing,
  MarkdownFiles,
  ReadTextResult,
  ImportResolution
} from './fs/fs.types'
import type {
  ClaudeSession,
  ClaudeSessionStatus,
  ClaudeUsageSummary,
  ClaudeRealUsage,
  ClaudeRealUsageOptions,
  ClaudeLastModel
} from './claude/claude.types'
import type {
  StatuslineSnapshot,
  StatuslineStatus,
  StatuslineResult
} from './statusline/statusline.types'
import type { PmTicketCreateRequest, PmTicketLink, PmTicketResult } from './pm-ticket/pm-ticket.types'
import type { SessionCloseDecision, SessionCloseTab } from './session-close/session-close.types'
import type { NbNode } from './notebook/notebook.types'
import type { PlanForBranch, PlanScanEntry } from './plans/plans.types'
import type { DbConfig, DbObjects, DbColumns, DbResult } from './db/db.types'
import type { SavedQueryRef } from './dbq/dbq.types'
import type {
  DockerKind,
  DockerRow,
  DockerAvailable,
  DockerActionResult,
  DockerPruneResult
} from './docker/docker.types'
import type {
  PullRequest,
  WorkflowRun,
  DeploymentStatus,
  ProjectPullRequests,
  ProjectDeployments
} from './pr/pr.types'
import type { SecretsResult } from './secrets/secrets.types'
import type {
  SlackConfig,
  SlackFailure,
  SlackJobPlace,
  SlackJobStart,
  SlackJobStatusTitle,
  SlackResult,
  SlackSettingsResult,
  SlackStatus
} from './slack/slack.types'
import type { WorkLinkFailure, WorkLinkPlace, WorkLinkStart, WorkLinkStatus } from './work-link/work-link.types'
import type { IosWorktreeReport, IosTargets, SavedIosConfig } from './ios/ios.types'
import type { BuildInfo, RepoGit } from './app/app.types'
import type { DeployResult } from './deploy/deploy.types'
import type { ZshCommand } from './zsh/zsh.types'
import type { BacklogFile } from './backlog/backlog.types'
import type {
  SystemMetrics,
  ProcessListing,
  QuitProcessRequest,
  QuitProcessResult
} from './system/system.types'
import type { ProfilerRecord, ProfilerSession } from './profiler/profiler.types'
import type { SavedState } from '@repositories/state.types'

// ---- The channel names, grouped by domain ----
// The ONLY place a wire string ('<domain>:<verb>') is written. Call sites use
// `Channel.Domain.Verb`; the registry below is keyed by these same values.
export const Channel = {
  Pty: {
    Create: 'pty:create',
    Input: 'pty:input',
    Resize: 'pty:resize',
    Kill: 'pty:kill',
    Adopt: 'pty:adopt',
    Data: 'pty:data',
    Exit: 'pty:exit'
  },
  Pane: {
    Info: 'pane:info',
    Focus: 'focus-pane'
  },
  Menu: {
    ClosePane: 'menu:close-pane'
  },
  Popout: {
    Open: 'popout:open',
    CloseConfirmed: 'popout:close-confirmed',
    Focus: 'popout:focus',
    Dock: 'popout:dock',
    Resized: 'popout:resized',
    Bounds: 'popout:bounds',
    Killed: 'popout:killed',
    ConfirmClose: 'popout:confirm-close'
  },
  Proc: {
    Start: 'proc:start',
    Buffer: 'proc:buffer',
    Attach: 'proc:attach',
    Exit: 'proc:exit'
  },
  Git: {
    Branches: 'git:branches',
    BranchesAt: 'git:branchesAt',
    StashList: 'git:stashList',
    FileStatus: 'git:fileStatus',
    Worktrees: 'git:worktrees',
    WorktreeAdd: 'git:worktreeAdd',
    WorktreeState: 'git:worktreeState'
  },
  Dir: {
    List: 'dir:list'
  },
  Fs: {
    ListEntries: 'fs:listEntries',
    FindFiles: 'fs:findFiles',
    ResolveFile: 'fs:resolveFile',
    ReadMd: 'fs:readMd',
    ReadText: 'fs:readText',
    WriteMd: 'fs:writeMd',
    WriteText: 'fs:writeText',
    WritePastedImage: 'fs:writePastedImage',
    CreateFile: 'fs:createFile',
    Mkdir: 'fs:mkdir',
    Rename: 'fs:rename',
    Trash: 'fs:trash',
    ResolveImport: 'fs:resolveImport'
  },
  Ide: {
    Open: 'ide:open'
  },
  Shell: {
    OpenPath: 'shell:openPath',
    RevealPath: 'shell:revealPath'
  },
  Markdown: {
    Open: 'markdown:open',
    FindAll: 'markdown:findAll'
  },
  Claude: {
    LatestSession: 'claude:latestSession',
    SessionCwd: 'claude:sessionCwd',
    SessionDates: 'claude:sessionDates',
    Sessions: 'claude:sessions',
    SessionTitle: 'claude:sessionTitle',
    SessionStatus: 'claude:sessionStatus',
    PermissionMode: 'claude:permissionMode',
    WatchSessions: 'claude:watchSessions',
    SessionsChanged: 'claude:sessionsChanged',
    WaitingChanged: 'claude:waitingChanged',
    UsageSummary: 'claude:usageSummary',
    RealUsage: 'claude:realUsage',
    LastModel: 'claude:lastModel'
  },
  Statusline: {
    Status: 'statusline:status',
    Install: 'statusline:install',
    Uninstall: 'statusline:uninstall',
    Read: 'statusline:read',
    Remove: 'statusline:remove'
  },
  PmTicket: {
    Create: 'pmTicket:create',
    WriteLink: 'pmTicket:writeLink',
    ReadLinks: 'pmTicket:readLinks',
    LinkChanged: 'pmTicket:linkChanged'
  },
  SessionClose: {
    Close: 'sessionClose:close',
    Decide: 'sessionClose:decide'
  },
  Slack: {
    Status: 'slack:status',
    Configure: 'slack:configure',
    SetToken: 'slack:setToken',
    RemoveToken: 'slack:removeToken',
    SetPermissionAnswers: 'slack:setPermissionAnswers',
    SetJobStarts: 'slack:setJobStarts',
    PrepareJob: 'slack:prepareJob',
    JobOpened: 'slack:jobOpened',
    Test: 'slack:test',
    Connect: 'slack:connect',
    Disconnect: 'slack:disconnect',
    Changed: 'slack:changed',
    Failed: 'slack:failed',
    JobStart: 'slack:jobStart'
  },
  WorkLink: {
    Status: 'workLink:status',
    SetAllowed: 'workLink:setAllowed',
    Answer: 'workLink:answer',
    Ready: 'workLink:ready',
    Prepare: 'workLink:prepare',
    Opened: 'workLink:opened',
    Shown: 'workLink:shown',
    Ask: 'workLink:ask',
    Start: 'workLink:start',
    Reveal: 'workLink:reveal',
    Failed: 'workLink:failed'
  },
  Notebook: {
    Tree: 'notebook:tree',
    Read: 'notebook:read',
    Write: 'notebook:write',
    Mkdir: 'notebook:mkdir',
    Create: 'notebook:create',
    Rename: 'notebook:rename',
    Move: 'notebook:move',
    Delete: 'notebook:delete',
    Reveal: 'notebook:reveal'
  },
  Plans: {
    List: 'plans:list',
    ForBranch: 'plans:forBranch',
    Scan: 'plans:scan',
    Changed: 'plans:changed'
  },
  Db: {
    Connect: 'db:connect',
    Objects: 'db:objects',
    Columns: 'db:columns',
    Query: 'db:query',
    Disconnect: 'db:disconnect'
  },
  Dbq: {
    List: 'dbq:list',
    Read: 'dbq:read',
    Write: 'dbq:write',
    Delete: 'dbq:delete'
  },
  Docker: {
    Available: 'docker:available',
    Containers: 'docker:containers',
    Images: 'docker:images',
    Volumes: 'docker:volumes',
    Networks: 'docker:networks',
    Compose: 'docker:compose',
    Stats: 'docker:stats',
    Inspect: 'docker:inspect',
    Logs: 'docker:logs',
    Action: 'docker:action',
    Prune: 'docker:prune'
  },
  Pr: {
    Available: 'pr:available',
    List: 'pr:list',
    Repos: 'pr:repos',
    ListAll: 'pr:list-all',
    Merge: 'pr:merge',
    View: 'pr:view',
    Diff: 'pr:diff',
    Comment: 'pr:comment'
  },
  Gh: {
    Runs: 'gh:runs',
    RunJobs: 'gh:run-jobs',
    Deployments: 'gh:deployments',
    DeploysAll: 'gh:deploys-all'
  },
  Secrets: {
    Available: 'secrets:available',
    Get: 'secrets:get',
    Set: 'secrets:set',
    Delete: 'secrets:delete'
  },
  IosWorktree: {
    ScriptPath: 'iosWorktree:scriptPath',
    Report: 'iosWorktree:report',
    Stop: 'iosWorktree:stop'
  },
  Ios: {
    SimShutdown: 'ios:simShutdown',
    SimErase: 'ios:simErase',
    AppUninstall: 'ios:appUninstall',
    ListTargets: 'ios:listTargets',
    ListSchemes: 'ios:listSchemes'
  },
  App: {
    Version: 'app:version',
    BuildInfo: 'app:buildInfo',
    BuildCounter: 'app:buildCounter',
    RepoGit: 'app:repoGit',
    Quitting: 'app:quitting'
  },
  Deploy: {
    Build: 'deploy:build',
    KillAllPtys: 'deploy:killAllPtys',
    Swap: 'deploy:swap',
    WasUpdating: 'deploy:wasUpdating'
  },
  External: {
    Open: 'open-external'
  },
  Notify: {
    Show: 'notify'
  },
  Monaco: {
    Theme: 'monaco:theme'
  },
  Zsh: {
    Commands: 'zsh:commands'
  },
  Todo: {
    Read: 'todo:read',
    Write: 'todo:write'
  },
  Backlog: {
    Read: 'backlog:read'
  },
  Sound: {
    Play: 'sound:play',
    Event: 'sound:event'
  },
  Window: {
    Fullscreen: 'window:fullscreen'
  },
  ImproveWindow: {
    Open: 'improve-window:open',
    SetAlwaysOnTop: 'improve-window:set-always-on-top'
  },
  Store: {
    Load: 'store:load',
    Save: 'store:save'
  },
  System: {
    Metrics: 'system:metrics',
    Processes: 'system:processes',
    Quit: 'system:quit'
  },
  Profiler: {
    Start: 'profiler:start',
    Stop: 'profiler:stop',
    Append: 'profiler:append'
  }
} as const

// ---- Channel-kind markers (phantom-typed; carry no runtime payload) ----
// rpc = request/response (invoke ↔ handle). msg = renderer→main one-way (send ↔ on).
// evt = main→renderer push (webContents.send ↔ on).
export const rpc = <Req, Res>(): { kind: 'rpc'; __req: Req; __res: Res } => ({ kind: 'rpc' }) as never
export const msg = <Req>(): { kind: 'msg'; __req: Req } => ({ kind: 'msg' }) as never
export const evt = <Payload>(): { kind: 'evt'; __payload: Payload } => ({ kind: 'evt' }) as never

// The registry is keyed by the `Channel` const, so the wire string is declared
// once (above) and the types are wired here.
export const channels = {
  // ── terminal / pty ──
  [Channel.Pty.Create]: rpc<PtyCreateOptions, string>(),
  [Channel.Pty.Input]: msg<{ id: string; data: string }>(),
  [Channel.Pty.Resize]: msg<{ id: string; cols: number; rows: number }>(),
  [Channel.Pty.Kill]: msg<{ id: string }>(),
  [Channel.Pty.Adopt]: msg<{ id: string }>(),
  [Channel.Pty.Data]: evt<PtyDataEvent>(),
  [Channel.Pty.Exit]: evt<{ id: string }>(),
  [Channel.Pane.Info]: rpc<{ id: string; stableId?: string }, PaneInfo>(),
  [Channel.Menu.ClosePane]: evt<void>(),
  [Channel.Pane.Focus]: evt<{ id: string }>(),
  [Channel.Popout.Open]: rpc<{ paneId: string; title?: string; stableId?: string; bounds?: PopoutBounds }, void>(),
  [Channel.Popout.CloseConfirmed]: msg<{ id: string }>(),
  [Channel.Popout.Focus]: msg<{ id: string }>(),
  [Channel.Popout.Dock]: msg<{ id: string }>(),
  [Channel.Popout.Resized]: evt<{ id: string; cols: number; rows: number }>(),
  [Channel.Popout.Bounds]: evt<{ id: string; bounds: PopoutBounds }>(),
  [Channel.Popout.Killed]: evt<{ id: string }>(),
  [Channel.Popout.ConfirmClose]: evt<{ id: string }>(),
  [Channel.Proc.Start]: rpc<ProcStartOptions, string>(),
  [Channel.Proc.Buffer]: rpc<{ id: string }, string>(),
  [Channel.Proc.Attach]: msg<{ id: string }>(),
  [Channel.Proc.Exit]: evt<ProcExitEvent>(),

  // ── git ──
  [Channel.Git.Branches]: rpc<{ id: string }, string[]>(),
  [Channel.Git.BranchesAt]: rpc<{ cwd: string }, string[]>(),
  [Channel.Git.StashList]: rpc<{ id: string }, GitStash[]>(),
  [Channel.Git.FileStatus]: rpc<{ cwd?: string }, GitFileStatus>(),
  [Channel.Git.Worktrees]: rpc<{ cwd?: string }, WorktreeListing>(),
  [Channel.Git.WorktreeState]: rpc<{ cwd: string }, WorktreeState>(),
  // `error` carries git's own stderr on failure, so the UI can say WHY the worktree
  // could not be created instead of a generic message.
  [Channel.Git.WorktreeAdd]: rpc<
    { repo: string; path: string; branch: string; base?: string },
    { ok: boolean; error?: string }
  >(),

  // ── fs (dir/md/fs/ide/shell/markdown) ──
  [Channel.Dir.List]: rpc<{ path?: string }, DirListing>(),
  [Channel.Fs.ListEntries]: rpc<{ path?: string }, FsEntryListing>(),
  [Channel.Markdown.FindAll]: rpc<{ root?: string }, MarkdownFiles>(),
  [Channel.Fs.FindFiles]: rpc<{ root?: string; exclude?: string[] }, MarkdownFiles>(),
  [Channel.Fs.ResolveFile]: rpc<{ base: string; rel: string }, string | null>(),
  [Channel.Fs.ReadMd]: rpc<{ path: string }, string>(),
  [Channel.Fs.ReadText]: rpc<{ path: string }, ReadTextResult>(),
  [Channel.Fs.WriteMd]: rpc<{ path: string; content: string }, boolean>(),
  [Channel.Fs.WriteText]: rpc<{ path: string; content: string }, boolean>(),
  // `data` is the pasted image as base64, `name` the composer's own label for it
  // (image-1, image-2, …) and `batch` the ticket it belongs to — together they make
  // the filename. The reply is the absolute path it was written to (null when the
  // write was refused).
  [Channel.Fs.WritePastedImage]: rpc<
    { data: string; ext: string; name: string; batch: string },
    string | null
  >(),
  [Channel.Fs.CreateFile]: rpc<{ path: string }, boolean>(),
  [Channel.Fs.Mkdir]: rpc<{ path: string }, boolean>(),
  [Channel.Fs.Rename]: rpc<{ from: string; to: string }, boolean>(),
  [Channel.Fs.Trash]: rpc<{ path: string }, boolean>(),
  [Channel.Fs.ResolveImport]: rpc<
    { fromFile: string; spec: string; symbol?: string },
    ImportResolution | null
  >(),
  [Channel.Ide.Open]: msg<{ path: string; ide: string }>(),
  [Channel.Shell.OpenPath]: msg<{ path: string }>(),
  [Channel.Shell.RevealPath]: msg<{ path: string }>(),
  [Channel.Markdown.Open]: msg<{ path: string }>(),

  // ── claude ──
  [Channel.Claude.LatestSession]: rpc<
    { cwd?: string; since?: number; ofSession?: string },
    string | null
  >(),
  [Channel.Claude.SessionCwd]: rpc<{ sessionId: string }, string | null>(),
  [Channel.Claude.SessionDates]: rpc<{ sessionIds: string[] }, Record<string, number> | null>(),
  [Channel.Claude.Sessions]: rpc<void, ClaudeSession[]>(),
  [Channel.Claude.SessionTitle]: rpc<{ cwd: string; sessionId: string }, string | null>(),
  [Channel.Claude.SessionStatus]: rpc<
    { cwd: string; sessionId: string },
    ClaudeSessionStatus | null
  >(),
  [Channel.Claude.PermissionMode]: rpc<{ cwd: string; sessionId: string }, string | null>(),
  [Channel.Claude.WatchSessions]: rpc<{ cwd: string }, boolean>(),
  [Channel.Claude.SessionsChanged]: evt<{ cwd: string }>(),
  [Channel.Claude.WaitingChanged]: evt<{ paneStableId: string; isWaiting: boolean }>(),
  [Channel.Claude.UsageSummary]: rpc<void, ClaudeUsageSummary>(),
  [Channel.Claude.RealUsage]: rpc<ClaudeRealUsageOptions, ClaudeRealUsage>(),
  [Channel.Claude.LastModel]: rpc<void, ClaudeLastModel | null>(),

  // ── statusline (Claude statusline bridge: context usage per pane) ──
  [Channel.Statusline.Status]: rpc<void, StatuslineStatus>(),
  [Channel.Statusline.Install]: rpc<void, StatuslineResult>(),
  [Channel.Statusline.Uninstall]: rpc<void, StatuslineResult>(),
  [Channel.Statusline.Read]: rpc<{ stableIds: string[] }, Record<string, StatuslineSnapshot>>(),
  [Channel.Statusline.Remove]: msg<{ stableId: string }>(),

  // ── pmTicket (create a PM ticket headlessly; the pane → ticket link files) ──
  [Channel.PmTicket.Create]: rpc<PmTicketCreateRequest, PmTicketResult>(),
  [Channel.PmTicket.WriteLink]: rpc<{ paneStableId: string; link: PmTicketLink }, boolean>(),
  [Channel.PmTicket.ReadLinks]: rpc<{ paneStableIds: string[] }, Record<string, PmTicketLink>>(),
  // `link` is null when the file was removed or no longer holds a valid link.
  [Channel.PmTicket.LinkChanged]: evt<{ paneStableId: string; link: PmTicketLink | null }>(),

  // ── sessionClose (a Claude session that asked to be closed) ──
  [Channel.SessionClose.Close]: evt<{ paneStableId: string }>(),
  [Channel.SessionClose.Decide]: rpc<SessionCloseTab, SessionCloseDecision>(),

  // ── notebook ──
  [Channel.Notebook.Tree]: rpc<void, NbNode[]>(),
  [Channel.Notebook.Read]: rpc<{ path: string }, string>(),
  [Channel.Notebook.Write]: msg<{ path: string; content: string }>(),
  [Channel.Notebook.Mkdir]: rpc<{ path: string }, boolean>(),
  [Channel.Notebook.Create]: rpc<{ path: string }, boolean>(),
  [Channel.Notebook.Rename]: rpc<{ path: string; name: string }, boolean>(),
  [Channel.Notebook.Move]: rpc<{ src: string; destDir: string }, boolean>(),
  [Channel.Notebook.Delete]: rpc<{ path: string }, boolean>(),
  [Channel.Notebook.Reveal]: msg<{ path: string }>(),

  // ── plans ──
  [Channel.Plans.List]: rpc<void, DirEntry[]>(),
  [Channel.Plans.ForBranch]: rpc<{ cwd: string; branch: string }, PlanForBranch[]>(),
  [Channel.Plans.Scan]: rpc<{ paths: string[] }, PlanScanEntry[]>(),
  [Channel.Plans.Changed]: evt<{ plansDir: string }>(),

  // ── db / dbq ──
  [Channel.Db.Connect]: rpc<{ config: DbConfig }, { ok: boolean; error?: string }>(),
  [Channel.Db.Objects]: rpc<{ config: DbConfig }, DbObjects>(),
  [Channel.Db.Columns]: rpc<{ config: DbConfig; table: string }, DbColumns>(),
  [Channel.Db.Query]: rpc<{ config: DbConfig; sql: string }, DbResult>(),
  [Channel.Db.Disconnect]: rpc<{ id: string }, boolean>(),
  [Channel.Dbq.List]: rpc<{ connId: string }, SavedQueryRef[]>(),
  [Channel.Dbq.Read]: rpc<{ connId: string; name: string }, string>(),
  [Channel.Dbq.Write]: rpc<{ connId: string; name: string; sql: string }, boolean>(),
  [Channel.Dbq.Delete]: rpc<{ connId: string; name: string }, boolean>(),

  // ── docker ──
  [Channel.Docker.Available]: rpc<void, DockerAvailable>(),
  [Channel.Docker.Containers]: rpc<void, DockerRow[]>(),
  [Channel.Docker.Images]: rpc<void, DockerRow[]>(),
  [Channel.Docker.Volumes]: rpc<void, DockerRow[]>(),
  [Channel.Docker.Networks]: rpc<void, DockerRow[]>(),
  [Channel.Docker.Compose]: rpc<void, DockerRow[]>(),
  [Channel.Docker.Stats]: rpc<void, DockerRow[]>(),
  [Channel.Docker.Inspect]: rpc<{ kind: DockerKind; id: string }, string>(),
  [Channel.Docker.Logs]: rpc<{ id: string; tail?: number }, string>(),
  [Channel.Docker.Action]: rpc<
    { kind: DockerKind | 'compose'; action: string; id: string; configFile?: string },
    DockerActionResult
  >(),
  [Channel.Docker.Prune]: rpc<{ target: string }, DockerPruneResult>(),

  // ── pr / gh ──
  [Channel.Pr.Available]: rpc<{ cwd: string }, { ok: boolean; repo?: string; error?: string }>(),
  [Channel.Pr.List]: rpc<{ cwd: string }, { ok: boolean; error?: string; prs: PullRequest[] }>(),
  [Channel.Pr.Repos]: rpc<
    { root: string },
    { ok: boolean; error?: string; repos: { name: string; path: string }[] }
  >(),
  [Channel.Pr.ListAll]: rpc<
    { root: string; paths: string[] },
    { ok: boolean; error?: string; projects: ProjectPullRequests[] }
  >(),
  [Channel.Pr.Merge]: rpc<
    { cwd: string; number: number; method: string },
    { ok: boolean; error?: string }
  >(),
  [Channel.Pr.View]: rpc<{ cwd: string; number: number }, string>(),
  [Channel.Pr.Diff]: rpc<
    { cwd: string; number: number },
    { ok: boolean; patch?: string; error?: string }
  >(),
  [Channel.Pr.Comment]: rpc<
    {
      cwd: string
      number: number
      path: string
      startLine: number
      endLine: number
      body: string
    },
    { ok: boolean; error?: string }
  >(),
  [Channel.Gh.Runs]: rpc<{ cwd: string }, { ok: boolean; error?: string; runs: WorkflowRun[] }>(),
  [Channel.Gh.RunJobs]: rpc<{ cwd: string; id: number }, string>(),
  [Channel.Gh.Deployments]: rpc<
    { cwd: string },
    { ok: boolean; error?: string; deployments: DeploymentStatus[] }
  >(),
  [Channel.Gh.DeploysAll]: rpc<
    { root: string; paths: string[] },
    { ok: boolean; error?: string; projects: ProjectDeployments[] }
  >(),

  // ── slack (Claude session ↔ Slack thread) ──
  [Channel.Slack.Status]: rpc<void, SlackStatus>(),
  [Channel.Slack.Configure]: rpc<SlackConfig, SlackSettingsResult>(),
  [Channel.Slack.SetToken]: rpc<{ token: string }, SlackSettingsResult>(),
  [Channel.Slack.RemoveToken]: rpc<void, SlackSettingsResult>(),
  [Channel.Slack.SetPermissionAnswers]: rpc<{ isOn: boolean }, SlackSettingsResult>(),
  [Channel.Slack.SetJobStarts]: rpc<{ isOn: boolean }, SlackSettingsResult>(),
  [Channel.Slack.PrepareJob]: rpc<
    { id: string; projectPaths: string[]; statuses: SlackJobStatusTitle[] },
    SlackJobPlace | null
  >(),
  [Channel.Slack.JobOpened]: rpc<{ id: string; isOk: boolean }, void>(),
  [Channel.Slack.Test]: rpc<void, SlackResult>(),
  [Channel.Slack.Connect]: rpc<{ paneStableId: string; title: string }, SlackResult>(),
  [Channel.Slack.Disconnect]: rpc<{ paneStableId: string }, void>(),
  [Channel.Slack.Changed]: evt<SlackStatus>(),
  [Channel.Slack.Failed]: evt<SlackFailure>(),
  [Channel.Slack.JobStart]: evt<SlackJobStart>(),

  // ── workLink (crafterm:// links that start the work on a ticket) ──
  [Channel.WorkLink.Status]: rpc<void, WorkLinkStatus>(),
  // False when the setting could not be saved.
  [Channel.WorkLink.SetAllowed]: rpc<{ isAllowed: boolean }, boolean>(),
  // Null leaves the question for the next link.
  [Channel.WorkLink.Answer]: rpc<{ isAllowed: boolean | null }, void>(),
  [Channel.WorkLink.Ready]: rpc<void, void>(),
  [Channel.WorkLink.Prepare]: rpc<{ ref: string; projectPaths: string[] }, WorkLinkPlace | null>(),
  [Channel.WorkLink.Opened]: rpc<{ ref: string; isOk: boolean }, void>(),
  [Channel.WorkLink.Shown]: rpc<{ ref: string; isPoppedOut: boolean }, void>(),
  [Channel.WorkLink.Ask]: evt<{ key: string }>(),
  [Channel.WorkLink.Start]: evt<WorkLinkStart>(),
  [Channel.WorkLink.Reveal]: evt<{ paneStableIds: string[] }>(),
  [Channel.WorkLink.Failed]: evt<WorkLinkFailure>(),

  // ── secrets ──
  [Channel.Secrets.Available]: rpc<void, boolean>(),
  [Channel.Secrets.Get]: rpc<{ entryId: string; key: string }, string | null>(),
  [Channel.Secrets.Set]: rpc<{ entryId: string; key: string; value: string }, SecretsResult>(),
  [Channel.Secrets.Delete]: rpc<{ entryId: string; key?: string }, SecretsResult>(),

  // ── ios ──
  [Channel.IosWorktree.ScriptPath]: rpc<void, string>(),
  [Channel.IosWorktree.Report]: rpc<
    { repoRoot: string; cfg?: SavedIosConfig },
    IosWorktreeReport | null
  >(),
  [Channel.IosWorktree.Stop]: rpc<{ worktreePath: string; cfg?: SavedIosConfig }, boolean>(),
  [Channel.Ios.ListTargets]: rpc<void, IosTargets>(),
  // Simulator maintenance + app removal (todomqz3j1009t). `udid` omitted = every
  // simulator ("simctl shutdown all" / "simctl erase all"); `error` carries xcrun's
  // own stderr on failure.
  [Channel.Ios.SimShutdown]: rpc<{ udid?: string }, { ok: boolean; error?: string }>(),
  [Channel.Ios.SimErase]: rpc<{ udid?: string }, { ok: boolean; error?: string }>(),
  [Channel.Ios.AppUninstall]: rpc<
    { udid: string; bundleId: string; kind: 'simulator' | 'device' },
    { ok: boolean; error?: string }
  >(),
  [Channel.Ios.ListSchemes]: rpc<{ repoRoot: string; cfg?: SavedIosConfig }, string[]>(),

  // ── app / deploy / monaco / zsh / todo / backlog / sound / improve-window ──
  [Channel.App.Version]: rpc<void, string>(),
  [Channel.App.BuildInfo]: rpc<void, BuildInfo | null>(),
  [Channel.App.BuildCounter]: rpc<{ repoPath: string }, number | null>(),
  [Channel.App.RepoGit]: rpc<{ repoPath: string }, RepoGit | null>(),
  [Channel.Deploy.Build]: rpc<{ repoPath: string; command: string }, DeployResult>(),
  [Channel.Deploy.KillAllPtys]: rpc<void, boolean>(),
  [Channel.Deploy.Swap]: rpc<{ repoPath: string }, boolean>(),
  [Channel.Deploy.WasUpdating]: rpc<void, boolean>(),
  [Channel.External.Open]: msg<{ url: string }>(),
  [Channel.Notify.Show]: msg<{ title: string; body: string; paneId?: string }>(),
  [Channel.Monaco.Theme]: rpc<{ name: string }, Record<string, unknown> | null>(),
  [Channel.Zsh.Commands]: rpc<void, ZshCommand[]>(),
  [Channel.Todo.Read]: rpc<{ path?: string }, string | null>(),
  [Channel.Todo.Write]: rpc<{ path: string; content: string }, boolean>(),
  [Channel.Backlog.Read]: rpc<void, BacklogFile | null>(),
  [Channel.Sound.Play]: msg<{ name: string }>(),
  [Channel.Sound.Event]: msg<{ event: 'question' | 'done' }>(),
  [Channel.App.Quitting]: evt<void>(),
  [Channel.Window.Fullscreen]: evt<boolean>(),
  [Channel.ImproveWindow.Open]: rpc<void, void>(),
  [Channel.ImproveWindow.SetAlwaysOnTop]: msg<{ value: boolean }>(),

  // ── store ──
  [Channel.Store.Load]: rpc<void, SavedState | null>(),
  [Channel.Store.Save]: msg<SavedState>(),

  // ── system resources ──
  [Channel.System.Metrics]: rpc<void, SystemMetrics>(),
  [Channel.System.Processes]: rpc<void, ProcessListing>(),
  [Channel.System.Quit]: rpc<QuitProcessRequest, QuitProcessResult>(),

  // ── profiler ──
  [Channel.Profiler.Start]: rpc<void, ProfilerSession>(),
  [Channel.Profiler.Stop]: rpc<void, void>(),
  [Channel.Profiler.Append]: msg<{ records: ProfilerRecord[] }>()
} as const

export type Channels = typeof channels
export type ChannelName = keyof Channels

// Channel names narrowed by kind, so the wrappers accept only the right channels:
// handle/on take rpc/msg, emit takes evt.
type ChannelsOfKind<K> = {
  [C in ChannelName]: Channels[C] extends { kind: K } ? C : never
}[ChannelName]
export type RpcChannel = ChannelsOfKind<'rpc'>
export type MsgChannel = ChannelsOfKind<'msg'>
export type EvtChannel = ChannelsOfKind<'evt'>

export type ReqOf<C extends ChannelName> = Channels[C] extends { __req: infer R } ? R : never
export type ResOf<C extends ChannelName> = Channels[C] extends { __res: infer S } ? S : never
export type PayloadOf<C extends ChannelName> = Channels[C] extends { __payload: infer P }
  ? P
  : never

// Helper used by the typed wrappers: channels whose Req is `void` take no payload
// argument; everything else takes exactly one.
export type ReqArgs<C extends ChannelName> = ReqOf<C> extends void ? [] : [req: ReqOf<C>]
export type PayloadArgs<C extends ChannelName> = PayloadOf<C> extends void
  ? []
  : [payload: PayloadOf<C>]
