import { isUtf8 } from 'buffer'
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'fs'
import { connect, createServer, type Server, type Socket } from 'net'
import { dirname } from 'path'
import type { PermissionCall } from './slack-permission.service'

const PATH_MAX_BYTES = 103 // sun_path on macOS holds 104 with its closing zero
const PAYLOAD_MAX_BYTES = 1024 * 1024
const HEADER = /^([A-Za-z0-9_-]{1,100}) (\d{1,7})$/
const HEADER_MAX_BYTES = 120
const RECEIVE_TIMEOUT_MS = 5_000
const MAX_CONNECTIONS = 32

type Failure = 'path_too_long' | 'in_use' | 'not_opened'

// The unix socket the permission hook connects to. Its directory and the socket are open to
// this user only. A request is one line "<pane id> <byte length>" and then the hook's stdin
// JSON; the answer is the line the hook prints. Closing without one means "no decision".
export class PermissionSocket {
  private server: Server | null = null
  private opening: Promise<Failure | null> | null = null
  private isWanted = false
  private readonly sockets = new Set<Socket>()

  constructor(private readonly onCall: (call: PermissionCall) => void) {}

  async start(path: string): Promise<boolean> {
    this.isWanted = true
    if (this.server) return true
    this.opening ??= this.open(path).finally(() => {
      this.opening = null
    })
    const failure = await this.opening
    if (failure) console.warn(`[slack] permission socket failed: ${failure}`)
    if (!this.isWanted) this.stop()
    return this.server !== null
  }

  // Closing the server removes the socket file.
  stop(): void {
    this.isWanted = false
    this.server?.close()
    this.server = null
    for (const socket of this.sockets) socket.destroy()
  }

  private async open(path: string): Promise<Failure | null> {
    if (Buffer.byteLength(path) > PATH_MAX_BYTES) return 'path_too_long'
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      chmodSync(dirname(path), 0o700)
      if (await isServed(path)) return 'in_use'
      if (isSocketFile(path)) unlinkSync(path) // left over from a crash
      const server = createServer((socket) => this.receive(socket))
      server.maxConnections = MAX_CONNECTIONS
      await listen(server, path)
      server.on('error', () => console.warn('[slack] permission socket failed: server_error'))
      this.server = server
      chmodSync(path, 0o600)
      return null
    } catch {
      this.server?.close()
      this.server = null
      return 'not_opened'
    }
  }

  private receive(socket: Socket): void {
    this.sockets.add(socket)
    socket.on('error', () => {}) // 'close' follows
    socket.on('close', () => this.sockets.delete(socket))
    socket.setTimeout(RECEIVE_TIMEOUT_MS, () => socket.destroy())
    const chunks: Buffer[] = []
    let size = 0
    let isRead = false
    socket.on('data', (chunk) => {
      size += chunk.length
      // The hook sends nothing after its request.
      if (isRead || size > HEADER_MAX_BYTES + PAYLOAD_MAX_BYTES) return void socket.destroy()
      chunks.push(chunk)
      const request = readRequest(chunks, size)
      if (request === 'more') return
      if (!request) return void socket.destroy()
      isRead = true
      socket.setTimeout(0)
      this.onCall(toCall(socket, request))
    })
  }
}

// The request in what arrived so far, 'more' while it is not complete, or null when it is none.
function readRequest(chunks: Buffer[], size: number): { paneStableId: string; payload: string } | 'more' | null {
  const first = chunks.length > 1 && chunks[0].length < HEADER_MAX_BYTES ? Buffer.concat(chunks) : chunks[0]
  const lineEnd = first.subarray(0, HEADER_MAX_BYTES).indexOf(10)
  if (lineEnd === -1) return size < HEADER_MAX_BYTES ? 'more' : null
  const header = HEADER.exec(first.toString('latin1', 0, lineEnd))
  const length = Number(header?.[2])
  if (!header || length > PAYLOAD_MAX_BYTES) return null
  const end = lineEnd + 1 + length
  if (size < end) return 'more'
  const payload = Buffer.concat(chunks).subarray(lineEnd + 1)
  return size === end && isUtf8(payload) ? { paneStableId: header[1], payload: payload.toString('utf8') } : null
}

function toCall(socket: Socket, request: { paneStableId: string; payload: string }): PermissionCall {
  let isDone = false
  return {
    ...request,
    answer: (output) => {
      if (isDone || socket.destroyed || !socket.writable) return false
      isDone = true
      socket.end(`${output}\n`)
      return true
    },
    close: () => {
      isDone = true
      socket.destroy()
    },
    onGone: (run) => {
      if (socket.destroyed) run()
      else socket.once('close', run)
    }
  }
}

function isSocketFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSocket() ?? false
}

// Whether a running instance answers at the path. Nobody does after a crash.
function isServed(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(path)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', (e: NodeJS.ErrnoException) => {
      resolve(!['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'].includes(e.code ?? ''))
    })
  })
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
}
