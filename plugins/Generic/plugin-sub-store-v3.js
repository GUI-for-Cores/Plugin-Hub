/**
 * 本插件使用项目：https://github.com/sub-store-org/Sub-Store
 */

const PATH = 'data/third/sub-store-v3'
const USER_PROFILE = PATH + '/user.json'
const BACKEND_FILE = PATH + '/sub-store.min.js'
const FRONTEND_PATH = PATH + '/frontend'

/** @type {EsmPlugin} */
export default (Plugin) => {
  const ui_id = Plugin.id + '_UI'
  // 监听 0.0.0.0 / [::] / 省略主机时，面板改用本机回环地址打开
  const localAddress = Plugin.Address.replace(/^(?:0\.0\.0\.0)?(?=:)/, '127.0.0.1').replace(/^\[::\](?=:)/, '[::1]')
  const src = `http://${localAddress}/subs?api=http://${localAddress}`
  const appStore = Plugins.useAppStore()
  const subscribesStore = Plugins.useSubscribesStore()

  const openSubStoreUI = async () => {
    // 旧用户升级插件后首次打开面板时，自动补装本地前端
    if (!(await Plugins.FileExists(FRONTEND_PATH + '/index.html'))) await onInstall()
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
              onClick: openSubStoreUI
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
  const onInstall = async () => {
    await Plugins.Download('https://github.com/sub-store-org/Sub-Store/releases/latest/download/sub-store.min.js', BACKEND_FILE)
    const tmpZip = 'data/.cache/sub-store-v3-frontend.zip'
    const tmpDir = 'data/.cache/sub-store-v3-frontend'
    await Plugins.Download('https://github.com/sub-store-org/Sub-Store-Front-End/releases/latest/download/dist.zip', tmpZip)
    await Plugins.RemoveFile(tmpDir)
    await Plugins.UnzipZIPFile(tmpZip, tmpDir)
    await Plugins.RemoveFile(FRONTEND_PATH)
    await Plugins.MoveFile(tmpDir + '/dist', FRONTEND_PATH)
    await Plugins.RemoveFile(tmpDir)
    await Plugins.RemoveFile(tmpZip)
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

  /**
   * 插件菜单项 - 更新程序
   */
  const Update = async () => {
    const isRunning = await isSubStoreRunning()
    isRunning && (await stopSubStoreService())
    await onInstall()
    isRunning && (await startSubStoreService())
    Plugins.message.success('更新成功')
    return isRunning ? 1 : 2
  }

  /**
   * 启动Sub-Store服务
   */
  const startSubStoreService = async () => {
    const SUBSTORE_BANNER_REGEXP = /console\.log\(`\s*(?:┅|\\u2505){10,}\s+Sub-Store\s+--\s+v\$\{[^}]+\}\s+(?:┅|\\u2505){10,}\s*`\);?/g
    const SUBSTORE_SOURCE_CODE = (await Plugins.ReadFile(BACKEND_FILE)).replace(SUBSTORE_BANNER_REGEXP, '')
    const runSubStore = new AsyncFunction(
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
      if (req.method === 'OPTIONS') {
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
      if (/^\/(?:api|download)(?:[/?]|$)/.test(req.url)) {
        try {
          const reqBody = Plugins.base64Decode(req.body)
          // 本地前端与后端同源，放行所有来源，局域网访问也可正常调用接口
          const response = await runSubStore(
            {
              ...req,
              url: `http://127.0.0.1${req.url}`,
              body: reqBody
            },
            { cors: '*' }
          )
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
      // 本地前端静态资源
      if (req.method === 'GET' || req.method === 'HEAD') {
        const urlPath = req.url.split('?')[0]
        if (!/\.\.|%|\\/.test(urlPath)) {
          let file = urlPath.slice(1)
          if (!file.split('/').pop().includes('.')) file = 'index.html'
          const mimeTypes = {
            html: 'text/html; charset=utf-8',
            js: 'application/javascript; charset=utf-8',
            css: 'text/css; charset=utf-8',
            json: 'application/json; charset=utf-8',
            webmanifest: 'application/manifest+json',
            svg: 'image/svg+xml',
            png: 'image/png',
            ico: 'image/x-icon',
            woff: 'font/woff',
            woff2: 'font/woff2',
            ttf: 'font/ttf'
          }
          const headers = { 'Content-Type': mimeTypes[file.split('.').pop()] || 'application/octet-stream' }
          if (file === 'registerSW.js') return res.end(200, headers, '')
          let body = await Plugins.ignoredError(Plugins.ReadFile, FRONTEND_PATH + '/' + file, { Mode: 'Binary' })
          const acceptEncoding = Object.entries(req.headers || {}).find(([key]) => key.toLowerCase() === 'accept-encoding')?.[1] || ''
          if (body === undefined && /\bgzip\b/.test(acceptEncoding)) {
            body = await Plugins.ignoredError(Plugins.ReadFile, FRONTEND_PATH + '/' + file + '.gz', { Mode: 'Binary' })
            if (body !== undefined) headers['Content-Encoding'] = 'gzip'
          }
          if (body !== undefined) return res.end(200, headers, req.method === 'HEAD' ? '' : body, { mode: 'Binary' })
          return res.end(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found')
        }
      }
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

  return { onInstall, onUninstall, onRun, onReady, Start, Stop, Update, onDispose }
}
