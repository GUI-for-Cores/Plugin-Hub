const ARENA_API = 'https://datasets-server.huggingface.co/filter?dataset=lmarena-ai/leaderboard-dataset&split=latest&length=100'
const LIVEBENCH_URL = 'https://livebench.ai/'

// LMArena 官方数据集中的各个榜单
const ARENA_BOARDS = [
  { label: '文本 · 总榜', value: 'text/overall' },
  { label: '文本 · 编程', value: 'text/coding' },
  { label: '文本 · 数学', value: 'text/math' },
  { label: '文本 · 创意写作', value: 'text/creative_writing' },
  { label: '文本 · 指令遵循', value: 'text/instruction_following' },
  { label: '文本 · 困难提示', value: 'text/hard_prompts' },
  { label: '文本 · 多轮对话', value: 'text/multi_turn' },
  { label: '文本 · 中文', value: 'text/chinese' },
  { label: '视觉', value: 'vision/overall' },
  { label: '网页开发', value: 'webdev/overall' },
  { label: '搜索', value: 'search/overall' },
  { label: '智能体', value: 'agent/overall' },
  { label: '文档', value: 'document/overall' }
]

const LIVEBENCH_BOARDS = [
  { label: '总分', value: 'overall' },
  { label: '长程智能体', value: 'Long Agentic' },
  { label: '推理', value: 'Reasoning' },
  { label: '编程', value: 'Coding' },
  { label: '浏览器', value: 'Browser' },
  { label: '数据分析', value: 'Data Analysis' },
  { label: '研究', value: 'Research' },
  { label: '设计', value: 'Design' }
]

