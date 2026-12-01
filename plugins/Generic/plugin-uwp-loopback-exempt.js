const MAPPINGS = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Mappings'
const CACHE_FILE = 'data/.cache/plugin-uwp-loopback-exempt.json'
const RUN_FILE = 'data/.cache/plugin-uwp-loopback-exempt-run.cmd'
const SID_RE = /S-1-15-2-[0-9-]+/
const PRESETS = [
  { moniker: 'microsoft.windowsstore_8wekyb3d8bbwe', label: 'Microsoft Store' },
  { moniker: 'microsoft.gamingapp_8wekyb3d8bbwe', label: 'Xbox' },
  { moniker: 'microsoft.xboxapp_8wekyb3d8bbwe', label: 'Xbox 旧版' },
  { moniker: 'microsoft.windows.photos_8wekyb3d8bbwe', label: 'Microsoft 照片' },
  { moniker: 'microsoft.windowscommunicationsapps_8wekyb3d8bbwe', label: '邮件和日历' },
  { moniker: 'microsoft.zunevideo_8wekyb3d8bbwe', label: '电影和电视' },
  { moniker: 'microsoft.windowsterminal_8wekyb3d8bbwe', label: 'Windows Terminal' },
  { moniker: 'microsoft.windowscalculator_8wekyb3d8bbwe', label: '计算器' },
  { moniker: 'microsoft.zunemusic_8wekyb3d8bbwe', label: 'Media Player' },
  { moniker: 'microsoft.todos_8wekyb3d8bbwe', label: 'Microsoft To Do' }
]

const isWindows = () => {
  if (Plugins.useEnvStore().env.os === 'windows') return true
  Plugins.message.error('仅支持 Windows')
  return false
}

const errorText = (e) => String((e && e.message) || e || '')

const isPermissionError = (e) =>
  /access is denied|拒绝访问|1223|RunAs|elevat|administrator|管理员|canceled by the user|被用户取消|用户已取消|operation was canceled/i.test(errorText(e))

const isUserCanceled = (e) => !isPermissionError(e) && /取消|cancel/i.test(errorText(e))

const handleError = (e) => {
  if (isUserCanceled(e)) return
  if (isPermissionError(e)) {
    Plugins.message.error('需要管理员权限才能修改回环限制，请在 UAC 提示中选择“是”。')
    return
  }
  throw e
}

const run = async (fn) => {
  if (!isWindows()) return
  try {
    await fn()
  } catch (e) {
    handleError(e)
  }
}

const isMsResource = (s) => !s || /ms-resource/i.test(s)

const parseRegMappings = (text) => {
  const items = []
  let sid = ''
  let displayName = ''
  let moniker = ''
  const flush = () => {
    if (!sid) return
    items.push({ sid, displayName, moniker })
    sid = ''
    displayName = ''
    moniker = ''
  }
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    const keyMatch = line.match(/\\(S-1-15-2-[0-9-]+)\s*$/i)
    if (keyMatch && /HKEY_|Mappings\\/i.test(line)) {
      flush()
      sid = keyMatch[1]
      continue
    }
    const val = line.match(/^(DisplayName|Moniker)\s+REG_SZ\s+(.*)$/i)
    if (!val) continue
    if (val[1].toLowerCase() === 'displayname') displayName = val[2].trim()
    else moniker = val[2].trim()
  }
  flush()
  return items
}

const parseExemptList = (text) => {
  const items = []
  let name = ''
  let sid = ''
  const flush = () => {
    if (!sid) return
    items.push({ sid, moniker: name })
    name = ''
    sid = ''
  }
  for (const raw of String(text || '').split(/\r?\n/)) {
    const nameMatch = raw.match(/Name:\s*(.+)/i)
    if (nameMatch) {
      name = nameMatch[1].trim()
      if (sid) flush()
      continue
    }
    const sidMatch = raw.match(SID_RE)
    if (sidMatch) {
      if (sid) flush()
      sid = sidMatch[0]
      if (name) flush()
    }
  }
  flush()
  return items
}

const parsePackages = (text) => {
  const packages = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.includes('\t')) continue
    const i = line.indexOf('\t')
    const moniker = line.slice(0, i).trim()
    const packageName = line.slice(i + 1).trim()
    if (moniker) packages.push({ moniker, packageName })
  }
  return packages
}

const upsert = (list, maps, partial) => {
  const sid = (partial.sid || '').trim()
  const moniker = (partial.moniker || '').trim()
  const existing = (sid && list[maps.sid.get(sid.toLowerCase())]) || (moniker && list[maps.moniker.get(moniker.toLowerCase())])
  const item = existing || { sid: '', moniker: '', displayName: '', packageName: '', presetLabel: '', orphan: false, preset: false }
  if (sid && !item.sid) item.sid = sid
  if (moniker && !item.moniker) item.moniker = moniker
  if (partial.displayName && !item.displayName) item.displayName = partial.displayName
  if (partial.packageName && !item.packageName) item.packageName = partial.packageName
  if (partial.presetLabel && !item.presetLabel) item.presetLabel = partial.presetLabel
  if (partial.preset) item.preset = true
  if (partial.orphan && !existing) item.orphan = true
  if (!existing) list.push(item)
  const index = list.indexOf(item)
  if (item.sid) maps.sid.set(item.sid.toLowerCase(), index)
  if (item.moniker) maps.moniker.set(item.moniker.toLowerCase(), index)
  return item
}

