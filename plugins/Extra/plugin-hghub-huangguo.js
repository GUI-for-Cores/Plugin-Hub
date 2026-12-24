/**
 * 本插件使用开源项目：https://github.com/brady2037/hghub-plugin
 * 本插件使用开源项目：https://github.com/Minireel/HGhub
 */

const PATH = 'data/third/hghub-huangguo'
const STORAGE_FILE = `${PATH}/storage.json`
const HLS_JS_FILE = `${PATH}/hls.min.js`
const TMP_DIR = `${PATH}/tmp`
const COVERS_DIR = 'data/.cache/hghub-huangguo'
const HLS_JS_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js'
const SOURCE_FILE = `${PATH}/huanguo-source.js`
const SOURCE_URL = 'https://raw.githubusercontent.com/brady2037/hghub-plugin/main/huanguo-source.js'
const DEFAULT_PORT = 18765
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const SELECTED_ENDPOINT_KEY = '__selected_endpoint__'
const MAX_REDIRECTS = 5
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const TOKEN_LIMIT = 600
const COVER_CACHE_LIMIT = 80

/* ------------------------------------------------------------------ */
/* HGhub Host API Shim                                                 */
/* ------------------------------------------------------------------ */

const HPP_CODES = new Set([
  'AUTH_REQUIRED',
  'AUTH_INVALID',
  'AUTH_EXPIRED',
  'NOT_FOUND',
  'CONTENT_LOCKED',
  'RATE_LIMITED',
  'UPSTREAM_ERROR',
  'UPSTREAM_CHANGED',
  'INTERACTION_REQUIRED',
  'NETWORK',
  'TIMEOUT',
  'CANCELLED',
  'INVALID_ARGUMENT',
  'UNSUPPORTED',
  'INTERNAL',
  'STORAGE_FULL'
])

const HPP_RETRYABLE = new Set([
  'AUTH_REQUIRED',
  'AUTH_EXPIRED',
  'RATE_LIMITED',
  'UPSTREAM_ERROR',
  'INTERACTION_REQUIRED',
  'NETWORK',
  'TIMEOUT',
  'STORAGE_FULL',
  'INTERNAL'
])

