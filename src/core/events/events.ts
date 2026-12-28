// Electron / Node event-name literals, centralized so registrations reference one
// source instead of inline strings. Grouped by the emitter the event is used on.
export const Events = {
  App: {
    Activate: 'activate',
    BeforeQuit: 'before-quit',
    OpenUrl: 'open-url',
    SecondInstance: 'second-instance',
    WindowAllClosed: 'window-all-closed',
    WebContentsCreated: 'web-contents-created'
  },
  Window: {
    ReadyToShow: 'ready-to-show',
    EnterFullScreen: 'enter-full-screen',
    LeaveFullScreen: 'leave-full-screen',
    Close: 'close',
    Closed: 'closed',
    Moved: 'moved',
    Resized: 'resized'
  },
  WebContents: {
    DidFinishLoad: 'did-finish-load',
    BeforeInputEvent: 'before-input-event',
    WillNavigate: 'will-navigate',
    WillAttachWebview: 'will-attach-webview',
    DidAttachWebview: 'did-attach-webview'
  },
  Notification: {
    Click: 'click'
  },
  Process: {
    UncaughtException: 'uncaughtException'
  },
  Watcher: {
    Error: 'error'
  }
} as const
