<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, RefreshCw } from 'lucide-vue-next'
import { api, ask, post, showError, toast } from './api'
import { aiLabels, code, date, errorMessage, kindLabel, reviewPending, size, statusLabel, type Audit, type Page, type Report, type Review } from './types'
import Pager from './Pager.vue'
import ReviewSettings from './ReviewSettings.vue'

document.title = '管理中心 · OK-AP 工坊'
const route = useRoute()
const router = useRouter()
const tabs = { reviews: '版本审核', reports: '举报处理', audit: '操作记录', ai: 'AI 审核设置' }
const states = ['pending','paused','published','rejected','revoked']
const tab = computed(() => route.query.tab === 'reports' || route.query.tab === 'audit' || route.query.tab === 'ai' ? route.query.tab : 'reviews')
const status = computed(() => states.find(key => key === route.query.status) || 'pending')
const page = computed(() => Math.max(1, Math.trunc(Number(route.query.page)) || 1))
const data = shallowRef<Page<Review | Report | Audit>>()
const issue = ref('')
const busy = ref(false)
const target = ref('')
let request = 0
async function load(background = false) {
  const ticket = ++request
  issue.value = ''
  if (!background) data.value = undefined
  if (tab.value === 'ai') return
  const query = new URLSearchParams({ page: String(page.value) })
  if (tab.value === 'reviews') query.set('status', status.value)
  try {
    const result = await api<Page<Review | Report | Audit>>('/admin/' + tab.value + '?' + query)
    if (ticket === request) data.value = result
  } catch (e) { if (ticket === request) issue.value = errorMessage(e) }
}
watch([tab,status,page], () => load(), { immediate: true })
watch(data, (result, _, cleanup) => {
  if (!result?.items.some(item => 'ai_state' in item && reviewPending(item.ai_state))) return
  const timer = setInterval(() => { void load(true) }, 15000)
  cleanup(() => clearInterval(timer))
})
async function act(path: string, title: string, note: string, danger = false) {
  const reason = await ask({ title, note, action: title, reason: '处理说明', danger })
  if (!reason) return
  busy.value = true
  try {
    await post('/admin/' + path, { reason })
    toast('已记录处理结果')
    await load()
  } catch (e) { showError(e) }
  finally { busy.value = false }
}
function userAction(ban: boolean) {
  if (!/^[1-9]\d*$/.test(target.value)) return toast('请输入有效的工坊用户 ID。')
  act('users/' + target.value + (ban ? '/ban' : '/unban'), ban ? '封禁用户' : '解除封禁', '请确认操作对象为工坊用户 #' + target.value + '。', ban)
}
async function removeComment(item: Report) {
  if (!item.comment_id || item.comment_deleted || busy.value) return
  if (await ask({ title: '删除被举报评论', note: item.comment_body || '评论 #' + item.comment_id, action: '删除', danger: true }) === null) return
  busy.value = true
  try {
    await api('/comments/' + item.comment_id, { method:'DELETE' })
    toast('评论已删除，请记录举报处理结果。')
    await load()
  } catch (e) { showError(e) }
  finally { busy.value = false }
}
</script>
<template>
  <div class="stack">
    <div class="split"><h1>管理中心</h1><button v-if="tab !== 'ai'" @click="load()"><RefreshCw />刷新</button></div>
    <nav class="tabs" aria-label="管理中心"><RouterLink v-for="(title,key) in tabs" :key="key" :class="{ active: tab === key }" :to="{ query: { tab:key } }">{{ title }}</RouterLink></nav>
    <ReviewSettings v-if="tab === 'ai'" />
    <template v-else>
    <div class="split">
      <label v-if="tab === 'reviews'" class="inline">版本状态
        <select :value="status" @change="router.push({ query:{ tab, status:($event.target as HTMLSelectElement).value } })">
          <option v-for="key in states" :key="key" :value="key">{{ statusLabel(key) }}</option>
        </select>
      </label>
      <span class="muted" v-if="data">共 {{ data.total }} 条</span>
    </div>
    <p v-if="issue" role="alert" class="error">{{ issue }}</p>
    <p v-else-if="!data" class="loading">正在加载…</p>
    <template v-else>
      <div class="panel stack">
        <p v-if="!data.items.length" class="muted">暂无记录</p>
        <article v-for="item in data.items" :key="item.id" class="list-row stack compact">
          <template v-if="'manifest' in item">
            <div class="split">
              <div class="actions"><span class="chip">{{ kindLabel[item.type] }}</span><strong>{{ item.name }}</strong>v{{ item.version }}</div>
              <RouterLink class="btn" :to="'/admin/review/' + item.work_id + '/' + item.id">{{ item.status === 'rejected' ? '查看退回原因' : '查看与审核' }}<ArrowRight /></RouterLink>
            </div>
            <p class="muted">{{ code(item.work_id) }} · {{ item.author }}（#{{ item.author_id }}） · {{ date(item.created_at) }} · {{ size(item.file_size) }}</p>
            <p v-if="item.ai_state">{{ aiLabels[item.ai_state] }}</p>
            <p v-if="item.ai_state === 'error' && item.disabled" class="muted">作品已撤下或下架，恢复后才能重试。</p>
            <p class="pre" v-if="item.reason">{{ item.reason }}</p>
          </template>
          <template v-else-if="'work_id' in item">
            <div class="split">
              <div class="actions"><span class="status" :class="item.status">{{ statusLabel(item.status) }}</span>
                <RouterLink :to="{ path:'/w/' + item.work_id, query:item.comment_id ? { tab:'comments', comment:item.comment_id } : {} }">
                  {{ code(item.work_id) }} {{ item.comment_id ? ' · 评论 #' + item.comment_id : '' }}
                </RouterLink>
              </div>
              <button v-if="item.status !== 'resolved'" :disabled="busy" @click="act('reports/' + item.id + '/resolve','标记已处理','记录对举报 #' + item.id + ' 的处理结果。')">标记已处理</button>
            </div>
            <p class="pre">{{ item.reason }}</p>
            <div class="hint stack compact" v-if="item.comment_id && item.comment_author">
              <div class="split">
                <strong>{{ item.comment_author }}（用户 #{{ item.comment_author_id }}）</strong>
                <small v-if="item.comment_deleted">评论已删除</small>
                <button v-else :disabled="busy" @click="removeComment(item)">删除评论</button>
              </div>
              <p class="pre">{{ item.comment_body }}</p>
            </div>
            <small>{{ item.author }} · {{ date(item.created_at) }}</small>
          </template>
          <template v-else>
            <div class="split"><strong>{{ item.actor }} · {{ item.action }}</strong><time>{{ new Date(item.created_at).toLocaleString('zh-CN') }}</time></div>
            <p>操作对象　{{ item.target }}</p><p class="pre" v-if="item.reason">{{ item.reason }}</p>
          </template>
        </article>
      </div>
      <Pager :page="data.page" :total="data.total" :limit="data.limit" @change="router.push({ query:{ ...route.query, page:$event } })" />
    </template>
    <details class="panel">
      <summary>用户管理</summary>
      <div class="actions"><label class="inline">工坊用户 ID<input v-model.trim="target" inputmode="numeric" placeholder="请输入数字 ID"></label>
        <button :disabled="busy || !target" @click="userAction(true)">封禁用户</button>
        <button :disabled="busy || !target" @click="userAction(false)">解除封禁</button>
      </div>
    </details>
    </template>
  </div>
</template>