/** @type {EsmPlugin} */
export default (Plugin) => {
  const CACHE_PATH = 'data/.cache/' + Plugin.id + '.json'
  const cache = {}

  const request = async (url) => {
    let error
    // datasets-server 偶尔会长时间无响应，超时后重试
    for (let i = 0; i < 3; i++) {
      try {
        const { status, body } = await Plugins.HttpGet(url, {}, { Timeout: 20 })
        if (status !== 200) throw new Error('HTTP ' + status)
        return body
      } catch (e) {
        error = e
      }
    }
    throw new Error(typeof error === 'string' ? error : error?.message || '请求失败')
  }

  const fetchArena = async (board) => {
    const [config, category] = board.split('/')
    const rows = []
    for (let offset = 0; ; offset += 100) {
      const where = encodeURIComponent('"category"=' + "'" + category + "'")
      let body = await request(ARENA_API + '&config=' + config + '&offset=' + offset + '&where=' + where)
      if (typeof body === 'string') body = JSON.parse(body)
      rows.push(...body.rows.map((v) => v.row))
      if (offset + 100 >= body.num_rows_total) break
    }
    const isAgent = config === 'agent'
    return {
      date:
        rows
          .map((v) => v.leaderboard_publish_date)
          .sort()
          .pop() || '',
      rows: rows
        .sort((a, b) => a.rank - b.rank)
        .map((v, i) => ({
          id: config + '/' + category + '/' + i,
          rank: v.rank,
          model: v.model_name,
          org: v.organization,
          license: v.license === 'Proprietary' ? '闭源' : v.license,
          score: isAgent ? v.score * 100 : v.rating,
          lower: isAgent ? v.score_ci_lower * 100 : v.rating_lower,
          upper: isAgent ? v.score_ci_upper * 100 : v.rating_upper,
          votes: isAgent ? v.session_count : v.vote_count,
          cost: v.cost_per_task_p50
        }))
    }
  }

  const fetchLiveBench = async () => {
    const html = await request(LIVEBENCH_URL)
    const script = String(html).match(/static\/js\/main\.[0-9a-f]+\.js/)?.[0]
    if (!script) throw new Error('未找到 LiveBench 页面脚本')
    // 最新一期的日期写在前端脚本的版本列表里
    const scriptText = await request(LIVEBENCH_URL + script)
    const release = scriptText
      .match(/\[(?:"20\d{6}",?)+\]/g)
      ?.pop()
      ?.match(/20\d{6}/g)
      ?.pop()
    if (!release) throw new Error('未找到 LiveBench 最新版本')
    const base = LIVEBENCH_URL + 'data/' + release + '/'
    const [table, categoriesText, cost] = await Promise.all([request(base + 'table.csv'), request(base + 'categories.json'), request(base + 'cost.csv')])
    const parseCsv = (text) => {
      const [header, ...lines] = String(text).trim().split(/\r?\n/)
      const keys = header.split(',')
      return lines.map((line) => Object.fromEntries(line.split(',').map((v, i) => [keys[i], v])))
    }
    const categories = typeof categoriesText === 'string' ? JSON.parse(categoriesText) : categoriesText
    const weights = categories._overall_weights || {}
    delete categories._overall_weights
    const prices = Object.fromEntries(parseCsv(cost).map((v) => [v.model, v]))
    // 模型显示名与所属机构只存在于前端脚本中，取不到时退回原始名称
    const meta = {}
    for (const [, id, body] of scriptText.matchAll(/"([^"]+)":\{([^{}]*)\}/g)) {
      const name = body.match(/displayName:"([^"]*)"/)?.[1]
      if (name) meta[id] = { name, org: body.match(/organization:"([^"]*)"/)?.[1] || '' }
    }
    const rows = parseCsv(table).map((row) => {
      const item = { id: 'livebench/' + row.model, model: meta[row.model]?.name || row.model, org: meta[row.model]?.org || '', scores: {} }
      let sum = 0
      let weightSum = 0
      for (const [name, cols] of Object.entries(categories)) {
        const values = cols.map((c) => parseFloat(row[c])).filter((v) => !isNaN(v))
        if (!values.length) continue
        const score = values.reduce((a, b) => a + b, 0) / values.length
        item.scores[name] = score
        sum += score * (weights[name] ?? 1)
        weightSum += weights[name] ?? 1
      }
      item.scores.overall = weightSum ? sum / weightSum : NaN
      const price = prices[row.model]
      item.price = price?.input_price_per_million ? '$' + price.input_price_per_million + ' / $' + price.output_price_per_million : '-'
      return item
    })
    return { date: release.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'), rows }
  }

  const saveCache = async () => {
    await Plugins.WriteFile(CACHE_PATH, JSON.stringify(cache)).catch(() => {})
  }

  const onRun = async () => {
    if (!Object.keys(cache).length) {
      const content = await Plugins.ignoredError(Plugins.ReadFile, CACHE_PATH)
      try {
        Object.assign(cache, JSON.parse(content || '{}'))
      } catch {}
    }

    const component = {
      template: /* html */ `
      <div class="flex flex-col h-full gap-8">
        <div class="flex items-center gap-8 flex-wrap">
          <Radio v-model="source" :options="sourceOptions" @change="handleSourceChange" />
          <Select v-model="board" :options="boardOptions" @change="load()" />
          <Input v-model="keyword" placeholder="搜索模型或机构" clearable class="flex-1" />
          <Button icon="refresh" :loading="loading" @click="load(true)">刷新</Button>
        </div>
        <div class="flex-1 min-h-0 overflow-hidden">
          <div v-if="loading && !current" class="flex justify-center py-16"><Button loading type="text">正在加载排行榜…</Button></div>
          <Empty v-else-if="error && !current" :description="error" />
          <Empty v-else-if="rows.length === 0" description="没有匹配的模型" />
          <Table v-else :columns="columns" :dataSource="rows" class="h-full" />
        </div>
        <div class="flex items-center justify-between text-12 px-4">
          <span>共 {{ rows.length }} 个模型<span v-if="current"> · 数据日期 {{ current.date }}</span><span v-if="error && current"> · {{ error }}</span></span>
          <Button type="link" size="small" icon="link" @click="openSource">{{ source === 'arena' ? 'LMArena 官网' : 'LiveBench 官网' }}</Button>
        </div>
      </div>`,
      setup() {
        const { ref, computed, h, resolveComponent } = Vue

        const source = ref('arena')
        const board = ref('text/overall')
        const keyword = ref('')
        const loading = ref(false)
        const error = ref('')
        const version = ref(0)

        const sourceOptions = [
          { label: 'LMArena', value: 'arena' },
          { label: 'LiveBench', value: 'livebench' }
        ]
        const boardOptions = computed(() => (source.value === 'arena' ? ARENA_BOARDS : LIVEBENCH_BOARDS))
        const current = computed(() => {
          version.value
          return cache[source.value + ':' + board.value]
        })

        const rows = computed(() => {
          if (!current.value) return []
          let list = current.value.rows
          if (source.value === 'livebench') {
            // LiveBench 按当前选择的类别排序
            list = list
              .filter((v) => !isNaN(v.scores[board.value]))
              .sort((a, b) => b.scores[board.value] - a.scores[board.value])
              .map((v, i) => ({ ...v, rank: i + 1, score: v.scores[board.value] }))
          }
          const kw = keyword.value.trim().toLowerCase()
          return kw ? list.filter((v) => (v.model + ' ' + v.org).toLowerCase().includes(kw)) : list
        })

        const rankRender = ({ value }) => {
          const color = { 1: 'gold', 2: 'blue', 3: 'orange' }[value]
          return color ? h(resolveComponent('Tag'), { color, size: 'small' }, () => String(value)) : String(value)
        }
        const fixed = (v, n) => (typeof v === 'number' && !isNaN(v) ? v.toFixed(n) : '-')

        const columns = computed(() => {
          const cols = [
            { title: '排名', key: 'rank', align: 'center', customRender: rankRender },
            { title: '模型', key: 'model' },
            { title: '机构', key: 'org', align: 'center' }
          ]
          if (source.value === 'livebench') {
            cols.push({ title: '得分', key: 'score', align: 'center', customRender: ({ value }) => fixed(value, 2) })
            for (const { label, value } of LIVEBENCH_BOARDS.slice(1)) {
              if (value !== board.value) cols.push({ title: label, key: value, align: 'center', customRender: ({ record }) => fixed(record.scores[value], 1) })
            }
            cols.push({ title: '价格 $/M（输入/输出）', key: 'price', align: 'center' })
            return cols
          }
          const isAgent = board.value.startsWith('agent/')
          cols.push(
            {
              title: isAgent ? '得分' : '评分',
              key: 'score',
              align: 'center',
              customRender: ({ value }) => fixed(value, isAgent ? 2 : 1) + (isAgent ? '%' : '')
            },
            {
              title: '置信区间',
              key: 'lower',
              align: 'center',
              customRender: ({ record }) => fixed(record.lower, isAgent ? 2 : 1) + ' ~ ' + fixed(record.upper, isAgent ? 2 : 1) + (isAgent ? '%' : '')
            },
            {
              title: isAgent ? '会话数' : '票数',
              key: 'votes',
              align: 'center',
              customRender: ({ value }) => (value == null ? '-' : Number(value).toLocaleString())
            },
            { title: '许可证', key: 'license', align: 'center' }
          )
          if (isAgent)
            cols.push({ title: '单任务成本（P50）', key: 'cost', align: 'center', customRender: ({ value }) => (value == null ? '-' : '$' + value.toFixed(2)) })
          return cols
        })

        const load = async (force = false) => {
          const key = source.value + ':' + board.value
          // LiveBench 各分类共用同一份数据
          const cacheKey = source.value === 'livebench' ? 'livebench:overall' : key
          if (!force && cache[cacheKey]) {
            if (cacheKey !== key) cache[key] = cache[cacheKey]
            error.value = ''
            version.value++
            return
          }
          loading.value = true
          error.value = ''
          try {
            const data = source.value === 'arena' ? await fetchArena(board.value) : await fetchLiveBench()
            cache[cacheKey] = data
            if (cacheKey !== key) cache[key] = data
            version.value++
            saveCache()
          } catch (e) {
            error.value = '加载失败：' + (e.message || e)
            Plugins.message.error(error.value)
          } finally {
            loading.value = false
          }
        }

        const handleSourceChange = () => {
          board.value = source.value === 'arena' ? 'text/overall' : 'overall'
          load()
        }

        load()

        return {
          source,
          board,
          keyword,
          loading,
          error,
          sourceOptions,
          boardOptions,
          current,
          rows,
          columns,
          load,
          handleSourceChange,
          openSource: () => Plugins.BrowserOpenURL(source.value === 'arena' ? 'https://arena.ai/leaderboard' : LIVEBENCH_URL)
        }
      }
    }

    const modal = Plugins.modal(
      {
        title: Plugin.name,
        maskClosable: true,
        submit: false,
        cancelText: 'common.close',
        width: '90',
        height: '90'
      },
      {
        default: () => Vue.h(component)
      }
    )
    modal.open()
    return 0
  }

  return { onRun }
}
