import crypto from 'node:crypto'
import dgram from 'node:dgram'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { BrowserWindow } from 'electron'
import { getDb } from '../db'
import { prefs } from '../prefs'
import { buildBackupZip, imageInventory, restoreMergeFromZip } from './backupService'
import { ENTITIES, GROUPS } from './sync/incEntities'
import { clientId } from './sync/syncIdentity'

const DISCOVERY_PORT = 45874
const SYNC_PORT = 45875
const ENABLED_KEY = 'lan_sync_enabled'
const TOKENS_KEY = 'lan_sync_peer_tokens'
const BASELINES_KEY = 'lan_sync_baselines'
const DEVICE_NAME_KEY = 'lan_sync_device_name'
const DEVICE_NAME_PREFIXES = ['青岚', '星河', '松风', '云雀', '月白', '海盐', '暖橙', '雨燕']
const AUXILIARY_RENDERER_ROUTES = new Set([
  '/ocr-capture',
  '/screenshot-capture',
  '/shot-pin',
  '/color-picker',
  '/float-ball',
  '/float-panel',
  '/reader',
  '/player'
])

export interface LanPeerInfo {
  id: string
  name: string
  platform: string
  address: string
  port: number
  signature: string
  lastSeen: number
  paired: boolean
  conflict: boolean
}

export interface LanStatus {
  enabled: boolean
  running: boolean
  busy: boolean
  deviceName: string
  error: string
  peers: LanPeerInfo[]
}

type Peer = Omit<LanPeerInfo, 'paired' | 'conflict'>
type SyncAction = 'none' | 'uploaded' | 'downloaded' | 'conflict'

function directedBroadcastAddresses(): string[] {
  const addresses = new Set(['255.255.255.255'])
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue
      const address = info.address.split('.').map(Number)
      const netmask = info.netmask.split('.').map(Number)
      if (address.length !== 4 || netmask.length !== 4) continue
      const broadcast = address.map((octet, index) => (octet | (~netmask[index] & 0xff)) & 0xff)
      if (broadcast.some((octet, index) => octet !== address[index])) {
        addresses.add(broadcast.join('.'))
      }
    }
  }
  return [...addresses]
}

function stringMap(key: string): Record<string, string> {
  const value = prefs.get<Record<string, unknown>>(key, {})
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
}

function canonicalValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const normalized = value.replaceAll('\\', '/')
  const index = normalized.indexOf('/images/')
  return index >= 0 ? normalized.slice(index + 1) : value
}

function canonicalRow(row: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(Object.keys(row).sort().map((key) => [key, canonicalValue(row[key])]))
  )
}

function signature(): string {
  const db = getDb()
  const parts: string[] = []
  for (const spec of ENTITIES) {
    const rows = db
      .prepare(`SELECT id, ${spec.tsColumn} FROM ${spec.table} ORDER BY id`)
      .all() as Record<string, unknown>[]
    parts.push(`${spec.table}:${JSON.stringify(rows)}`)
  }
  const softDeleteGroups = new Set(['movie_episodes', 'book_chapters', 'game_levels'])
  for (const spec of GROUPS) {
    const where = softDeleteGroups.has(spec.table) ? ' WHERE is_deleted = 0' : ''
    const rows = (db.prepare(`SELECT * FROM ${spec.table}${where}`).all() as Record<string, unknown>[])
      .map(canonicalRow)
      .sort()
    parts.push(`${spec.table}:${rows.join('|')}`)
  }
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex')
}

export function decideLanSyncAction(local: string, remote: string, baseline?: string): SyncAction {
  if (local === remote) return 'none'
  if (!baseline) return 'conflict'
  const localChanged = local !== baseline
  const remoteChanged = remote !== baseline
  if (localChanged && remoteChanged) return 'conflict'
  if (localChanged) return 'uploaded'
  if (remoteChanged) return 'downloaded'
  return 'conflict'
}