class PluginError extends Error {
  constructor(code, message = '插件出错', options = {}) {
    super(HPP_CODES.has(code) ? message : '插件出错')
    this.name = 'PluginError'
    this.code = HPP_CODES.has(code) ? code : 'INTERNAL'
    this.retryable = options.retryable ?? HPP_RETRYABLE.has(this.code)
    this.retryAfterSec = options.retryAfterSec
    this.details = options.details
  }
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8')

const bytesToBase64 = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

const base64ToBytes = (text) => {
  const normalized = String(text).replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

const codec = {
  utf8Encode: (text) => textEncoder.encode(String(text)),
  utf8Decode: (data) => textDecoder.decode(data),
  base64Encode: (data, options = {}) => {
    const bytes = data instanceof Uint8Array ? data : textEncoder.encode(String(data))
    let out = bytesToBase64(bytes)
    if (options.urlSafe) out = out.replace(/\+/g, '-').replace(/\//g, '_')
    if (options.pad === false) out = out.replace(/=+$/, '')
    return out
  },
  base64Decode: (text) => base64ToBytes(text),
  hexEncode: (data) => {
    const bytes = data instanceof Uint8Array ? data : textEncoder.encode(String(data))
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  },
  hexDecode: (text) => {
    const clean = String(text).trim()
    if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(clean)) {
      throw new PluginError('INVALID_ARGUMENT', '无效的十六进制字符串')
    }
    const bytes = new Uint8Array(clean.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    return bytes
  }
}

const createStorage = () => {
  let cache = null

  const load = async () => {
    if (cache) return cache
    try {
      const text = await Plugins.ReadFile(STORAGE_FILE)
      const parsed = JSON.parse(text)
      cache = parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      cache = {}
    }
    return cache
  }

  const persist = async () => {
    await Plugins.MakeDir(PATH).catch(() => {})
    await Plugins.WriteFile(STORAGE_FILE, JSON.stringify(cache || {}, null, 2))
  }

  const prune = (data) => {
    const now = Date.now()
    let changed = false
    for (const [k, entry] of Object.entries(data)) {
      if (entry && typeof entry === 'object' && entry.expiresAt && entry.expiresAt <= now) {
        delete data[k]
        changed = true
      }
    }
    return changed
  }

  return {
    async get(key) {
      const data = await load()
      if (prune(data)) await persist().catch(() => {})
      const entry = data[key]
      return entry ? entry.value : undefined
    },
    async set(key, value, options = {}) {
      const data = await load()
      const ttl = Number(options.ttlSec)
      const expiresAt = Number.isFinite(ttl) && ttl > 0 ? Date.now() + ttl * 1000 : null
      data[key] = { value, expiresAt }
      await persist()
    },
    async delete(key) {
      const data = await load()
      if (Object.hasOwn(data, key)) {
        delete data[key]
        await persist()
      }
    },
    async keys(prefix = '') {
      const data = await load()
      if (prune(data)) await persist().catch(() => {})
      return Object.keys(data).filter((k) => k.startsWith(prefix))
    },
    async clear() {
      cache = {}
      await persist()
    }
  }
}

const normalizeHeaders = (headers = {}) => {
  const out = {}
  const setCookies = []
  for (const [k, v] of Object.entries(headers || {})) {
    const key = k.toLowerCase()
    if (key === 'set-cookie') {
      if (Array.isArray(v)) setCookies.push(...v)
      else if (typeof v === 'string') setCookies.push(v)
    }
    out[key] = Array.isArray(v) ? v.join(', ') : String(v ?? '')
  }
  return { headers: out, setCookies }
}

const appendQuery = (rawUrl, query) => {
  if (!query || typeof query !== 'object') return rawUrl
  const u = new URL(rawUrl)
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue
    u.searchParams.append(k, String(v))
  }
  return u.href
}

const waitWithSignal = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new PluginError('CANCELLED', '请求已取消'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new PluginError('CANCELLED', '请求已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

const fetchOnce = async (req) => {
  if (req.signal?.aborted) throw new PluginError('CANCELLED', '请求已取消')

  const method = String(req.method || 'GET').toUpperCase()
  const headers = { ...(req.headers || {}) }
  const hasHeader = (name) => Object.keys(headers).some((k) => k.toLowerCase() === name)
  if (!hasHeader('user-agent')) {
    headers['User-Agent'] = DEFAULT_UA
  }

  let body = ''
  const hasBody = req.body !== undefined && req.body !== null
  if (hasBody) {
    if (method === 'GET' || method === 'HEAD') {
      throw new PluginError('INVALID_ARGUMENT', 'GET/HEAD 不允许请求体')
    }
    if (typeof req.body === 'string') {
      body = req.body
    } else if (req.body && typeof req.body === 'object' && Object.hasOwn(req.body, 'json')) {
      if (!hasHeader('content-type')) headers['Content-Type'] = 'application/json'
      body = req.body.json
    } else if (req.body && typeof req.body === 'object' && Object.hasOwn(req.body, 'form')) {
      if (!hasHeader('content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded'
      body = req.body.form
    } else {
      body = String(req.body)
    }
  }

  const follow = !hasBody && req.redirect !== 'manual'
  const timeoutMs = Math.max(1, Math.min(30000, Number(req.timeoutMs) || 15000))
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000))
  const maxBytes = Math.max(1, Math.min(8 * 1024 * 1024, Number(req.maxBytes) || DEFAULT_MAX_BYTES))

  let currentUrl = appendQuery(req.url, req.query)
  const initialOrigin = new URL(currentUrl).origin
  let currentHeaders = { ...headers }
  let resp = null

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (req.signal?.aborted) throw new PluginError('CANCELLED', '请求已取消')

    if (new URL(currentUrl).origin !== initialOrigin) {
      for (const k of Object.keys(currentHeaders)) {
        const lower = k.toLowerCase()
        if (lower === 'cookie' || lower === 'authorization') delete currentHeaders[k]
      }
    }

    const cancelId = Plugins.sampleID()
    const onAbort = () => void Plugins.HttpCancel(cancelId)
    req.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      resp = await Plugins.Requests({
        method,
        url: currentUrl,
        headers: currentHeaders,
        body,
        autoTransformBody: false,
        options: {
          Redirect: false,
          Timeout: timeoutSec,
          CancelId: cancelId
        }
      })
    } catch (err) {
      if (req.signal?.aborted) throw new PluginError('CANCELLED', '请求已取消')
      const msg = String(err?.message || err || '网络请求失败')
      if (/timeout|deadline exceeded/i.test(msg)) throw new PluginError('TIMEOUT', msg)
      if (/cancel/i.test(msg)) throw new PluginError('CANCELLED', msg)
      throw new PluginError('NETWORK', msg)
    } finally {
      req.signal?.removeEventListener('abort', onAbort)
    }

    const { headers: respHeaders } = normalizeHeaders(resp.headers)
    if (follow && resp.status >= 300 && resp.status < 400 && respHeaders.location) {
      if (hop === MAX_REDIRECTS) throw new PluginError('NETWORK', '重定向次数过多')
      currentUrl = new URL(respHeaders.location, currentUrl).href
      continue
    }
    break
  }

  const rawBody = typeof resp.body === 'string' ? resp.body : JSON.stringify(resp.body ?? '')
  if (textEncoder.encode(rawBody).length > maxBytes) {
    throw new PluginError('UPSTREAM_ERROR', '响应体超出上限')
  }

  const { headers: respHeaders, setCookies } = normalizeHeaders(resp.headers)
  let data = rawBody
  if (req.responseType === 'json') {
    try {
      data = JSON.parse(rawBody)
    } catch {
      throw new PluginError('UPSTREAM_CHANGED', '响应不是合法 JSON', { details: { status: resp.status } })
    }
  }

  return {
    status: resp.status,
    ok: resp.status >= 200 && resp.status < 300,
    url: currentUrl,
    headers: respHeaders,
    setCookies,
    data,
    fromCache: false
  }
}

const createHgHost = () => {
  const storage = createStorage()
  let currentEndpoint = null

  const hg = {
    PluginError,
    codec,
    storage,
    endpoint: {
      get current() {
        return currentEndpoint
      },
      url(path) {
        if (!currentEndpoint) throw new PluginError('UNSUPPORTED', '当前尚无站点线路')
        const u = new URL(path, currentEndpoint.url)
        if (!path.startsWith('/') || path.startsWith('//') || u.origin !== currentEndpoint.url) {
          throw new PluginError('INVALID_ARGUMENT', '路径必须位于当前 origin')
        }
        return u.href
      }
    },
    http: {
      async fetch(req) {
        const method = String(req.method || 'GET').toUpperCase()
        const retries = Math.min(2, Math.max(0, Number(req.retry) || 0))
        const canRetry = method === 'GET' || method === 'HEAD'
        let attempt = 0

        while (true) {
          try {
            const res = await fetchOnce(req)
            if (canRetry && res.status >= 500 && attempt < retries) {
              await waitWithSignal(attempt === 0 ? 400 : 1200, req.signal)
              attempt++
              continue
            }
            return res
          } catch (err) {
            const retryable = err instanceof PluginError && (err.code === 'NETWORK' || err.code === 'TIMEOUT')
            if (canRetry && retryable && attempt < retries) {
              await waitWithSignal(attempt === 0 ? 400 : 1200, req.signal)
              attempt++
              continue
            }
            throw err
          }
        }
      }
    }
  }

  return {
    hg,
    setEndpoint: (ep) => {
      currentEndpoint = ep || null
    },
    getEndpoint: () => currentEndpoint
  }
}

const createCallContext = (timeoutMs = 15000) => {
  const controller = new AbortController()
  const deadline = Date.now() + timeoutMs
  return {
    ctx: {
      requestId: Plugins.sampleID(),
      get deadline() {
        return deadline
      },
      signal: controller.signal
    },
    cancel: () => controller.abort()
  }
}

/* ------------------------------------------------------------------ */
/* Local Media Proxy (Cover AES-128-CBC Decrypt + HLS Proxy + Player)  */
/* ------------------------------------------------------------------ */

const detectImageMime = (bytes) => {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'image/webp'
  return 'image/jpeg'
}

const detectAssetMime = (url) => {
  const pathname = new URL(url).pathname.toLowerCase()
  if (pathname.endsWith('.ts')) return 'video/mp2t'
  if (pathname.endsWith('.m4s') || pathname.endsWith('.mp4')) return 'video/mp4'
  if (pathname.endsWith('.aac')) return 'audio/aac'
  return 'application/octet-stream'
}

const hashUrl = async (url) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

const decryptAesCbc = async (cipherBytes, transform) => {
  const keyBytes = base64ToBytes(transform.key)
  const ivBytes = base64ToBytes(transform.iv)
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, cipherBytes)
  return new Uint8Array(plain)
}

const downloadBinaryBase64 = async (url, headers) => {
  await Plugins.MakeDir(TMP_DIR).catch(() => {})
  const tmpPath = `${TMP_DIR}/${Plugins.sampleID()}.bin`
  try {
    await Plugins.Download(url, tmpPath, headers)
    return await Plugins.ReadFile(tmpPath, { Mode: 'Binary' })
  } finally {
    await Plugins.RemoveFile(tmpPath).catch(() => {})
  }
}

const createMediaProxy = (serverId, getPort, getHeaders) => {
  const tokens = new Map()
  const urlToToken = new Map()
  const coverCache = new Map()
  let runningPort = null

  const register = (kind, url, transform = null) => {
    const cacheKey = `${kind}:${url}`
    const existing = urlToToken.get(cacheKey)
    if (existing && tokens.has(existing)) return existing

    const token = Plugins.sampleID()
    tokens.set(token, { kind, url, transform })
    urlToToken.set(cacheKey, token)

    if (tokens.size > TOKEN_LIMIT) {
      const oldestKey = tokens.keys().next().value
      const oldest = tokens.get(oldestKey)
      tokens.delete(oldestKey)
      if (oldest) urlToToken.delete(`${oldest.kind}:${oldest.url}`)
    }
    return token
  }

  const baseUrl = () => `http://127.0.0.1:${runningPort}`

  const coverUrlFor = (ref) => {
    if (!ref || !ref.url || !runningPort) return ''
    const token = register('cover', ref.url, ref.transform || null)
    return `${baseUrl()}/cover/${token}`
  }

  const hlsUrlFor = (url) => {
    const token = register('m3u8', url)
    return {
      token,
      m3u8Url: `${baseUrl()}/hls/${token}/index.m3u8`,
      playerUrl: `${baseUrl()}/player?token=${encodeURIComponent(token)}`
    }
  }

  const rewritePlaylist = (playlistText, playlistUrl) => {
    const lines = playlistText.split(/\r?\n/)
    let nextIsPlaylist = false
    return lines
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed) return line
        if (trimmed.startsWith('#')) {
          if (trimmed.startsWith('#EXT-X-STREAM-INF')) nextIsPlaylist = true
          if (/URI="[^"]+"/.test(line)) {
            const isSubPlaylist = trimmed.startsWith('#EXT-X-MEDIA') || trimmed.startsWith('#EXT-X-I-FRAME-STREAM-INF')
            return line.replace(/URI="([^"]+)"/g, (_, raw) => {
              const abs = new URL(raw, playlistUrl).href
              const kind = isSubPlaylist || abs.split('?')[0].endsWith('.m3u8') ? 'm3u8' : 'asset'
              const tok = register(kind, abs)
              return kind === 'm3u8' ? `URI="/hls/${tok}/index.m3u8"` : `URI="/asset/${tok}"`
            })
          }
          return line
        }
        const abs = new URL(trimmed, playlistUrl).href
        const isSub = nextIsPlaylist || abs.split('?')[0].endsWith('.m3u8')
        nextIsPlaylist = false
        const tok = register(isSub ? 'm3u8' : 'asset', abs)
        return isSub ? `/hls/${tok}/index.m3u8` : `/asset/${tok}`
      })
      .join('\n')
  }

  const buildPlayerHtml = (token) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; font-family: system-ui, sans-serif; }
  video { width: 100%; height: 100%; object-fit: contain; background: #000; display: block; }
  #status { position: fixed; left: 12px; right: 12px; bottom: 56px; padding: 8px 12px; border-radius: 6px; background: rgba(0,0,0,.75); color: #fff; font-size: 13px; display: none; text-align: center; }
</style>
</head>
<body>
<video id="v" controls autoplay playsinline></video>
<div id="status"></div>
<script src="/hls.min.js"></script>
<script>
  const video = document.getElementById('v');
  const statusEl = document.getElementById('status');
  const show = (msg) => { statusEl.textContent = msg; statusEl.style.display = 'block'; };
  const src = '/hls/' + encodeURIComponent(${JSON.stringify(token)}) + '/index.m3u8';
  if (window.Hls && window.Hls.isSupported()) {
    const hls = new window.Hls({ enableWorker: true });
    hls.loadSource(src);
    hls.attachMedia(video);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); });
    hls.on(window.Hls.Events.ERROR, (_, data) => {
      if (data && data.fatal) {
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          show('网络波动，正在重试...');
          hls.startLoad();
        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          show('解码异常，正在恢复...');
          hls.recoverMediaError();
        } else {
          show('播放失败：' + (data.details || '未知错误'));
        }
      }
    });
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
    video.addEventListener('loadedmetadata', () => { video.play().catch(() => {}); });
    video.addEventListener('error', () => show('原生播放器加载失败，可尝试使用外部播放器'));
  } else {
    show('当前环境不支持 HLS 播放，请确认 hls.min.js 已下载或使用外部播放器');
  }
