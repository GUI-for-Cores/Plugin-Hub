/**
 * 本插件使用项目：https://github.com/sub-store-org/Sub-Store
 */

const PATH = 'data/third/sub-store-v3'
const USER_PROFILE = PATH + '/user.json'
const BACKEND_FILE = PATH + '/sub-store.min.js'
const BASE_FRONTEND_VERSION = '2.34.6'
const FRONTEND_VERSION_FILE = PATH + '/frontend-active-version.txt'
const VERSION_RE = /^\d+\.\d+\.\d+$/
const BACKEND_OPTION_COPY = {
  title: '后端监听地址',
  description: '控制后端在哪个地址和端口接收请求。默认 127.0.0.1:3002，仅本机可访问；改成局域网监听也会开放管理接口，不只是订阅下载。'
}
/** @type {EsmPlugin} */
export default (Plugin) => {
  const ui_id = Plugin.id + '_UI'
  const getLocalOrigin = () => {
    const address = String(Plugin.Address ?? '').trim()
    const match = /^(\[[0-9a-f:.]+\]|[a-z0-9_.-]*):(\d+)$/i.exec(address)
    const port = Number(match?.[2])
    if (!match || port < 1 || port > 65535) throw new Error('后端监听地址无效，请填写主机和端口，例如 127.0.0.1:3002')
    const host = match[1] === '[::]' ? '[::1]' : !match[1] || match[1] === '0.0.0.0' ? '127.0.0.1' : match[1]
    return new URL(`http://${host}:${port}`).origin
  }
  const getFrontendTarget = () => {
    const origin = getLocalOrigin()
    const target = new URL('/subs', origin)
    target.searchParams.set('api', origin)
    return target
  }

  // Minor updates retain the installed schema, so refresh the listener label and description.
  const syncPluginConfiguration = async () => {
    const store = Plugins.usePluginsStore?.()
    const entry = store?.getPluginById?.(Plugin.id)
    if (!entry || !Array.isArray(entry.configuration)) return
    const configuration = entry.configuration.map((item) => {
      if (item.key !== 'Address') return item
      if (item.title === BACKEND_OPTION_COPY.title && item.description === BACKEND_OPTION_COPY.description) return item
      return { ...item, ...BACKEND_OPTION_COPY }
    })
    if (configuration.some((item, i) => item !== entry.configuration[i])) {
      await store.updatePluginState(Plugin.id, { ...entry, configuration })
    }
  }
  let frontendVersion = BASE_FRONTEND_VERSION
  let updateInProgress = false
  let pendingFrontend = null
  const frontendPath = (version) => PATH + '/frontend-local-' + version
  const loadFrontendVersion = async () => {
    const version = (await Plugins.ignoredError(Plugins.ReadFile, FRONTEND_VERSION_FILE))?.trim()
    if (VERSION_RE.test(version || '') && (await Plugins.ignoredError(Plugins.ReadFile, frontendPath(version) + '/index.html'))) {
      frontendVersion = version
      return true
    }
    frontendVersion = BASE_FRONTEND_VERSION
    return Boolean(await Plugins.ignoredError(Plugins.ReadFile, frontendPath(frontendVersion) + '/index.html'))
  }
  const frontTypes = {
    html: 'text/html; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8',
    json: 'application/json; charset=utf-8',
    webmanifest: 'application/manifest+json; charset=utf-8',
    svg: 'image/svg+xml',
    png: 'image/png',
    ico: 'image/x-icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf'
  }
  const serveLocalUI = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false
    const path = req.url.split('?')[0]
    if (!/^\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/|$))*$/.test(path)) return false
    const leaf = path.split('/').pop()
    const file = leaf.includes('.') ? path.slice(1) : 'index.html'
    const mime = frontTypes[file.split('.').pop()]
    if (typeof mime !== 'string') return false
    const headers = { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    if (file === 'registerSW.js') {
      res.end(200, headers, '')
      return true
    }
    const full = frontendPath(frontendVersion) + '/' + file
    let body = await Plugins.ignoredError(Plugins.ReadFile, full, { Mode: 'Binary' })
    if (!body && /\bgzip\b/i.test(req.headers?.['Accept-Encoding'] || '')) {
      body = await Plugins.ignoredError(Plugins.ReadFile, full + '.gz', { Mode: 'Binary' })
      if (body) {
        headers['Content-Encoding'] = 'gzip'
        headers['Vary'] = 'Accept-Encoding'
      }
    }
    if (!body) {
      res.end(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found')
      return true
    }
    res.end(200, headers, req.method === 'HEAD' ? '' : body, { mode: 'Binary' })
    return true
  }
  const appStore = Plugins.useAppStore()
  const subscribesStore = Plugins.useSubscribesStore()

  const openSubStoreUI = async () => {
    const target = getFrontendTarget()
    const src = target.href
    if (!(await loadFrontendVersion())) {
      await (pendingFrontend ??= updateLocalFrontend().finally(() => {
        pendingFrontend = null
      }))
    }
    const modal = Plugins.modal(
      {
        title: 'Sub-Store',
        width: '90',
        height: '90',
        footer: false,
        maskClosable: true
      },
      {
        toolbar: () => [
          Vue.h(
            Vue.resolveComponent('Button'),
            {
              type: 'text',
              onClick: () => {
                Plugins.BrowserOpenURL(src)
              }
            },
            () => '浏览器中打开'
          ),
          Vue.h(Vue.resolveComponent('Button'), {
            type: 'text',
            icon: 'close',
            onClick: () => modal.destroy()
          })
        ],
        default: () =>
          Vue.h('iframe', {
            src: src,
            allow: 'clipboard-read; clipboard-write',
            class: 'w-full h-full border-0',
            style: {
              height: 'calc(100% - 6px)'
            }
          })
      }
    )
    modal.open()
  }

  const add_ui = () => {
    appStore.removeCustomActions('core_state', [ui_id])
    appStore.addCustomActions('core_state', {
      id: ui_id,
      component: 'div',
      componentSlots: {
        default: ({ h }) => {
          return h(
            'Button',
            {
              type: 'link',
              size: 'small',
              onClick: () => openSubStoreUI().catch((error) => Plugins.message.error(error?.message || String(error)))
            },
            () => [
              h('img', {
                src: 'https://raw.githubusercontent.com/sub-store-org/Sub-Store-Front-End/refs/heads/master/public/favicon.ico',
                width: '16px',
                height: '16px',
                style: {
                  borderRadius: '4px',
                  marginRight: '4px'
                }
              }),
              'Sub-Store'
            ]
          )
        }
      }
    })
  }
  const del_ui = () => {
    appStore.removeCustomActions('core_state', [ui_id])
  }

  const getSubUrl = (name) => {
    return `http://${Plugin.Address}/download/${name}?target=` + (Plugins.APP_TITLE.includes('SingBox') ? 'sing-box' : 'ClashMeta')
  }

  /**
   * 插件钩子 - 点击安装按钮时
   */
  // The generic GUI HTTP bridge logs request headers. Keep the token out of it.
  const getRelease = async (frontend = false) => {
    const component = frontend ? '前端' : '后端'
    const repository = frontend ? 'Sub-Store-Front-End' : 'Sub-Store'
    const url = `https://api.github.com/repos/sub-store-org/${repository}/releases/latest`
    const authorization = Plugins.getGitHubApiAuthorization?.()
    let response
    try {
      response = authorization
        ? await globalThis.fetch(url, {
            headers: { Accept: 'application/vnd.github+json', Authorization: authorization },
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store',
            signal: AbortSignal.timeout(15000)
          })
        : await Plugins.HttpGet(url)
    } catch {
      throw new Error(`无法连接 GitHub 查询${component}版本${authorization ? '（已配置令牌）' : ''}`)
    }
    if (response.status === 401) throw new Error('GitHub 令牌无效或已过期')
    if (
      response.status === 429 ||
      (response.status === 403 && (response.headers?.get?.('x-ratelimit-remaining') ?? response.headers?.['x-ratelimit-remaining']) === '0')
    ) {
      throw new Error('GitHub API 请求达到上限，请稍后再试')
    }
    if (response.status !== 200) throw new Error(`GitHub ${component}版本查询失败（HTTP ${response.status}）`)
    try {
      return authorization ? await response.json() : typeof response.body === 'string' ? JSON.parse(response.body) : response.body
    } catch {
      throw new Error(`GitHub 未返回有效的${component}版本信息`)
    }
  }

  const installBackend = async (wasRunning = false) => {
    const release = await getRelease()
    const version = release?.tag_name
    if (typeof version !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(version)) throw new Error('无法确认后端版本')
    const url = `https://github.com/sub-store-org/Sub-Store/releases/download/${version}/sub-store.min.js`
    const asset = release.assets?.find((item) => item.name === 'sub-store.min.js' && item.browser_download_url === url)
    if (!/^sha256:[a-f0-9]{64}$/i.test(asset?.digest || '')) throw new Error('官方后端文件未提供 SHA-256')

    const stage = 'data/.cache/sub-store-v3-backend-' + Date.now()
    const next = stage + '/next.js'
    const backup = stage + '/previous.js'
    let stopped = false
    let replaced = false
    let preserveBackup = false
    try {
      await Plugins.MakeDir(stage)
      await Plugins.Download(url, next, {}, undefined, { Sha256: asset.digest.slice(7) })
      const candidate = await Plugins.ReadFile(next)
      if (!candidate.trim()) throw new Error('后端文件为空')
      createBackendRunner(candidate)
      await Plugins.MakeDir(PATH)

      if (wasRunning) {
        await Plugins.WriteFile(backup, await Plugins.ReadFile(BACKEND_FILE))
        await stopSubStoreService()
        stopped = true
      }
      await Plugins.MoveFile(next, BACKEND_FILE)
      replaced = true
      if (wasRunning) await startSubStoreService()
    } catch (error) {
      if (stopped) {
        try {
          if (await isSubStoreRunning()) await stopSubStoreService()
          if (replaced) await Plugins.MoveFile(backup, BACKEND_FILE)
          await startSubStoreService()
        } catch (rollbackError) {
          preserveBackup = true
          throw new Error(`后端更新失败，旧服务未能恢复（${rollbackError?.message || rollbackError}）。`)
        }
      }
      throw error
    } finally {
      if (!preserveBackup) await Plugins.ignoredError(Plugins.RemoveFile, stage)
    }
  }

  const onInstall = async () => {
    getLocalOrigin()
    await installBackend()
    if (!(await loadFrontendVersion())) {
      await (pendingFrontend ??= updateLocalFrontend().finally(() => {
        pendingFrontend = null
      }))
    }
    return 0
  }

  /**
   * 插件钩子 - 点击卸载按钮时
   */
  const onUninstall = async () => {
    if (await isSubStoreRunning()) {
      throw '请先停止Sub-Store服务！'
    }
    await Plugins.confirm('确定要删除Sub-Store吗？', '配置文件将不会保留！')
    await Plugins.RemoveFile(PATH)
    return 0
  }

  /**
   * 插件钩子 - 点击运行按钮时
   */
  const onRun = async () => {
    await Plugins.ignoredError(syncPluginConfiguration)
    if (!(await isSubStoreRunning())) {
      await startSubStoreService()
    }
    await openSubStoreUI()
    return 1
  }

  /**
   * 插件钩子 - APP就绪时
   */
  const onReady = async () => {
    await Plugins.ignoredError(syncPluginConfiguration)
    if (Plugin.AutoStart && !(await isSubStoreRunning())) {
      await startSubStoreService()
      return 1
    }
    if (await isSubStoreRunning()) {
      // 重启服务，恢复web服务的处理程序
      await stopSubStoreService()
      await startSubStoreService()
      return 1
    }
    return 2
  }

  /**
   * 插件菜单项 - 启动服务
   */
  const Start = async () => {
    await Plugins.ignoredError(syncPluginConfiguration)
    if (await isSubStoreRunning()) {
      throw '当前服务已经在运行了'
    }
    await startSubStoreService()
    Plugins.message.success('✨Sub-Store 启动成功!')
    return 1
  }

  /**
   * 插件菜单项 - 停止服务
   */
  const Stop = async () => {
    if (!(await isSubStoreRunning())) {
      throw '当前服务并未在运行'
    }
    await stopSubStoreService()
    Plugins.message.success('停止Sub-Store成功')
    return 2
  }

  const compareVersions = (left, right) => {
    const parts = right.split('.').map(Number)
    return left.split('.').reduce((order, value, i) => order || Number(value) - parts[i], 0)
  }

  const cleanOldFrontends = async (previousVersion) => {
    for (const { name, isDir } of await Plugins.ReadDir(PATH)) {
      if (!isDir || !name.startsWith('frontend-local-')) continue
      const version = name.slice('frontend-local-'.length)
      if (!VERSION_RE.test(version) || compareVersions(version, previousVersion) >= 0) continue
      await Plugins.ignoredError(Plugins.RemoveFile, frontendPath(version))
    }
  }

  // Keep the previous UI intact until the official archive and entry files are validated.
  const updateLocalFrontend = async () => {
    const hasFrontend = await loadFrontendVersion()
    const release = await getRelease(true)
    const version = release?.tag_name
    if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new Error('无法确认前端版本')
    const previousVersion = frontendVersion
    if (hasFrontend && compareVersions(version, previousVersion) <= 0) return `前端 ${previousVersion} 已是最新版`
    const url = `https://github.com/sub-store-org/Sub-Store-Front-End/releases/download/${version}/dist.zip`
    const asset = release.assets?.find((item) => item.name === 'dist.zip' && item.browser_download_url === url)
    if (!/^sha256:[a-f0-9]{64}$/i.test(asset?.digest || '')) throw new Error('官方前端包未提供 SHA-256')
    const stage = 'data/.cache/sub-store-v3-frontend-' + Date.now()
    let installed = false
    try {
      await Plugins.MakeDir(stage)
      await Plugins.Download(url, stage + '/dist.zip', {}, undefined, { Sha256: asset.digest.slice(7) })
      await Plugins.UnzipZIPFile(stage + '/dist.zip', stage)
      const index = await Plugins.ReadFile(stage + '/dist/index.html')
      if (typeof index !== 'string' || !index.includes('/index.js')) throw new Error('前端入口格式不匹配')
      const entry =
        (await Plugins.ignoredError(Plugins.ReadFile, stage + '/dist/index.js', { Mode: 'Binary' })) ||
        (await Plugins.ignoredError(Plugins.ReadFile, stage + '/dist/index.js.gz', { Mode: 'Binary' }))
      if (!entry) throw new Error('前端主程序缺失')
      await Plugins.MoveFile(stage + '/dist', frontendPath(version))
      installed = true
      await Plugins.WriteFile(stage + '/active-version.txt', version)
      await Plugins.MoveFile(stage + '/active-version.txt', FRONTEND_VERSION_FILE)
      frontendVersion = version
      if (hasFrontend) await Plugins.ignoredError(cleanOldFrontends, previousVersion)
      return `前端已更新到 ${version}`
    } catch (error) {
      if (installed) await Plugins.ignoredError(Plugins.RemoveFile, frontendPath(version))
      throw error
    } finally {
      await Plugins.ignoredError(Plugins.RemoveFile, stage)
    }
  }

  /**
   * 插件菜单项 - 更新程序
   */
  const Update = async () => {
    if (updateInProgress) throw new Error('正在更新，请稍候')
    updateInProgress = true
    try {
      const wasRunning = await isSubStoreRunning()
      await installBackend(wasRunning)
      try {
        if (pendingFrontend) await pendingFrontend
        const frontendResult = await (pendingFrontend ??= updateLocalFrontend().finally(() => {
          pendingFrontend = null
        }))
        Plugins.message.success('后端更新成功；' + frontendResult)
      } catch (error) {
        Plugins.message.error('后端已更新；前端更新失败，已保留当前前端：' + (error?.message || String(error)))
      }
      return wasRunning ? 1 : 2
    } finally {
      updateInProgress = false
    }
  }

  /**
   * 启动Sub-Store服务
   */
  const createBackendRunner = (source) => {
    const SUBSTORE_BANNER_REGEXP = /console\.log\(`\s*(?:┅|\\u2505){10,}\s+Sub-Store\s+--\s+v\$\{[^}]+\}\s+(?:┅|\\u2505){10,}\s*`\);?/g
    const SUBSTORE_SOURCE_CODE = source.replace(SUBSTORE_BANNER_REGEXP, '')
    return new AsyncFunction(
      '$request',
      '$argument',
      /* javascript */ `
        /* Code snippet injected by GUI.for.Cores . start */
        var $Plugins = Plugins;
        var $Plugin = ${JSON.stringify(Plugin)};
        var $done;
        var $donePromise = new Promise((resolve) => ($done = resolve));
        /* Code snippet injected by GUI.for.Cores . end */

        ${SUBSTORE_SOURCE_CODE}

        /* Code snippet injected by GUI.for.Cores . start */
        return await $donePromise;
        /* Code snippet injected by GUI.for.Cores . end */
      `
    )
  }

  const startSubStoreService = async () => {
    const localOrigin = getLocalOrigin()
    await loadFrontendVersion()
    const runSubStore = createBackendRunner(await Plugins.ReadFile(BACKEND_FILE))

    /**
     * 提供此方法供Sub-Store进行类似localStorage.setItem/getItem/removeItem的操作
     * 此方法必须是同步的; 同时加入防抖进行性能优化:)
     */
    Plugins.SubStoreCache = {
      data: JSON.parse((await Plugins.ignoredError(Plugins.ReadFile, USER_PROFILE)) || '{}'),
      sync: Plugins.debounce(() => {
        // @ts-ignore
        Plugins.WriteFile(USER_PROFILE, JSON.stringify(Plugins.SubStoreCache.data, null, 2))
      }, 1000),
      get(key) {
        return this.data[key]
      },
      set(key, value) {
        this.data[key] = value
        this.sync()
      },
      remove(key) {
        delete this.data[key]
        this.sync()
      }
    }

    await Plugins.StartServer(Plugin.Address, Plugin.id, async (req, res) => {
      const isBackendRoute = /^\/(?:api|download)(?:[/?]|$)/.test(req.url)
      if (req.method === 'OPTIONS' && !isBackendRoute) {
        return res.end(
          204,
          {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, PATCH, PUT, DELETE',
            'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept'
          },
          ''
        )
      }
      if (isBackendRoute) {
        try {
          const reqBody = Plugins.base64Decode(req.body)
          const origin = Object.entries(req.headers ?? {}).find(([name]) => name.toLowerCase() === 'origin')?.[1]
          // Permit the bundled local UI on its exact origin; keep upstream defaults for every other origin.
          const corsArgument = localOrigin && origin === localOrigin ? { cors: localOrigin } : undefined
          const response = await runSubStore({ ...req, url: `http://127.0.0.1${req.url}`, body: reqBody }, corsArgument)
          // 订阅联动处理开始
          setTimeout(async () => {
            if (!req.url.startsWith('/api/sub')) return
            const { status } = JSON.parse(response.body)
            if (status !== 'success') return

            // 添加订阅
            if (req.url === '/api/subs' && req.method === 'POST') {
              const reqBodyJson = JSON.parse(reqBody)
              const sub = subscribesStore.getSubscribeById(reqBodyJson.name)
              if (!sub) {
                const name = reqBodyJson.displayName || reqBodyJson.name
                if (await Plugins.confirm('提示', `是否同步此订阅到${Plugins.APP_TITLE}？`).catch(() => false)) {
                  const newSub = subscribesStore.getSubscribeTemplate(name, { url: getSubUrl(reqBodyJson.name) })
                  newSub.id = reqBodyJson.name
                  await subscribesStore.addSubscribe(newSub)
                  Plugins.message.success('同步成功')
                }
              }
            }
            // 更新订阅
            else if (req.url.startsWith('/api/sub/') && req.method === 'PATCH') {
              const reqBodyJson = JSON.parse(reqBody)
              const subId = new URL(req.url, 'https://example.com').pathname.split('/').pop()
              const sub = subscribesStore.getSubscribeById(subId)
              if (sub) {
                sub.name = reqBodyJson.displayName
                sub.url = getSubUrl(reqBodyJson.name)
                await subscribesStore.editSubscribe(sub.id, sub)
                Plugins.message.success('同步成功')
              }
            }
            // 删除订阅
            else if (req.url.startsWith('/api/sub/') && req.method === 'DELETE') {
              const subId = new URL(req.url, 'https://example.com').pathname.split('/').pop()
              const sub = subscribesStore.getSubscribeById(subId)
              if (sub) {
                if (await Plugins.confirm('提示', `是否在${Plugins.APP_TITLE}中同步删除此订阅？`).catch(() => false)) {
                  await subscribesStore.deleteSubscribe(subId)
                  Plugins.message.success('删除成功')
                }
              }
            }
          }, 0)
          // 订阅联动处理结束

          return res.end(response.status, response.headers, response.body)
        } catch (error) {
          return res.end(500, { 'Content-Type': 'text/plain; charset=utf-8' }, error.message || String(error))
        }
      }
      if (await serveLocalUI(req, res)) return
      res.end(200, { 'Content-Type': 'text/html; charset=utf-8' }, 'The Sub-Store Backend is running... Have a nice day :)')
    })
    add_ui()
  }

  /**
   * 停止Sub-Store服务
   */
  const stopSubStoreService = async () => {
    await Plugins.StopServer(Plugin.id)
    del_ui()
  }

  /**
   * 检测Sub-Store是否在运行
   */
  const isSubStoreRunning = async () => {
    return (await Plugins.ListServer()).includes(Plugin.id)
  }

  const onDispose = async () => {
    await Plugins.StopServer(Plugin.id).catch(() => {})
    del_ui()
  }

  const onConfigure = () => Plugins.ignoredError(syncPluginConfiguration)

  return { onInstall, onUninstall, onRun, onReady, onConfigure, Start, Stop, Update, onDispose }
}