class LanSyncService {
  private server: http.Server | null = null
  private socket: dgram.Socket | null = null
  private timer: NodeJS.Timeout | null = null
  private syncTimer: NodeJS.Timeout | null = null
  private peers = new Map<string, Peer>()
  private manualPeerIds = new Set<string>()
  private conflicts = new Set<string>()
  private tokens = stringMap(TOKENS_KEY)
  private baselines = stringMap(BASELINES_KEY)
  private deviceName = ''
  private busy = false
  private error = ''

  getStatus(): LanStatus {
    return {
      enabled: prefs.get(ENABLED_KEY, false),
      running: this.server !== null && this.socket !== null,
      busy: this.busy,
      deviceName: this.ensureDeviceName(),
      error: this.error,
      peers: [...this.peers.values()]
        .filter((peer) => this.manualPeerIds.has(peer.id) || Date.now() - peer.lastSeen < 15000)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((peer) => ({
          ...peer,
          paired: !!this.tokens[peer.id],
          conflict: this.conflicts.has(peer.id)
        }))
    }
  }

  private ensureDeviceName(): string {
    if (this.deviceName) return this.deviceName
    const saved = prefs.get(DEVICE_NAME_KEY, '').trim()
    if (saved) {
      this.deviceName = saved
      return saved
    }
    const prefix = DEVICE_NAME_PREFIXES[crypto.randomInt(0, DEVICE_NAME_PREFIXES.length)]
    this.deviceName = `${prefix} ${crypto.randomInt(1000, 10000)}`
    prefs.set(DEVICE_NAME_KEY, this.deviceName)
    return this.deviceName
  }

  async initialize(): Promise<void> {
    this.ensureDeviceName()
    if (prefs.get(ENABLED_KEY, false)) await this.start()
  }

  async setEnabled(enabled: boolean): Promise<LanStatus> {
    prefs.set(ENABLED_KEY, enabled)
    if (enabled) await this.start()
    else await this.stop()
    return this.getStatus()
  }

  refresh(): LanStatus {
    this.announce(true)
    return this.getStatus()
  }

  async addManualPeer(target: string): Promise<LanPeerInfo> {
    const value = target.trim()
    if (!value) throw new Error('请输入设备 IP 地址')

    let url: URL
    try {
      url = new URL(value.includes('://') ? value : `http://${value}`)
    } catch {
      throw new Error('设备地址格式不正确')
    }
    if (url.protocol !== 'http:' || !url.hostname) throw new Error('设备地址格式不正确')

    const port = url.port ? Number(url.port) : SYNC_PORT
    const probe: Peer = {
      id: '', name: '', platform: '', address: url.hostname, port, signature: '', lastSeen: Date.now()
    }
    const info = await this.requestJson(probe, 'GET', '/discover', false)
    const id = String(info.id || '')
    if (!id) throw new Error('对方不是可用的 MookNote 设备')
    if (id === clientId()) throw new Error('不能添加本机')

    const peer: Peer = {
      id,
      name: String(info.name || '未知设备'),
      platform: String(info.platform || ''),
      address: url.hostname,
      port,
      signature: String(info.signature || ''),
      lastSeen: Date.now()
    }
    this.peers.set(id, peer)
    this.manualPeerIds.add(id)
    this.emitStatus()
    return {
      ...peer,
      paired: !!this.tokens[id],
      conflict: this.conflicts.has(id)
    }
  }

  async start(): Promise<void> {
    if (this.server || this.socket) return
    try {
      this.server = http.createServer((req, res) => void this.handleRequest(req, res))
      await new Promise<void>((resolve, reject) => {
        this.server!.once('error', reject)
        this.server!.listen(SYNC_PORT, '0.0.0.0', () => resolve())
      })
      this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      await new Promise<void>((resolve, reject) => {
        this.socket!.once('error', reject)
        this.socket!.bind(DISCOVERY_PORT, '0.0.0.0', () => resolve())
      })
      this.socket.setBroadcast(true)
      this.socket.on('message', (message, remote) => this.handleAnnouncement(message, remote.address))
      this.timer = setInterval(() => this.announce(), 3000)
      this.syncTimer = setInterval(() => void this.autoSync(), 8000)
      this.announce()
      this.emitStatus()
    } catch (error) {
      this.error = String(error)
      await this.stop()
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    if (this.syncTimer) clearInterval(this.syncTimer)
    this.timer = null
    this.syncTimer = null
    this.socket?.close()
    this.socket = null
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve())
    this.server = null
    this.peers.clear()
    this.manualPeerIds.clear()
    this.conflicts.clear()
    this.emitStatus()
  }

