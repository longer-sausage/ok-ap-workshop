<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, Bell, Bookmark, Check, Copy, Download, ExternalLink, Flag, Heart, Link2, Pencil, ShieldCheck, Star, TriangleAlert } from 'lucide-vue-next'
import { api, ask, copy, download, loginLink, post, showError, toast, user, setViewer, authReady, refreshUser } from './api'
import { aiLabels, code, date, errorMessage, externalImage, kindLabel, number, reviewPending, size, statusLabel, type AiReview, type Version, type Work } from './types'
import Cover from './Cover.vue'
import Comments from './Comments.vue'
const Source = defineAsyncComponent(() => import('./Source.vue'))

const route = useRoute()
const router = useRouter()
const review = route.name === 'review'
const id = Number(route.params.id)
const path = '/works/' + id
const work = ref<Work>()
const versions = ref<Version[]>([])
const publicKey = ref('')
const error = ref('')
const busy = ref(false)
const verified = ref('')
const examined = ref(false)
const current = computed(() => {
  const version = Number(review ? route.params.version : route.query.v || work.value?.version_id)
  return versions.value.find(item => item.id === version)
})
const owner = computed(() => user.value?.id === work.value?.author_id)
const shared = computed(() => location.origin + '/w/' + id)
const publicWork = computed(() => work.value && !['disabled','withdrawn'].includes(work.value.status) && versions.value.some(v => v.status === 'published'))
const canDownload = computed(() => publicWork.value && current.value?.status === 'published')
const published = computed(() => publicWork.value && versions.value.find(v => v.status === 'published'))
const manifest = computed(() => current.value?.manifest)
const tabs = { overview: '作品介绍', source: '查看源码', versions: '历史版本', comments: '讨论' }
const tab = computed(() => review ? 'source' : Object.hasOwn(tabs, String(route.query.tab)) ? String(route.query.tab) : 'overview')
const ratings = ref(0)
const login = computed(() => loginLink(route.fullPath))
watch(current, () => { examined.value = false; verified.value = '' })
const ai = ref<AiReview>()
const aiError = ref('')
watch(current, async (version, _, cleanup) => {
  ai.value = undefined
  aiError.value = ''
  if (!version) return
  let active = true
  let timer: ReturnType<typeof setTimeout>
  cleanup(() => { active = false; clearTimeout(timer) })
  if (!review) {
    if (!owner.value || version.status !== 'pending' || work.value?.status === 'disabled') return
    async function refreshSubmission() {
      if (!document.hidden) {
        try {
          const { items } = await api<{ items: Version[] }>(path + '/versions')
          if (active && items.find(v => v.id === version!.id)?.status !== 'pending') return load()
        } catch { /* Keep the current version visible during a transient outage. */ }
      }
      if (active) timer = setTimeout(refreshSubmission, 15000)
    }
    timer = setTimeout(refreshSubmission, 15000)
    return
  }
  async function refresh() {
    try {
      const result = await api<AiReview>('/admin/ai-reviews/' + version!.id)
      if (!active) return
      aiError.value = ''
      ai.value = result
      const state = result.report?.state
      if (reviewPending(state)) {
        if ((state === 'paused_work') !== (work.value?.status === 'disabled')) await load()
        if (active) timer = setTimeout(refresh, 10000)
      } else if (state && ['passed','high','uncertain','cancelled'].includes(state) && version!.status === 'pending') await load()
    } catch (e) {
      if (!active) return
      aiError.value = errorMessage(e)
      timer = setTimeout(refresh, 10000)
    }
  }
  await refresh()
})
async function queueReview() {
  const version = current.value
  if (!version || await ask({ title: '提交自动审核', note: '工坊会按当前规则重新检查原包。通过静态检查后，全部 Python 源码会交给配置的模型。审核通过后会自动签名并公开发布。作品未通过检查时会直接退回并告知作者原因，审核服务异常时保留待审。', action: '提交自动审核' }) === null) return
  await action(async () => {
    await post('/admin/ai-reviews/' + version.id, { sha256: version.sha256 })
    await load()
  })
}
function chooseVersion(version: Version, next = 'overview') {
  router.push(review ? '/admin/review/' + id + '/' + version.id : { query: { v: version.id, tab: next } })
}
async function load() {
  error.value = ''
  try {
    const item = await api<Work & {viewer:typeof user.value;versions:Version[];public_key:string}>(path+'?include=viewer,versions')
    publicKey.value = item.public_key
    setViewer(item.viewer)
    work.value = item
    versions.value = item.versions
    if (!current.value) throw new Error('此版本无法访问，可能已被撤销。')
    document.title = current.value.manifest.name + ' · OK-AP 创意工坊'
  } catch (e) { error.value = errorMessage(e); if (!authReady.value) void refreshUser() }
}
load()
async function action(run: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try { await run() } catch (e) { showError(e) }
  finally { busy.value = false }
}
function interact(endpoint: string, payload: object) {
  if (!user.value) { location.assign(login.value); return }
  action(async () => {
    const result = await post<{reaction:Partial<Work>}>(path + '/' + endpoint, payload)
    if (work.value) Object.assign(work.value, result.reaction)
  })
}
async function report() {
  const reason = await ask({ title: '举报作品', note: '请说明具体问题，管理员会核实处理。', action: '提交举报', reason: '举报原因' })
  if (reason) await action(async () => { await post(path + '/report', { reason }); toast('已提交举报') })
}
async function withdraw() {
  if (await ask({ title: '撤下作品', note: '撤下后，其他玩家将无法浏览和下载此作品。', action: '撤下', danger: true }) === null) return
  await action(async () => {
    await post(path + '/withdraw')
    toast('作品已撤下')
    await router.push('/library/mine')
  })
}
const moderationLabels = { approve:'通过审核', reject:'驳回版本', revoke:'撤销版本', disable:'下架作品', restore:'恢复作品', ban:'封禁作者', unban:'解除封禁' }
type Decision = keyof typeof moderationLabels
async function moderate(decision: Decision) {
  const version = current.value
  const item = work.value
  if (!version || !item || !user.value?.admin) return
  if (decision === 'approve' && (!examined.value || verified.value !== version.sha256)) return
  const author = ['ban','unban'].includes(decision)
  const whole = ['disable','restore'].includes(decision)
  const target = author ? '/users/' + item.author_id : whole ? path : '/versions/' + version.id
  const title = moderationLabels[decision]
  const reason = await ask({
    title, note: author ? '作者 ' + item.author + '（#' + item.author_id + '）' + (decision === 'ban' ? '。封禁将使现有登录失效。' : '') : code(id) + ' · ' + version.manifest.name + (whole ? '（全部版本）' : ' · v' + version.version),
    action: title, reason: decision === 'approve' ? '审核备注（可选）' : '处理原因', optional: decision === 'approve',
    danger: ['reject','revoke','disable','ban'].includes(decision),
  })
  if (reason === null) return
  await action(async () => {
    await post('/admin' + target + '/' + decision, author || whole ? { reason } : { reason, sha256: version.sha256 })
    toast(title + '成功')
    if (review) await router.push('/admin')
    else await load()
  })
}
</script>
<template>
  <RouterLink class="back" :to="review ? '/admin' : '/'"><ArrowLeft/>{{ review ? '返回审核队列' : '返回工坊' }}</RouterLink>
  <div v-if="error" class="empty"><p role="alert">{{ error }}</p><button @click="load">重新加载</button></div>
  <p v-else-if="!work || !current || !manifest" class="loading">正在读取作品…</p>
  <template v-else>
    <section class="detail-heading">
      <Cover :type="work.type" :src="current.cover_url" :published="!!canDownload"/>
      <div class="stack compact">
        <div class="actions"><span class="chip">{{ kindLabel[work.type] }}</span><span class="status" :class="current.status">{{ statusLabel(current.status) }}</span>
          <span v-if="['disabled','withdrawn'].includes(work.status)" class="status">{{ statusLabel(work.status) }}</span>
          <span class="muted">v{{ current.version }}</span>
        </div>
        <h1>{{ manifest.name }}</h1>
        <div class="byline"><img v-if="externalImage(work.avatar_url)" :src="externalImage(work.avatar_url)" alt="">
          <RouterLink :to="{ path: '/', query: { q: work.author } }">{{ work.author }}</RouterLink>
          <span>·</span><time>{{ date(current.created_at) }}</time>
        </div>
        <div class="stats"><span><Download/>{{ number(work.downloads) }} 次下载</span><span><Star/>{{ work.ratings ? Number(work.rating).toFixed(1) + '（' + work.ratings + ' 人）' : '暂无评分' }}</span></div>
        <div class="actions">
          <button v-if="canDownload" class="primary" :disabled="busy" @click="action(() => download(current!, publicKey))"><Download/>下载 {{ size(current.file_size) }}</button>
          <button v-else-if="published && !review" class="primary" @click="chooseVersion(published)">查看发布版 v{{ published.version }}</button>
          <button title="复制分享码" @click="copy(code(id))"><Copy/>{{ code(id) }}</button>
          <button title="复制作品链接" @click="copy(shared)"><Link2/>分享</button>
        </div>
        <div class="actions" v-if="owner || user?.admin">
          <RouterLink v-if="owner" class="btn" :to="'/publish/' + id"><Pencil/>编辑并发布新版本</RouterLink>
          <button class="text subtle" v-if="owner && publicWork" @click="withdraw">撤下作品</button>
          <RouterLink v-if="user?.admin && !review" :to="'/admin/review/' + id + '/' + current.id"><ShieldCheck/>管理此版本</RouterLink>
        </div>
      </div>
    </section>
    <div v-if="current.reason && current.id !== user?.rejection?.id" class="alert review-reason" :class="{ error: current.status === 'rejected' }">
      <strong>{{ current.status === 'rejected' ? '退回原因' : '审核记录' }}</strong>
      <p class="pre">{{ current.reason }}</p>
      <p v-if="owner && current.status === 'rejected' && work.status !== 'disabled'">请修改作品后用更高的版本号提交。</p>
    </div>
    <section v-if="review" class="panel stack">
      <div class="split"><h2>审核此版本</h2><RouterLink :to="'/w/' + id + '?v=' + current.id"><ExternalLink/>作品详情</RouterLink></div>
      <div class="hint stack compact" v-if="ai || aiError">
        <div class="split">
          <strong>自动审核 · {{ aiError || (ai?.report ? aiLabels[ai.report.state] : ai?.enabled ? '尚未提交' : '未启用') }}</strong>
          <button v-if="ai?.enabled && current.status === 'pending' && work.status !== 'disabled' && (!ai.report || ai.report.can_retry)" :disabled="busy" @click="queueReview">{{ ai.report ? '按当前规则重新审核' : '提交自动审核' }}</button>
        </div>
        <template v-if="ai?.report">
          <p v-if="ai.report.attempts">
            本轮已尝试 {{ ai.report.attempts }} / {{ ai.report.max_attempts }} 次
            <template v-if="ai.report.state === 'retry_wait' && ai.report.retry_at"> · {{ new Date(ai.report.retry_at * 1000).toLocaleString('zh-CN') }} 起可自动重试</template>
            <template v-else-if="ai.report.state === 'error' && ai.report.attempts >= ai.report.max_attempts"> · 已达上限，请检查后重新提交或人工审核</template>
          </p>
          <small v-if="ai.report.model">{{ ai.report.model }} · {{ ai.report.files }} 个 Python 文件 · {{ new Date(ai.report.updated_at).toLocaleString('zh-CN') }}<template v-if="ai.report.settings_revision"> · 配置版本 {{ ai.report.settings_revision }}</template></small>
          <p class="pre" v-if="ai.report.summary">{{ ai.report.summary }}</p>
          <p v-if="['queued','running','retry_wait'].includes(ai.report.state)">通过后自动发布，作品未通过检查时会自动退回并通知作者。人工处理后，自动审核结果将失效。</p>
        </template>
      </div>
      <p>核对文件树、meta.py、全部 Python 模块和数据文件。与前一版本对比，检查改动是否符合说明。审核通过将公开此哈希对应的作品包。</p>
      <p v-if="current.status === 'publishing'" class="alert">版本正在发布。若上次发布中断，核对后可以继续发布。</p>
      <label v-if="['pending','publishing'].includes(current.status)" class="check"><input type="checkbox" v-model="examined" :disabled="verified !== current.sha256">我已检查这个版本的完整内容</label>
      <div class="actions">
        <template v-if="['pending','publishing'].includes(current.status)">
          <button class="primary" :disabled="busy || !examined || verified !== current.sha256 || work.status === 'disabled'" @click="moderate('approve')"><Check/>{{ current.status === 'publishing' ? '继续发布' : '通过审核' }}</button>
          <button v-if="current.status === 'pending'" :disabled="busy" @click="moderate('reject')">驳回</button>
        </template>
        <button v-if="current.status === 'published'" :disabled="busy" @click="moderate('revoke')">撤销此版本</button>
        <button v-if="['disabled','withdrawn'].includes(work.status)" :disabled="busy" @click="moderate('restore')">恢复作品</button>
        <button v-else :disabled="busy" @click="moderate('disable')">下架作品</button>
        <button v-if="!owner" :disabled="busy" @click="moderate('ban')">封禁作者</button>
        <button v-if="!owner" :disabled="busy" @click="moderate('unban')">解除封禁</button>
      </div>
      <label class="inline">查看版本<select :value="current.id" @change="chooseVersion(versions.find(v => v.id === Number(($event.target as HTMLSelectElement).value))!)">
        <option v-for="v in versions" :key="v.id" :value="v.id">v{{ v.version }} · {{ statusLabel(v.status) }}</option>
      </select></label>
    </section>
    <template v-else>
      <div class="split engagement" v-if="publicWork">
        <div class="actions">
          <button :aria-pressed="work.liked" :disabled="busy" @click="interact('like',{enabled:!work.liked})"><Heart/>{{ work.liked ? '已点赞' : '点赞' }} {{ work.likes }}</button>
          <button :aria-pressed="work.favorited" :disabled="busy" @click="interact('favorite',{enabled:!work.favorited})"><Bookmark/>{{ work.favorited ? '已收藏' : '收藏' }}</button>
          <button :aria-pressed="work.subscribed" :disabled="busy" @click="interact('subscribe',{enabled:!work.subscribed})"><Bell/>{{ work.subscribed ? '已订阅' : '订阅' }}</button>
        </div>
        <div class="actions"><div class="rating" @mouseleave="ratings=0"><span>我的评分</span>
          <button v-for="n in 5" :key="n" class="plain" :aria-label="n + ' 星'" :disabled="busy" @mouseenter="ratings=n" @click="interact('rating',{rating:n})"><Star :class="{ gold:n <= (ratings || work.my_rating) }"/></button>
        </div><button class="text subtle" v-if="user" @click="report"><Flag/>举报</button></div>
      </div>
      <p class="alert"><TriangleAlert/>作品包含可执行的 Python 代码。请检查源码并确认来源可信，再在 OK-AP 客户端导入 ZIP 或搜索分享码安装。</p>
      <nav class="tabs" aria-label="作品详情">
        <RouterLink v-for="(title,key) in tabs" v-show="key !== 'comments' || publicWork" :key="key" :to="{ query: { ...route.query, tab:key } }" :class="{ active:tab === key }">{{ title }}</RouterLink>
      </nav>
    </template>
    <section class="panel">
      <Source v-if="tab === 'source'" :version="current" :versions="versions" :review="review" @verified="verified = $event"/>
      <div class="stack" v-else-if="tab === 'versions'">
        <div v-for="version in versions" :key="version.id" class="list-row stack compact">
          <div class="split"><div class="actions"><strong>v{{ version.version }}</strong><span class="status" :class="version.status">{{ statusLabel(version.status) }}</span><time>{{ date(version.created_at) }}</time></div>
            <div class="actions"><button @click="chooseVersion(version)">查看此版本</button><button v-if="publicWork && version.status === 'published'" :disabled="busy" @click="action(() => download(version, publicKey))"><Download/>下载</button></div>
          </div>
          <p class="pre" v-if="version.manifest.changelog">{{ version.manifest.changelog }}</p>
          <p v-if="version.reason" class="muted pre">{{ version.reason }}</p>
        </div>
      </div>
      <Comments v-else-if="tab === 'comments' && publicWork" :id="id"/>
      <div class="stack" v-else>
        <h2>作品介绍</h2>
        <p class="pre">{{ manifest.description || '作者暂未填写介绍。' }}</p>
        <div class="actions" v-if="manifest.tags?.length"><RouterLink v-for="tag in manifest.tags" :key="tag" class="chip" :to="{path:'/',query:{tag}}"># {{ tag }}</RouterLink></div>
        <template v-if="work.type === 'combat' || manifest.requires?.characters?.length">
          <h3>所需角色</h3><p>{{ manifest.requires?.characters?.join('、') || '作者未声明所需角色。请以客户端的战斗方案为准。' }}</p>
        </template>
        <dl class="facts" v-if="manifest.route">
          <template v-if="manifest.route.area_name || manifest.route.area"><dt>区域</dt><dd>{{ manifest.route.area_name || manifest.route.area }}</dd></template>
          <template v-if="manifest.route.subroutes && manifest.route.subroutes.length > 1"><dt>子路线</dt><dd>{{ manifest.route.subroutes.length }} 条</dd></template>
          <template v-else-if="manifest.route.waypoint_name || manifest.route.waypoint"><dt>起点</dt><dd>{{ manifest.route.waypoint_name || manifest.route.waypoint }}</dd></template>
          <template v-if="manifest.route.segments"><dt>路段</dt><dd>{{ manifest.route.segments }}</dd></template>
          <template v-if="manifest.route.length_m != null"><dt>长度</dt><dd>{{ Math.round(manifest.route.length_m) }} 米</dd></template>
          <template v-if="manifest.route.flying != null"><dt>飞行路段</dt><dd>{{ manifest.route.flying ? '有' : '无' }}</dd></template>
        </dl>
        <template v-if="manifest.route?.subroutes && manifest.route.subroutes.length > 1">
          <h3>子路线</h3>
          <ol class="subroutes">
            <li v-for="(sub, idx) in manifest.route.subroutes" :key="idx">
              <strong>{{ sub.name || sub.waypoint_name || ('子路线 ' + (idx + 1)) }}</strong>
              <span class="muted">
                <template v-if="sub.area_name"> · {{ sub.area_name }}</template>
                <template v-if="sub.waypoint_name && sub.waypoint_name !== sub.name"> · {{ sub.waypoint_name }}</template>
                <template v-if="sub.segments"> · {{ sub.segments }} 段</template>
                <template v-if="sub.length_m != null"> · {{ Math.round(sub.length_m) }} 米</template>
              </span>
            </li>
          </ol>
        </template>
        <template v-if="manifest.changelog"><h3>本次更新</h3><p class="pre">{{ manifest.changelog }}</p></template>
        <p class="muted">工坊接口 v{{ manifest.api_version }} · {{ size(current.file_size) }}</p>
        <p class="hash">SHA-256 {{ current.sha256 }}</p>
      </div>
    </section>
  </template>
</template>