</script>
</body>
</html>`

  const handleRequest = async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const pathname = u.pathname

    if (pathname === '/hls.min.js') {
      try {
        const js = await Plugins.ReadFile(HLS_JS_FILE)
        return res.end(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }, js)
      } catch {
        return res.end(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'hls.min.js not found')
      }
    }

    if (pathname === '/player') {
      const token = u.searchParams.get('token') || ''
      if (!tokens.has(token)) {
        return res.end(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden')
      }
      return res.end(200, { 'Content-Type': 'text/html; charset=utf-8' }, buildPlayerHtml(token))
    }

    const coverMatch = /^\/cover\/([^/]+)$/.exec(pathname)
    if (coverMatch) {
      const entry = tokens.get(coverMatch[1])
      if (!entry || entry.kind !== 'cover') {
        return res.end(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden')
      }
      const cached = coverCache.get(entry.url)
      if (cached) {
        return res.end(200, { 'Content-Type': cached.mime, 'Cache-Control': 'public, max-age=86400' }, cached.base64, { Mode: 'Binary' })
      }
      const coverPath = `${COVERS_DIR}/${await hashUrl(entry.url)}`
      if (await Plugins.FileExists(coverPath)) {
        const diskB64 = await Plugins.ReadFile(coverPath, { Mode: 'Binary' })
        const mime = detectImageMime(base64ToBytes(diskB64))
        coverCache.set(entry.url, { mime, base64: diskB64 })
        if (coverCache.size > COVER_CACHE_LIMIT) {
          coverCache.delete(coverCache.keys().next().value)
        }
        return res.end(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' }, diskB64, { Mode: 'Binary' })
      }
      const b64 = await downloadBinaryBase64(entry.url, getHeaders())
      let bytes = base64ToBytes(b64)
      if (entry.transform?.type === 'aes-cbc') {
        bytes = await decryptAesCbc(bytes, entry.transform)
      }
      const mime = detectImageMime(bytes)
      const outB64 = bytesToBase64(bytes)
      await Plugins.MakeDir(COVERS_DIR).catch(() => {})
      await Plugins.WriteFile(coverPath, outB64, { Mode: 'Binary' }).catch(() => {})
      coverCache.set(entry.url, { mime, base64: outB64 })
      if (coverCache.size > COVER_CACHE_LIMIT) {
        coverCache.delete(coverCache.keys().next().value)
      }
      return res.end(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' }, outB64, { Mode: 'Binary' })
    }

    const hlsMatch = /^\/hls\/([^/]+)\/index\.m3u8$/.exec(pathname)
    if (hlsMatch) {
      const entry = tokens.get(hlsMatch[1])
      if (!entry || entry.kind !== 'm3u8') {
        return res.end(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden')
      }
      const resp = await Plugins.Requests({
        method: 'GET',
        url: entry.url,
        headers: getHeaders(),
        autoTransformBody: false,
        options: { Timeout: 15 }
      })
      if (resp.status < 200 || resp.status >= 300) {
        return res.end(resp.status, { 'Content-Type': 'text/plain; charset=utf-8' }, `Upstream HTTP ${resp.status}`)
      }
      const rewritten = rewritePlaylist(String(resp.body || ''), entry.url)
      return res.end(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, rewritten)
    }

    const assetMatch = /^\/asset\/([^/]+)$/.exec(pathname)
    if (assetMatch) {
      const entry = tokens.get(assetMatch[1])
      if (!entry || entry.kind !== 'asset') {
        return res.end(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden')
      }
      const b64 = await downloadBinaryBase64(entry.url, getHeaders())
      return res.end(200, { 'Content-Type': detectAssetMime(entry.url), 'Access-Control-Allow-Origin': '*' }, b64, { Mode: 'Binary' })
    }

    return res.end(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found')
  }

  const start = async () => {
    const port = getPort()
    if (runningPort === port) return
    if (runningPort !== null) {
      await Plugins.StopServer(serverId).catch(() => {})
      runningPort = null
    }
    await Plugins.StopServer(serverId).catch(() => {})
    await Plugins.StartServer(`127.0.0.1:${port}`, serverId, handleRequest)
    runningPort = port
  }

  const stop = async () => {
    if (runningPort !== null) {
      await Plugins.StopServer(serverId).catch(() => {})
      runningPort = null
    }
  }

  return { start, stop, coverUrlFor, hlsUrlFor, rewritePlaylist }
}

const ensureHlsJs = async () => {
  await Plugins.MakeDir(PATH).catch(() => {})
  if (await Plugins.FileExists(HLS_JS_FILE)) return
  await Plugins.Download(HLS_JS_URL, HLS_JS_FILE)
}

/* ------------------------------------------------------------------ */
/* huanguo-source.js module                                            */
/* ------------------------------------------------------------------ */

let sourceModule = null

const loadModule = async () => {
  const source = await Plugins.ReadFile(SOURCE_FILE)
  const blob = new Blob([source], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  try {
    sourceModule = await import(url)
  } finally {
    URL.revokeObjectURL(url)
  }
  if (typeof sourceModule.default !== 'function') throw new Error('huanguo-source.js 格式无效')
}

const ensureSourceModule = async () => {
  if (sourceModule) return
  await Plugins.MakeDir(PATH).catch(() => {})
  if (!(await Plugins.FileExists(SOURCE_FILE))) await Plugins.Download(SOURCE_URL, SOURCE_FILE)
  await loadModule()
}

const sourceMeta = () => sourceModule?.meta || {}

/* ------------------------------------------------------------------ */
/* UI Templates                                                        */
/* ------------------------------------------------------------------ */

const ROOT_TEMPLATE = /* template */ `
<div class="flex flex-col gap-12">
  <template v-if="view === 'detail'">
    <div class="flex flex-wrap items-center gap-8">
      <Button size="small" icon="arrowLeft" @click="backToList">返回</Button>
      <span class="text-16 font-bold line-clamp-1 flex-1">{{ detail?.title || activeCard?.title || '作品详情' }}</span>
      <Select
        v-if="streams.length > 1"
        v-model="selectedCodec"
        :options="streamOptions"
        size="small"
        style="width: 120px"
        @change="onCodecChange"
      />
      <Button size="small" icon="play" :disabled="!currentProxyM3u8" @click="openExternal">外部播放器</Button>
      <Button size="small" type="text" icon="copy" :disabled="!currentStreamUrl" @click="copyStreamUrl">复制地址</Button>
    </div>

    <div v-if="detailLoading" class="flex items-center justify-center gap-8 py-32">
      <Icon icon="loading" class="rotation" />
      <span class="text-12">正在加载详情...</span>
    </div>

    <template v-else-if="detail">
      <div class="rounded-8 overflow-hidden" style="background: #000; height: 440px; position: relative">
        <iframe
          v-if="playerUrl && !playLoading"
          :key="playerUrl"
          :src="playerUrl"
          allow="autoplay; fullscreen"
          allowfullscreen
          class="w-full h-full border-0"
        />
        <div v-else class="w-full h-full flex flex-col items-center justify-center gap-8" style="color: #ccc">
          <Icon v-if="playLoading" icon="loading" class="rotation" />
          <span class="text-12">{{ playLoading ? '正在解析播放地址...' : playError || '请选择分集开始播放' }}</span>
          <Button v-if="playError && currentEpisodeId" size="small" icon="refresh" @click="playEpisode(currentEpisodeId)">重试</Button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-8">
        <span class="text-14 font-bold">选集（共 {{ episodes.length }} 集）</span>
        <Tag v-if="currentEpisodeId" color="blue" size="small">当前：第 {{ currentEpisodeId }} 集</Tag>
        <div class="ml-auto flex gap-8">
          <Button size="small" :disabled="!hasPrevEpisode" @click="playPrev">上一集</Button>
          <Button size="small" type="primary" :disabled="!hasNextEpisode" @click="playNext">下一集</Button>
        </div>
      </div>

      <div class="flex flex-wrap gap-6" style="max-height: 160px; overflow-y: auto">
        <Button
          v-for="ep in episodes"
          :key="ep.id"
          size="small"
          :type="currentEpisodeId === ep.id ? 'primary' : 'normal'"
          @click="playEpisode(ep.id)"
        >
          {{ ep.label }}
        </Button>
      </div>

      <Card>
        <div class="flex gap-12 py-8">
          <img
            v-if="detail.cover"
            :src="coverUrl(detail.cover)"
            :alt="detail.title"
            class="rounded-6 shrink-0"
            style="width: 96px; height: 132px; object-fit: cover"
          />
          <div class="flex flex-col gap-6 min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-6">
              <Tag v-if="detail.status === 'finished'" color="green" size="small">已完结</Tag>
              <Tag v-else-if="detail.status === 'ongoing'" color="blue" size="small">更新中</Tag>
              <Tag v-for="tag in (detail.tags || []).slice(0, 8)" :key="tag" size="small">{{ tag }}</Tag>
            </div>
            <div class="text-12 leading-relaxed">{{ detail.description || '暂无简介' }}</div>
            <div class="text-12 opacity-75 flex flex-wrap gap-12">
              <span v-if="detail.author?.name">作者：{{ detail.author.name }}</span>
              <span v-if="detail.stats?.plays">热度：{{ formatCount(detail.stats.plays) }}</span>
              <span v-if="detail.stats?.likes">点赞：{{ formatCount(detail.stats.likes) }}</span>
              <span v-if="detail.stats?.favorites">收藏：{{ formatCount(detail.stats.favorites) }}</span>
            </div>
          </div>
        </div>
      </Card>
    </template>

    <Empty v-else :description="detailError || '加载详情失败'" />
  </template>

  <template v-else>
    <div class="flex flex-wrap items-center gap-8">
      <Button :type="tab === 'home' ? 'primary' : 'normal'" size="small" @click="switchTab('home')">首页</Button>
      <Button
        v-for="cat in categories"
        :key="cat.id"
        :type="tab === 'cat:' + cat.id ? 'primary' : 'normal'"
        size="small"
        @click="switchTab('cat:' + cat.id)"
      >
        {{ cat.label }}
      </Button>
      <div class="flex items-center gap-6 ml-auto">
        <Input
          v-model="keyword"
          clearable
          placeholder="搜索短剧关键词"
          style="width: 220px"
          @submit="doSearch"
        />
        <Button size="small" type="primary" icon="search" @click="doSearch">搜索</Button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-8 text-12">
      <span>线路：</span>
      <Select
        v-model="endpointId"
        :options="endpointOptions"
        size="small"
        style="width: 260px"
        @change="onEndpointChange"
      />
      <Button size="small" type="text" icon="refresh" :loading="endpointsLoading" @click="refreshEndpoints">刷新线路</Button>
      <span v-if="tab === 'search'" class="ml-auto">搜索「{{ lastQuery }}」</span>
      <span v-else-if="tab === 'latest'" class="ml-auto">最新上线 · 全部</span>
    </div>

    <div v-if="loading && !hasItems" class="flex items-center justify-center gap-8 py-32">
      <Icon icon="loading" class="rotation" />
      <span class="text-12">正在加载...</span>
    </div>

    <template v-else-if="tab === 'home' && sections.length">
      <div v-for="sec in sections" :key="sec.id" class="flex flex-col gap-8">
        <div class="flex items-center justify-between">
          <span class="text-14 font-bold">{{ sec.title }}</span>
          <Button v-if="sec.more" size="small" type="text" @click="openMoreLatest">查看更多</Button>
        </div>
        <div class="grid grid-cols-4 gap-8">
          <Card v-for="item in sec.items" :key="item.id" class="cursor-pointer" @click="openDetail(item)">
            <div class="flex flex-col gap-6 py-6">
              <img
                v-if="item.cover"
                :src="coverUrl(item.cover)"
                :alt="item.title"
                loading="lazy"
                class="w-full rounded-6"
                style="height: 180px; object-fit: cover"
              />
              <div class="text-13 font-bold line-clamp-1">{{ item.title }}</div>
              <div class="flex items-center gap-4 text-12 opacity-75">
                <span v-if="item.episodeCount">{{ item.episodeCount }} 集</span>
                <span v-if="item.stats?.plays" class="ml-auto">热 {{ formatCount(item.stats.plays) }}</span>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </template>

    <template v-else-if="tab !== 'home' && listItems.length">
      <div class="grid grid-cols-4 gap-8">
        <Card v-for="item in listItems" :key="item.id" class="cursor-pointer" @click="openDetail(item)">
          <div class="flex flex-col gap-6 py-6">
            <img
              v-if="item.cover"
              :src="coverUrl(item.cover)"
              :alt="item.title"
              loading="lazy"
              class="w-full rounded-6"
              style="height: 180px; object-fit: cover"
            />
            <div class="text-13 font-bold line-clamp-1">{{ item.title }}</div>
            <div class="flex items-center gap-4 text-12 opacity-75">
              <span v-if="item.episodeCount">{{ item.episodeCount }} 集</span>
              <span v-if="item.stats?.plays" class="ml-auto">热 {{ formatCount(item.stats.plays) }}</span>
            </div>
          </div>
        </Card>
      </div>
      <div v-if="nextCursor" class="flex justify-center py-8">
        <Button :loading="loading" @click="loadMore">加载更多</Button>
      </div>
    </template>

    <div v-else class="py-16">
      <Empty>
        <template #description>
          <div class="flex flex-col items-center gap-8">
            <div class="text-12">{{ errorText || '暂无内容' }}</div>
            <Button size="small" icon="refresh" @click="reloadCurrent">重新加载</Button>
          </div>
        </template>
      </Empty>
    </div>
  </template>