  async pair(peerId: string): Promise<{ success: boolean; message: string }> {
    const peer = this.requirePeer(peerId)
    const token = crypto.randomBytes(32).toString('base64url')
    try {
      const result = await this.requestJson(peer, 'POST', '/pair', false, {
        deviceId: clientId(),
        deviceName: this.ensureDeviceName(),
        tokenForPeer: token
      })
      if (typeof result.token !== 'string' || !result.token) throw new Error('配对失败')
      this.tokens[peerId] = result.token
      prefs.set(TOKENS_KEY, this.tokens)
      this.emitStatus()
      return { success: true, message: '已加入局域网同步' }
    } catch (error) {
      return { success: false, message: `加入同步失败: ${String(error)}` }
    }
  }

  forget(peerId: string): LanStatus {
    delete this.tokens[peerId]
    delete this.baselines[peerId]
    this.conflicts.delete(peerId)
    prefs.set(TOKENS_KEY, this.tokens)
    prefs.set(BASELINES_KEY, this.baselines)
    this.emitStatus()
    return this.getStatus()
  }

  async sync(peerId: string): Promise<{ success: boolean; action: SyncAction; message: string }> {
    return this.serialized(async () => {
      const peer = this.requirePeer(peerId)
      if (!this.tokens[peerId]) return { success: false, action: 'none', message: '请先将设备加入同步' }
      try {
        const localSignature = signature()
        // 快速通道：两端签名一致时不打包/传输任何数据
        const info = await this.requestJson(peer, 'GET', '/info')
        const remoteSignature = String(info.signature ?? '')
        if (remoteSignature === localSignature) {
          this.conflicts.delete(peerId)
          this.setBaseline(peerId, localSignature)
          return { success: true, action: 'none', message: '两台设备的数据已经一致' }
        }

        // 双向 LWW 收敛：先把对方快照拉到本地按行合并，再把本地（合并后）
        // 快照推给对方做同样合并，最终两端一致，全程无需用户选择。
        const pulled = await this.pull(peer)
        if (!pulled.success) return pulled

        // 合并后若已与对端一致，跳过一次完整打包（常见的单端修改场景）
        if (signature() === remoteSignature) {
          this.conflicts.delete(peerId)
          this.setBaseline(peerId, remoteSignature)
          this.announce()
          return { success: true, action: 'downloaded', message: '同步完成，两台设备数据已自动合并一致' }
        }

        const pushed = await this.push(peer)
        if (!pushed.success) return pushed
        this.conflicts.delete(peerId)
        this.setBaseline(peerId, signature())
        this.announce()
        return { success: true, action: 'none', message: '同步完成，两台设备数据已自动合并一致' }
      } catch (error) {
        return { success: false, action: 'none', message: `同步失败: ${String(error)}` }
      }
    })
  }

  useLocal(peerId: string): Promise<{ success: boolean; action: SyncAction; message: string }> {
    return this.serialized(() => this.push(this.requirePeer(peerId)))
  }

  usePeer(peerId: string): Promise<{ success: boolean; action: SyncAction; message: string }> {
    return this.serialized(() => this.pull(this.requirePeer(peerId)))
  }

  private async push(peer: Peer): Promise<{ success: boolean; action: SyncAction; message: string }> {
    const inventoryResponse = await this.requestJson(peer, 'GET', '/images')
    const peerImages = this.decodeImageInventory(inventoryResponse.images)
    const backup = buildBackupZip(peerImages)
    try {
      const result = await this.requestFile(peer, 'POST', '/snapshot', backup.zipPath)
      this.setBaseline(peer.id, String(result.signature ?? signature()))
      this.conflicts.delete(peer.id)
      this.announce()
      return { success: true, action: 'uploaded', message: `已使用本机数据更新 ${peer.name}` }
    } finally {
      fs.rmSync(backup.zipPath, { force: true })
    }
  }