const labelOf = (item) => {
  if (!isMsResource(item.displayName)) return item.displayName.trim()
  return item.packageName || item.presetLabel || item.moniker || item.sid
}

const valueOf = (item) => item.sid || 'n:' + item.moniker

const exemptArg = (item) => {
  if (item.moniker && /^[A-Za-z0-9._-]+$/.test(item.moniker)) return '-n=' + item.moniker
  if (item.sid && SID_RE.test(item.sid)) return '-p=' + item.sid
}

const getAppList = async () => {
  const { destroy } = Plugins.message.info('正在获取应用列表...', 60_000)
  try {
    const [regOut, exemptOut, pkgOut] = await Promise.all([
      Plugins.Exec('Reg', ['Query', MAPPINGS, '/s'], { convert: true }).catch(() => ''),
      Plugins.Exec('CheckNetIsolation', ['LoopbackExempt', '-s'], { convert: true }).catch(() => ''),
      Plugins.Exec(
        'powershell',
        ['-NoProfile', '-Command', '$ProgressPreference="SilentlyContinue"; Get-AppxPackage | ForEach-Object { $_.PackageFamilyName + [char]9 + $_.Name }'],
        { convert: true }
      ).catch(() => '')
    ])

    const list = []
    const maps = { sid: new Map(), moniker: new Map() }
    for (const item of parseRegMappings(regOut)) upsert(list, maps, item)
    for (const item of parsePackages(pkgOut)) upsert(list, maps, item)
    const exempts = parseExemptList(exemptOut)
    for (const item of exempts) upsert(list, maps, { ...item, orphan: true })
    for (const item of PRESETS) upsert(list, maps, { moniker: item.moniker, presetLabel: item.label, preset: true })

    const itemsByValue = new Map()
    const options = list
      .filter((item) => item.sid || item.moniker)
      .map((item) => {
        const option = {
          label: labelOf(item) + (item.orphan ? '（已解除，未在列表中）' : ''),
          description: [item.moniker, item.sid].filter(Boolean).join('  '),
          value: valueOf(item)
        }
        itemsByValue.set(option.value, item)
        return option
      })
      .sort((a, b) => a.label.localeCompare(b.label))

    const initialValue = [...new Set(exempts.map((item) => valueOf(upsert(list, maps, item))).filter(Boolean))]
    return { options, initialValue, itemsByValue, exempts }
  } finally {
    destroy()
  }
}

const loadSaved = async () => {
  const text = await Plugins.ignoredError(Plugins.ReadFile, CACHE_FILE)
  if (!text) return []
  try {
    const data = JSON.parse(text)
    const items = Array.isArray(data) ? data : data.items
    return (items || []).filter((item) => item && (item.moniker || item.sid))
  } catch {
    return []
  }
}

const saveItems = async (items) => {
  const payload = {
    items: items.map((item) => ({ moniker: item.moniker || '', sid: item.sid || '' })).filter((item) => item.moniker || item.sid)
  }
  await Plugins.MakeDir('data/.cache')
  await Plugins.WriteFile(CACHE_FILE, JSON.stringify(payload))
}