</div>
`

/* ------------------------------------------------------------------ */
/* Plugin Entry                                                        */
/* ------------------------------------------------------------------ */

export default (Plugin) => {
  const host = createHgHost()
  let source = null

  const getPort = () => {
    const p = Number(Plugin.ServerPort)
    return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : DEFAULT_PORT
  }

  const getCodecOrder = () => {
    const pref = String(Plugin.PreferredCodec || 'auto').toLowerCase()
    if (pref === 'hevc') return ['hevc', 'h264']
    if (pref === 'h264') return ['h264', 'hevc']
    return ['h264', 'hevc']
  }

  const proxy = createMediaProxy(Plugin.id, getPort, () => sourceMeta().defaultHeaders || {})
  let modalApi = null
  let initialized = false

  const ensureInitialized = async () => {
    await proxy.start()
    await ensureHlsJs().catch((err) => console.warn('[huanguo] hls.min.js 下载失败：', err))
    await ensureSourceModule()
    if (initialized && source) return
    source ||= await sourceModule.default(host.hg)
    const saved = await host.hg.storage.get(SELECTED_ENDPOINT_KEY)
    const { ctx } = createCallContext(15000)
    const list = await source.endpoints.list({ refresh: false }, ctx)
    const chosen = (saved && list.find((e) => e.id === saved.id)) || list[0] || null
    if (!chosen) throw new Error('没有可用线路')
    host.setEndpoint(chosen)
    await host.hg.storage.set(SELECTED_ENDPOINT_KEY, chosen).catch(() => {})
    initialized = true
  }

  const formatCount = (n) => {
    if (!n) return '0'
    if (n >= 10000) return (n / 10000).toFixed(1) + '万'
    return String(n)
  }

  const createRootComponent = () => {
    const { ref, computed, onMounted } = Vue

    return Vue.defineComponent({
      template: ROOT_TEMPLATE,
      setup(_, { expose }) {
        const view = ref('list')
        const tab = ref('home')
        const keyword = ref('')
        const lastQuery = ref('')
        const loading = ref(false)
        const errorText = ref('')

        const endpoints = ref([])
        const endpointId = ref('')
        const endpointsLoading = ref(false)
        const categories = ref(source.catalog?.getCategories?.() || [])

        const sections = ref([])
        const listItems = ref([])
        const nextCursor = ref(null)

        const activeCard = ref(null)
        const detail = ref(null)
        const detailLoading = ref(false)
        const detailError = ref('')

        const streams = ref([])
        const selectedCodec = ref('')
        const currentEpisodeId = ref('')
        const playerUrl = ref('')
        const currentProxyM3u8 = ref('')
        const currentStreamUrl = ref('')
        const playLoading = ref(false)
        const playError = ref('')

        const endpointOptions = computed(() => endpoints.value.map((e) => ({ label: e.label || e.url, value: e.id })))
        const streamOptions = computed(() => streams.value.map((s) => ({ label: s.label || s.codec, value: s.codec })))
        const episodes = computed(() => detail.value?.playlists?.[0]?.episodes || [])
        const currentEpIdx = computed(() => episodes.value.findIndex((e) => e.id === currentEpisodeId.value))
        const hasPrevEpisode = computed(() => currentEpIdx.value > 0)
        const hasNextEpisode = computed(() => currentEpIdx.value >= 0 && currentEpIdx.value < episodes.value.length - 1)
        const hasItems = computed(() => (tab.value === 'home' ? sections.value.length > 0 : listItems.value.length > 0))

        const coverUrl = (refObj) => proxy.coverUrlFor(refObj)

        const loadEndpoints = async (refresh = false) => {
          endpointsLoading.value = true
          try {
            const { ctx } = createCallContext(15000)
            const list = await source.endpoints.list({ refresh }, ctx)
            endpoints.value = list
            const cur = host.getEndpoint()
            const matched = (cur && list.find((e) => e.id === cur.id)) || list[0]
            if (matched) {
              host.setEndpoint(matched)
              endpointId.value = matched.id
              await host.hg.storage.set(SELECTED_ENDPOINT_KEY, matched).catch(() => {})
            }
          } catch (err) {
            Plugins.message.error('线路获取失败：' + (err?.message || err))
          } finally {
            endpointsLoading.value = false
          }
        }

        const refreshEndpoints = async () => {
          await loadEndpoints(true)
          Plugins.message.success('线路已刷新')
        }

        const onEndpointChange = async (id) => {
          const picked = endpoints.value.find((e) => e.id === id)
          if (!picked) return
          host.setEndpoint(picked)
          await host.hg.storage.set(SELECTED_ENDPOINT_KEY, picked).catch(() => {})
          await reloadCurrent()
        }

        const fetchList = async (reset = true) => {
          loading.value = true
          errorText.value = ''
          try {
            const { ctx } = createCallContext(15000)
            const cursor = reset ? undefined : nextCursor.value
            if (tab.value === 'home') {
              const res = await source.home.getSections({}, ctx)
              sections.value = res.items || []
            } else if (tab.value === 'latest') {
              const res = await source.home.listSection({ sectionId: 'latest', cursor }, ctx)
              listItems.value = reset ? res.items : [...listItems.value, ...res.items]
              nextCursor.value = res.next
            } else if (tab.value.startsWith('cat:')) {
              const categoryId = tab.value.slice(4)
              const res = await source.catalog.list({ categoryId, sort: 'latest', cursor }, ctx)
              listItems.value = reset ? res.items : [...listItems.value, ...res.items]
              nextCursor.value = res.next
            } else if (tab.value === 'search') {
              const res = await source.search.search({ query: lastQuery.value, cursor }, ctx)
              listItems.value = reset ? res.items : [...listItems.value, ...res.items]
              nextCursor.value = res.next
            }
          } catch (err) {
            errorText.value = err?.message || String(err)
          } finally {
            loading.value = false
          }
        }

        const switchTab = (next) => {
          tab.value = next
          listItems.value = []
          nextCursor.value = null
          void fetchList(true)
        }

        const openMoreLatest = () => switchTab('latest')

        const doSearch = () => {
          const q = keyword.value.trim()
          if (!q) return Plugins.message.warn('请输入搜索关键词')
          lastQuery.value = q
          switchTab('search')
        }

        const loadMore = () => void fetchList(false)
        const reloadCurrent = () => (view.value === 'detail' && activeCard.value ? openDetail(activeCard.value) : fetchList(true))

        const selectStream = (codecName) => {
          const stream = streams.value.find((s) => s.codec === codecName) || streams.value[0]
          if (!stream) return
          selectedCodec.value = stream.codec
          currentStreamUrl.value = stream.url
          const urls = proxy.hlsUrlFor(stream.url)
          currentProxyM3u8.value = urls.m3u8Url
          playerUrl.value = urls.playerUrl
        }

        const onCodecChange = (codecName) => selectStream(codecName)

        const playEpisode = async (epId) => {
          if (!detail.value) return
          currentEpisodeId.value = epId
          playLoading.value = true
          playError.value = ''
          playerUrl.value = ''
          currentProxyM3u8.value = ''
          currentStreamUrl.value = ''
          try {
            await ensureHlsJs().catch(() => {})
            const { ctx } = createCallContext(20000)
            const info = await source.media.resolvePlayback({ mediaId: detail.value.id, episodeId: epId, codecs: getCodecOrder() }, ctx)
            streams.value = info.streams || []
            if (!streams.value.length) throw new Error('未返回可用流')
            selectStream(streams.value[0].codec)
          } catch (err) {
            playError.value = err?.message || String(err)
          } finally {
            playLoading.value = false
          }
        }

        const openDetail = async (card) => {
          activeCard.value = card
          view.value = 'detail'
          detail.value = null
          detailError.value = ''
          detailLoading.value = true
          playerUrl.value = ''
          streams.value = []
          currentEpisodeId.value = ''
          try {
            const { ctx } = createCallContext(15000)
            detail.value = await source.media.getDetail({ id: card.id }, ctx)
            const firstEp = detail.value.playlists?.[0]?.episodes?.[0]
            if (firstEp) void playEpisode(firstEp.id)
          } catch (err) {
            detailError.value = err?.message || String(err)
          } finally {
            detailLoading.value = false
          }
        }

        const backToList = () => {
          view.value = 'list'
          playerUrl.value = ''
        }

        const playPrev = () => {
          if (hasPrevEpisode.value) void playEpisode(episodes.value[currentEpIdx.value - 1].id)
        }

        const playNext = () => {
          if (hasNextEpisode.value) void playEpisode(episodes.value[currentEpIdx.value + 1].id)
        }

        const openExternal = async () => {
          const target = currentProxyM3u8.value || currentStreamUrl.value
          if (!target) return
          const playerCmd = String(Plugin.ExternalPlayer || '').trim()
          try {
            if (playerCmd) {
              await Plugins.ExecBackground(playerCmd, [target])
              Plugins.message.success('已调用外部播放器')
            } else {
              await Plugins.OpenURI(target)
            }
          } catch (err) {
            Plugins.message.error('调用外部播放器失败：' + (err?.message || err))
          }
        }

        const copyStreamUrl = async () => {
          const target = currentStreamUrl.value || currentProxyM3u8.value
          if (!target) return
          await Plugins.ClipboardSetText(target)
            .then(() => Plugins.message.success('已复制播放地址'))
            .catch(() => Plugins.message.error('复制失败'))
        }

        onMounted(async () => {
          await loadEndpoints(false)
          await fetchList(true)
        })

        expose({ reloadCurrent })

        return {
          view,
          tab,
          keyword,
          lastQuery,
          loading,
          errorText,
          endpointsLoading,
          endpointId,
          endpointOptions,
          categories,
          sections,
          listItems,
          nextCursor,
          activeCard,
          detail,
          detailLoading,
          detailError,
          streams,
          streamOptions,
          selectedCodec,
          episodes,
          currentEpisodeId,
          hasPrevEpisode,
          hasNextEpisode,
          hasItems,
          playerUrl,
          currentProxyM3u8,
          currentStreamUrl,
          playLoading,
          playError,
          coverUrl,
          formatCount,
          refreshEndpoints,
          onEndpointChange,
          switchTab,
          openMoreLatest,
          doSearch,
          loadMore,
          reloadCurrent,
          openDetail,
          backToList,
          playEpisode,
          onCodecChange,
          playPrev,
          playNext,
          openExternal,
          copyStreamUrl
        }
      }
    })
  }

  const openViewer = async () => {
    await ensureInitialized()
    if (modalApi) {
      modalApi.open()
      return
    }
    const Root = createRootComponent()
    const rootRef = Vue.ref(null)
    const { h } = Vue

    modalApi = Plugins.modal(
      {
        title: sourceMeta().name || Plugin.name,
        width: '90',
        height: '90',
        submit: false,
        maskClosable: false,
        cancelText: '关闭',
        afterDestroy: () => {
          modalApi = null
        }
      },
      {
        toolbar: () => [
          h(
            Vue.resolveComponent('Button'),
            {
              type: 'text',
              icon: 'folder',
              onClick: () => void Plugins.OpenDir(PATH).catch(() => {})
            },
            () => '数据目录'
          ),
          h(
            Vue.resolveComponent('Button'),
            {
              type: 'text',
              icon: 'refresh',
              onClick: () => rootRef.value?.reloadCurrent?.()
            },
            () => '刷新'
          )
        ],
        default: () => h(Root, { ref: rootRef })
      }
    )
    modalApi.open()
  }

  const onInstall = async () => {
    await Plugins.MakeDir(PATH).catch(() => {})
    await Plugins.Download(SOURCE_URL, SOURCE_FILE)
    await Plugins.Download(HLS_JS_URL, HLS_JS_FILE)
    await loadModule()
    return 0
  }

  const Update = async () => {
    await Plugins.MakeDir(PATH).catch(() => {})
    await Plugins.Download(SOURCE_URL, SOURCE_FILE)
    await Plugins.Download(HLS_JS_URL, HLS_JS_FILE)
    await loadModule()
    source = null
    initialized = false
    host.setEndpoint(null)
    try {
      modalApi?.destroy()
    } catch {
      /* ignore */
    }
    modalApi = null
    Plugins.message.success('更新成功')
    return 0
  }

  const onRun = async () => {
    await openViewer()
    return 0
  }

  const onConfigure = async () => {
    if (modalApi) await proxy.start()
    return 0
  }

  const onDispose = async () => {
    try {
      modalApi?.destroy()
    } catch {
      /* ignore */
    }
    modalApi = null
    await proxy.stop()
    return 0
  }

  const onUninstall = async () => {
    await onDispose()
    await Plugins.RemoveFile(PATH).catch(() => {})
    await Plugins.RemoveFile(COVERS_DIR).catch(() => {})
    return 0
  }

  return { onInstall, onRun, onConfigure, onDispose, onUninstall, Update }
}