  private async pull(peer: Peer): Promise<{ success: boolean; action: SyncAction; message: string }> {
    const file = path.join(os.tmpdir(), `mooknote_lan_${Date.now()}_${crypto.randomUUID()}.zip`)
    try {
      await this.downloadFile(peer, '/snapshot-download', file, {
        images: imageInventory()
      })
      const result = restoreMergeFromZip(file)
      if (!result.success) throw new Error(result.error || '接收的数据无法合并')
      const current = signature()
      this.setBaseline(peer.id, current)
      this.conflicts.delete(peer.id)
      this.announce()
      this.notifyDataChanged(result.stats?.['合并记录'] ?? 0)
      return { success: true, action: 'downloaded', message: `已合并 ${peer.name} 的数据` }
    } finally {
      fs.rmSync(file, { force: true })
    }
  }

  /**
   * 数据合并后通知渲染层刷新。
   * 仅在确实写入了记录时触发，避免无变化同步导致窗口无谓重载。
   * 主窗口使用 Vue Hash 路由，因此不能按“存在 hash”判断子窗口；只跳过明确的
   * 悬浮球、截图、OCR、取色器和独立阅读器路由。
   */
  private notifyDataChanged(mergedCount: number): void {
    if (mergedCount <= 0) return
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      const url = win.webContents.getURL()
      if (!url || url.includes('reader.html')) continue
      try {
        const parsed = new URL(url)
        const devRendererUrl = process.env['ELECTRON_RENDERER_URL']
        const isAppRenderer = devRendererUrl
          ? url.startsWith(devRendererUrl)
          : parsed.protocol === 'file:' && parsed.pathname.replaceAll('\\', '/').endsWith('/renderer/index.html')
        if (!isAppRenderer) continue
        const rendererRoute = parsed.hash.replace(/^#/, '').split('?')[0]
        if (AUXILIARY_RENDERER_ROUTES.has(rendererRoute)) continue
        win.webContents.reload()
      } catch {
        // URL 异常时忽略，不阻断同步
      }
    }
    BrowserWindow.getAllWindows().forEach((window) =>
      window.webContents.send('lan-sync:data-changed')
    )
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const route = new URL(req.url || '/', 'http://localhost').pathname
      if (route === '/discover' && req.method === 'GET') {
        return this.sendJson(res, 200, {
          id: clientId(),
          name: this.ensureDeviceName(),
          platform: 'windows',
          signature: signature()
        })
      }
      if (route === '/pair' && req.method === 'POST') {
        const body = JSON.parse((await this.readBody(req)).toString('utf8')) as Record<string, unknown>
        const caller = String(body.deviceId || '')
        const token = String(body.tokenForPeer || '')
        if (!caller || !token) return this.sendJson(res, 400, { error: '设备信息不完整' })
        this.tokens[caller] = token
        prefs.set(TOKENS_KEY, this.tokens)
        this.emitStatus()
        return this.sendJson(res, 200, { token })
      }
      const caller = String(req.headers['x-mooknote-device'] || '')
      const token = String(req.headers['x-mooknote-token'] || '')
      if (!caller || this.tokens[caller] !== token) return this.sendJson(res, 401, { error: '设备未配对' })
      if (route === '/info' && req.method === 'GET') {
        return this.sendJson(res, 200, { id: clientId(), name: this.ensureDeviceName(), platform: 'windows', signature: signature() })
      }
      if (route === '/images' && req.method === 'GET') {
        return this.sendJson(res, 200, { images: imageInventory() })
      }
      if (route === '/snapshot-download' && req.method === 'POST') {
        const body = JSON.parse((await this.readBody(req)).toString('utf8')) as Record<string, unknown>
        const backup = buildBackupZip(this.decodeImageInventory(body.images))
        res.statusCode = 200
        res.setHeader('content-type', 'application/octet-stream')
        fs.createReadStream(backup.zipPath)
          .on('close', () => fs.rmSync(backup.zipPath, { force: true }))
          .pipe(res)
        return
      }
      if (route === '/snapshot' && req.method === 'GET') {
        const backup = buildBackupZip()
        res.statusCode = 200
        res.setHeader('content-type', 'application/octet-stream')
        fs.createReadStream(backup.zipPath)
          .on('close', () => fs.rmSync(backup.zipPath, { force: true }))
          .pipe(res)
        return
      }
      if (route === '/snapshot' && req.method === 'POST') {
        const file = path.join(os.tmpdir(), `mooknote_lan_receive_${Date.now()}_${crypto.randomUUID()}.zip`)
        try {
          await this.saveRequestToFile(req, file)
          const restored = restoreMergeFromZip(file)
          if (!restored.success) return this.sendJson(res, 400, { error: restored.error })
          const current = signature()
          this.setBaseline(caller, current)
          this.conflicts.delete(caller)
          this.notifyDataChanged(restored.stats?.['合并记录'] ?? 0)
          this.sendJson(res, 200, { signature: current })
          this.announce()
          return
        } finally {
          fs.rmSync(file, { force: true })
        }
      }
      this.sendJson(res, 404, { error: '接口不存在' })
    } catch (error) {
      if (!res.headersSent) this.sendJson(res, 500, { error: String(error) })
      else res.destroy(error as Error)
    }
  }

  private announce(requestResponse = false): void {
    if (!this.socket || !this.server) return
    const address = this.server.address()
    if (!address || typeof address === 'string') return
    const message = Buffer.from(JSON.stringify({
      type: 'mooknote-lan-v1', id: clientId(), name: this.ensureDeviceName(),
      platform: 'windows', port: address.port, signature: signature(),
      refresh: requestResponse
    }))
    for (const target of directedBroadcastAddresses()) {
      try {
        this.socket.send(message, DISCOVERY_PORT, target, () => {})
      } catch {
        // 某个网卡在枚举后失效时继续尝试其他网卡
      }
    }
  }

  private handleAnnouncement(message: Buffer, address: string): void {
    try {
      const data = JSON.parse(message.toString('utf8')) as Record<string, unknown>
      const id = String(data.id || '')
      if (data.type !== 'mooknote-lan-v1' || !id || id === clientId()) return
      // Android 模拟器位于 NAT 后，其广播到达本机时源地址会被改写为本机网卡或
      // 回环地址，而声明端口又与本机固定端口相同。若登记为对端，同步请求会发回
      // 本机自身并返回“设备未配对”。这类对端无法反向连接，直接忽略。
      if (this.isLocalAddress(address)) {
        if (this.peers.has(id)) {
          this.peers.delete(id)
          this.emitStatus()
        }
        return
      }
      this.peers.set(id, {
        id, name: String(data.name || '未知设备'), platform: String(data.platform || ''), address,
        port: Number(data.port || 0), signature: String(data.signature || ''), lastSeen: Date.now()
      })
      this.emitStatus()
      if (data.refresh === true) this.announce()
    } catch { /* ignore unrelated UDP traffic */ }
  }

  private isLocalAddress(address: string): boolean {
    if (address === '127.0.0.1' || address === '::1') return true
    const local = new Set<string>()
    for (const list of Object.values(os.networkInterfaces())) {
      for (const info of list ?? []) {
        if (info.family === 'IPv4') local.add(info.address)
      }
    }
    return local.has(address)
  }

  private async autoSync(): Promise<void> {
    if (this.busy) return
    for (const peer of this.peers.values()) {
      if (Date.now() - peer.lastSeen >= 15000 || !this.tokens[peer.id]) continue
      try {
        const result = await this.sync(peer.id)
        if (!result.success) console.info(`[LanSync] 自动同步 ${peer.name} 失败: ${result.message}`)
      } catch (error) {
        console.info(`[LanSync] 自动同步 ${peer.name} 异常: ${String(error)}`)
      }
    }
  }

  private async serialized<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('同步正在进行中')
    this.busy = true
    this.emitStatus()
    try { return await action() } finally { this.busy = false; this.emitStatus() }
  }

  private requirePeer(id: string): Peer {
    const peer = this.peers.get(id)
    if (!peer) throw new Error('设备已离线')
    return peer
  }

  private setBaseline(id: string, value: string): void {
    this.baselines[id] = value
    prefs.set(BASELINES_KEY, this.baselines)
    this.emitStatus()
  }

  private emitStatus(): void {
    const status = this.getStatus()
    BrowserWindow.getAllWindows().forEach((window) => window.webContents.send('lan-sync:status', status))
  }

  private decodeImageInventory(value: unknown): Record<string, number> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, size]) =>
        typeof size === 'number' && Number.isFinite(size) ? [[key, size]] : []
      )
    )
  }

  private authHeaders(peer: Peer): Record<string, string> {
    return { 'x-mooknote-device': clientId(), 'x-mooknote-token': this.tokens[peer.id] || '' }
  }

  private requestJson(peer: Peer, method: string, route: string, auth = true, body?: object): Promise<Record<string, unknown>> {
    const data = body ? Buffer.from(JSON.stringify(body)) : undefined
    return this.httpRequest(peer, method, route, auth ? this.authHeaders(peer) : {}, data).then((result) => {
      const json = JSON.parse(result.body.toString('utf8') || '{}') as Record<string, unknown>
      if (result.status < 200 || result.status >= 300) throw new Error(String(json.error || `HTTP ${result.status}`))
      return json
    })
  }

  private requestFile(peer: Peer, method: string, route: string, file: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const request = http.request({
        host: peer.address,
        port: peer.port,
        path: route,
        method,
        headers: { ...this.authHeaders(peer), 'content-length': fs.statSync(file).size },
        timeout: 300000
      }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
          if (response.statusCode !== 200) reject(new Error(String(json.error || `HTTP ${response.statusCode}`)))
          else resolve(json)
        })
      })
      request.on('timeout', () => request.destroy(new Error('连接超时')))
      request.on('error', reject)
      fs.createReadStream(file).on('error', reject).pipe(request)
    })
  }

  private downloadFile(
    peer: Peer,
    route: string,
    target: string,
    body?: Record<string, unknown>
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : undefined
      const request = http.request({
        host: peer.address,
        port: peer.port,
        path: route,
        method: body ? 'POST' : 'GET',
        headers: {
          ...this.authHeaders(peer),
          ...(data
            ? { 'content-type': 'application/json', 'content-length': data.length }
            : {})
        },
        timeout: 300000
      }, (response) => {
        if (response.statusCode !== 200) {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(chunk))
          response.on('end', () => reject(new Error(Buffer.concat(chunks).toString('utf8') || `HTTP ${response.statusCode}`)))
          return
        }
        pipeline(response, fs.createWriteStream(target)).then(() => resolve(), reject)
      })
      request.on('timeout', () => request.destroy(new Error('连接超时')))
      request.on('error', reject)
      if (data) request.write(data)
      request.end()
    })
  }

  private httpRequest(peer: Peer, method: string, route: string, headers: Record<string, string>, body?: Buffer): Promise<{ status: number; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const request = http.request({ host: peer.address, port: peer.port, path: route, method, headers: { ...headers, ...(body ? { 'content-length': body.length } : {}) }, timeout: 8000 }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks) }))
      })
      request.on('timeout', () => request.destroy(new Error('连接超时')))
      request.on('error', reject)
      if (body) request.write(body)
      request.end()
    })
  }

  private saveRequestToFile(req: http.IncomingMessage, target: string): Promise<void> {
    return pipeline(req, fs.createWriteStream(target))
  }

  private readBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => resolve(Buffer.concat(chunks)))
      req.on('error', reject)
    })
  }

  private sendJson(res: http.ServerResponse, status: number, body: object): void {
    const data = Buffer.from(JSON.stringify(body))
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length })
    res.end(data)
  }
}

export const lanSyncService = new LanSyncService()