const applyLoopbackExempt = async (toAdd, toRemove) => {
  const lines = ['@echo off']
  for (const item of toAdd) {
    const arg = exemptArg(item)
    if (arg) lines.push('CheckNetIsolation LoopbackExempt -a ' + arg)
  }
  for (const item of toRemove) {
    const arg = exemptArg(item)
    if (arg) lines.push('CheckNetIsolation LoopbackExempt -d ' + arg)
  }
  if (lines.length === 1) return
  await Plugins.MakeDir('data/.cache')
  await Plugins.WriteFile(RUN_FILE, lines.join('\r\n') + '\r\n')
  const path = (await Plugins.AbsolutePath(RUN_FILE)).replace(/\//g, '\\')
  try {
    const fn = Plugins.useEnvStore().env.isPrivileged ? Plugins.Exec : Plugins.RunWithPowerShell
    await fn('cmd', ['/c', path], { admin: true, hidden: true, wait: true })
  } finally {
    await Plugins.ignoredError(Plugins.RemoveFile, RUN_FILE)
  }
}

const verifyChanges = async (toAdd, toRemove) => {
  const out = await Plugins.Exec('CheckNetIsolation', ['LoopbackExempt', '-s'], { convert: true }).catch(() => '')
  const exempts = parseExemptList(out)
  const has = (item) =>
    exempts.some(
      (entry) => (item.sid && entry.sid === item.sid) || (item.moniker && entry.moniker && entry.moniker.toLowerCase() === item.moniker.toLowerCase())
    )
  return {
    missing: toAdd.filter((item) => !has(item)),
    lingering: toRemove.filter((item) => has(item))
  }
}

const editExemptions = async (filter) => {
  const { options, initialValue, itemsByValue } = await getAppList()
  const visible = filter ? options.filter((option) => filter(itemsByValue.get(option.value))) : options
  if (!visible.length) {
    Plugins.message.warn(filter ? '没有匹配的应用' : '未找到 UWP 应用')
    return
  }
  const visibleValues = new Set(visible.map((option) => option.value))
  const selected = await Plugins.picker.multi(
    '请选择要解除限制的UWP程序',
    visible,
    initialValue.filter((value) => visibleValues.has(value))
  )
  const selectedSet = new Set(selected)
  const toAdd = selected
    .filter((value) => !initialValue.includes(value))
    .map((value) => itemsByValue.get(value))
    .filter(Boolean)
  const toRemove = initialValue
    .filter((value) => visibleValues.has(value) && !selectedSet.has(value))
    .map((value) => itemsByValue.get(value))
    .filter(Boolean)

  if (toAdd.length || toRemove.length) {
    await applyLoopbackExempt(toAdd, toRemove)
    const { missing, lingering } = await verifyChanges(toAdd, toRemove)
    if (missing.length || lingering.length) {
      const parts = []
      if (missing.length) parts.push('未解除 ' + missing.length + ' 个')
      if (lingering.length) parts.push('未取消 ' + lingering.length + ' 个')
      Plugins.message.warn('部分修改可能未生效：' + parts.join('，') + '。请确认已在 UAC 提示中选择“是”。')
    } else {
      if (toAdd.length) Plugins.message.success('解除 【' + toAdd.length + '】 个UWP应用。')
      if (toRemove.length) Plugins.message.success('取消解除 【' + toRemove.length + '】 个UWP应用。')
    }
  }

  const kept = initialValue
    .filter((value) => !visibleValues.has(value))
    .map((value) => itemsByValue.get(value))
    .filter(Boolean)
  await saveItems(kept.concat(selected.map((value) => itemsByValue.get(value)).filter(Boolean)))
}

const onRun = () => run(() => editExemptions())

const Common = () => run(() => editExemptions((item) => item && item.preset))

const Search = () =>
  run(async () => {
    const keyword = (await Plugins.prompt('搜索 UWP 应用', '', { placeholder: '输入名称或包名' })).trim().toLowerCase()
    if (!keyword) return
    await editExemptions((item) => {
      if (!item) return false
      return [item.displayName, item.packageName, item.presetLabel, item.moniker, item.sid, labelOf(item)].some(
        (value) => value && String(value).toLowerCase().includes(keyword)
      )
    })
  })

const Reapply = () =>
  run(async () => {
    const saved = await loadSaved()
    if (!saved.length) {
      Plugins.message.warn('还没有已保存的名单，请先运行插件勾选应用。')
      return
    }
    await applyLoopbackExempt(saved, [])
    const { missing } = await verifyChanges(saved, [])
    if (missing.length) {
      Plugins.message.warn('已尝试重新应用，但有 【' + missing.length + '】 个未生效。请确认应用仍已安装，并在 UAC 提示中选择“是”。')
      return
    }
    Plugins.message.success('已重新应用 【' + saved.length + '】 个UWP应用。')
  })

const ExemptStore = () =>
  run(async () => {
    const { options, itemsByValue, initialValue } = await getAppList()
    const storeItems = options
      .map((option) => itemsByValue.get(option.value))
      .filter((item) => item && /windowsstore/i.test([item.moniker, item.packageName, item.displayName, item.presetLabel].join(' ')))
    const unique = []
    const seen = new Set()
    for (const item of storeItems) {
      const key = (item.moniker || item.sid).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(item)
    }
    if (!unique.length) unique.push({ moniker: 'microsoft.windowsstore_8wekyb3d8bbwe' })
    const pending = unique.filter((item) => !initialValue.includes(valueOf(item)))
    if (!pending.length) {
      Plugins.message.success('微软商店已在解除列表中。')
      return
    }
    await applyLoopbackExempt(pending, [])
    const { missing } = await verifyChanges(pending, [])
    if (missing.length) {
      Plugins.message.warn('微软商店可能未成功解除限制，请确认已在 UAC 提示中选择“是”。')
      return
    }
    const selected = initialValue
      .map((value) => itemsByValue.get(value))
      .filter(Boolean)
      .concat(pending)
    await saveItems(selected)
    Plugins.message.success('已解除微软商店的本地回环限制。')
  })
